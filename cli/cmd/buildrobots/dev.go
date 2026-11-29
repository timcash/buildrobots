package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/timcash/buildrobots/cli/internal/blender"
	"github.com/timcash/buildrobots/cli/internal/config"
)

func devCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "dev",
		Summary:     "Start local preview server of README, scene READMEs, renders, and /code on loopback",
		Usage:       "buildrobots dev [--addr 127.0.0.1:8787] [--listen-host 127.0.0.1] [--port 8787]",
		Description: "Serves the root README, per-scene READMEs, renders, API control endpoints, and /code on a loopback port and stops cleanly on SIGINT/SIGTERM.",
		Flags: []FlagDoc{
			{Name: "--addr <host:port>", Default: "127.0.0.1:8787", Help: "Explicit loopback listen address (overrides --listen-host/--port)"},
			{Name: "--listen-host <host>", Default: "127.0.0.1", Help: "Loopback listen host"},
			{Name: "--port <port>", Default: "8787", Help: "Loopback listen port"},
		},
		Examples: []string{
			"buildrobots dev",
			"buildrobots dev --addr 127.0.0.1:8787",
			"buildrobots serve --port 8787",
		},
		Run: func(ctx *Context, args []string) int {
			return runDevServer(ctx, "dev", args)
		},
	}
}

func serveCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "serve",
		Summary:     "Alias for dev: start local preview server on loopback",
		Usage:       "buildrobots serve [--addr 127.0.0.1:8787] [--listen-host 127.0.0.1] [--port 8787]",
		Description: "Runs the local buildrobots preview HTTP server on loopback, serving README, scene READMEs, renders, API status, and /code.",
		Flags: []FlagDoc{
			{Name: "--addr <host:port>", Default: "127.0.0.1:8787", Help: "Explicit loopback listen address"},
			{Name: "--listen-host <host>", Default: "127.0.0.1", Help: "Loopback listen host"},
			{Name: "--port <port>", Default: "8787", Help: "Loopback listen port"},
		},
		Examples: []string{
			"buildrobots serve",
			"buildrobots serve --addr 127.0.0.1:8787",
		},
		Run: func(ctx *Context, args []string) int {
			return runDevServer(ctx, "serve", args)
		},
	}
}

func runDevServer(ctx *Context, cmdName string, args []string) int {
	fs := flag.NewFlagSet(cmdName, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	addrFlag := fs.String("addr", "", "listen address (default 127.0.0.1:8787)")
	host := fs.String("listen-host", "127.0.0.1", "listen host")
	port := fs.Int("port", 8787, "listen port")
	if err := fs.Parse(reorderFlags(args, map[string]bool{})); err != nil {
		fmt.Fprintf(ctx.Stderr, "%s: %v\n\n", cmdName, err)
		printCommandHelp(ctx.Stderr, devCommand(), "")
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintf(ctx.Stderr, "%s accepts no positional arguments\n", cmdName)
		printCommandHelp(ctx.Stderr, devCommand(), "")
		return 2
	}

	addr := strings.TrimSpace(*addrFlag)
	if addr == "" {
		addr = net.JoinHostPort(*host, fmt.Sprintf("%d", *port))
	}

	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("%s failed loading manifest: %v", cmdName, err)
		return 1
	}

	handler := newPreviewHandler(root, cfg, ctx)
	return listenAndServeGraceful(ctx, cmdName, addr, handler)
}

func listenAndServeGraceful(ctx *Context, cmdName, addr string, handler http.Handler) int {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		ctx.Logger.Error("%s listen failed addr=%s err=%v", cmdName, addr, err)
		return 1
	}
	actualAddr := ln.Addr().String()
	ctx.Logger.Info("starting %s addr=%s url=http://%s/", cmdName, actualAddr, actualAddr)
	if ctx.OnListenFn != nil {
		ctx.OnListenFn(actualAddr)
	}

	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCtx, stop := signal.NotifyContext(ctx.BaseCtx, os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		errCh <- srv.Serve(ln)
	}()

	select {
	case <-sigCtx.Done():
		shutCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
		ctx.Logger.Info("stopped %s cleanly addr=%s", cmdName, actualAddr)
		return 0
	case serveErr := <-errCh:
		if serveErr != nil && serveErr != http.ErrServerClosed {
			ctx.Logger.Error("%s exited err=%v", cmdName, serveErr)
			return 1
		}
		return 0
	}
}

func newPreviewHandler(root string, cfg config.Manifest, ctx *Context) http.Handler {
	mux := http.NewServeMux()
	codeHandler := newCodeHandler(root, cfg)

	mux.Handle("/code", codeHandler)
	mux.Handle("/code/", codeHandler)

	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		scenes, _ := blender.DiscoverScenes(root, cfg)
		_, bErr := ctx.findBlender()
		writeJSON(w, http.StatusOK, map[string]any{
			"status":            "ok",
			"name":              cfg.Name,
			"cli_version":       cfg.CLIVersion,
			"runtime_version":   cfg.RuntimeVersion,
			"protocol_version":  cfg.ProtocolVersion,
			"runtime_language":  cfg.Runtime.Language,
			"blender_available": bErr == nil,
			"scenes_count":      len(scenes),
		})
	})

	mux.HandleFunc("/api/scenes", func(w http.ResponseWriter, r *http.Request) {
		scenes, err := blender.DiscoverScenes(root, cfg)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"count":  len(scenes),
			"scenes": scenes,
		})
	})

	mux.HandleFunc("/api/status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, collectAuthReport(root, ctx))
	})

	mux.HandleFunc("/renders/", func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/renders/")
		clean := filepath.Clean(filepath.FromSlash(rel))
		if clean == "." || strings.HasPrefix(clean, "..") || filepath.IsAbs(clean) {
			http.NotFound(w, r)
			return
		}
		full := filepath.Join(root, cfg.Runtime.RendersDir, clean)
		info, err := os.Stat(full)
		if err != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}
		if blender.IsLFSPointer(full) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			http.ServeFile(w, r, full)
			return
		}
		http.ServeFile(w, r, full)
	})

	mux.HandleFunc("/scenes/", func(w http.ResponseWriter, r *http.Request) {
		sceneName := strings.Trim(strings.TrimPrefix(r.URL.Path, "/scenes/"), "/")
		if sceneName == "" || strings.Contains(sceneName, "/") {
			http.NotFound(w, r)
			return
		}
		scenes, err := blender.DiscoverScenes(root, cfg)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		var target *blender.Scene
		for i := range scenes {
			if scenes[i].Name == sceneName {
				target = &scenes[i]
				break
			}
		}
		if target == nil {
			http.NotFound(w, r)
			return
		}
		renderScenePage(w, root, cfg, *target)
	})

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		scenes, _ := blender.DiscoverScenes(root, cfg)
		readmeBytes, _ := os.ReadFile(filepath.Join(root, "README.md"))
		renderHomePage(w, cfg, string(readmeBytes), scenes)
	})

	return mux
}

func renderHomePage(w http.ResponseWriter, cfg config.Manifest, readme string, scenes []blender.Scene) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	var b strings.Builder
	b.WriteString("<!doctype html><html><head><meta charset=\"utf-8\"><title>buildrobots preview</title>")
	b.WriteString("<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1b1f23;background:#f8f9fa}nav a{margin-right:1rem;color:#1f5fd6;text-decoration:none;font-weight:600}pre{background:#fff;border:1px solid #d0d7de;padding:1rem;overflow:auto;border-radius:6px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:1rem}.card{background:#fff;border:1px solid #d0d7de;border-radius:8px;padding:1rem}.card h3{margin-top:0}.meta{font-size:.85rem;color:#57606a}</style></head><body>")
	b.WriteString("<nav><a href=\"/\">Home</a><a href=\"/code\">/code</a><a href=\"/api/scenes\">/api/scenes</a><a href=\"/api/health\">/api/health</a></nav>")
	fmt.Fprintf(&b, "<h1>%s</h1><p class=\"meta\">runtime: %s (%s) | cli: %s | protocol: %d</p>",
		html.EscapeString(cfg.Name), html.EscapeString(cfg.Runtime.Language), html.EscapeString(cfg.RuntimeVersion), html.EscapeString(cfg.CLIVersion), cfg.ProtocolVersion)
	b.WriteString("<h2>Scenes</h2><div class=\"grid\">")
	for _, sc := range scenes {
		fmt.Fprintf(&b, "<div class=\"card\"><h3><a href=\"/scenes/%s\">%s</a></h3>",
			html.EscapeString(sc.Name), html.EscapeString(sc.Name))
		fmt.Fprintf(&b, "<div class=\"meta\">scripts: %d | renders: %d</div></div>", len(sc.Scripts), len(sc.Renders))
	}
	b.WriteString("</div><h2>README.md</h2><pre>")
	b.WriteString(html.EscapeString(readme))
	b.WriteString("</pre></body></html>")
	_, _ = io.WriteString(w, b.String())
}

func renderScenePage(w http.ResponseWriter, root string, cfg config.Manifest, sc blender.Scene) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	var readme string
	if sc.ReadmeFile != "" {
		raw, _ := os.ReadFile(filepath.Join(root, filepath.FromSlash(sc.ReadmeFile)))
		readme = string(raw)
	}
	var b strings.Builder
	b.WriteString("<!doctype html><html><head><meta charset=\"utf-8\"><title>")
	b.WriteString(html.EscapeString(sc.Name))
	b.WriteString(" - buildrobots</title>")
	b.WriteString("<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1b1f23;background:#f8f9fa}nav a{margin-right:1rem;color:#1f5fd6;text-decoration:none;font-weight:600}pre{background:#fff;border:1px solid #d0d7de;padding:1rem;overflow:auto;border-radius:6px}.media{margin:1rem 0;padding:1rem;background:#fff;border:1px solid #d0d7de;border-radius:8px}img,video{max-width:100%;height:auto;display:block;margin-top:.5rem}.meta{font-size:.85rem;color:#57606a}</style></head><body>")
	b.WriteString("<nav><a href=\"/\">Home</a><a href=\"/code\">/code</a><a href=\"/api/scenes\">/api/scenes</a></nav>")
	fmt.Fprintf(&b, "<h1>Scene: %s</h1>", html.EscapeString(sc.Name))
	b.WriteString("<h2>Python Scripts</h2><ul>")
	for _, s := range sc.Scripts {
		fmt.Fprintf(&b, "<li><a href=\"/code/%s\">%s</a></li>", html.EscapeString(s), html.EscapeString(s))
	}
	b.WriteString("</ul><h2>Renders</h2>")
	if len(sc.Renders) == 0 {
		b.WriteString("<p class=\"meta\">No renders found.</p>")
	}
	for _, rel := range sc.Renders {
		full := filepath.Join(root, filepath.FromSlash(rel))
		urlPath := "/" + rel
		isLFS := blender.IsLFSPointer(full)
		b.WriteString("<div class=\"media\">")
		fmt.Fprintf(&b, "<a href=\"%s\">%s</a>", html.EscapeString(urlPath), html.EscapeString(rel))
		if isLFS {
			b.WriteString(" <span class=\"meta\">(Git LFS pointer - run git lfs pull to hydrate media)</span>")
		} else {
			ext := strings.ToLower(filepath.Ext(rel))
			switch ext {
			case ".png", ".jpg", ".jpeg", ".gif", ".webp":
				fmt.Fprintf(&b, "<img src=\"%s\" alt=\"%s\">", html.EscapeString(urlPath), html.EscapeString(filepath.Base(rel)))
			case ".mp4", ".webm", ".mov":
				fmt.Fprintf(&b, "<video controls loop muted src=\"%s\"></video>", html.EscapeString(urlPath))
			}
		}
		b.WriteString("</div>")
	}
	b.WriteString("<h2>Scene README</h2><pre>")
	b.WriteString(html.EscapeString(readme))
	b.WriteString("</pre></body></html>")
	_, _ = io.WriteString(w, b.String())
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

package main

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"flag"
	"fmt"
	"html"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/timcash/buildrobots/cli/internal/blender"
	"github.com/timcash/buildrobots/cli/internal/config"
)

// SourceCatalog holds read-only repository source files exposed at /code.
type SourceCatalog struct {
	Files map[string][]byte
	Order []string
}

var codeExcludedDirs = map[string]bool{
	".git":        true,
	"__pycache__": true,
}

var codeExcludedRootDirs = map[string]bool{
	"dist": true,
	"logs": true,
	"bin":  true,
}

var codeAllowedExt = map[string]bool{
	".go":      true,
	".mod":     true,
	".sum":     true,
	".json":    true,
	".py":      true,
	".md":      true,
	".txt":     true,
	".yml":     true,
	".yaml":    true,
	".sh":      true,
	".ps1":     true,
	".css":     true,
	".html":    true,
	".example": true,
}

func codeCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "code",
		Summary:     "Serve or package the repository's own source for a /code path",
		Usage:       "buildrobots code <list|package|serve> [flags]",
		Description: "Exposes the repository's own text source files (Go CLI, Python Blender scripts, manifest, docs) for /code while excluding secrets, .git, dist/, logs/, and binary media.",
		Subcommands: []*CommandSpec{
			{
				Name:    "list",
				Summary: "List repository source files exposed under /code",
				Usage:   "buildrobots code list [--json]",
				Flags:   []FlagDoc{{Name: "--json", Default: "false", Help: "Emit file list as JSON"}},
				Run:     runCodeList,
			},
			{
				Name:    "package",
				Summary: "Package repository source into a .tar.gz archive plus .sha256",
				Usage:   "buildrobots code package [--out dist/buildrobots-code.tar.gz]",
				Flags:   []FlagDoc{{Name: "--out <path>", Default: "dist/buildrobots-code.tar.gz", Help: "Output archive path"}},
				Run:     runCodePackage,
			},
			{
				Name:    "serve",
				Summary: "Serve the repository source on a loopback /code endpoint",
				Usage:   "buildrobots code serve [--addr 127.0.0.1:8788]",
				Flags:   []FlagDoc{{Name: "--addr <host:port>", Default: "127.0.0.1:8788", Help: "Loopback listen address"}},
				Run:     runCodeServe,
			},
		},
		Examples: []string{
			"buildrobots code list",
			"buildrobots code package",
			"buildrobots code serve --addr 127.0.0.1:8788",
		},
	}
}

func loadSourceCatalog(root string) SourceCatalog {
	cat := SourceCatalog{Files: map[string][]byte{}}
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if codeExcludedDirs[name] {
				return filepath.SkipDir
			}
			if rel, relErr := filepath.Rel(root, p); relErr == nil && rel != "." && !strings.Contains(filepath.ToSlash(rel), "/") && codeExcludedRootDirs[name] {
				return filepath.SkipDir
			}
			return nil
		}
		if name == ".env" || (strings.HasPrefix(name, ".env.") && name != ".env.example") ||
			name == ".dev.vars" || strings.HasSuffix(name, ".key") || strings.HasSuffix(name, ".pem") {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(name))
		if !codeAllowedExt[ext] && name != ".gitignore" && name != ".gitattributes" {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() > 512*1024 {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		cat.Files[rel] = raw
		return nil
	})
	cat.Order = make([]string, 0, len(cat.Files))
	for k := range cat.Files {
		cat.Order = append(cat.Order, k)
	}
	sort.Strings(cat.Order)
	return cat
}

func runCodeList(ctx *Context, args []string) int {
	fs := flag.NewFlagSet("code list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	asJSON := fs.Bool("json", false, "emit file list as JSON")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"json": true})); err != nil {
		fmt.Fprintf(ctx.Stderr, "code list: %v\n", err)
		return 2
	}
	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("code list failed: %v", err)
		return 1
	}
	cat := loadSourceCatalog(root)
	if *asJSON {
		enc := json.NewEncoder(ctx.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(map[string]any{
			"code_path": cfg.Paths.CodePath,
			"count":     len(cat.Order),
			"files":     cat.Order,
		})
		return 0
	}
	for _, rel := range cat.Order {
		fmt.Fprintln(ctx.Stdout, rel)
	}
	return 0
}

func runCodePackage(ctx *Context, args []string) int {
	fs := flag.NewFlagSet("code package", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	outFlag := fs.String("out", "", "output .tar.gz path (default dist/buildrobots-code.tar.gz)")
	if err := fs.Parse(reorderFlags(args, map[string]bool{})); err != nil {
		fmt.Fprintf(ctx.Stderr, "code package: %v\n", err)
		return 2
	}
	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("code package failed: %v", err)
		return 1
	}
	outPath := strings.TrimSpace(*outFlag)
	if outPath == "" {
		outPath = filepath.Join(root, cfg.Paths.DistDir, "buildrobots-code.tar.gz")
	} else if !filepath.IsAbs(outPath) {
		outPath = filepath.Join(root, outPath)
	}
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		ctx.Logger.Error("code package mkdir failed: %v", err)
		return 1
	}
	cat := loadSourceCatalog(root)
	f, err := os.Create(outPath)
	if err != nil {
		ctx.Logger.Error("code package create failed: %v", err)
		return 1
	}
	if err := writeCatalogTarGz(f, cat); err != nil {
		_ = f.Close()
		ctx.Logger.Error("code package write failed: %v", err)
		return 1
	}
	if err := f.Close(); err != nil {
		ctx.Logger.Error("code package close failed: %v", err)
		return 1
	}
	art, err := blender.RecordArtifact(root, "", outPath)
	if err != nil {
		ctx.Logger.Error("code package sha256 failed: %v", err)
		return 1
	}
	ctx.Logger.Info("code package complete path=%s files=%d bytes=%d sha256=%s",
		outPath, len(cat.Order), art.Bytes, art.SHA256[:16])
	return 0
}

func writeCatalogTarGz(w io.Writer, cat SourceCatalog) error {
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	for _, rel := range cat.Order {
		data := cat.Files[rel]
		hdr := &tar.Header{
			Name: rel,
			Mode: 0o644,
			Size: int64(len(data)),
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if _, err := tw.Write(data); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}

func runCodeServe(ctx *Context, args []string) int {
	fs := flag.NewFlagSet("code serve", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	addr := fs.String("addr", "127.0.0.1:8788", "loopback listen address")
	if err := fs.Parse(reorderFlags(args, map[string]bool{})); err != nil {
		fmt.Fprintf(ctx.Stderr, "code serve: %v\n", err)
		return 2
	}
	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("code serve failed: %v", err)
		return 1
	}
	mux := http.NewServeMux()
	h := newCodeHandler(root, cfg)
	mux.Handle("/code", h)
	mux.Handle("/code/", h)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/code", http.StatusFound)
	})
	return listenAndServeGraceful(ctx, "code serve", *addr, mux)
}

func newCodeHandler(root string, cfg config.Manifest) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cat := loadSourceCatalog(root)
		rel := strings.TrimPrefix(r.URL.Path, "/code")
		rel = strings.TrimPrefix(rel, "/")

		if rel == "" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			var b strings.Builder
			b.WriteString("<!doctype html><html><head><meta charset=\"utf-8\"><title>/code - buildrobots</title>")
			b.WriteString("<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;background:#f8f9fa;color:#1b1f23}a{color:#1f5fd6;text-decoration:none}ul{background:#fff;border:1px solid #d0d7de;border-radius:8px;padding:1rem 2rem}</style></head><body>")
			b.WriteString("<p><a href=\"/\">Home</a> | <a href=\"/code/index.json\">index.json</a> | <a href=\"/code/source.tar.gz\">source.tar.gz</a></p>")
			fmt.Fprintf(&b, "<h1>%s /code</h1><p>%d source files</p><ul>", html.EscapeString(cfg.Name), len(cat.Order))
			for _, f := range cat.Order {
				fmt.Fprintf(&b, "<li><a href=\"/code/%s\">%s</a></li>", html.EscapeString(f), html.EscapeString(f))
			}
			b.WriteString("</ul></body></html>")
			_, _ = io.WriteString(w, b.String())
			return
		}
		if rel == "index.json" {
			writeJSON(w, http.StatusOK, map[string]any{
				"name":      cfg.Name,
				"code_path": cfg.Paths.CodePath,
				"count":     len(cat.Order),
				"files":     cat.Order,
			})
			return
		}
		if rel == "source.tar.gz" {
			w.Header().Set("Content-Type", "application/gzip")
			w.Header().Set("Content-Disposition", `attachment; filename="buildrobots-code.tar.gz"`)
			_ = writeCatalogTarGz(w, cat)
			return
		}
		data, ok := cat.Files[rel]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write(data)
	})
}

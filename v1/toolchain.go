package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	npmRegistryBase          = "https://registry.npmjs.org"
	defaultBuildRobotsWorker = "buildrobots-v1"
	defaultAMRAccountID      = "02ecb48f5d0299dd138cee876039b9f3"
)

func toolsDir(repoRoot string) string {
	return filepath.Join(repoRoot, ".tools")
}

func toolsBinDir(repoRoot string) string {
	return filepath.Join(toolsDir(repoRoot), "bin")
}

func toolsVendorModulesDir(repoRoot string) string {
	return filepath.Join(toolsDir(repoRoot), "vendor", "node_modules")
}

func toolExecutableName(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
}

func esbuildBinaryPath(repoRoot string) string {
	return filepath.Join(toolsBinDir(repoRoot), toolExecutableName("esbuild"))
}

func tsgoDir(repoRoot string) string {
	return filepath.Join(toolsDir(repoRoot), "tsgo")
}

func tsgoBinaryPath(repoRoot string) string {
	return filepath.Join(tsgoDir(repoRoot), "lib", toolExecutableName("tsgo"))
}

func fileExistsLocal(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func dirExistsLocal(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func tsgoIsInstalled(repoRoot string) bool {
	bin := tsgoBinaryPath(repoRoot)
	return fileExistsLocal(bin) && fileExistsLocal(filepath.Join(filepath.Dir(bin), "lib.d.ts"))
}

func esbuildNpmPackage() (pkgName string, tarInnerPath string, err error) {
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "windows/amd64":
		return "@esbuild/win32-x64", "package/esbuild.exe", nil
	case "windows/arm64":
		return "@esbuild/win32-arm64", "package/esbuild.exe", nil
	case "linux/amd64":
		return "@esbuild/linux-x64", "package/bin/esbuild", nil
	case "linux/arm64":
		return "@esbuild/linux-arm64", "package/bin/esbuild", nil
	case "darwin/amd64":
		return "@esbuild/darwin-x64", "package/bin/esbuild", nil
	case "darwin/arm64":
		return "@esbuild/darwin-arm64", "package/bin/esbuild", nil
	default:
		return "", "", fmt.Errorf("unsupported platform for esbuild: %s/%s", runtime.GOOS, runtime.GOARCH)
	}
}

func tsgoNpmPackage() (pkgName string, tarInnerPath string, err error) {
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "windows/amd64":
		return "@typescript/native-preview-win32-x64", "package/lib/tsgo.exe", nil
	case "windows/arm64":
		return "@typescript/native-preview-win32-arm64", "package/lib/tsgo.exe", nil
	case "linux/amd64":
		return "@typescript/native-preview-linux-x64", "package/lib/tsgo", nil
	case "linux/arm64":
		return "@typescript/native-preview-linux-arm64", "package/lib/tsgo", nil
	case "darwin/amd64":
		return "@typescript/native-preview-darwin-x64", "package/lib/tsgo", nil
	case "darwin/arm64":
		return "@typescript/native-preview-darwin-arm64", "package/lib/tsgo", nil
	default:
		return "", "", fmt.Errorf("unsupported platform for tsgo: %s/%s", runtime.GOOS, runtime.GOARCH)
	}
}

func resolveNpmTarballURL(client *http.Client, pkgName, tag string) (string, string, error) {
	if tag == "" {
		tag = "latest"
	}
	metaURL := fmt.Sprintf("%s/%s/%s", npmRegistryBase, pkgName, tag)
	req, err := http.NewRequest(http.MethodGet, metaURL, nil)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", "", fmt.Errorf("fetch metadata %s: %w", metaURL, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("metadata %s returned HTTP %d", metaURL, resp.StatusCode)
	}
	var meta struct {
		Version string `json:"version"`
		Dist    struct {
			Tarball string `json:"tarball"`
		} `json:"dist"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&meta); err != nil {
		return "", "", err
	}
	if meta.Dist.Tarball == "" {
		return "", "", fmt.Errorf("no tarball URL in %s metadata", pkgName)
	}
	return meta.Dist.Tarball, meta.Version, nil
}

func extractSingleFileFromTgz(client *http.Client, tarballURL, wantEntry, destPath string) error {
	resp, err := client.Get(tarballURL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download %s returned HTTP %d", tarballURL, resp.StatusCode)
	}
	gz, err := gzip.NewReader(resp.Body)
	if err != nil {
		return err
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	wantNorm := strings.TrimPrefix(filepath.ToSlash(wantEntry), "./")
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		name := strings.TrimPrefix(filepath.ToSlash(hdr.Name), "./")
		if name == wantNorm || strings.HasSuffix(name, "/"+filepath.Base(wantNorm)) {
			if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
				return err
			}
			tmp := destPath + ".tmp"
			f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
			if err != nil {
				return err
			}
			_, copyErr := io.Copy(f, tr)
			closeErr := f.Close()
			if copyErr != nil {
				_ = os.Remove(tmp)
				return copyErr
			}
			if closeErr != nil {
				_ = os.Remove(tmp)
				return closeErr
			}
			return os.Rename(tmp, destPath)
		}
	}
	return fmt.Errorf("entry %q not found in %s", wantEntry, tarballURL)
}

func extractTgzPackageDir(client *http.Client, tarballURL, destDir string) error {
	resp, err := client.Get(tarballURL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download %s returned HTTP %d", tarballURL, resp.StatusCode)
	}
	gz, err := gzip.NewReader(resp.Body)
	if err != nil {
		return err
	}
	defer gz.Close()

	if err := os.RemoveAll(destDir); err != nil {
		return err
	}
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return err
	}

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA {
			continue
		}
		clean := strings.TrimPrefix(filepath.ToSlash(hdr.Name), "./")
		_, rel, ok := strings.Cut(clean, "/")
		if !ok || rel == "" || strings.Contains(rel, "..") {
			continue
		}
		target := filepath.Join(destDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		mode := os.FileMode(0o644)
		if hdr.Mode&0o111 != 0 || strings.HasSuffix(rel, "/tsgo") || strings.HasSuffix(rel, "/tsgo.exe") || strings.HasSuffix(rel, "/esbuild") || strings.HasSuffix(rel, "/esbuild.exe") {
			mode = 0o755
		}
		f, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
		if err != nil {
			return err
		}
		_, copyErr := io.Copy(f, tr)
		closeErr := f.Close()
		if copyErr != nil {
			return copyErr
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}

// installLocalToolchain downloads Go-native esbuild + Microsoft Go tsgo and pure-ESM
// frontend libraries directly into <repo>/.tools/ using pure Go stdlib (zero Node/npm/Vite/Wrangler).
func installLocalToolchain(repoRoot string, stdout, stderr io.Writer) error {
	client := &http.Client{Timeout: 90 * time.Second}
	if err := os.MkdirAll(toolsBinDir(repoRoot), 0o755); err != nil {
		return err
	}

	// 1. esbuild (Go static binary)
	esbuildBin := esbuildBinaryPath(repoRoot)
	if !fileExistsLocal(esbuildBin) {
		pkg, entry, err := esbuildNpmPackage()
		if err != nil {
			return err
		}
		tarURL, ver, err := resolveNpmTarballURL(client, pkg, "latest")
		if err != nil {
			return fmt.Errorf("resolve esbuild (%s): %w", pkg, err)
		}
		fmt.Fprintf(stdout, "install: esbuild v%s (%s) -> .tools/bin/\n", ver, pkg)
		if err := extractSingleFileFromTgz(client, tarURL, entry, esbuildBin); err != nil {
			return fmt.Errorf("install esbuild: %w", err)
		}
	} else {
		fmt.Fprintln(stdout, "install: esbuild already present in .tools/bin/")
	}

	// 2. tsgo (Microsoft TypeScript 7 Go static binary + lib.*.d.ts)
	if !tsgoIsInstalled(repoRoot) {
		pkg, _, err := tsgoNpmPackage()
		if err != nil {
			return err
		}
		tarURL, ver, err := resolveNpmTarballURL(client, pkg, "latest")
		if err != nil {
			return fmt.Errorf("resolve tsgo (%s): %w", pkg, err)
		}
		fmt.Fprintf(stdout, "install: tsgo v%s (%s) -> .tools/tsgo/\n", ver, pkg)
		if err := extractTgzPackageDir(client, tarURL, tsgoDir(repoRoot)); err != nil {
			return fmt.Errorf("install tsgo: %w", err)
		}
	} else {
		fmt.Fprintln(stdout, "install: tsgo already present in .tools/tsgo/")
	}

	// 3. Pure-ESM frontend dependencies into .tools/vendor/node_modules/ (zero npm/node needed)
	vendorPkgs := []struct {
		name string
		tag  string
	}{
		{"h3-js", "latest"},
		{"three", "0.179.1"},
		{"@types/three", "0.179.0"},
		{"@fontsource-variable/dm-sans", "latest"},
		{"@fontsource-variable/saira", "latest"},
		{"@fontsource-variable/space-grotesk", "latest"},
	}
	vendorRoot := toolsVendorModulesDir(repoRoot)
	v1NodeModules := filepath.Join(repoRoot, "v1", "node_modules")
	for _, vp := range vendorPkgs {
		dest := filepath.Join(vendorRoot, filepath.FromSlash(vp.name))
		if fileExistsLocal(filepath.Join(dest, "package.json")) {
			continue
		}
		if fileExistsLocal(filepath.Join(v1NodeModules, filepath.FromSlash(vp.name), "package.json")) {
			continue
		}
		tarURL, ver, err := resolveNpmTarballURL(client, vp.name, vp.tag)
		if err != nil {
			fmt.Fprintf(stderr, "install: warning skipping vendor %s: %v\n", vp.name, err)
			continue
		}
		fmt.Fprintf(stdout, "install: %s@%s -> .tools/vendor/node_modules/\n", vp.name, ver)
		if err := extractTgzPackageDir(client, tarURL, dest); err != nil {
			return fmt.Errorf("extract %s: %w", vp.name, err)
		}
	}

	fmt.Fprintln(stdout, "install: self-contained Go + TypeScript toolchain ready in .tools/ (zero Node/npm/Vite/Wrangler)")
	return nil
}

func ensureLocalTool(repoRoot, binPath string, stdout, stderr io.Writer) (string, error) {
	if binPath == tsgoBinaryPath(repoRoot) {
		if tsgoIsInstalled(repoRoot) {
			return binPath, nil
		}
	} else if fileExistsLocal(binPath) {
		return binPath, nil
	}
	if err := installLocalToolchain(repoRoot, stdout, stderr); err != nil {
		return "", err
	}
	if !fileExistsLocal(binPath) {
		return "", fmt.Errorf("expected tool binary not found at %s", binPath)
	}
	return binPath, nil
}

func nodePathEnv(repoRoot string) string {
	var parts []string
	for _, candidate := range []string{
		filepath.Join(repoRoot, "v1", "node_modules"),
		toolsVendorModulesDir(repoRoot),
	} {
		if dirExistsLocal(candidate) {
			parts = append(parts, candidate)
		}
	}
	return strings.Join(parts, string(os.PathListSeparator))
}

func runToolWithNodePath(repoRoot, dir string, stdout, stderr io.Writer, bin string, args ...string) error {
	cmd := exec.Command(bin, args...)
	cmd.Dir = dir
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	env := os.Environ()
	if np := nodePathEnv(repoRoot); np != "" {
		env = append(env, "NODE_PATH="+np)
	}
	cmd.Env = env
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s %s: %w", filepath.Base(bin), strings.Join(args, " "), err)
	}
	return nil
}

// typecheckTypeScriptPureGo runs Microsoft's Go-native tsgo (~150ms, zero Node).
func typecheckTypeScriptPureGo(repoRoot string, stdout, stderr io.Writer) error {
	tsgoBin, err := ensureLocalTool(repoRoot, tsgoBinaryPath(repoRoot), stdout, stderr)
	if err != nil {
		return err
	}
	v1Dir := filepath.Join(repoRoot, "v1")
	if !fileExistsLocal(filepath.Join(v1Dir, "tsconfig.json")) {
		return nil
	}
	if dirExistsLocal(filepath.Join(v1Dir, "node_modules")) {
		return runToolWithNodePath(repoRoot, v1Dir, stdout, stderr, tsgoBin, "--noEmit", "-p", "tsconfig.json")
	}
	// Pure-Go vendor path without v1/node_modules
	cfgPath := filepath.Join(toolsDir(repoRoot), "tsgo-v1.json")
	declPath := filepath.Join(toolsDir(repoRoot), "assets.d.ts")
	_ = os.WriteFile(declPath, []byte("declare module \"*.css\";\ndeclare module \"*.json\";\n"), 0o644)
	cfg := `{
  "extends": "../v1/tsconfig.json",
  "compilerOptions": {
    "types": [],
    "paths": {
      "three": ["./vendor/node_modules/@types/three/index.d.ts"],
      "three/examples/jsm/*": ["./vendor/node_modules/@types/three/examples/jsm/*"],
      "*": ["./vendor/node_modules/*"]
    }
  },
  "include": ["assets.d.ts", "../v1/src", "../v1/worker"]
}
`
	if err := os.WriteFile(cfgPath, []byte(cfg), 0o644); err != nil {
		return err
	}
	return runToolWithNodePath(repoRoot, toolsDir(repoRoot), stdout, stderr, tsgoBin, "--noEmit", "-p", cfgPath)
}

// --- Pure-Go Static HTML Renderer + Go esbuild Frontend Bundler ---

type slideRecord struct {
	ID          string   `json:"id"`
	Kind        string   `json:"kind"`
	Name        string   `json:"name"`
	Chapter     string   `json:"chapter"`
	Headline    string   `json:"headline"`
	Story       string   `json:"story"`
	Database    string   `json:"database"`
	Collaborate string   `json:"collaborate"`
	Summary     string   `json:"summary"`
	Parts       []string `json:"parts"`
}

type mediaRendition struct {
	Video  string `json:"video"`
	Poster string `json:"poster"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type mediaRecord struct {
	Renditions struct {
		Small    mediaRendition  `json:"small"`
		Large    mediaRendition  `json:"large"`
		Portrait *mediaRendition `json:"portrait,omitempty"`
	} `json:"renditions"`
}

func escapeHTMLStrict(text string) string {
	var b strings.Builder
	b.Grow(len(text))
	for _, r := range text {
		switch r {
		case '&':
			b.WriteString("&#38;")
		case '<':
			b.WriteString("&#60;")
		case '>':
			b.WriteString("&#62;")
		case '"':
			b.WriteString("&#34;")
		case '\'':
			b.WriteString("&#39;")
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func slideAltText(slide slideRecord) string {
	joined := strings.Join(slide.Parts, ", ")
	if idx := strings.LastIndex(joined, ", "); idx >= 0 {
		joined = joined[:idx] + " and " + joined[idx+2:]
	}
	return fmt.Sprintf("%s render showing the %s", slide.Name, strings.ToLower(joined))
}

func renderComponentIndexGo(slides []slideRecord, prefix string) string {
	var b strings.Builder
	for i, s := range slides {
		fmt.Fprintf(&b, `<li><a href="%s#%s"><span>%02d</span>%s<small>%s</small></a></li>`,
			prefix, s.ID, i+1, escapeHTMLStrict(s.Name), s.Kind)
	}
	return b.String()
}

func renderComponentScreensGo(slides []slideRecord, mediaMap map[string]mediaRecord, base string) string {
	deckTotal := fmt.Sprintf("%02d", len(slides)+4)
	var b strings.Builder
	for i, s := range slides {
		m := mediaMap[s.ID]
		small := m.Renditions.Small
		large := m.Renditions.Large
		portrait := m.Renditions.Portrait
		ratio := float64(large.Width) / float64(max(1, large.Height))
		ratioStr := fmt.Sprintf("%.4f", ratio)
		mobileHUD := ""
		portraitData := ""
		portraitSource := ""
		if portrait != nil && portrait.Video != "" {
			mobileHUD = " mobile-hud"
			portraitData = fmt.Sprintf(` data-portrait="%s%s"`, base, portrait.Video)
			portraitSource = fmt.Sprintf(`<source media="(max-aspect-ratio: 1/1)" srcset="%s%s" width="%d" height="%d" />`,
				base, portrait.Poster, portrait.Width, portrait.Height)
		}
		layout := "specimen"
		badge := "5:4"
		if ratio > 2.0 {
			layout = "wide"
			badge = fmt.Sprintf("%.2f:1", ratio)
		} else if ratio >= 1.65 {
			layout = "cinema"
			badge = "16:9"
		} else if ratio > 1.29 && ratio < 1.38 {
			badge = "4:3"
		}
		wideAttr := ""
		if ratio > 2.0 {
			wideAttr = " data-wide"
		}
		alias := ""
		if i == 0 {
			alias = "\n        <span id=\"components\" class=\"anchor-alias\"></span>"
		}
		var chips strings.Builder
		for _, part := range s.Parts {
			fmt.Fprintf(&chips, `<span class="spec-chip">%s</span>`, escapeHTMLStrict(part))
		}
		topic := fmt.Sprintf("%s: %s", s.Name, s.Collaborate)
		fmt.Fprintf(&b, `
      <section class="screen-render backdrop-section deck-slide%s" id="%s" data-layout="%s" data-slide-chapter="%s" data-aspect-label="%s" aria-labelledby="%s-title"%s style="--ar: %s">%s
        <figure class="render-media full-video-stage" data-chamber="%s">
          <div class="render-frame" data-slide-media data-name="%s" data-small="%s%s" data-large="%s%s"%s data-ar="%s" data-media="idle">
            <picture>
            %s
            <img class="render-poster" src="%s%s" srcset="%s%s %dw, %s%s %dw" sizes="100vw" width="%d" height="%d" alt="%s" loading="lazy" decoding="async" />
            </picture>
            <video muted loop playsinline preload="none" disablepictureinpicture disableremoteplayback tabindex="-1" aria-hidden="true"></video>
          </div>
        </figure>
        <div class="slide-overlay-top">
          <p class="panel-index"><span class="panel-num">%02d</span> / %s <span class="panel-tag">%s</span> <span class="panel-part">%s</span></p>
          <h2 id="%s-title" class="corner-title" data-content-key="%s.title">%s</h2>
        </div>
        <div class="panel corner-copy slide-overlay-bottom">
          <p class="panel-summary" data-content-key="%s.summary">%s</p>
          <div class="spec-chips" aria-label="Subsystem components">%s</div>
          <div class="slide-collab">
            <span class="slide-collab-db">DB // %s</span>
            <a class="slide-collab-link" href="#join" data-join-topic="%s">%s <span aria-hidden="true">→</span></a>
          </div>
        </div>
      </section>`,
			mobileHUD, s.ID, layout, escapeHTMLStrict(s.Chapter), badge, s.ID, wideAttr, ratioStr, alias,
			layout,
			escapeHTMLStrict(s.Name), base, small.Video, base, large.Video, portraitData, ratioStr,
			portraitSource,
			base, small.Poster, base, small.Poster, small.Width, base, large.Poster, large.Width, large.Width, large.Height, escapeHTMLStrict(slideAltText(s)),
			i+2, deckTotal, escapeHTMLStrict(s.Chapter), escapeHTMLStrict(s.Name),
			s.ID, escapeHTMLStrict(s.ID), escapeHTMLStrict(s.Headline),
			escapeHTMLStrict(s.ID), escapeHTMLStrict(s.Story),
			chips.String(),
			escapeHTMLStrict(s.Database),
			escapeHTMLStrict(topic), escapeHTMLStrict(s.Collaborate),
		)
	}
	return b.String()
}

func renderHomepageGo(html string, slides []slideRecord, mediaMap map[string]mediaRecord, base string) string {
	out := strings.Replace(html, "<!-- hero-toggle -->", "", 1)
	out = strings.Replace(out, "<!-- component-index -->", renderComponentIndexGo(slides, ""), 1)
	out = strings.Replace(out, "<!-- component-screens -->", renderComponentScreensGo(slides, mediaMap, base), 1)
	out = strings.Replace(out, "<!-- component-links -->", renderComponentIndexGo(slides, "../"), 1)
	return out
}

func renderComingSoonHTMLGo(title string) string {
	return fmt.Sprintf(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <meta name="theme-color" content="#080a0d" />
    <title>%s · Build Robots</title>
    <style>
      *{box-sizing:border-box}
      html,body{margin:0;padding:0;min-height:100dvh;background:#080a0d;color:#f3f5f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;display:grid;place-items:center}
      main{text-align:center;padding:24px}
      h1{margin:0 0 8px;font-size:clamp(28px,5vw,44px);font-weight:700;letter-spacing:-0.02em}
      p{margin:0 0 24px;color:rgba(243,245,248,.62);font-size:15px}
      a{display:inline-flex;align-items:center;height:40px;padding:0 16px;border:1px solid rgba(255,255,255,.22);border-radius:999px;color:#f3f5f8;text-decoration:none;font-size:14px;font-weight:500}
      a:hover{border-color:#fff;background:rgba(255,255,255,.08)}
    </style>
  </head>
  <body>
    <main>
      <h1>%s</h1>
      <p id="status">Coming soon</p>
      <a href="/">← Build Robots</a>
    </main>
    <script>
      fetch("/api/auth/session",{cache:"no-store"}).then(function(r){
        if(r.status===401){document.getElementById("status").textContent="Sign in required";}
      }).catch(function(){});
    </script>
  </body>
</html>
`, title, title)
}

type esbuildEntryAsset struct {
	JS  string
	CSS string
}

type esbuildMetafile struct {
	Outputs map[string]struct {
		EntryPoint string `json:"entryPoint"`
		CSSBundle  string `json:"cssBundle"`
	} `json:"outputs"`
}

var (
	scriptSrcRe      = regexp.MustCompile(`<script\s+type="module"\s+src="([^"]+)"></script>`)
	existingCssRe    = regexp.MustCompile(`\s*<link\s+rel="stylesheet"[^>]*href="/assets/[^"]+\.css"[^>]*>`)
	existingScriptRe = regexp.MustCompile(`<script\s+type="module"[^>]*src="/assets/[^"]+\.js"[^>]*></script>`)
	existingPreloadRe = regexp.MustCompile(`\s*<link\s+rel="modulepreload"[^>]*href="/assets/[^"]+\.js"[^>]*>`)
)

func injectBuiltAssets(html string, entryMap map[string]esbuildEntryAsset) string {
	cssLinks := []string{}
	seenCSS := map[string]bool{}
	replaced := scriptSrcRe.ReplaceAllStringFunc(html, func(match string) string {
		sub := scriptSrcRe.FindStringSubmatch(match)
		if len(sub) < 2 {
			return match
		}
		src := strings.TrimPrefix(sub[1], "/")
		asset, ok := entryMap[src]
		if !ok || asset.JS == "" {
			return match
		}
		if asset.CSS != "" && !seenCSS[asset.CSS] {
			seenCSS[asset.CSS] = true
			cssLinks = append(cssLinks, fmt.Sprintf(`    <link rel="stylesheet" crossorigin href="%s" />`, asset.CSS))
		}
		return fmt.Sprintf(`<script type="module" crossorigin src="%s"></script>`, asset.JS)
	})
	if len(cssLinks) > 0 && strings.Contains(replaced, "</head>") {
		replaced = strings.Replace(replaced, "</head>", strings.Join(cssLinks, "\n")+"\n  </head>", 1)
	}
	return replaced
}

func rewriteCachedHTMLAssets(html string, asset esbuildEntryAsset) string {
	out := existingCssRe.ReplaceAllString(html, "")
	out = existingPreloadRe.ReplaceAllString(out, "")
	if asset.JS != "" {
		out = existingScriptRe.ReplaceAllString(out, fmt.Sprintf(`<script type="module" crossorigin src="%s"></script>`, asset.JS))
	}
	if asset.CSS != "" && strings.Contains(out, "</head>") {
		out = strings.Replace(out, "</head>", fmt.Sprintf(`    <link rel="stylesheet" crossorigin href="%s" />`+"\n  </head>", asset.CSS), 1)
	}
	return out
}

func copyDirFiltered(src, dst string, skipRel func(relSlash string) bool) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(dst, 0o755)
		}
		relSlash := filepath.ToSlash(rel)
		if skipRel != nil && skipRel(relSlash) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		// Fast skip if destination already exists with identical size & mtime.
		if srcInfo, sErr := d.Info(); sErr == nil {
			if dstInfo, dErr := os.Stat(target); dErr == nil && dstInfo.Size() == srcInfo.Size() && dstInfo.ModTime().Equal(srcInfo.ModTime()) {
				return nil
			}
		}
		if err := copyFile(p, target); err != nil {
			return err
		}
		if srcInfo, sErr := d.Info(); sErr == nil {
			_ = os.Chtimes(target, srcInfo.ModTime(), srcInfo.ModTime())
		}
		return nil
	})
}

// buildSitePureGo compiles all TypeScript/CSS entrypoints with Go-native esbuild and renders
// the static Build Robots HTML pages in pure Go (~300ms, zero Node/npm/Vite required).
func buildSitePureGo(repoRoot string, stdout, stderr io.Writer) error {
	started := time.Now()
	esbuildBin, err := ensureLocalTool(repoRoot, esbuildBinaryPath(repoRoot), stdout, stderr)
	if err != nil {
		return err
	}
	v1Dir := filepath.Join(repoRoot, "v1")
	distDir := filepath.Join(v1Dir, "dist")
	assetsDir := filepath.Join(distDir, "assets")

	// Stash any previously rendered Utah / component-detail static HTML so their body stays intact
	// while refreshing all JS/CSS bundles in pure Go.
	stashedUtah := ""
	if raw, err := os.ReadFile(filepath.Join(distDir, "utah", "index.html")); err == nil && !strings.Contains(string(raw), "<!-- utah:hero -->") {
		stashedUtah = string(raw)
	}
	stashed404 := ""
	if raw, err := os.ReadFile(filepath.Join(distDir, "404.html")); err == nil && !strings.Contains(string(raw), "<!-- detail:main -->") {
		stashed404 = string(raw)
	}
	stashedDetails := map[string]string{}
	if entries, err := os.ReadDir(filepath.Join(distDir, "components")); err == nil {
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			idxPath := filepath.Join(distDir, "components", e.Name(), "index.html")
			if raw, rErr := os.ReadFile(idxPath); rErr == nil && !strings.Contains(string(raw), "<!-- detail:main -->") {
				stashedDetails[e.Name()] = string(raw)
			}
		}
	}

	// Clean only dist/assets so large unchanged public/media/* files stay untouched on disk (~10x faster).
	_ = os.RemoveAll(assetsDir)
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		return err
	}

	// Copy public assets (excluding legacy folders, matching vite.config.ts).
	legacy := []string{"models/catalog", "models/rosie", "components/models"}
	if err := copyDirFiltered(filepath.Join(v1Dir, "public"), distDir, func(rel string) bool {
		for _, dir := range legacy {
			if rel == dir || strings.HasPrefix(rel, dir+"/") {
				return true
			}
		}
		return false
	}); err != nil {
		return fmt.Errorf("copy public assets: %w", err)
	}

	// Copy Three.js Draco decoder runtime if available in vendor or node_modules.
	for _, modRoot := range []string{filepath.Join(v1Dir, "node_modules"), toolsVendorModulesDir(repoRoot)} {
		dracoSrc := filepath.Join(modRoot, "three", "examples", "jsm", "libs", "draco", "gltf")
		if dirExistsLocal(dracoSrc) {
			dracoDst := filepath.Join(distDir, "models", "draco")
			_ = os.MkdirAll(dracoDst, 0o755)
			for _, f := range []string{"draco_decoder.js", "draco_wasm_wrapper.js", "draco_decoder.wasm"} {
				if fileExistsLocal(filepath.Join(dracoSrc, f)) {
					_ = copyFile(filepath.Join(dracoSrc, f), filepath.Join(dracoDst, f))
				}
			}
			break
		}
	}

	// Bundle all frontend TS/CSS entrypoints in a single Go esbuild invocation (~150ms).
	entryPoints := []string{
		"src/home.ts",
		"src/user.ts",
		"src/admin.ts",
		"src/render.ts",
		"src/video.ts",
		"src/generate.ts",
		"src/tour.ts",
		"src/utah.ts",
		"src/component-details.ts",
		"src/forward.ts",
	}
	metaPath := filepath.Join(toolsDir(repoRoot), "esbuild-meta.json")
	_ = os.MkdirAll(toolsDir(repoRoot), 0o755)

	args := append([]string{}, entryPoints...)
	args = append(args,
		"--bundle",
		"--splitting",
		"--format=esm",
		"--target=es2022",
		"--minify",
		"--outdir=dist/assets",
		"--entry-names=[name]-[hash]",
		"--chunk-names=[name]-[hash]",
		"--asset-names=[name]-[hash]",
		"--public-path=/assets/",
		"--loader:.woff2=file",
		"--loader:.woff=file",
		"--loader:.svg=file",
		"--define:import.meta.env.BASE_URL=\"/\"",
		"--metafile="+metaPath,
	)
	if err := runToolWithNodePath(repoRoot, v1Dir, stdout, stderr, esbuildBin, args...); err != nil {
		return fmt.Errorf("esbuild frontend bundle: %w", err)
	}

	metaRaw, err := os.ReadFile(metaPath)
	if err != nil {
		return fmt.Errorf("read esbuild metafile: %w", err)
	}
	var meta esbuildMetafile
	if err := json.Unmarshal(metaRaw, &meta); err != nil {
		return fmt.Errorf("parse esbuild metafile: %w", err)
	}
	entryMap := map[string]esbuildEntryAsset{}
	for outPath, info := range meta.Outputs {
		if info.EntryPoint == "" {
			continue
		}
		ep := filepath.ToSlash(info.EntryPoint)
		jsWeb := "/" + strings.TrimPrefix(filepath.ToSlash(outPath), "dist/")
		cssWeb := ""
		if info.CSSBundle != "" {
			cssWeb = "/" + strings.TrimPrefix(filepath.ToSlash(info.CSSBundle), "dist/")
		}
		entryMap[ep] = esbuildEntryAsset{JS: jsWeb, CSS: cssWeb}
	}

	// Load shared slides.json + component-media.json for pure-Go homepage rendering.
	slidesRaw, err := os.ReadFile(filepath.Join(v1Dir, "src", "data", "slides.json"))
	if err != nil {
		return fmt.Errorf("read src/data/slides.json: %w", err)
	}
	var slides []slideRecord
	if err := json.Unmarshal(slidesRaw, &slides); err != nil {
		return fmt.Errorf("parse slides.json: %w", err)
	}
	mediaRaw, err := os.ReadFile(filepath.Join(v1Dir, "src", "data", "component-media.json"))
	if err != nil {
		return fmt.Errorf("read src/data/component-media.json: %w", err)
	}
	var mediaMap map[string]mediaRecord
	if err := json.Unmarshal(mediaRaw, &mediaMap); err != nil {
		return fmt.Errorf("parse component-media.json: %w", err)
	}

	// Render homepage + standard HTML entrypoints in pure Go.
	htmlPages := []struct {
		src          string
		dst          string
		applyHomeTpl bool
	}{
		{"index.html", "index.html", true},
		{"components/index.html", "components/index.html", true},
		{"user/index.html", "user/index.html", false},
		{"admin/index.html", "admin/index.html", false},
		{"render/index.html", "render/index.html", false},
		{"video/index.html", "video/index.html", false},
		{"generate/index.html", "generate/index.html", false},
		{"tour/index.html", "tour/index.html", false},
		{"plan/index.html", "plan/index.html", false},
		{"signup/index.html", "signup/index.html", false},
	}
	for _, page := range htmlPages {
		srcPath := filepath.Join(v1Dir, filepath.FromSlash(page.src))
		raw, err := os.ReadFile(srcPath)
		if err != nil {
			continue
		}
		rendered := string(raw)
		if page.applyHomeTpl {
			rendered = renderHomepageGo(rendered, slides, mediaMap, "/")
		}
		rendered = injectBuiltAssets(rendered, entryMap)
		dstPath := filepath.Join(distDir, filepath.FromSlash(page.dst))
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(dstPath, []byte(rendered), 0o644); err != nil {
			return err
		}
	}

	// Render the 7 protected Coming Soon pages (matching vite.config.ts).
	comingSoon := []struct{ slug, title string }{
		{"supply-chain", "Supply Chain"},
		{"assembler", "Assembler"},
		{"map", "Map"},
		{"contracts", "Contracts"},
		{"policy", "Policy"},
		{"workforce", "Workforce"},
		{"mesh", "Mesh"},
	}
	for _, p := range comingSoon {
		dstPath := filepath.Join(distDir, p.slug, "index.html")
		if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(dstPath, []byte(renderComingSoonHTMLGo(p.title)), 0o644); err != nil {
			return err
		}
	}

	// Refresh asset links on stashed Utah & component detail pages (or write clean shell if brand-new checkout).
	if utahAsset, ok := entryMap["src/utah.ts"]; ok && stashedUtah != "" {
		utahDst := filepath.Join(distDir, "utah", "index.html")
		_ = os.MkdirAll(filepath.Dir(utahDst), 0o755)
		_ = os.WriteFile(utahDst, []byte(rewriteCachedHTMLAssets(stashedUtah, utahAsset)), 0o644)
	}
	if detailAsset, ok := entryMap["src/component-details.ts"]; ok {
		if stashed404 != "" {
			_ = os.WriteFile(filepath.Join(distDir, "404.html"), []byte(rewriteCachedHTMLAssets(stashed404, detailAsset)), 0o644)
		}
		for slug, html := range stashedDetails {
			dst := filepath.Join(distDir, "components", slug, "index.html")
			_ = os.MkdirAll(filepath.Dir(dst), 0o755)
			_ = os.WriteFile(dst, []byte(rewriteCachedHTMLAssets(html, detailAsset)), 0o644)
		}
	}

	fmt.Fprintf(stdout, "build: pure-Go esbuild + HTML complete in %s (zero Node/Vite)\n", time.Since(started).Round(time.Millisecond))
	return nil
}

// --- Pure-Go Local Dev Server (Zero Node / Zero Vite) ---

func runPureGoSiteDevServer(repoRoot, host string, port int, stdout, stderr io.Writer) error {
	if err := buildSitePureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}
	v1Dir := filepath.Join(repoRoot, "v1")
	distDir := filepath.Join(v1Dir, "dist")

	// Background watcher for local live rebuilds.
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go func() {
		last := snapshotWatchMtimes(v1Dir)
		ticker := time.NewTicker(450 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				cur := snapshotWatchMtimes(v1Dir)
				if !equalStringMap(last, cur) {
					last = cur
					if err := buildSitePureGo(repoRoot, stdout, stderr); err != nil {
						fmt.Fprintf(stderr, "dev rebuild error: %v\n", err)
					}
				}
			}
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/")
		if strings.Contains(rel, "..") {
			http.NotFound(w, r)
			return
		}
		candidates := []string{}
		if rel == "" {
			candidates = append(candidates, "index.html")
		} else if strings.HasSuffix(rel, "/") {
			candidates = append(candidates, rel+"index.html")
		} else {
			candidates = append(candidates, rel, rel+"/index.html")
		}
		for _, c := range candidates {
			full := filepath.Join(distDir, filepath.FromSlash(c))
			if fileExistsLocal(full) {
				if ct := contentTypeForFile(full); ct != "" {
					w.Header().Set("Content-Type", ct)
				}
				w.Header().Set("Cache-Control", "no-store")
				http.ServeFile(w, r, full)
				return
			}
		}
		if notFound := filepath.Join(distDir, "404.html"); fileExistsLocal(notFound) {
			w.WriteHeader(http.StatusNotFound)
			http.ServeFile(w, r, notFound)
			return
		}
		http.NotFound(w, r)
	})

	addr := fmt.Sprintf("%s:%d", host, port)
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer shutCancel()
		_ = srv.Shutdown(shutCtx)
	}()

	fmt.Fprintf(stdout, "dev: http://%s/ (pure-Go stdlib server + live esbuild rebuild, zero Node/Vite)\n", addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// --- Pure-Go Cloudflare Workers REST API Deployer & Secret Manager (Zero Wrangler / Zero Node) ---

func loadCloudflareDeployEnv(repoRoot string) (apiToken, accountID string) {
	apiToken = strings.TrimSpace(os.Getenv("CLOUDFLARE_API_TOKEN"))
	accountID = strings.TrimSpace(os.Getenv("CLOUDFLARE_ACCOUNT_ID"))
	home, _ := os.UserHomeDir()
	candidates := []string{
		filepath.Join(repoRoot, ".buildrobots", "cloudflare-token.env"),
	}
	if home != "" {
		candidates = append(candidates,
			filepath.Join(home, ".config", "timcash-auth", "cloudflare-amr-token.env"),
			filepath.Join(home, ".config-buildrobots", "cloudflare-token.env"),
		)
	}
	for _, p := range candidates {
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			k, v, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			k = strings.TrimSpace(k)
			v = strings.Trim(strings.TrimSpace(v), `"'`)
			if k == "CLOUDFLARE_API_TOKEN" && apiToken == "" {
				apiToken = v
			}
			if k == "CLOUDFLARE_ACCOUNT_ID" && accountID == "" {
				accountID = v
			}
		}
	}
	if accountID == "" {
		accountID = defaultAMRAccountID
	}
	return apiToken, accountID
}

func uploadWorkerStaticAssetsPureGo(client *http.Client, apiToken, accountID, scriptName, distDir string, stdout io.Writer) (string, int, error) {
	type assetEntry struct {
		Hash string `json:"hash"`
		Size int64  `json:"size"`
	}
	manifest := map[string]assetEntry{}
	hashToFile := map[string]string{}
	if err := filepath.Walk(distDir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return err
		}
		rel, err := filepath.Rel(distDir, path)
		if err != nil {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(raw)
		h := hex.EncodeToString(sum[:16])
		webPath := "/" + filepath.ToSlash(rel)
		manifest[webPath] = assetEntry{Hash: h, Size: int64(len(raw))}
		hashToFile[h] = path
		return nil
	}); err != nil {
		return "", 0, err
	}
	if len(manifest) == 0 {
		return "", 0, nil
	}

	reqBody, err := json.Marshal(map[string]any{"manifest": manifest})
	if err != nil {
		return "", 0, err
	}
	sessURL := fmt.Sprintf("https://api.cloudflare.com/client/v4/accounts/%s/workers/scripts/%s/assets-upload-session", accountID, scriptName)
	req, err := http.NewRequest(http.MethodPost, sessURL, bytes.NewReader(reqBody))
	if err != nil {
		return "", 0, err
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, err
	}
	sessRaw, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", 0, fmt.Errorf("assets-upload-session HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(sessRaw)))
	}
	var sess struct {
		Result struct {
			JWT     string     `json:"jwt"`
			Buckets [][]string `json:"buckets"`
		} `json:"result"`
	}
	if err := json.Unmarshal(sessRaw, &sess); err != nil {
		return "", 0, err
	}
	jwt := sess.Result.JWT
	uploaded := 0
	for _, bucket := range sess.Result.Buckets {
		var mpBuf bytes.Buffer
		mw := multipart.NewWriter(&mpBuf)
		for _, h := range bucket {
			fpath, ok := hashToFile[h]
			if !ok {
				continue
			}
			raw, err := os.ReadFile(fpath)
			if err != nil {
				return "", uploaded, err
			}
			ct := contentTypeForFile(fpath)
			if ct == "" {
				ct = mime.TypeByExtension(filepath.Ext(fpath))
			}
			if ct == "" {
				ct = "application/octet-stream"
			}
			hdr := make(textproto.MIMEHeader)
			hdr.Set("Content-Disposition", fmt.Sprintf(`form-data; name="%s"; filename="%s"`, h, h))
			hdr.Set("Content-Type", ct)
			part, err := mw.CreatePart(hdr)
			if err != nil {
				return "", uploaded, err
			}
			if _, err := part.Write([]byte(base64.StdEncoding.EncodeToString(raw))); err != nil {
				return "", uploaded, err
			}
			uploaded++
		}
		if err := mw.Close(); err != nil {
			return "", uploaded, err
		}
		upURL := fmt.Sprintf("https://api.cloudflare.com/client/v4/accounts/%s/workers/assets/upload?base64=true", accountID)
		upReq, err := http.NewRequest(http.MethodPost, upURL, &mpBuf)
		if err != nil {
			return "", uploaded, err
		}
		upReq.Header.Set("Authorization", "Bearer "+jwt)
		upReq.Header.Set("Content-Type", mw.FormDataContentType())
		upResp, err := client.Do(upReq)
		if err != nil {
			return "", uploaded, err
		}
		upRaw, _ := io.ReadAll(io.LimitReader(upResp.Body, 256*1024))
		upResp.Body.Close()
		if upResp.StatusCode < 200 || upResp.StatusCode >= 300 {
			return "", uploaded, fmt.Errorf("assets upload HTTP %d: %s", upResp.StatusCode, strings.TrimSpace(string(upRaw)))
		}
		var upRes struct {
			Result struct {
				JWT string `json:"jwt"`
			} `json:"result"`
		}
		if err := json.Unmarshal(upRaw, &upRes); err == nil && upRes.Result.JWT != "" {
			jwt = upRes.Result.JWT
		}
	}
	fmt.Fprintf(stdout, "deploy: synced %d static assets (%d uploaded) via Cloudflare Assets API\n", len(manifest), uploaded)
	return jwt, len(manifest), nil
}

// deployWorkerPureGo bundles v1/dist + v1/worker/index.ts with Go esbuild and uploads
// directly to the Cloudflare Workers REST API (zero Wrangler, zero Node, secrets preserved).
func deployWorkerPureGo(repoRoot, scriptName string, dryRun bool, stdout, stderr io.Writer) error {
	esbuildBin, err := ensureLocalTool(repoRoot, esbuildBinaryPath(repoRoot), stdout, stderr)
	if err != nil {
		return err
	}
	if err := typecheckTypeScriptPureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}
	if err := buildSitePureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}
	v1Dir := filepath.Join(repoRoot, "v1")
	outDir := filepath.Join(v1Dir, "deploy", "worker")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return err
	}
	bundlePath := filepath.Join(outDir, scriptName+".mjs")
	if err := runToolWithNodePath(repoRoot, v1Dir, stdout, stderr, esbuildBin,
		"worker/index.ts",
		"--bundle",
		"--format=esm",
		"--platform=neutral",
		"--conditions=workerd,worker,browser",
		"--target=es2022",
		"--minify",
		"--outfile="+bundlePath,
	); err != nil {
		return fmt.Errorf("bundle worker/index.ts: %w", err)
	}
	bundleBytes, err := os.ReadFile(bundlePath)
	if err != nil {
		return err
	}

	apiToken, accountID := loadCloudflareDeployEnv(repoRoot)
	if dryRun {
		shaBytes, _ := exec.Command("git", "-C", repoRoot, "rev-parse", "--short=12", "HEAD").Output()
		fmt.Fprintf(stdout, "deploy --dry-run (pure-Go Cloudflare API deployer, zero Wrangler, zero Node):\n")
		fmt.Fprintf(stdout, "  script:     %s\n", scriptName)
		fmt.Fprintf(stdout, "  commit:     %s\n", strings.TrimSpace(string(shaBytes)))
		fmt.Fprintf(stdout, "  bundle:     %s (%d bytes)\n", filepath.ToSlash(bundlePath), len(bundleBytes))
		fmt.Fprintf(stdout, "  assets_dir: %s\n", filepath.ToSlash(filepath.Join(v1Dir, "dist")))
		fmt.Fprintf(stdout, "  account_id: %s\n", accountID)
		fmt.Fprintf(stdout, "  api_token:  %s\n", map[bool]string{true: "configured", false: "missing (set CLOUDFLARE_API_TOKEN or .buildrobots/cloudflare-token.env)"}[apiToken != ""])
		return nil
	}
	if apiToken == "" || accountID == "" {
		return errors.New("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID required (in env, .buildrobots/cloudflare-token.env, or ~/.config/timcash-auth/cloudflare-amr-token.env)")
	}

	client := &http.Client{Timeout: 90 * time.Second}
	assetsJWT, _, err := uploadWorkerStaticAssetsPureGo(client, apiToken, accountID, scriptName, filepath.Join(v1Dir, "dist"), stdout)
	if err != nil {
		return fmt.Errorf("upload static assets: %w", err)
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	metaPart, err := mw.CreateFormField("metadata")
	if err != nil {
		return err
	}
	metaPayload := map[string]any{
		"main_module":        "index.mjs",
		"compatibility_date": "2026-04-01",
		"keep_bindings": []string{
			"secret_text",
			"plain_text",
			"d1",
			"r2_bucket",
			"durable_object_namespace",
			"send_email",
			"browser",
			"ratelimit",
			"assets",
		},
	}
	if assetsJWT != "" {
		metaPayload["assets"] = map[string]any{
			"jwt": assetsJWT,
			"config": map[string]any{
				"not_found_handling": "404-page",
				"run_worker_first":   true,
			},
		}
	}
	metaJSON, err := json.Marshal(metaPayload)
	if err != nil {
		return err
	}
	_, _ = metaPart.Write(metaJSON)

	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", `form-data; name="index.mjs"; filename="index.mjs"`)
	h.Set("Content-Type", "application/javascript+module")
	modPart, err := mw.CreatePart(h)
	if err != nil {
		return err
	}
	if _, err := modPart.Write(bundleBytes); err != nil {
		return err
	}
	if err := mw.Close(); err != nil {
		return err
	}

	apiURL := fmt.Sprintf("https://api.cloudflare.com/client/v4/accounts/%s/workers/scripts/%s", accountID, scriptName)
	req, err := http.NewRequest(http.MethodPut, apiURL, &body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respRaw, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("Cloudflare Workers API returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respRaw)))
	}
	fmt.Fprintf(stdout, "deploy: uploaded %s (%d bytes) + static assets directly via Cloudflare Workers API (zero Wrangler, zero Node)\n", scriptName, len(bundleBytes))
	var uploadResp struct {
		Result struct {
			DeploymentID string `json:"deployment_id"`
			Etag         string `json:"etag"`
		} `json:"result"`
	}
	if json.Unmarshal(respRaw, &uploadResp) == nil {
		id := uploadResp.Result.DeploymentID
		if id == "" {
			id = uploadResp.Result.Etag
		}
		if id != "" {
			fmt.Fprintf(stdout, "Current Version ID: %s\n", id)
		}
	}
	return nil
}

func putCloudflareSecretPureGo(repoRoot, scriptName, secretName, secretValue string, stdout io.Writer) error {
	apiToken, accountID := loadCloudflareDeployEnv(repoRoot)
	if apiToken == "" || accountID == "" {
		return errors.New("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID required")
	}
	payload, _ := json.Marshal(map[string]string{
		"name": secretName,
		"text": secretValue,
		"type": "secret_text",
	})
	url := fmt.Sprintf("https://api.cloudflare.com/client/v4/accounts/%s/workers/scripts/%s/secrets", accountID, scriptName)
	req, err := http.NewRequest(http.MethodPut, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+apiToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 32*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("secret put %s failed (HTTP %d): %s", secretName, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	fmt.Fprintf(stdout, "secret: updated %s on %s via pure-Go Cloudflare API\n", secretName, scriptName)
	return nil
}

// --- Parallel Blob Hashing & Batch Delta Sync for Sub-Second push --test / watch ---

type hashedDistFile struct {
	WebPath     string
	DiskPath    string
	SHA256      string
	ContentType string
	Size        int64
}

func hashDistFilesParallel(distDir string) ([]hashedDistFile, error) {
	var paths []string
	if err := filepath.WalkDir(distDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		paths = append(paths, p)
		return nil
	}); err != nil {
		return nil, err
	}
	sort.Strings(paths)
	results := make([]hashedDistFile, len(paths))
	var firstErr error
	var errMu sync.Mutex
	workers := min(runtime.NumCPU()*2, max(1, len(paths)))
	jobs := make(chan int, len(paths))
	for i := range paths {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				p := paths[idx]
				rel, err := filepath.Rel(distDir, p)
				if err != nil {
					errMu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					errMu.Unlock()
					continue
				}
				raw, err := os.ReadFile(p)
				if err != nil {
					errMu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					errMu.Unlock()
					continue
				}
				sum := sha256.Sum256(raw)
				results[idx] = hashedDistFile{
					WebPath:     "/" + filepath.ToSlash(rel),
					DiskPath:    p,
					SHA256:      hex.EncodeToString(sum[:]),
					ContentType: contentTypeForFile(p),
					Size:        int64(len(raw)),
				}
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return results, nil
}

func findMissingBlobsFast(client *http.Client, origin, token string, uniqueHashes []string) (map[string]bool, error) {
	missing := map[string]bool{}
	if len(uniqueHashes) == 0 {
		return missing, nil
	}
	// Fast path: 1 single batch request to POST /api/code/blobs/missing (~40ms).
	code, raw, err := doJSONRequest(client, http.MethodPost, origin+"/api/code/blobs/missing", token, map[string]any{
		"hashes": uniqueHashes,
	})
	if err == nil && code == 200 {
		var resp struct {
			OK      bool     `json:"ok"`
			Missing []string `json:"missing"`
		}
		if json.Unmarshal(raw, &resp) == nil && resp.OK {
			for _, h := range resp.Missing {
				missing[h] = true
			}
			return missing, nil
		}
	}

	// Fallback for older Worker builds: concurrent 16-goroutine HEAD pool.
	var mu sync.Mutex
	jobs := make(chan string, len(uniqueHashes))
	for _, h := range uniqueHashes {
		jobs <- h
	}
	close(jobs)
	var wg sync.WaitGroup
	for w := 0; w < min(16, len(uniqueHashes)); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for h := range jobs {
				req, _ := http.NewRequest(http.MethodHead, origin+"/api/code/blobs/"+h, nil)
				req.Header.Set("Authorization", "Bearer "+token)
				resp, rErr := client.Do(req)
				exists := false
				if rErr == nil {
					resp.Body.Close()
					exists = resp.StatusCode == 200
				}
				if !exists {
					mu.Lock()
					missing[h] = true
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	return missing, nil
}

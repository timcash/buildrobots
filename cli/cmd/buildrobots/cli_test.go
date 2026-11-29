package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/timcash/buildrobots/cli/internal/config"
)

func testRepoRoot(t *testing.T) string {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	root, err := config.FindRoot(wd)
	if err != nil {
		t.Fatalf("FindRoot: %v", err)
	}
	return root
}

func makeFakeBlender(t *testing.T, dir string) string {
	t.Helper()
	stub := filepath.Join(dir, "blender")
	script := `#!/bin/sh
set -eu
if [ "${1:-}" = "--version" ]; then
  echo "Blender 5.1.2 (stub)"
  exit 0
fi
seen_sep=0
dest=""
for arg in "$@"; do
  if [ "$seen_sep" -eq 1 ] && [ -z "$dest" ]; then
    dest="$arg"
    break
  fi
  if [ "$arg" = "--" ]; then
    seen_sep=1
  fi
done
if [ -n "$dest" ]; then
  mkdir -p "$(dirname "$dest")"
  printf "STUB_BLEND %s\n" "$dest" > "$dest"
fi
echo "PASS: fake blender"
exit 0
`
	if err := os.WriteFile(stub, []byte(script), 0o755); err != nil {
		t.Fatalf("write stub: %v", err)
	}
	return stub
}

func TestHelpAndUnknownCommand(t *testing.T) {
	var out, errBuf bytes.Buffer
	code := RunWithContext([]string{"--help"}, Context{Stdout: &out, Stderr: &errBuf})
	if code != 0 {
		t.Fatalf("expected 0 for --help, got %d", code)
	}
	for _, want := range []string{"build", "test", "dev", "serve", "deploy", "auth", "code"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("root help missing command %q: %s", want, out.String())
		}
	}

	out.Reset()
	errBuf.Reset()
	code = RunWithContext([]string{"not-a-real-command"}, Context{Stdout: &out, Stderr: &errBuf})
	if code != 2 {
		t.Fatalf("expected exit 2 for unknown command, got %d", code)
	}
}

func TestBuildCommandMissingAndStubBlender(t *testing.T) {
	root := testRepoRoot(t)
	tmpDist := filepath.Join(t.TempDir(), "dist")

	// Missing blender skips cleanly and writes outputs + .sha256.
	var out, errBuf bytes.Buffer
	code := RunWithContext([]string{"build", "--dist", tmpDist, "--skip-go-build"}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
		Getenv: func(k string) string {
			if k == "BLENDER" {
				return ""
			}
			return os.Getenv(k)
		},
		DisableBlenderLookup: true,
	})
	if code != 0 {
		t.Fatalf("build without blender failed code=%d stdout=%s stderr=%s", code, out.String(), errBuf.String())
	}
	if !strings.Contains(out.String(), "blender not found") {
		t.Fatalf("expected 'blender not found' in build output, got: %s", out.String())
	}
	manifest := filepath.Join(tmpDist, "build-manifest.json")
	if _, err := os.Stat(manifest); err != nil {
		t.Fatalf("missing %s: %v", manifest, err)
	}
	if _, err := os.Stat(manifest + ".sha256"); err != nil {
		t.Fatalf("missing %s.sha256: %v", manifest, err)
	}

	// Stub blender runs scene builds and writes scene outputs + .sha256.
	stubDir := t.TempDir()
	stub := makeFakeBlender(t, stubDir)
	tmpDist2 := filepath.Join(t.TempDir(), "dist")
	out.Reset()
	errBuf.Reset()
	code = RunWithContext([]string{"build", "--dist", tmpDist2, "--skip-go-build", "--scene", "reducer"}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
		Getenv: func(k string) string {
			if k == "BLENDER" {
				return stub
			}
			return os.Getenv(k)
		},
	})
	if code != 0 {
		t.Fatalf("build with stub blender failed code=%d stdout=%s stderr=%s", code, out.String(), errBuf.String())
	}
	sceneOut := filepath.Join(tmpDist2, "scenes", "reducer", "reducer.blend")
	if _, err := os.Stat(sceneOut); err != nil {
		t.Fatalf("missing stub scene artifact %s: %v", sceneOut, err)
	}
	if _, err := os.Stat(sceneOut + ".sha256"); err != nil {
		t.Fatalf("missing stub scene sha256 %s.sha256: %v", sceneOut, err)
	}
}

func TestTestCommandWritesLogsUnderLogsDir(t *testing.T) {
	root := testRepoRoot(t)
	tmpLogs := filepath.Join(t.TempDir(), "logs")
	stubDir := t.TempDir()
	stub := makeFakeBlender(t, stubDir)

	var out, errBuf bytes.Buffer
	code := RunWithContext([]string{"test", "--skip-go", "--logs-dir", tmpLogs}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
		Getenv: func(k string) string {
			if k == "BLENDER" {
				return stub
			}
			return os.Getenv(k)
		},
	})
	if code != 0 {
		t.Fatalf("test command failed code=%d stdout=%s stderr=%s", code, out.String(), errBuf.String())
	}
	entries, err := os.ReadDir(tmpLogs)
	if err != nil {
		t.Fatalf("ReadDir(%s): %v", tmpLogs, err)
	}
	if len(entries) == 0 {
		t.Fatalf("expected at least one test log file in %s", tmpLogs)
	}
}

func TestDevServeLoopbackAndCleanShutdown(t *testing.T) {
	root := testRepoRoot(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	addrCh := make(chan string, 1)
	doneCh := make(chan int, 1)
	var out, errBuf bytes.Buffer
	go func() {
		doneCh <- RunWithContext([]string{"dev", "--addr", "127.0.0.1:0"}, Context{
			Root:       root,
			Stdout:     &out,
			Stderr:     &errBuf,
			BaseCtx:    ctx,
			OnListenFn: func(addr string) { addrCh <- addr },
		})
	}()

	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("dev server did not start in time; stdout=%s stderr=%s", out.String(), errBuf.String())
	}

	checks := []struct {
		path string
		want string
	}{
		{"/", "Build Robots"},
		{"/scenes/reducer", "Strain-wave gear reducer"},
		{"/api/health", `"status":"ok"`},
		{"/api/scenes", `"reducer"`},
		{"/code", "buildrobots.json"},
		{"/code/buildrobots.json", `"python-blender"`},
	}
	for _, tc := range checks {
		resp, err := http.Get("http://" + addr + tc.path)
		if err != nil {
			t.Fatalf("GET %s: %v", tc.path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: status=%d body=%s", tc.path, resp.StatusCode, string(body))
		}
		if !strings.Contains(string(body), tc.want) {
			t.Fatalf("GET %s: missing %q in body", tc.path, tc.want)
		}
	}

	cancel()
	select {
	case code := <-doneCh:
		if code != 0 {
			t.Fatalf("expected clean exit 0 on shutdown, got %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("dev server did not stop cleanly")
	}
}

func TestDeployIsDryRunOnly(t *testing.T) {
	root := testRepoRoot(t)
	var out, errBuf bytes.Buffer
	code := RunWithContext([]string{"deploy", "--json"}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
	})
	if code != 0 {
		t.Fatalf("deploy --json failed code=%d stderr=%s", code, errBuf.String())
	}
	var plan map[string]any
	if err := json.Unmarshal(out.Bytes(), &plan); err != nil {
		t.Fatalf("invalid deploy plan json: %v\n%s", err, out.String())
	}
	if plan["dry_run"] != true {
		t.Fatalf("expected dry_run=true, got %+v", plan)
	}
	if plan["remote_changes"] != false {
		t.Fatalf("expected remote_changes=false, got %+v", plan)
	}

	// Passing --apply must be rejected without making remote changes.
	out.Reset()
	errBuf.Reset()
	code = RunWithContext([]string{"deploy", "--apply"}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
	})
	if code == 0 {
		t.Fatalf("expected non-zero exit when attempting --apply on dry-run-only deploy")
	}
}

func TestAuthReadiesEnvironmentWithoutGhOrUv(t *testing.T) {
	root := testRepoRoot(t)
	var out, errBuf bytes.Buffer
	code := RunWithContext([]string{"auth", "status", "--json"}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
	})
	if code != 0 {
		t.Fatalf("auth status --json failed code=%d stdout=%s stderr=%s", code, out.String(), errBuf.String())
	}
	var report map[string]any
	if err := json.Unmarshal(out.Bytes(), &report); err != nil {
		t.Fatalf("invalid auth json: %v\n%s", err, out.String())
	}
	checks, ok := report["checks"].(map[string]any)
	if !ok {
		t.Fatalf("expected checks map in auth status: %+v", report)
	}
	for _, key := range []string{"go", "python3", "blender", "git_lfs", "config"} {
		if _, exists := checks[key]; !exists {
			t.Fatalf("auth status missing check %q", key)
		}
	}
	if strings.Contains(strings.ToLower(out.String()), `"gh"`) || strings.Contains(strings.ToLower(out.String()), `"uv"`) {
		t.Fatalf("auth must not require gh or uv: %s", out.String())
	}

	// Never echo accidental secret argument.
	out.Reset()
	errBuf.Reset()
	code = RunWithContext([]string{"auth", "top-secret-token-value"}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
	})
	if code != 2 {
		t.Fatalf("expected exit 2 for unknown auth subcommand, got %d", code)
	}
	if strings.Contains(out.String(), "top-secret-token-value") || strings.Contains(errBuf.String(), "top-secret-token-value") {
		t.Fatalf("auth echoed argument to output")
	}
}

func TestCodePackageAndServe(t *testing.T) {
	root := testRepoRoot(t)
	outTar := filepath.Join(t.TempDir(), "buildrobots-code.tar.gz")
	var out, errBuf bytes.Buffer
	code := RunWithContext([]string{"code", "package", "--out", outTar}, Context{
		Root:   root,
		Stdout: &out,
		Stderr: &errBuf,
	})
	if code != 0 {
		t.Fatalf("code package failed code=%d stdout=%s stderr=%s", code, out.String(), errBuf.String())
	}
	f, err := os.Open(outTar)
	if err != nil {
		t.Fatalf("open tar: %v", err)
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	found := map[string]bool{}
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("tar next: %v", err)
		}
		found[hdr.Name] = true
		if strings.HasSuffix(hdr.Name, ".key") || strings.HasPrefix(hdr.Name, ".git/") || strings.HasPrefix(hdr.Name, "dist/") || strings.HasPrefix(hdr.Name, "logs/") {
			t.Fatalf("archive leaked excluded file: %s", hdr.Name)
		}
	}
	for _, req := range []string{"README.md", "buildrobots.json", "blender/reducer/create_scene.py", "cli/internal/logs/logs.go"} {
		if !found[req] {
			t.Fatalf("archive missing %q", req)
		}
	}
	if _, err := os.Stat(outTar + ".sha256"); err != nil {
		t.Fatalf("missing archive sha256: %v", err)
	}

	// Verify `code serve` serves /code, /code/index.json, and /code/source.tar.gz and shuts down cleanly.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	doneCh := make(chan int, 1)
	out.Reset()
	errBuf.Reset()
	go func() {
		doneCh <- RunWithContext([]string{"code", "serve", "--addr", "127.0.0.1:0"}, Context{
			Root:       root,
			Stdout:     &out,
			Stderr:     &errBuf,
			BaseCtx:    ctx,
			OnListenFn: func(addr string) { addrCh <- addr },
		})
	}()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("code serve did not start in time")
	}
	for _, path := range []string{"/code", "/code/index.json", "/code/source.tar.gz", "/code/README.md"} {
		resp, err := http.Get("http://" + addr + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET %s: expected 200, got %d", path, resp.StatusCode)
		}
	}
	cancel()
	select {
	case code := <-doneCh:
		if code != 0 {
			t.Fatalf("code serve exit %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("code serve did not stop cleanly")
	}
}

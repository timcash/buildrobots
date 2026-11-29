package blender

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/timcash/buildrobots/cli/internal/config"
)

func repoRoot(t *testing.T) string {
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

func writeFakeBlenderStub(t *testing.T, dir string) string {
	t.Helper()
	stub := filepath.Join(dir, "fake-blender.sh")
	script := `#!/bin/sh
set -eu
if [ "${1:-}" = "--version" ]; then
  echo "Blender 5.1.2 (stub)"
  exit 0
fi
# Find output path after '--' when creating a scene, or succeed on verify.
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
  printf "FAKE_BLEND_OUTPUT %s\n" "$dest" > "$dest"
fi
echo "PASS: fake blender stub executed"
exit 0
`
	if err := os.WriteFile(stub, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake blender stub: %v", err)
	}
	return stub
}

func TestDiscoverScenesRealRepo(t *testing.T) {
	root := repoRoot(t)
	cfg, err := config.Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	scenes, err := DiscoverScenes(root, cfg)
	if err != nil {
		t.Fatalf("DiscoverScenes: %v", err)
	}
	if len(scenes) < 8 {
		t.Fatalf("expected at least 8 scenes, got %d", len(scenes))
	}
	foundRosieTasks := false
	for _, sc := range scenes {
		if sc.CreateScript == "" {
			t.Fatalf("scene %q missing create script", sc.Name)
		}
		if sc.VerifyScript == "" {
			t.Fatalf("scene %q missing verify script", sc.Name)
		}
		if sc.Name == "rosie-tasks" {
			foundRosieTasks = true
			if !strings.HasSuffix(sc.CreateScript, "create_task_scene.py") {
				t.Fatalf("expected rosie-tasks create script create_task_scene.py, got %q", sc.CreateScript)
			}
		}
	}
	if !foundRosieTasks {
		t.Fatalf("expected rosie-tasks scene in discovery")
	}
}

func TestCompileSceneScriptsRealRepoAndBadScript(t *testing.T) {
	root := repoRoot(t)
	cfg, err := config.Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	py, err := FindPython(os.Getenv)
	if err != nil {
		t.Fatalf("FindPython: %v", err)
	}
	scenes, err := DiscoverScenes(root, cfg)
	if err != nil {
		t.Fatalf("DiscoverScenes: %v", err)
	}
	results, err := CompileSceneScripts(root, py, scenes)
	if err != nil {
		t.Fatalf("CompileSceneScripts on real repo failed: %v", err)
	}
	if len(results) < 16 {
		t.Fatalf("expected at least 16 compiled scripts, got %d", len(results))
	}

	// Verify syntax errors fail py_compile.
	tmp := t.TempDir()
	badDir := filepath.Join(tmp, "blender", "broken")
	if err := os.MkdirAll(badDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	badScript := filepath.Join(badDir, "create_scene.py")
	if err := os.WriteFile(badScript, []byte("def broken(:\n  pass\n"), 0o644); err != nil {
		t.Fatalf("write bad script: %v", err)
	}
	badScenes := []Scene{{
		Name:         "broken",
		Dir:          badDir,
		CreateScript: filepath.Join("blender", "broken", "create_scene.py"),
		Scripts:      []string{filepath.Join("blender", "broken", "create_scene.py")},
	}}
	if _, err := CompileSceneScripts(tmp, py, badScenes); err == nil {
		t.Fatalf("expected py_compile failure on broken Python script")
	}
}

func TestFindBlenderStubAndMissing(t *testing.T) {
	tmp := t.TempDir()
	stub := writeFakeBlenderStub(t, tmp)

	envWithStub := func(key string) string {
		if key == "BLENDER" {
			return stub
		}
		return ""
	}
	got, err := FindBlenderWith(envWithStub, func(string) (string, error) {
		return "", os.ErrNotExist
	}, filepath.Join(tmp, "nonexistent", "Blender"))
	if err != nil {
		t.Fatalf("expected stub blender to be found, got err=%v", err)
	}
	if got != stub {
		t.Fatalf("expected %q, got %q", stub, got)
	}

	envEmpty := func(string) string { return "" }
	_, err = FindBlenderWith(envEmpty, func(string) (string, error) {
		return "", os.ErrNotExist
	}, filepath.Join(tmp, "nonexistent", "Blender"))
	if err == nil || !strings.Contains(err.Error(), "blender not found") {
		t.Fatalf("expected 'blender not found' error, got %v", err)
	}
}

func TestBuildScenesWithFakeBlenderAndMissingBlender(t *testing.T) {
	tmp := t.TempDir()
	sceneDir := filepath.Join(tmp, "blender", "demo")
	if err := os.MkdirAll(sceneDir, 0o755); err != nil {
		t.Fatalf("mkdir scene: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sceneDir, "create_scene.py"), []byte("print('ok')\n"), 0o644); err != nil {
		t.Fatalf("write create_scene.py: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sceneDir, "verify.py"), []byte("print('PASS')\n"), 0o644); err != nil {
		t.Fatalf("write verify.py: %v", err)
	}
	scenes := []Scene{{
		Name:         "demo",
		Dir:          sceneDir,
		CreateScript: "blender/demo/create_scene.py",
		VerifyScript: "blender/demo/verify.py",
		Scripts:      []string{"blender/demo/create_scene.py", "blender/demo/verify.py"},
	}}
	distDir := filepath.Join(tmp, "dist")

	// Case 1: missing blender skips cleanly.
	reportMissing, err := BuildScenes(tmp, distDir, "", scenes)
	if err != nil {
		t.Fatalf("BuildScenes with missing blender should not error: %v", err)
	}
	if !reportMissing.Skipped || reportMissing.SkipReason != "blender not found" {
		t.Fatalf("expected skipped with 'blender not found', got %+v", reportMissing)
	}

	// Case 2: fake blender stub executes and writes output + .sha256 under dist/.
	stub := writeFakeBlenderStub(t, tmp)
	reportBuilt, err := BuildScenes(tmp, distDir, stub, scenes)
	if err != nil {
		t.Fatalf("BuildScenes with stub blender failed: %v", err)
	}
	if reportBuilt.Skipped {
		t.Fatalf("expected build not skipped with stub blender")
	}
	if len(reportBuilt.Artifacts) != 1 {
		t.Fatalf("expected 1 built artifact, got %d", len(reportBuilt.Artifacts))
	}
	outFile := filepath.Join(tmp, filepath.FromSlash(reportBuilt.Artifacts[0].Path))
	shaFile := outFile + ".sha256"
	if _, err := os.Stat(outFile); err != nil {
		t.Fatalf("missing output artifact %q: %v", outFile, err)
	}
	if _, err := os.Stat(shaFile); err != nil {
		t.Fatalf("missing sha256 file %q: %v", shaFile, err)
	}
}

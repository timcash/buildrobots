package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestFindRootAndLoadRealManifest(t *testing.T) {
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	root, err := FindRoot(wd)
	if err != nil {
		t.Fatalf("FindRoot(%q): %v", wd, err)
	}
	cfg, err := Load(root)
	if err != nil {
		t.Fatalf("Load(%q): %v", root, err)
	}
	if cfg.Name != "buildrobots" {
		t.Fatalf("expected name buildrobots, got %q", cfg.Name)
	}
	if cfg.Runtime.Language != "python-blender" {
		t.Fatalf("expected runtime.language python-blender, got %q", cfg.Runtime.Language)
	}
	if cfg.ProtocolVersion != 1 {
		t.Fatalf("expected protocol_version 1, got %d", cfg.ProtocolVersion)
	}
	if cfg.CLIVersion == "" || cfg.RuntimeVersion == "" {
		t.Fatalf("expected non-empty cli_version and runtime_version, got %+v", cfg)
	}
	if cfg.Runtime.BlenderDir != "blender" || cfg.Runtime.RendersDir != "renders" {
		t.Fatalf("unexpected runtime dirs: %+v", cfg.Runtime)
	}
	if cfg.Paths.DistDir != "dist" || cfg.Paths.LogsDir != "logs" || cfg.Paths.CodePath != "/code" {
		t.Fatalf("unexpected paths: %+v", cfg.Paths)
	}
}

func TestLoadInvalidManifest(t *testing.T) {
	tmp := t.TempDir()
	if _, err := Load(tmp); err == nil {
		t.Fatalf("expected error loading missing buildrobots.json")
	}
	badPath := filepath.Join(tmp, ManifestFile)
	if err := os.WriteFile(badPath, []byte(`{"name":""}`), 0o644); err != nil {
		t.Fatalf("write bad manifest: %v", err)
	}
	if _, err := Load(tmp); err == nil {
		t.Fatalf("expected validation error for incomplete manifest")
	}
}

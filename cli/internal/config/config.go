package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ManifestFile is the root configuration manifest following the template3 layout.
const ManifestFile = "buildrobots.json"

// RuntimeConfig describes the preserved Python + Blender runtime layout.
type RuntimeConfig struct {
	Language          string   `json:"language"`
	BlenderDir        string   `json:"blender_dir"`
	RendersDir        string   `json:"renders_dir"`
	SceneScripts      []string `json:"scene_scripts"`
	MinBlenderVersion string   `json:"min_blender_version"`
}

// PathsConfig describes CLI and generated artifact paths relative to the repo root.
type PathsConfig struct {
	CLIDir   string `json:"cli_dir"`
	DistDir  string `json:"dist_dir"`
	LogsDir  string `json:"logs_dir"`
	CodePath string `json:"code_path"`
}

// Manifest is the root buildrobots.json document.
type Manifest struct {
	Name            string        `json:"name"`
	Repo            string        `json:"repo"`
	CLIVersion      string        `json:"cli_version"`
	RuntimeVersion  string        `json:"runtime_version"`
	ProtocolVersion int           `json:"protocol_version"`
	Runtime         RuntimeConfig `json:"runtime"`
	Paths           PathsConfig   `json:"paths"`
}

// FindRoot walks upward from startDir until it locates buildrobots.json.
func FindRoot(startDir string) (string, error) {
	if strings.TrimSpace(startDir) == "" {
		var err error
		startDir, err = os.Getwd()
		if err != nil {
			return "", err
		}
	}
	abs, err := filepath.Abs(startDir)
	if err != nil {
		return "", err
	}
	for dir := abs; ; dir = filepath.Dir(dir) {
		candidate := filepath.Join(dir, ManifestFile)
		info, statErr := os.Stat(candidate)
		if statErr == nil && !info.IsDir() {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", fmt.Errorf("could not locate %s from %s", ManifestFile, abs)
		}
	}
}

// Load reads and validates buildrobots.json from root.
func Load(root string) (Manifest, error) {
	path := filepath.Join(root, ManifestFile)
	raw, err := os.ReadFile(path)
	if err != nil {
		return Manifest{}, fmt.Errorf("read %s: %w", path, err)
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return Manifest{}, fmt.Errorf("parse %s: %w", path, err)
	}
	if strings.TrimSpace(m.Name) == "" {
		return Manifest{}, fmt.Errorf("%s: missing name", ManifestFile)
	}
	if strings.TrimSpace(m.Runtime.Language) == "" {
		return Manifest{}, fmt.Errorf("%s: missing runtime.language", ManifestFile)
	}
	if m.ProtocolVersion <= 0 {
		return Manifest{}, fmt.Errorf("%s: protocol_version must be >= 1", ManifestFile)
	}
	if strings.TrimSpace(m.CLIVersion) == "" {
		return Manifest{}, fmt.Errorf("%s: missing cli_version", ManifestFile)
	}
	if strings.TrimSpace(m.RuntimeVersion) == "" {
		return Manifest{}, fmt.Errorf("%s: missing runtime_version", ManifestFile)
	}
	if m.Runtime.BlenderDir == "" {
		m.Runtime.BlenderDir = "blender"
	}
	if m.Runtime.RendersDir == "" {
		m.Runtime.RendersDir = "renders"
	}
	if m.Paths.CLIDir == "" {
		m.Paths.CLIDir = "cli"
	}
	if m.Paths.DistDir == "" {
		m.Paths.DistDir = "dist"
	}
	if m.Paths.LogsDir == "" {
		m.Paths.LogsDir = "logs"
	}
	if m.Paths.CodePath == "" {
		m.Paths.CodePath = "/code"
	}
	return m, nil
}

package blender

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"

	"github.com/timcash/buildrobots/cli/internal/config"
)

// ErrBlenderNotFound indicates Blender is not installed or configured.
var ErrBlenderNotFound = errors.New("blender not found")

// DefaultMacBlenderPath is the standard macOS Blender application binary path.
const DefaultMacBlenderPath = "/Applications/Blender.app/Contents/MacOS/Blender"

const lfsPointerPrefix = "version https://git-lfs.github.com/spec/v1"

// Scene represents one Python + Blender scene directory under blender/<scene>/.
type Scene struct {
	Name         string   `json:"name"`
	Dir          string   `json:"-"`
	CreateScript string   `json:"create_script,omitempty"`
	VerifyScript string   `json:"verify_script,omitempty"`
	BlendFile    string   `json:"blend_file,omitempty"`
	BlendIsLFS   bool     `json:"blend_is_lfs"`
	ReadmeFile   string   `json:"readme_file,omitempty"`
	Scripts      []string `json:"scripts"`
	Renders      []string `json:"renders"`
}

// CompileResult records a single python3 -m py_compile check.
type CompileResult struct {
	Scene  string `json:"scene"`
	Script string `json:"script"`
	Passed bool   `json:"passed"`
	Output string `json:"output,omitempty"`
}

// Artifact describes one generated file written under dist/ with a companion .sha256 file.
type Artifact struct {
	Scene  string `json:"scene,omitempty"`
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
	Bytes  int64  `json:"bytes"`
}

// SceneBuildResult records the outcome of running Blender for one scene.
type SceneBuildResult struct {
	Scene   string `json:"scene"`
	Status  string `json:"status"`
	Output  string `json:"output,omitempty"`
	OutPath string `json:"out_path,omitempty"`
}

// BuildReport summarizes a Blender scene build pass.
type BuildReport struct {
	Skipped     bool               `json:"skipped"`
	SkipReason  string             `json:"skip_reason,omitempty"`
	BlenderPath string             `json:"blender_path,omitempty"`
	Artifacts   []Artifact         `json:"artifacts"`
	Results     []SceneBuildResult `json:"results"`
}

// VerifyResult records one Blender verify.py run.
type VerifyResult struct {
	Scene  string `json:"scene"`
	Script string `json:"script"`
	Passed bool   `json:"passed"`
	Output string `json:"output,omitempty"`
}

// VerifyReport summarizes Blender verify.py execution.
type VerifyReport struct {
	Skipped     bool           `json:"skipped"`
	SkipReason  string         `json:"skip_reason,omitempty"`
	BlenderPath string         `json:"blender_path,omitempty"`
	Results     []VerifyResult `json:"results"`
}

// DiscoverScenes scans blender/<scene>/ and matching renders/<scene>/ directories.
func DiscoverScenes(root string, cfg config.Manifest) ([]Scene, error) {
	blenderRoot := filepath.Join(root, cfg.Runtime.BlenderDir)
	entries, err := os.ReadDir(blenderRoot)
	if err != nil {
		return nil, fmt.Errorf("read blender dir %s: %w", blenderRoot, err)
	}
	var scenes []Scene
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		name := entry.Name()
		sceneDir := filepath.Join(blenderRoot, name)
		sc := Scene{
			Name: name,
			Dir:  sceneDir,
		}
		dirEntries, readErr := os.ReadDir(sceneDir)
		if readErr != nil {
			return nil, fmt.Errorf("read scene dir %s: %w", sceneDir, readErr)
		}
		for _, de := range dirEntries {
			if de.IsDir() {
				continue
			}
			fname := de.Name()
			rel := filepath.ToSlash(filepath.Join(cfg.Runtime.BlenderDir, name, fname))
			switch {
			case fname == "create_scene.py":
				sc.CreateScript = rel
				sc.Scripts = append(sc.Scripts, rel)
			case strings.HasPrefix(fname, "create_") && strings.HasSuffix(fname, ".py"):
				if sc.CreateScript == "" {
					sc.CreateScript = rel
				}
				sc.Scripts = append(sc.Scripts, rel)
			case fname == "verify.py":
				sc.VerifyScript = rel
				sc.Scripts = append(sc.Scripts, rel)
			case strings.HasSuffix(fname, ".py"):
				sc.Scripts = append(sc.Scripts, rel)
			case strings.HasSuffix(fname, ".blend"):
				sc.BlendFile = rel
				sc.BlendIsLFS = IsLFSPointer(filepath.Join(sceneDir, fname))
			case strings.EqualFold(fname, "README.md"):
				sc.ReadmeFile = rel
			}
		}
		sort.Strings(sc.Scripts)

		rendersDir := filepath.Join(root, cfg.Runtime.RendersDir, name)
		if renderEntries, rErr := os.ReadDir(rendersDir); rErr == nil {
			for _, re := range renderEntries {
				if re.IsDir() || strings.HasPrefix(re.Name(), ".") {
					continue
				}
				sc.Renders = append(sc.Renders, filepath.ToSlash(filepath.Join(cfg.Runtime.RendersDir, name, re.Name())))
			}
			sort.Strings(sc.Renders)
		}
		scenes = append(scenes, sc)
	}
	sort.Slice(scenes, func(i, j int) bool {
		return scenes[i].Name < scenes[j].Name
	})
	return scenes, nil
}

// IsLFSPointer reports whether path looks like a small Git LFS pointer file.
func IsLFSPointer(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() || info.Size() > 1024 {
		return false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return strings.HasPrefix(string(raw), lfsPointerPrefix)
}

// FindGo locates the Go binary via GO env, PATH, or /usr/local/go/bin/go.
func FindGo(getenv func(string) string) (string, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	if custom := strings.TrimSpace(getenv("GO")); custom != "" {
		if isExecutableFile(custom) {
			return custom, nil
		}
	}
	if p, err := exec.LookPath("go"); err == nil {
		return p, nil
	}
	for _, fallback := range []string{"/usr/local/go/bin/go", "/opt/homebrew/bin/go"} {
		if isExecutableFile(fallback) {
			return fallback, nil
		}
	}
	return "", errors.New("go not found")
}

// FindPython locates Python 3 via PYTHON3 env, PATH, or /usr/local/bin/python3.
func FindPython(getenv func(string) string) (string, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	if custom := strings.TrimSpace(getenv("PYTHON3")); custom != "" {
		if isExecutableFile(custom) {
			return custom, nil
		}
	}
	if p, err := exec.LookPath("python3"); err == nil {
		return p, nil
	}
	for _, fallback := range []string{"/usr/local/bin/python3", "/usr/bin/python3", "/opt/homebrew/bin/python3"} {
		if isExecutableFile(fallback) {
			return fallback, nil
		}
	}
	return "", errors.New("python3 not found")
}

// FindBlender locates Blender via BLENDER env var, PATH, or /Applications/Blender.app/Contents/MacOS/Blender.
func FindBlender(getenv func(string) string) (string, error) {
	return FindBlenderWith(getenv, exec.LookPath, DefaultMacBlenderPath)
}

// FindBlenderWith locates Blender using injectable lookup hooks for deterministic unit tests.
func FindBlenderWith(getenv func(string) string, lookPath func(string) (string, error), macPath string) (string, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	if custom := strings.TrimSpace(getenv("BLENDER")); custom != "" {
		if isExecutableFile(custom) {
			return custom, nil
		}
		if lookPath != nil {
			if resolved, err := lookPath(custom); err == nil {
				return resolved, nil
			}
		}
		return "", fmt.Errorf("%w: BLENDER=%q is not executable", ErrBlenderNotFound, custom)
	}
	if lookPath != nil {
		if p, err := lookPath("blender"); err == nil && p != "" {
			return p, nil
		}
	}
	if macPath != "" && isExecutableFile(macPath) {
		return macPath, nil
	}
	return "", ErrBlenderNotFound
}

// CompileSceneScripts runs `python3 -m py_compile` on every script in the given scenes.
// Uses a temporary PYTHONPYCACHEPREFIX so compiled bytecode does not dirty the repo tree.
func CompileSceneScripts(root, pythonBin string, scenes []Scene) ([]CompileResult, error) {
	if strings.TrimSpace(pythonBin) == "" {
		return nil, errors.New("python3 binary path is empty")
	}
	cacheDir, err := os.MkdirTemp("", "buildrobots-pycache-*")
	if err != nil {
		return nil, fmt.Errorf("create temp pycache dir: %w", err)
	}
	defer os.RemoveAll(cacheDir)

	var results []CompileResult
	var failed []string
	for _, sc := range scenes {
		scripts := sc.Scripts
		if len(scripts) == 0 {
			if sc.CreateScript != "" {
				scripts = append(scripts, sc.CreateScript)
			}
			if sc.VerifyScript != "" {
				scripts = append(scripts, sc.VerifyScript)
			}
		}
		for _, rel := range scripts {
			abs := filepath.Join(root, filepath.FromSlash(rel))
			cmd := exec.Command(pythonBin, "-m", "py_compile", abs)
			cmd.Dir = root
			cmd.Env = append(os.Environ(), "PYTHONPYCACHEPREFIX="+cacheDir)
			out, err := cmd.CombinedOutput()
			res := CompileResult{
				Scene:  sc.Name,
				Script: rel,
				Passed: err == nil,
				Output: strings.TrimSpace(string(out)),
			}
			results = append(results, res)
			if err != nil {
				failed = append(failed, fmt.Sprintf("%s: %s", rel, strings.TrimSpace(string(out))))
			}
		}
	}
	if len(failed) > 0 {
		return results, fmt.Errorf("py_compile failed for %d script(s): %s", len(failed), strings.Join(failed, "; "))
	}
	return results, nil
}

// BuildScenes executes Blender headless for each scene when blenderPath is present.
// When blenderPath is empty, it skips cleanly and reports "blender not found".
func BuildScenes(root, distDir, blenderPath string, scenes []Scene) (BuildReport, error) {
	if strings.TrimSpace(blenderPath) == "" {
		return BuildReport{
			Skipped:    true,
			SkipReason: ErrBlenderNotFound.Error(),
		}, nil
	}
	report := BuildReport{
		Skipped:     false,
		BlenderPath: blenderPath,
	}
	fontPath := strings.TrimSpace(os.Getenv("BLENDER_FONT"))
	for _, sc := range scenes {
		if sc.CreateScript == "" {
			report.Results = append(report.Results, SceneBuildResult{
				Scene:  sc.Name,
				Status: "skipped_no_create_script",
			})
			continue
		}
		sceneOutDir := filepath.Join(distDir, "scenes", sc.Name)
		if err := os.MkdirAll(sceneOutDir, 0o755); err != nil {
			return report, fmt.Errorf("create scene output dir %s: %w", sceneOutDir, err)
		}
		outBlend := filepath.Join(sceneOutDir, sc.Name+".blend")
		scriptAbs := filepath.Join(root, filepath.FromSlash(sc.CreateScript))
		args := []string{
			"-b",
			"--disable-autoexec",
			"--python-exit-code", "1",
			"--python", scriptAbs,
			"--", outBlend,
		}
		if fontPath != "" {
			args = append(args, fontPath)
		}
		cmd := exec.Command(blenderPath, args...)
		cmd.Dir = root
		out, err := cmd.CombinedOutput()
		if err != nil {
			report.Results = append(report.Results, SceneBuildResult{
				Scene:  sc.Name,
				Status: "failed",
				Output: strings.TrimSpace(string(out)),
			})
			return report, fmt.Errorf("blender build scene %s failed: %w (%s)", sc.Name, err, strings.TrimSpace(string(out)))
		}
		// Ensure an output file exists to hash (real Blender writes outBlend; if a script didn't, record build log).
		artifactPath := outBlend
		if _, statErr := os.Stat(artifactPath); statErr != nil {
			artifactPath = filepath.Join(sceneOutDir, sc.Name+".build.log")
			if wErr := os.WriteFile(artifactPath, out, 0o644); wErr != nil {
				return report, fmt.Errorf("write build log for %s: %w", sc.Name, wErr)
			}
		}
		art, err := RecordArtifact(root, sc.Name, artifactPath)
		if err != nil {
			return report, err
		}
		report.Artifacts = append(report.Artifacts, art)
		report.Results = append(report.Results, SceneBuildResult{
			Scene:   sc.Name,
			Status:  "ok",
			Output:  strings.TrimSpace(string(out)),
			OutPath: art.Path,
		})
	}
	return report, nil
}

// VerifyScenes runs each scene's verify.py in Blender when blenderPath is present.
func VerifyScenes(root, blenderPath string, scenes []Scene) (VerifyReport, error) {
	if strings.TrimSpace(blenderPath) == "" {
		return VerifyReport{
			Skipped:    true,
			SkipReason: ErrBlenderNotFound.Error(),
		}, nil
	}
	report := VerifyReport{
		Skipped:     false,
		BlenderPath: blenderPath,
	}
	for _, sc := range scenes {
		if sc.VerifyScript == "" {
			continue
		}
		scriptAbs := filepath.Join(root, filepath.FromSlash(sc.VerifyScript))
		args := []string{"-b", "--disable-autoexec"}
		if sc.BlendFile != "" && !sc.BlendIsLFS {
			args = append(args, filepath.Join(root, filepath.FromSlash(sc.BlendFile)))
		}
		args = append(args, "--python-exit-code", "1", "--python", scriptAbs)
		cmd := exec.Command(blenderPath, args...)
		cmd.Dir = root
		out, err := cmd.CombinedOutput()
		res := VerifyResult{
			Scene:  sc.Name,
			Script: sc.VerifyScript,
			Passed: err == nil,
			Output: strings.TrimSpace(string(out)),
		}
		report.Results = append(report.Results, res)
		if err != nil {
			return report, fmt.Errorf("blender verify scene %s failed: %w (%s)", sc.Name, err, res.Output)
		}
	}
	return report, nil
}

// RecordArtifact computes a file's SHA-256, writes <file>.sha256, and returns Artifact metadata.
func RecordArtifact(root, scene, filePath string) (Artifact, error) {
	info, err := os.Stat(filePath)
	if err != nil {
		return Artifact{}, fmt.Errorf("stat artifact %s: %w", filePath, err)
	}
	digest, err := WriteSHA256(filePath)
	if err != nil {
		return Artifact{}, err
	}
	rel, err := filepath.Rel(root, filePath)
	if err != nil {
		rel = filePath
	}
	return Artifact{
		Scene:  scene,
		Path:   filepath.ToSlash(rel),
		SHA256: digest,
		Bytes:  info.Size(),
	}, nil
}

// FileSHA256 returns the lowercase hex SHA-256 digest of filePath.
func FileSHA256(filePath string) (string, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// WriteSHA256 computes filePath's SHA-256 and writes `<hex>  <basename>\n` to `<filePath>.sha256`.
func WriteSHA256(filePath string) (string, error) {
	digest, err := FileSHA256(filePath)
	if err != nil {
		return "", err
	}
	line := fmt.Sprintf("%s  %s\n", digest, filepath.Base(filePath))
	if err := os.WriteFile(filePath+".sha256", []byte(line), 0o644); err != nil {
		return "", err
	}
	return digest, nil
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	return info.Mode()&0o111 != 0
}

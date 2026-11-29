package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/timcash/buildrobots/cli/internal/blender"
	"github.com/timcash/buildrobots/cli/internal/config"
)

// ToolCheck records one local environment readiness check (non-secret).
type ToolCheck struct {
	Required bool   `json:"required"`
	Found    bool   `json:"found"`
	Path     string `json:"path,omitempty"`
	Version  string `json:"version,omitempty"`
	Status   string `json:"status"`
	Note     string `json:"note,omitempty"`
}

// AuthReport summarizes environment readiness without requiring gh or uv.
type AuthReport struct {
	Ready    bool                 `json:"ready"`
	Status   string               `json:"status"`
	NextStep string               `json:"next_step"`
	Checks   map[string]ToolCheck `json:"checks"`
}

func authCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "auth",
		Summary:     "Ready and inspect local environment (Go, Python, Blender, git-lfs, config) without gh or uv",
		Usage:       "buildrobots auth status [--json]\nbuildrobots auth init [--json]\nbuildrobots auth check [--json]\nbuildrobots auth help",
		Description: "Inspects non-secret local toolchain and config readiness (Go, Python 3, Blender, git-lfs, buildrobots.json) without requiring gh or uv, without printing secrets, and without echoing unexpected arguments.",
		Subcommands: []*CommandSpec{
			{
				Name:    "status",
				Summary: "Report non-secret environment and config readiness",
				Usage:   "buildrobots auth status [--json]",
				Flags:   []FlagDoc{{Name: "--json", Default: "false", Help: "Emit readiness report as JSON"}},
			},
			{
				Name:    "check",
				Summary: "Alias for auth status",
				Usage:   "buildrobots auth check [--json]",
				Flags:   []FlagDoc{{Name: "--json", Default: "false", Help: "Emit readiness report as JSON"}},
			},
			{
				Name:    "init",
				Summary: "Ensure local workspace directories (dist/, logs/) and verify environment readiness",
				Usage:   "buildrobots auth init [--json]",
				Flags:   []FlagDoc{{Name: "--json", Default: "false", Help: "Emit readiness report as JSON"}},
			},
			{
				Name:    "help",
				Summary: "Show auth usage",
				Usage:   "buildrobots auth help",
			},
		},
		Flags: []FlagDoc{
			{Name: "--json", Default: "false", Help: "Emit readiness report as JSON"},
		},
		Examples: []string{
			"buildrobots auth status",
			"buildrobots auth status --json",
			"buildrobots auth init",
		},
		Run: runAuth,
	}
}

func runAuth(ctx *Context, args []string) int {
	if len(args) == 0 || (len(args) == 1 && isHelp(args[0])) {
		printCommandHelp(ctx.Stdout, authCommand(), "")
		return 0
	}
	if len(args) == 2 && args[0] == "help" && isHelp(args[1]) {
		printCommandHelp(ctx.Stdout, authCommand(), "")
		return 0
	}
	sub := args[0]
	if sub != "status" && sub != "check" && sub != "init" {
		// Never echo unexpected arguments on auth in case a secret was passed accidentally.
		printCommandHelp(ctx.Stderr, authCommand(), "")
		return 2
	}
	if len(args) == 2 && isHelp(args[1]) {
		printCommandHelp(ctx.Stdout, authCommand(), "")
		return 0
	}
	jsonOut := len(args) == 2 && args[1] == "--json"
	if len(args) != 1 && !jsonOut {
		printCommandHelp(ctx.Stderr, authCommand(), "")
		return 2
	}

	root, err := ctx.requireRoot()
	if err != nil {
		ctx.Logger.Error("auth failed locating project root: %v", err)
		return 1
	}

	if sub == "init" {
		if cfg, cfgErr := config.Load(root); cfgErr == nil {
			_ = os.MkdirAll(filepath.Join(root, cfg.Paths.DistDir), 0o755)
			_ = os.MkdirAll(filepath.Join(root, cfg.Paths.LogsDir), 0o755)
		}
	}

	report := collectAuthReport(root, ctx)
	if jsonOut {
		enc := json.NewEncoder(ctx.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(report); err != nil {
			fmt.Fprintln(ctx.Stderr, "unable to write auth report")
			return 1
		}
	} else {
		ctx.Logger.Info("auth status=%s ready=%t next_step=%q", report.Status, report.Ready, report.NextStep)
		for _, k := range []string{"config", "go", "python3", "blender", "git_lfs"} {
			c := report.Checks[k]
			ctx.Logger.Info("auth check=%s status=%s required=%t path=%q version=%q note=%q",
				k, c.Status, c.Required, c.Path, c.Version, c.Note)
		}
	}

	if report.Ready {
		return 0
	}
	return 1
}

func collectAuthReport(root string, ctx *Context) AuthReport {
	checks := map[string]ToolCheck{}

	// 1. Config check
	if cfg, err := config.Load(root); err != nil {
		checks["config"] = ToolCheck{
			Required: true,
			Found:    false,
			Status:   "missing_or_invalid",
			Note:     err.Error(),
		}
	} else {
		checks["config"] = ToolCheck{
			Required: true,
			Found:    true,
			Path:     filepath.Join(root, config.ManifestFile),
			Version:  fmt.Sprintf("protocol=%d cli=%s runtime=%s", cfg.ProtocolVersion, cfg.CLIVersion, cfg.RuntimeVersion),
			Status:   "ok",
		}
	}

	// 2. Go check
	if goBin, err := blender.FindGo(ctx.Getenv); err != nil {
		checks["go"] = ToolCheck{
			Required: true,
			Found:    false,
			Status:   "missing",
			Note:     "install Go or add /usr/local/go/bin to PATH",
		}
	} else {
		checks["go"] = ToolCheck{
			Required: true,
			Found:    true,
			Path:     goBin,
			Version:  probeVersion(goBin, "version"),
			Status:   "ok",
		}
	}

	// 3. Python 3 check
	if pyBin, err := blender.FindPython(ctx.Getenv); err != nil {
		checks["python3"] = ToolCheck{
			Required: true,
			Found:    false,
			Status:   "missing",
			Note:     "install Python 3 or set PYTHON3",
		}
	} else {
		checks["python3"] = ToolCheck{
			Required: true,
			Found:    true,
			Path:     pyBin,
			Version:  probeVersion(pyBin, "--version"),
			Status:   "ok",
		}
	}

	// 4. Blender check (optional for script compilation & tests; required for scene rendering)
	if blenderBin, err := ctx.findBlender(); err != nil {
		checks["blender"] = ToolCheck{
			Required: false,
			Found:    false,
			Status:   "blender not found",
			Note:     "optional for py_compile and Go tests; set BLENDER or install Blender 5.1+ to render scenes",
		}
	} else {
		checks["blender"] = ToolCheck{
			Required: false,
			Found:    true,
			Path:     blenderBin,
			Version:  probeVersion(blenderBin, "--version"),
			Status:   "ok",
		}
	}

	// 5. git-lfs check (optional when cloning with GIT_LFS_SKIP_SMUDGE=1; needed to hydrate .blend and renders)
	if gitBin, err := exec.LookPath("git"); err != nil {
		checks["git_lfs"] = ToolCheck{
			Required: false,
			Found:    false,
			Status:   "missing",
			Note:     "git not found on PATH",
		}
	} else if ver := probeVersion(gitBin, "lfs", "version"); ver != "" {
		checks["git_lfs"] = ToolCheck{
			Required: false,
			Found:    true,
			Path:     gitBin,
			Version:  ver,
			Status:   "ok",
		}
	} else {
		checks["git_lfs"] = ToolCheck{
			Required: false,
			Found:    false,
			Status:   "not_installed",
			Path:     gitBin,
			Note:     "git-lfs is optional with GIT_LFS_SKIP_SMUDGE=1; install git-lfs to hydrate .blend and render files",
		}
	}

	ready := checks["config"].Found && checks["go"].Found && checks["python3"].Found
	status := "ready"
	nextStep := "Environment ready for buildrobots build, test, dev, and code."
	if !ready {
		status = "incomplete"
		nextStep = "Ensure Go, Python 3, and buildrobots.json are available, then rerun buildrobots auth status."
	} else if !checks["blender"].Found {
		nextStep = "Core Go and Python toolchain ready (blender not found; scene rendering will be skipped cleanly)."
	}

	return AuthReport{
		Ready:    ready,
		Status:   status,
		NextStep: nextStep,
		Checks:   checks,
	}
}

func probeVersion(bin string, args ...string) string {
	cmd := exec.Command(bin, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) == 0 {
		return ""
	}
	return strings.TrimSpace(lines[0])
}

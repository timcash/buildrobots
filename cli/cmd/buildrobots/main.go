package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/timcash/buildrobots/cli/internal/blender"
	"github.com/timcash/buildrobots/cli/internal/config"
	"github.com/timcash/buildrobots/cli/internal/logs"
)

// Context carries injectable runtime dependencies for CLI execution and tests.
type Context struct {
	Root                 string
	Getenv               func(string) string
	Stdout               io.Writer
	Stderr               io.Writer
	Logger               *logs.Logger
	BaseCtx              context.Context
	OnListenFn           func(addr string)
	DisableBlenderLookup bool
}

func main() {
	os.Exit(Run(os.Args[1:], os.Stdout, os.Stderr))
}

// Run executes the buildrobots CLI with default workspace discovery.
// Exit codes: 0 = success/help, 1 = runtime failure, 2 = usage error.
func Run(args []string, stdout, stderr io.Writer) int {
	root, _ := config.FindRoot("")
	return RunWithContext(args, Context{
		Root:   root,
		Getenv: os.Getenv,
		Stdout: stdout,
		Stderr: stderr,
	})
}

// RunWithContext executes the CLI with explicit configuration.
func RunWithContext(args []string, ctx Context) int {
	if ctx.Getenv == nil {
		ctx.Getenv = os.Getenv
	}
	if ctx.Stdout == nil {
		ctx.Stdout = io.Discard
	}
	if ctx.Stderr == nil {
		ctx.Stderr = io.Discard
	}
	if ctx.Logger == nil {
		lvl := logs.ParseLevel(ctx.Getenv("BUILDROBOTS_LOG_LEVEL"))
		ctx.Logger = logs.NewWithLevel(ctx.Stdout, lvl)
	}
	if ctx.BaseCtx == nil {
		ctx.BaseCtx = context.Background()
	}
	return dispatch(&ctx, args)
}

func (c *Context) requireRoot() (string, error) {
	if strings.TrimSpace(c.Root) != "" {
		return c.Root, nil
	}
	root, err := config.FindRoot("")
	if err != nil {
		return "", err
	}
	c.Root = root
	return root, nil
}

func (c *Context) loadManifest() (string, config.Manifest, error) {
	root, err := c.requireRoot()
	if err != nil {
		return "", config.Manifest{}, err
	}
	cfg, err := config.Load(root)
	if err != nil {
		return root, config.Manifest{}, err
	}
	return root, cfg, nil
}

func (c *Context) findBlender() (string, error) {
	if c.DisableBlenderLookup {
		return "", blender.ErrBlenderNotFound
	}
	return blender.FindBlender(c.Getenv)
}

func binaryName() string {
	if runtime.GOOS == "windows" {
		return "buildrobots.exe"
	}
	return "buildrobots"
}

func runExternal(dir string, logger *logs.Logger, name string, args ...string) (string, error) {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	text := string(out)
	if len(out) > 0 && logger != nil {
		lvl := logs.LevelInfo
		if err != nil {
			lvl = logs.LevelError
		}
		logger.LogLines(lvl, text)
	}
	if err != nil {
		return text, fmt.Errorf("%s %s: %w", filepath.Base(name), strings.Join(args, " "), err)
	}
	return text, nil
}

func isHelp(value string) bool {
	return value == "help" || value == "-h" || value == "--help"
}

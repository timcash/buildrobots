package main

import (
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/timcash/buildrobots/cli/internal/blender"
	"github.com/timcash/buildrobots/cli/internal/logs"
)

func testCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "test",
		Summary:     "Run go test ./... and Python scene script checks, writing logs under logs/",
		Usage:       "buildrobots test [--scene <name>] [--skip-go] [--logs-dir <dir>]",
		Description: "Executes Go unit tests inside cli/, validates all Python Blender scene scripts with python3 -m py_compile, runs Blender verify.py scripts when Blender is available, and persists timestamped test logs under logs/.",
		Flags: []FlagDoc{
			{Name: "--scene <name>", Default: `""`, Help: "Check only the named scene under blender/<name>/"},
			{Name: "--skip-go", Default: "false", Help: "Skip running go test ./... (useful for Python-only checks)"},
			{Name: "--logs-dir <dir>", Default: "logs", Help: "Directory where test log files are written"},
		},
		Examples: []string{
			"buildrobots test",
			"buildrobots test --scene reducer",
			"BLENDER=/path/to/blender buildrobots test",
		},
		Run: runTest,
	}
}

func runTest(ctx *Context, args []string) int {
	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	sceneFilter := fs.String("scene", "", "test only a single named scene")
	skipGo := fs.Bool("skip-go", false, "skip running go test ./...")
	logsFlag := fs.String("logs-dir", "", "directory for test logs (defaults to logs/)")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"skip-go": true})); err != nil {
		fmt.Fprintf(ctx.Stderr, "test: %v\n\n", err)
		printCommandHelp(ctx.Stderr, testCommand(), "")
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(ctx.Stderr, "test accepts no positional arguments")
		printCommandHelp(ctx.Stderr, testCommand(), "")
		return 2
	}

	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("test failed loading manifest: %v", err)
		return 1
	}

	logsDir := *logsFlag
	if strings.TrimSpace(logsDir) == "" {
		logsDir = filepath.Join(root, cfg.Paths.LogsDir)
	} else if !filepath.IsAbs(logsDir) {
		logsDir = filepath.Join(root, logsDir)
	}
	runLog, err := logs.OpenRunLogInDir(logsDir, "test", ctx.Stdout)
	if err != nil {
		ctx.Logger.Error("test failed opening run log: %v", err)
		return 1
	}
	defer runLog.Close()
	logger := runLog.Logger
	logger.Info("test start root=%s log=%s", root, runLog.Path)

	// Step 1: Run Go test suite inside cli/.
	if !*skipGo {
		goBin, goErr := blender.FindGo(ctx.Getenv)
		if goErr != nil {
			logger.Error("test failed: %v", goErr)
			return 1
		}
		cliDir := filepath.Join(root, cfg.Paths.CLIDir)
		logger.Info("test step=go_test go=%s dir=%s", goBin, cliDir)
		if _, err := runExternal(cliDir, logger, goBin, "test", "-v", "./..."); err != nil {
			logger.Error("test step=go_test status=fail err=%v", err)
			return 1
		}
		logger.Info("test step=go_test status=pass")
	} else {
		logger.Info("test step=go_test status=skipped flag=--skip-go")
	}

	// Step 2: Discover scenes and run Python checks.
	scenes, err := blender.DiscoverScenes(root, cfg)
	if err != nil {
		logger.Error("test scene discovery failed: %v", err)
		return 1
	}
	if strings.TrimSpace(*sceneFilter) != "" {
		var filtered []blender.Scene
		for _, sc := range scenes {
			if sc.Name == strings.TrimSpace(*sceneFilter) {
				filtered = append(filtered, sc)
			}
		}
		if len(filtered) == 0 {
			logger.Error("test failed: unknown scene %q", *sceneFilter)
			return 1
		}
		scenes = filtered
	}

	pyBin, err := blender.FindPython(ctx.Getenv)
	if err != nil {
		logger.Error("test failed: %v", err)
		return 1
	}
	logger.Info("test step=python_compile python=%s scenes=%d", pyBin, len(scenes))
	pyChecks, err := blender.CompileSceneScripts(root, pyBin, scenes)
	if err != nil {
		logger.Error("test step=python_compile status=fail err=%v", err)
		return 1
	}
	for _, sc := range scenes {
		if sc.CreateScript == "" || sc.VerifyScript == "" {
			logger.Error("test step=scene_structure status=fail scene=%s missing create or verify script", sc.Name)
			return 1
		}
	}
	logger.Info("test step=python_compile status=pass checked_scripts=%d scenes=%d", len(pyChecks), len(scenes))

	// Step 3: Run Blender verify.py checks if Blender is available; skip cleanly otherwise.
	blenderPath, bErr := ctx.findBlender()
	if bErr != nil {
		logger.Warn("test step=blender_verify status=skipped reason=%q", blender.ErrBlenderNotFound.Error())
	} else {
		logger.Info("test step=blender_verify blender=%s scenes=%d", blenderPath, len(scenes))
		vRep, vErr := blender.VerifyScenes(root, blenderPath, scenes)
		if vErr != nil {
			logger.Error("test step=blender_verify status=fail err=%v", vErr)
			return 1
		}
		logger.Info("test step=blender_verify status=pass verified=%d", len(vRep.Results))
	}

	logger.Info("test complete status=pass log=%s", runLog.Path)
	return 0
}

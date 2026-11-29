package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/timcash/buildrobots/cli/internal/blender"
)

// BuildManifest is written to dist/build-manifest.json with a companion .sha256 file.
type BuildManifest struct {
	Name            string                  `json:"name"`
	CLIVersion      string                  `json:"cli_version"`
	RuntimeVersion  string                  `json:"runtime_version"`
	ProtocolVersion int                     `json:"protocol_version"`
	GeneratedAt     string                  `json:"generated_at"`
	PythonPath      string                  `json:"python_path"`
	BlenderStatus   string                  `json:"blender_status"`
	BlenderPath     string                  `json:"blender_path,omitempty"`
	Scenes          []blender.Scene         `json:"scenes"`
	PythonChecks    []blender.CompileResult `json:"python_checks"`
	BlenderBuild    blender.BuildReport     `json:"blender_build"`
	Artifacts       []blender.Artifact      `json:"artifacts"`
}

func buildCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "build",
		Summary:     "Check Python scene scripts, build Blender scenes if present, and write dist/ outputs plus .sha256",
		Usage:       "buildrobots build [--scene <name>] [--dist <dir>] [--skip-go-build]",
		Description: "Runs python3 -m py_compile on every scene script under blender/<scene>/, compiles the Go CLI into dist/, executes Blender scene builds when Blender is found (or logs 'blender not found' and skips cleanly), and writes .sha256 checksums for all outputs under dist/.",
		Flags: []FlagDoc{
			{Name: "--scene <name>", Default: `""`, Help: "Build only the named scene under blender/<name>/"},
			{Name: "--dist <dir>", Default: "dist", Help: "Output directory for built artifacts and .sha256 files"},
			{Name: "--skip-go-build", Default: "false", Help: "Skip compiling the Go CLI binary into dist/"},
		},
		Examples: []string{
			"buildrobots build",
			"buildrobots build --scene reducer",
			"BLENDER=/path/to/blender buildrobots build",
		},
		Run: runBuild,
	}
}

func runBuild(ctx *Context, args []string) int {
	fs := flag.NewFlagSet("build", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	sceneFilter := fs.String("scene", "", "build only a single named scene")
	distFlag := fs.String("dist", "", "output directory (defaults to dist/)")
	skipGo := fs.Bool("skip-go-build", false, "skip compiling Go CLI binary")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"skip-go-build": true})); err != nil {
		fmt.Fprintf(ctx.Stderr, "build: %v\n\n", err)
		printCommandHelp(ctx.Stderr, buildCommand(), "")
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(ctx.Stderr, "build accepts no positional arguments")
		printCommandHelp(ctx.Stderr, buildCommand(), "")
		return 2
	}

	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("build failed loading manifest: %v", err)
		return 1
	}

	distDir := *distFlag
	if strings.TrimSpace(distDir) == "" {
		distDir = filepath.Join(root, cfg.Paths.DistDir)
	} else if !filepath.IsAbs(distDir) {
		distDir = filepath.Join(root, distDir)
	}
	if err := os.MkdirAll(distDir, 0o755); err != nil {
		ctx.Logger.Error("build failed creating dist dir %s: %v", distDir, err)
		return 1
	}

	scenes, err := blender.DiscoverScenes(root, cfg)
	if err != nil {
		ctx.Logger.Error("build failed discovering scenes: %v", err)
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
			ctx.Logger.Error("build failed: unknown scene %q", *sceneFilter)
			return 1
		}
		scenes = filtered
	}

	// Step 1: Compile every Python scene script with python3 -m py_compile.
	pyBin, err := blender.FindPython(ctx.Getenv)
	if err != nil {
		ctx.Logger.Error("build failed: %v", err)
		return 1
	}
	ctx.Logger.Info("build step=py_compile python=%s scenes=%d", pyBin, len(scenes))
	pyChecks, err := blender.CompileSceneScripts(root, pyBin, scenes)
	if err != nil {
		ctx.Logger.Error("build python script check failed: %v", err)
		return 1
	}
	ctx.Logger.Info("build step=py_compile status=ok checked_scripts=%d", len(pyChecks))

	var artifacts []blender.Artifact

	// Step 2: Build Go CLI binary into dist/ + .sha256.
	if !*skipGo {
		goBin, goErr := blender.FindGo(ctx.Getenv)
		if goErr != nil {
			ctx.Logger.Error("build failed: %v", goErr)
			return 1
		}
		cliDir := filepath.Join(root, cfg.Paths.CLIDir)
		cliOut := filepath.Join(distDir, binaryName())
		ctx.Logger.Info("build step=go_build go=%s output=%s", goBin, cliOut)
		if _, err := runExternal(cliDir, ctx.Logger, goBin, "build", "-o", cliOut, "./cmd/buildrobots"); err != nil {
			ctx.Logger.Error("build go cli failed: %v", err)
			return 1
		}
		art, err := blender.RecordArtifact(root, "", cliOut)
		if err != nil {
			ctx.Logger.Error("build sha256 failed for cli: %v", err)
			return 1
		}
		artifacts = append(artifacts, art)
		ctx.Logger.Info("build step=go_build status=ok sha256=%s", art.SHA256[:16])
	}

	// Step 3: Run Blender scene builds when Blender is present; skip cleanly when missing.
	blenderPath, bErr := ctx.findBlender()
	blenderStatus := "ok"
	if bErr != nil {
		blenderPath = ""
		blenderStatus = blender.ErrBlenderNotFound.Error()
		ctx.Logger.Warn("build step=blender status=skipped reason=%q", blenderStatus)
	} else {
		ctx.Logger.Info("build step=blender blender=%s scenes=%d", blenderPath, len(scenes))
	}
	buildReport, err := blender.BuildScenes(root, distDir, blenderPath, scenes)
	if err != nil {
		ctx.Logger.Error("build blender scenes failed: %v", err)
		return 1
	}
	artifacts = append(artifacts, buildReport.Artifacts...)

	// Step 4: Write build manifest JSON and its .sha256 under dist/.
	manifest := BuildManifest{
		Name:            cfg.Name,
		CLIVersion:      cfg.CLIVersion,
		RuntimeVersion:  cfg.RuntimeVersion,
		ProtocolVersion: cfg.ProtocolVersion,
		GeneratedAt:     time.Now().UTC().Format(time.RFC3339),
		PythonPath:      pyBin,
		BlenderStatus:   blenderStatus,
		BlenderPath:     blenderPath,
		Scenes:          scenes,
		PythonChecks:    pyChecks,
		BlenderBuild:    buildReport,
		Artifacts:       artifacts,
	}
	manifestPath := filepath.Join(distDir, "build-manifest.json")
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		ctx.Logger.Error("build marshal manifest failed: %v", err)
		return 1
	}
	raw = append(raw, '\n')
	if err := os.WriteFile(manifestPath, raw, 0o644); err != nil {
		ctx.Logger.Error("build write manifest failed: %v", err)
		return 1
	}
	manifestArt, err := blender.RecordArtifact(root, "", manifestPath)
	if err != nil {
		ctx.Logger.Error("build manifest sha256 failed: %v", err)
		return 1
	}
	ctx.Logger.Info("build complete status=ok dist=%s manifest_sha256=%s artifacts=%d",
		distDir, manifestArt.SHA256[:16], len(artifacts)+1)
	return 0
}

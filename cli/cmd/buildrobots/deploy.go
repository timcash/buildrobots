package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/timcash/buildrobots/cli/internal/blender"
)

// DeployStep describes one planned step in the dry-run deploy pipeline.
type DeployStep struct {
	Order   int    `json:"order"`
	Action  string `json:"action"`
	Target  string `json:"target"`
	Details string `json:"details"`
}

// DeployPlan is the deterministic dry-run deployment plan printed by `buildrobots deploy`.
type DeployPlan struct {
	Name            string       `json:"name"`
	Env             string       `json:"env"`
	DryRun          bool         `json:"dry_run"`
	RemoteChanges   bool         `json:"remote_changes"`
	CLIVersion      string       `json:"cli_version"`
	RuntimeVersion  string       `json:"runtime_version"`
	ProtocolVersion int          `json:"protocol_version"`
	ScenesCount     int          `json:"scenes_count"`
	DistReady       bool         `json:"dist_ready"`
	CodePath        string       `json:"code_path"`
	Steps           []DeployStep `json:"steps"`
}

func deployCommand() *CommandSpec {
	return &CommandSpec{
		Name:        "deploy",
		Summary:     "Print a dry-run deployment plan (makes zero remote changes)",
		Usage:       "buildrobots deploy [--env test|prod] [--json]",
		Description: "Strictly dry-run only. Inspects local manifest, scenes, and dist/ artifacts and prints the deployment plan without making any network requests or remote mutations.",
		Flags: []FlagDoc{
			{Name: "--env <test|prod>", Default: "test", Help: "Target environment label for the dry-run plan"},
			{Name: "--json", Default: "false", Help: "Print the dry-run deploy plan as JSON"},
		},
		Examples: []string{
			"buildrobots deploy",
			"buildrobots deploy --env test --json",
			"buildrobots deploy --env prod",
		},
		Run: runDeploy,
	}
}

func runDeploy(ctx *Context, args []string) int {
	fs := flag.NewFlagSet("deploy", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	envName := fs.String("env", "test", "target environment label (test|prod)")
	asJSON := fs.Bool("json", false, "emit deploy plan as JSON")
	apply := fs.Bool("apply", false, "disabled: deploy is strictly dry-run only")
	if err := fs.Parse(reorderFlags(args, map[string]bool{"json": true, "apply": true})); err != nil {
		fmt.Fprintf(ctx.Stderr, "deploy: %v\n\n", err)
		printCommandHelp(ctx.Stderr, deployCommand(), "")
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintln(ctx.Stderr, "deploy accepts no positional arguments")
		printCommandHelp(ctx.Stderr, deployCommand(), "")
		return 2
	}
	if *apply {
		ctx.Logger.Error("deploy refused: deploy is dry-run only and does not execute remote changes")
		return 1
	}

	envClean := strings.ToLower(strings.TrimSpace(*envName))
	if envClean != "test" && envClean != "prod" {
		fmt.Fprintf(ctx.Stderr, "deploy: --env must be test or prod, got %q\n", *envName)
		return 2
	}

	root, cfg, err := ctx.loadManifest()
	if err != nil {
		ctx.Logger.Error("deploy failed loading manifest: %v", err)
		return 1
	}
	scenes, err := blender.DiscoverScenes(root, cfg)
	if err != nil {
		ctx.Logger.Error("deploy failed discovering scenes: %v", err)
		return 1
	}
	distManifest := filepath.Join(root, cfg.Paths.DistDir, "build-manifest.json")
	_, statErr := os.Stat(distManifest)
	distReady := statErr == nil

	plan := DeployPlan{
		Name:            cfg.Name,
		Env:             envClean,
		DryRun:          true,
		RemoteChanges:   false,
		CLIVersion:      cfg.CLIVersion,
		RuntimeVersion:  cfg.RuntimeVersion,
		ProtocolVersion: cfg.ProtocolVersion,
		ScenesCount:     len(scenes),
		DistReady:       distReady,
		CodePath:        cfg.Paths.CodePath,
		Steps: []DeployStep{
			{
				Order:   1,
				Action:  "verify-manifest",
				Target:  "buildrobots.json",
				Details: fmt.Sprintf("validate name=%s runtime=%s protocol=%d", cfg.Name, cfg.Runtime.Language, cfg.ProtocolVersion),
			},
			{
				Order:   2,
				Action:  "verify-python-scripts",
				Target:  cfg.Runtime.BlenderDir + "/*/*.py",
				Details: fmt.Sprintf("confirm py_compile passes across %d scene(s)", len(scenes)),
			},
			{
				Order:   3,
				Action:  "verify-dist-checksums",
				Target:  cfg.Paths.DistDir + "/*.sha256",
				Details: fmt.Sprintf("check dist/build-manifest.json and companion .sha256 files (dist_ready=%t)", distReady),
			},
			{
				Order:   4,
				Action:  "package-code-bundle",
				Target:  cfg.Paths.CodePath,
				Details: "package repository source excluding secrets, .git, dist/, logs/, and LFS binaries",
			},
			{
				Order:   5,
				Action:  "publish-preview-bundle",
				Target:  fmt.Sprintf("%s-%s (DRY-RUN ONLY)", cfg.Name, envClean),
				Details: "planned preview and /code publication (no network calls or remote mutations executed)",
			},
		},
	}

	if *asJSON {
		enc := json.NewEncoder(ctx.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(plan); err != nil {
			ctx.Logger.Error("deploy json encode failed: %v", err)
			return 1
		}
		return 0
	}

	ctx.Logger.Info("deploy plan [DRY-RUN ONLY: no network requests or remote changes]")
	ctx.Logger.Info("env=%s name=%s runtime=%s scenes=%d dist_ready=%t", plan.Env, plan.Name, cfg.Runtime.Language, plan.ScenesCount, plan.DistReady)
	for _, st := range plan.Steps {
		ctx.Logger.Info("%d. action=%s target=%s details=%q", st.Order, st.Action, st.Target, st.Details)
	}
	return 0
}

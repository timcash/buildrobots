# Build Robots

Public Blender scenes and renders for Build Robots and the Building Robots in Utah slides, paired with a Go CLI following the `template3` layout.

- `buildrobots.json` defines the repository manifest (`runtime.language: python-blender`, runtime paths, CLI/runtime versions, `protocol_version: 1`).
- `cli/` holds the Go CLI module (`cmd/buildrobots` and `internal/{blender,config,logs}`) that owns the dev workflow, tests, local preview, dry-run deploy plan, environment readiness, git inspection, and `/code` source serving/packaging.
- `blender/<component>/` holds editable Python + Blender scenes (`create_scene.py` or `create_task_scene.py`, `verify.py`, and `.blend` files). Put external textures in a `textures/` directory alongside the scene, or pack them into the scene.
- `renders/<component>/` holds finished video masters and presentation derivatives.
- `dist/` and `logs/` store generated build outputs (`.sha256` checksums, manifests, compiled CLI) and test run logs (both git-ignored).

## Git LFS and Blender Runtime

Install Git LFS, then run `git lfs install` before cloning. In an existing clone, run `git lfs pull` to download the scene and render files. To clone without downloading binary media, use `GIT_LFS_SKIP_SMUDGE=1 git clone https://github.com/timcash/buildrobots.git`. Git stores pointers for Blender files, videos, GIFs, HDR images, textures in the scene directories, and still images in the render directories. Blender backup files are ignored during normal staging and use LFS when deliberately included.

Open a scene in Blender 5.1 or newer. Press **Space** to preview its timeline or choose **Render -> Render Animation** to render it with the saved scene settings. Set the output location in **Output Properties** before rendering. Scene folders document any component-specific export settings.

## Go CLI

Build the CLI from `cli/` (no external Go dependencies required):

```sh
cd cli
go build -o ../dist/buildrobots ./cmd/buildrobots
```

Run `buildrobots --help` to view all commands. When Blender is not installed, `build` and `test` report `blender not found` and skip Blender rendering cleanly while still checking every Python scene script. Blender is located via the `BLENDER` environment variable, `PATH`, or `/Applications/Blender.app/Contents/MacOS/Blender`.

### Commands

| Command | Description |
| --- | --- |
| `buildrobots build [--scene <name>] [--dist <dir>] [--skip-go-build]` | Checks every Python scene script with `python3 -m py_compile`, builds the Go CLI binary, runs Blender scene builds when Blender is present (or logs `blender not found` and skips cleanly), and writes outputs plus `.sha256` files under `dist/`. |
| `buildrobots test [--scene <name>] [--skip-go] [--logs-dir <dir>]` | Runs `go test ./...` inside `cli/`, checks every Python scene script (`py_compile` and scene structure), runs Blender `verify.py` when Blender is present, and writes timestamped test logs under `logs/`. |
| `buildrobots dev [--addr 127.0.0.1:8787]` | Starts a local loopback preview server for `README.md`, per-scene READMEs, renders (`/renders/...`), API endpoints (`/api/health`, `/api/scenes`, `/api/status`), and `/code`, stopping cleanly on `SIGINT`/`SIGTERM`. |
| `buildrobots serve [--addr 127.0.0.1:8787]` | Alias for `buildrobots dev`. |
| `buildrobots deploy [--env test\|prod] [--json]` | Dry-run only. Prints the planned deployment steps and makes zero network requests or remote changes. |
| `buildrobots auth [status\|check\|init] [--json]` | Checks and readies a fresh local environment (`go`, `python3`, `blender`, `git-lfs`, and `buildrobots.json`) without requiring `gh` or `uv`. Never prints secrets or echoes unexpected arguments. |
| `buildrobots code <list\|package\|serve> [flags]` | Lists, packages (`dist/buildrobots-code.tar.gz` + `.sha256`), or serves the repository's own source for a `/code` path while excluding secrets, `.git`, `dist/`, `logs/`, and binary media. |
| `buildrobots git <status\|branch\|log\|lfs>` | Read-only git and Git LFS inspection helpers for the repository. |
| `buildrobots help [command] [subcommand]` | Shows usage and flag details for the CLI or a specific command. |

### Examples

```sh
# Check local toolchain and config readiness (no gh or uv required)
./dist/buildrobots auth status

# Compile Python scene scripts, build Go CLI, and write dist/ artifacts + .sha256
./dist/buildrobots build

# Run Go unit tests and Python checks, saving logs under logs/
./dist/buildrobots test

# Start local preview on loopback (serves /, /scenes/<name>, /renders/..., /code, /api/health)
./dist/buildrobots dev --addr 127.0.0.1:8787

# Inspect dry-run deployment plan (makes no remote changes)
./dist/buildrobots deploy --env test

# Package repository source for /code
./dist/buildrobots code package
```

# AI-chip and battery renders

Rendered on build-1 with Blender 5.1.2, Cycles/OptiX on its RTX 5090, and 32
samples with denoising. Both loops are 1280 x 1024, H.264/yuv420p, 24 fps,
240 frames and 10 seconds. Posters show the assembled opening pose. Materials
are procedural and Saira fonts are packed. The original AI-chip source files
are preserved. The battery geometry is an original illustrative model, not
supplier CAD or an electrical schematic; no product ratings are asserted.

| Component | Editable scene | Video | Poster |
| --- | --- | --- | --- |
| AI chips | ../ai-chips/ai-chips-loop.blend | ../../renders/ai-chips/ai-chips-loop.mp4 | ../../renders/ai-chips/ai-chips-poster.png |
| Batteries | ../batteries/batteries.blend | ../../renders/batteries/batteries-loop.mp4 | ../../renders/batteries/batteries-poster.png |

Each `renders/<component>/validation/` directory contains the decoded-pixel
validation report, contact sheet, seam comparison, visual-review record and
render/encode provenance. Master frames 1 and 241 are retained there for the
pixel seam check. Full 241-frame PNG master sequences remain on build-1 at
`C:\amr-render\component-renders-20261107-render1728\renders\<component>\final-frames`.
Frame 241 closes the scene; the encoded loop contains frames 1-240.

Both scenes passed frame-by-frame model/caption framing, packed dependencies,
visible motion and structural closure checks. Both videos were fully decoded,
probed for codec, dimensions, rate, duration and frame count, checked for actual
motion and master/encoded loop closure, and inspected visually using decoded
sample frames and seam images. `evidence/render-assets.json` records build-1
hashes; `evidence/completion-manifest.json` records final local files and hashes.
The earlier preparation reports and preparation manifest are historical records
of the initial scene-only handoff, before battery preview corrections.

## Reproduce

Rebuild scenes with the per-component `create_scene.py` scripts. From Legion,
use `stage_build1.ps1 -RunId <new-id>` with the existing strict SSH identity.
Staging checks the host, Blender's bundled FFmpeg support and existing jobs
before copying into a fresh task-owned directory. Do not reuse an existing run.
The completed run used AI-chip previews from `render1722` and revised battery
previews plus both final sequences from `render1728`.

In the new staging directory on build-1, after checking GPU users, run:

```powershell
powershell -NoProfile -File .\blender\component-renders\run_build1.ps1 -Phase Preview -Device OPTIX
# Inspect the actual preview PNGs before continuing.
powershell -NoProfile -File .\blender\component-renders\run_build1.ps1 -Phase Final -Device OPTIX
powershell -NoProfile -File .\blender\component-renders\run_build1.ps1 -Phase Encode
```

CPU is the default device; OPTIX is explicit and fails if no compatible device
exists. Render scripts refuse to run on another host or overwrite frame folders.
Encoding uses Blender's bundled FFmpeg through its image-sequence editor; no
standalone FFmpeg installation or PATH change is required on build-1. Validation
uses the existing FFmpeg/FFprobe binaries and standard Python on Legion.

To rerun local validation for one component from the repository root, use a new
evidence destination:

```powershell
python blender/component-renders/validate_media.py --video renders/ai-chips/ai-chips-loop.mp4 --poster renders/ai-chips/ai-chips-poster.png --frames renders/ai-chips/validation/master-frames --evidence <new-review-folder>
```

Inspect the resulting decoded PNGs and contact sheet yourself. Contact-sheet
order is frames 1, 65, 90, 120, 160, 200 and 240; seam order is frame 240 followed
by frame 1. Existing jobs and assets were preserved. No software was installed,
no network/security settings were changed by this render task, and no commits,
pushes, deployment or website worktree changes were made.

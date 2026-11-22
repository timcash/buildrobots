# H-frame production loop (#476)

The loop opens on the centered H-frame station while J9 exchanges the loading
and welding bays. The camera eases toward the weld, holds the torch region,
then eases back to the same overview. Both arms, fixtures, deck and stands fit
the overview. Geometry is illustrative and has no engineering scale.

`h-frame.blend` is the preserved, self-contained source (SHA256
`c6123e246bf1c4e5e015a140e220001fd1da3bc89a10112a5662d238f99f8b72`).
`h-frame-loop.blend` retains its geometry, materials, lights, hierarchy and native
production action. Only camera animation, timeline markers and render metadata
change. The production rig timeline remains editable at frames 1-2211; the previous
hero camera edit is preserved in h-frame.blend. The production
action originated in AMR's `war-machine.blend`; `create_scene.py` documents the
earlier H-frame studio adaptation.

The edit samples source frames 1018-2122 at step 2: 553 frames at 24 fps,
23.041667 seconds. Source frame 2124 is rendered for closure validation and
excluded from encoding. Camera scale follows a quintic smootherstep from 5.35
to 1.45 over frames 1150-1370, and back over 1750-2010; the station exchange
around 1028-1110 stays wide. Native robot and positioner motion is not retimed.

Canonical [master](../../../../buildrobots/v1/public/media/h-frame-loop.mp4)
and [poster](../../../../buildrobots/v1/public/media/h-frame-poster.jpg) live with
the two `component-h-frame-{small,large}` MP4/JPEG pairs in
`buildrobots/v1/public/media/`. The homepage and component section use those
renditions through `buildrobots/v1/src/data/component-media.json`.
No Utah generated media/controller or public presentation is changed.

## Reproduce

From the repository root with Blender 5.1.2 and Python 3.12 available:

```powershell
# Use a new destination; create_loop.py refuses to overwrite the source or output.
blender -b --disable-autoexec blender/buildrobots/components/h-frame/h-frame.blend --python-exit-code 1 --python blender/buildrobots/components/h-frame/create_loop.py -- <new-loop.blend>
blender -b --disable-autoexec --python-exit-code 1 --python blender/buildrobots/components/h-frame/verify_loop.py -- --source blender/buildrobots/components/h-frame/h-frame.blend --loop blender/buildrobots/components/h-frame/h-frame-loop.blend --output <new-scene-report.json>
```

`build1_gpu.py` uses the existing build-1 identity and strict host-key checking.
It checks the host, Blender, GPU and existing render processes before creating
an isolated run. Every phase must use the same `--run-id` and `--local` directory:
the local staging inventory is required again to verify fetched render inputs.
The fresh remote directory is created at
`C:/amr-render/hframe-loop-20261109-<run-id>`. Transfer hashes
are verified. It installs no software and changes no security settings.

```powershell
$script = 'blender/buildrobots/components/h-frame/build1_gpu.py'
# Set these from the existing approved connection; do not change host keys.
$env:HFRAME_BUILD1_HOST = '<verified SSH destination>'
$env:HFRAME_BUILD1_IDENTITY = '<existing approved identity path>'
# Choose a new ID and an unused local evidence folder.
py -3.12 $script stage --run-id <new-id> --local .render/h-frame/<new-id>
py -3.12 $script preview --run-id <new-id> --local .render/h-frame/<new-id>
py -3.12 $script fetch-preview --run-id <new-id> --local .render/h-frame/<new-id>
# Inspect all 13 previews, especially rotation, torch targeting and both seam views.
py -3.12 $script final --run-id <new-id> --local .render/h-frame/<new-id>
py -3.12 $script fetch-final --run-id <new-id> --local .render/h-frame/<new-id>
```

Keep the rendering SSH connection alive until it completes. Windows SSH may
terminate a detached child when its session ends. `status` can run in a second
terminal. Preview uses Cycles/OptiX, 8 samples, 640 x 360; final uses 32 samples,
denoising and 1280 x 720. OPTIX is explicit and fails if unavailable. CPU is the
render script's default. Fresh output directories prevent accidental overwrite.

With standalone FFmpeg/FFprobe on PATH:

```powershell
py -3.12 blender/buildrobots/components/h-frame/encode_validate_loop.py --frames .render/h-frame/<new-id>/final --output .render/h-frame/<new-encode-id>
# Inspect decoded samples, contact sheet, seam image and seam-motion.mp4.
# Record visual-review.json with PASS and hashes for all six reviewed media files.
py -3.12 blender/buildrobots/components/h-frame/encode_validate_loop.py --output .render/h-frame/<new-encode-id> --install-only --site buildrobots/v1
```

The encoder requires all 554 PNG masters. It fully decodes all three H.264
videos, checks cadence/frame count/duration, fast-start, actual motion, opening
poster and decoded/master seam error before installation. Closure thresholds
are 0.75/255 mean absolute RGB error for masters and 1.5/255 for encodes.
Structural verification separately checks the unchanged production signature,
all 554 sampled frames, overview bounds and active close-up torch positions.

The validated master uses x264 CRF 17. Web renditions use CRF 20 at 720 x 406
and CRF 22 at 1280 x 720, all with the slow preset. Master closure error is
0.2895/255; decoded last-to-first errors are 1.0563/255 (master), 1.3987/255
(small) and 1.3933/255 (large). The earlier CRF 27 small encode failed the
unchanged seam limit and was replaced by the higher-quality encode.

## Evidence

Committed validation and render provenance live in
`blender/buildrobots/component-renders/render-validation/h-frame/`.
The completed GPU set is retained on build-1 under
`C:/amr-render/hframe-loop-20261109-gpu-0300/final-batch-{0,1,2,3}/`, with local
masters/logs in `.render/h-frame/build1-gpu-0300/` and the assembled sequence in
its `final-complete/` folder. The interrupted CPU set remains separately
in `.render/h-frame/final-v1/`; no CPU frames are used in the GPU encode.
The evidence inventory records their hashes to establish preservation.

The completed run uses four concurrent batches with identical scene, OptiX,
sample count, denoising, resolution and thread settings. Each takes every fourth
frame from the full sequence, producing disjoint sets of 138 or 139 frames.
Run `batch --batch-index 0` through `batch --batch-index 3` in four terminals
using the same staged run, then `fetch-batch` with each index. The assembly step
checks exact coverage, every transferred SHA256 and matching render settings:

```powershell
py -3.12 blender/buildrobots/components/h-frame/assemble_batches.py --root .render/h-frame/<new-id> --output .render/h-frame/<new-id>/final-complete
```

Encode that `final-complete` directory. This improves throughput while preserving
the same quality as a single render. The preliminary 90-frame GPU attempt stays
untouched in the remote `final/` directory and contributes no frames to the
completed set. Only that explicitly identified task-owned render was stopped
before starting the four batches; other jobs were preserved.

Once the completed scoped assets are committed, run tests and review through
the router. The test command is `pwsh -NoProfile -File
blender/buildrobots/components/h-frame/check_loop.ps1`, covering site unit tests,
production build and existing H-frame browser playback/resizing tests.
The router's results are recorded per commit outside the repository.

The reviewed download budgets are 10 MiB for the master, 2.5 MiB for the phone
clip and 4 MiB for the desktop clip. Tests enforce these limits. Evidence PNGs
and the seam clip use Git LFS. Host and identity can be overridden with
`--host` and `--identity`, or the HFRAME_BUILD1_HOST and
HFRAME_BUILD1_IDENTITY environment variables. Host and identity are required;
strict host-key verification remains enabled.

The final 23-second phone clip is 2.03 MB (about 705 kbps), and the desktop
clip is 3.60 MB (about 1.25 Mbps). This is a deliberate quality tradeoff for the
detailed moving fixture and loop seam. A CRF 27 trial with a final I-frame also
failed the unchanged seam limit (2.33/255). The homepage loads only the chosen
web rendition; the 7.16 MB canonical master remains available at its existing
public URL and is not automatically requested by the homepage.

## Native portrait handoff (#478)

`h-frame-portrait.blend` is a separate 720 x 1280 edit built directly from the
preserved `h-frame.blend`, with the same production action and source frames.
It uses portrait orthographic scales 9.5 (whole cell) and 3.0 (weld), with the
same quintic camera easing and fixed weld-region aim. It is never a crop of a
landscape render. The original and landscape scenes and six public landscape
assets remain byte-identical to reviewed tip `3cecc377`.

The dedicated outputs are `buildrobots/v1/public/media/component-h-frame-portrait.mp4`
and `.jpg`. Only `h-frame.renditions.portrait` is added to `component-media.json`;
the homepage controller, CSS and shared types belong to the mobile integration.
No geometry or text is added. Overview geometry stays in image coordinates
x=0.0814–0.8837, y=0.3499–0.6148 (y measured from bottom), leaving the suggested
top 15% and bottom 20% calm. During close-up, the weld TCP stays at
x=0.4680–0.5588, y=0.4842–0.5148. The deck extends into the lower HUD area in
close-up; overlay placement should keep the central torch/fixture readable.

Reproduce using a fresh destination and run ID:

```powershell
blender -b --disable-autoexec blender/buildrobots/components/h-frame/h-frame.blend --python-exit-code 1 --python blender/buildrobots/components/h-frame/create_loop.py -- <new-portrait.blend> --portrait
# build1_gpu.py expects the scene named h-frame-portrait.blend beside the script.
# Set HFRAME_BUILD1_HOST and HFRAME_BUILD1_IDENTITY only in this process.
py -3.12 blender/buildrobots/components/h-frame/build1_gpu.py stage --portrait --run-id <fresh-id> --local .render/h-frame/<fresh-id>
py -3.12 blender/buildrobots/components/h-frame/build1_gpu.py preview --portrait --run-id <fresh-id> --local .render/h-frame/<fresh-id>
py -3.12 blender/buildrobots/components/h-frame/build1_gpu.py fetch-preview --portrait --run-id <fresh-id> --local .render/h-frame/<fresh-id>
# Inspect previews BEFORE launching four disjoint batches (indices 0,1,2,3).
py -3.12 blender/buildrobots/components/h-frame/build1_gpu.py batch --portrait --run-id <fresh-id> --local .render/h-frame/<fresh-id> --batch-index <index>
py -3.12 blender/buildrobots/components/h-frame/build1_gpu.py fetch-batch --portrait --run-id <fresh-id> --local .render/h-frame/<fresh-id> --batch-index <index>
py -3.12 blender/buildrobots/components/h-frame/assemble_batches.py --portrait --root .render/h-frame/<fresh-id> --output .render/h-frame/<fresh-id>/final-complete
py -3.12 blender/buildrobots/components/h-frame/encode_portrait.py --frames .render/h-frame/<fresh-id>/final-complete --output .render/h-frame/<fresh-encode-id>
# Inspect decoded/contact/seam evidence; save visual-review.json with PASS and
# reviewed_media_sha256 for both outputs, then install only the portrait pair.
py -3.12 blender/buildrobots/components/h-frame/encode_portrait.py --output .render/h-frame/<fresh-encode-id> --install-only --site buildrobots/v1
```

The portrait encoder uses PNG masters directly, x264 CRF 22, slow preset,
H.264 High/yuv420p, 24 fps and fast-start. Its 2.5 MiB budget, full decode,
553-frame cadence, actual motion, poster match and unchanged 0.75/1.5 RGB-MAD
master/encoded seam limits must pass before install. It verifies every PNG hash
against the four-batch assembly. Fresh destinations prevent overwrites.
The completed portrait MP4 is 2,443,710 bytes (about 848 kbps), with a
66,118-byte poster. Decoded seam MAD is 0.6956/255 and master closure MAD is
0.0918/255; neither threshold was changed.

The completed portrait GPU run is isolated at
`build-1:C:/amr-render/hframe-loop-20261109-portrait-01/`; corresponding local
masters/logs remain in `.render/h-frame/portrait-01/`. No CPU or landscape
frames contribute. Concise provenance, transfer hashes, scene/framing checks,
preservation inventory and visual evidence are in
`component-renders/render-validation/h-frame-portrait/`.

Use `check_portrait.ps1` as the checkout-specific router test route after
committing. It checks source catalog hashes, production/frame/HUD bounds,
installed media, landscape preservation, the generic encoder preservation
regression, the component metadata/markup unit suite and the production site
build. The rendition test validates native portrait dimensions independently
of the landscape master aspect ratio. The mobile worker owns fullscreen HUD,
portrait selection, shared controller/types and browser integration tests.
Earlier landscape evidence remains a point-in-time record of its reviewed tip.

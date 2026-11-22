# Weld timeline video example

The main website now plays the native War Machine production loop. The five
technique timing windows in this older example describe the retained source
simulation, rather than that new loop. Regenerate shot timing and labels before
using this example to record the current cell.

This example follows two programs in the local `timcash/deployrobotic` checkout: its `cad/build.py` uses CadQuery to make named assemblies, STEP/GLB exports, drawings, and a manifest; its video compositor renders website frames into ffmpeg. Here, [`cad/weld_coupon.py`](cad/weld_coupon.py) builds an illustrative coupon and five weld paths from Build Robots' existing [`weld-program.json`](../src/models/data/weld-program.json). It also renders 16 grayscale plate and growing-bead frames and passes them to [SolidCV CAD](../../../solidcv-cad/v1/README.md), which produces a separate STEP, IGES, GLB, and CAE handoff. The video opens with the dimensioned CAD drawing, then shows the two-arm cell following those paths. The program is a **simulation**. The video does not control a robot or represent footage of a physical weld.

From `buildrobots/v1`, with Node 24+, installed dependencies (`npm ci`), Chrome, ffmpeg, and Pixi:

```bash
npm run video:weld
```

The command runs the CadQuery model through [`cad/pixi.toml`](cad/pixi.toml) and its locked environment, reconstructs the synthetic weld frames through the vendored SolidCV CAD Rust crate, then builds the site, previews it on loopback, opens the `#navigate` cell in video mode, and captures five techniques: straight, arc, weave, multipass root, and helix. It encodes a silent 960×540, 12 fps MP4. Rust and Cargo are required for the SolidCV step. Edit the frame rate, shot length, dimensions, or output path as needed:

```bash
npm run video:weld -- --fps 24 --seconds-per-shot 2 --width 1280 --height 720 --output video/out/weld-timelines-hd.mp4
```

Default outputs are ignored by Git:

| File | Purpose |
| --- | --- |
| `video/out/weld-timelines.mp4` | Video cut |
| `video/out/weld-timelines-poster.jpg` | CAD opening card |
| `video/out/weld-timelines-cell-poster.jpg` | First 3D cell frame |
| `video/out/weld-timelines-timeline.json` | Source hash, CAD file references, source time ranges, frame counts, and video times |
| `video/out/weld-timeline-coupon.step` | CadQuery STEP assembly of the coupon and named paths |
| `video/out/weld-timeline-coupon.glb` | CadQuery GLB of the same assembly |
| `video/out/weld-cad-card.png` | Orthographic CAD path drawing |
| `video/out/weld-cad-manifest.json` | CAD part list, path lengths, and source hash |
| `video/out/solidcv-input/` | 16 grayscale PGM frames, source manifest, and unwelded/welded PNG previews |
| `video/out/solidcv-reconstruction/` | SolidCV STEP, IGES, GLB, CAE JSON, and reconstruction metrics |
| `video/out/weld-timelines-youtube-description.txt` | Draft description with shot timestamps; the short default cut does not meet YouTube's chapter length rules |

Inspect the MP4 and timeline before uploading. The existing [`rosie youtube v1`](../../../youtube/v1/README.md) command handles OAuth, channel verification, resumable uploads, and processing checks. Run its publisher on Linux or WSL; its durable upload state intentionally fails closed on native Windows. For example, from the repository root on Linux/WSL, after `rosie youtube v1 channel` verifies the intended channel:

```bash
./rosie.sh youtube v1 publish \
  --file buildrobots/v1/video/out/weld-timelines.mp4 \
  --title "Build Robots — Simulated Weld Techniques" \
  --description "Recorded Build Robots weld simulation: straight, arc, weave, multipass root, and helix. No physical equipment was controlled." \
  --privacy private
```

The default render is an example cut. Increase its resolution and frame rate for a release candidate, then review it before publishing. All Python work in this example runs through Pixi.

SolidCV currently reduces each frame to an 8×8 XY voxel grid. Its exports show that the recorded weld traces affect a closed reconstructed BRep, but they do not retain the plate's physical dimensions or weld detail. The CadQuery STEP remains the dimensional reference; the SolidCV STEP is a qualitative video-to-CAD example.

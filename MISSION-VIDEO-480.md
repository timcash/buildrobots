# Mission component video — issue #480

Asset-only delivery based on HEAD `c1e95b5ca`. No frontend files or existing assets changed. Native sources remain preserved and were read only. No push, merge, deployment, installation or system change.

## Deliverables

Both movies are silent H.264 High / yuv420p, 24 fps, 414 frames, **17.25 seconds**, MP4 fast-start (`moov` before `mdat`). They use a shared light studio field that feathers to a white outer canvas. No mission copy, labels or captions are baked in. Matching JPEG posters show decoded frame 30 (1.25 seconds), an exploded pose.

| Path | Dimensions | Bytes | SHA256 |
| --- | --- | ---: | --- |
| [buildrobots/v1/public/media/mission-components-4x.mp4](buildrobots/v1/public/media/mission-components-4x.mp4) | 1280×800 | 1,626,151 | `e5c2d6948fc502d50baa589845004b6458893d1609bec98291d436cc20486f8c` |
| [buildrobots/v1/public/media/mission-components-4x.jpg](buildrobots/v1/public/media/mission-components-4x.jpg) | 1280×800 | 59,508 | `03466aa6eb2ab56fa6fd346979848a752d63c6b6787c1ca309ad613e6c849d84` |
| [buildrobots/v1/public/media/mission-components-4x-portrait.mp4](buildrobots/v1/public/media/mission-components-4x-portrait.mp4) | 720×1280 | 1,183,888 | `3df5f4c1d7ea7a8eb81bdf2528a07bee4b125367d07c845f112447f9f7515d57` |
| [buildrobots/v1/public/media/mission-components-4x-portrait.jpg](buildrobots/v1/public/media/mission-components-4x-portrait.jpg) | 720×1280 | 43,796 | `c781aba7826e542385c287cdb1085df09e272f6bebd68dcd9bdccb810a9d6095` |

The landscape size follows the frontend owner’s 1280×800 handoff contract. Landscape y=520–799 (bottom 35%) and portrait y=768–1279 (bottom 40%) remain white and free of geometry. Use HTML for the dark mission text and the existing frontend controls/fallbacks.

## Motion and exact cadence

Four paired passes show servomotor/reducer, EtherCAT drive/camera, laser/AI chips, and battery/Rosie. A separate pass shows all three Rosie workstations; the last pass shows the complete H-frame cell. At most two catalog items appear together. This sequence keeps each recognizable on mobile. Components travel in, expand with the native exploded animation and composition scale, contract, and travel out. The task and H-frame assemblies retain their native operational motion while their complete compositions expand and contract.

At unchanged 24-fps output, selected source index = `4 × (output index − component start)`. There is no interpolation, duplicated slow hold, per-clip duration normalization or CSS animation. Every selected source interval plays at exactly 4× its original rendered cadence. H-frame uses frames 0–551 of its 553-frame source: the single redundant tail frame is excluded so 552 source frames become exactly 138 output frames (23.0 source seconds / 4 = 5.75 seconds). Its preserved master already sampled native Blender frames 601–1705 at step 2; the 4× factor is relative to that 24-fps master, so the native timeline advances eight frames per mission frame. All other sources use their complete native render loops.

| Component | Visible interval (seconds) | Source frames selected | Output frames |
| --- | ---: | ---: | ---: |
| servomotor | 0.125–2.375 | 216 | 54 |
| reducer | 0.000–2.500 | 240 | 60 |
| ethercat-servo-drive | 2.500–5.000 | 240 | 60 |
| industrial-camera | 2.500–5.000 | 240 | 60 |
| industrial-fiber-laser | 5.000–7.500 | 240 | 60 |
| ai-chips | 5.000–7.500 | 240 | 60 |
| batteries | 7.500–10.000 | 240 | 60 |
| rosie | 7.750–9.750 | 192 | 48 |
| rosie-tasks | 10.000–11.500 | 144 | 36 |
| h-frame | 11.500–17.250 | 552 | 138 |

## Exact source provenance

Nine portrait video and scene pairs were read directly from the existing `C:/Users/timca/gradient-cli-mobile-hud` worktree. Their byte lengths and SHA256 match this worktree’s HEAD LFS pointers. H-frame uses the original wide master from `C:/Users/timca/buildrobots/renders/h-frame/h-frame-loop.mp4`, matching `blender/buildrobots/MANIFEST.json` → `not_copied` by exact size/hash. Its original native scene was read from `C:/Users/timca/gradient-cli-blender-460/blender/buildrobots/components/h-frame/h-frame.blend`, matching HEAD’s LFS pointer. The newer H-frame portrait intentionally zooms into a weld, so it was rejected for this whole-silhouette composition. No tracked source pointer was replaced and no original file was saved or overwritten.

| Component | Rendered video bytes / SHA256 | Native scene bytes / SHA256 |
| --- | --- | --- |
| servomotor | 403,170 / `97cbef65a61265c5570ba0eb423e6d605f8d9acc99c6a9fc782734e8fd28b248` | 356,642 / `c03a1dbdd061ff56ff6b77307216f681cd98a0a336afa5fdfa676bee070130a3` |
| reducer | 462,728 / `a6fef9d26d049724c47a27168522226d98b87f5a5cf169734c216f11cf97542a` | 722,923 / `72f28e390a50d3b0b820895a5f4855f4bfb18288171868a4914f157fabd525ea` |
| ethercat-servo-drive | 431,322 / `3cf7273ad6cfd90a144901f5015ab4aa9fa38b84c452392644a3b4b75f7dad55` | 284,420 / `f9025ddcb535febfe1b927fc637dbe0628627caee16b60bfc96db45b898db618` |
| industrial-camera | 471,886 / `359523af9234fc8680998f3f5731d8c1bc5216aa1249dd367de8a50a8c9fbf19` | 642,810 / `3d761128e3957dfacd95202f4d1883d6374f3e84771bfec0546773c92499afd4` |
| industrial-fiber-laser | 343,918 / `1fb899a1287d5f5509870732473220cc976fb10b521955bcf3054228156f40de` | 269,359 / `ed6c05df45fd8d85e85b7359f51608f19660791ce70bc239ca31c69addf0ab0a` |
| ai-chips | 553,759 / `4a76e0c15aa624aff31b72a054162a9e4f6508f8995029a4d929767c71a587ce` | 737,121 / `c2fe6f3430ec69243647da4767ce618f2519ba943277b2d3c5ec1cfa07b7b884` |
| batteries | 354,258 / `05d685182af8365c1a7f1aa3a30ddca37b384f4ac08661e80ff25b108e8e6456` | 385,082 / `c928a8c68351d8679af4e799cc5fe43b75e3fee8721e588b606a512ece5bb2ff` |
| rosie | 263,606 / `67a8b182e3ea70055092872a7090ccd37f305359f3034937e1e6c2a09926daf3` | 1,980,828 / `0b53533cae6eb748a1117a2133d50d5adb1c5249329cb5fa4020ecd03bfc8672` |
| rosie-tasks | 185,356 / `a4db5c5e5c09a836bc1f03ccb031673809f845e59a3836121bf58e67e8445143` | 3,057,672 / `d894cd4d5ab97c4edf9b0a30b6f7cf018f560a95e85c1599010cbb50df3895d1` |
| h-frame | 5,300,819 / `a3567ca9b64b70ef58b306e01d8706065dc8262d1e790b6a11c41d1845a2de53` | 23,385,186 / `c6123e246bf1c4e5e015a140e220001fd1da3bc89a10112a5662d238f99f8b72` |

The exact read-only paths, probes, source scene paths, crop rectangles, source framing hashes/bounds, component start/end frames and verification results are in [composition-sources.json](blender/buildrobots/mission-480/evidence/composition-sources.json). The nine scene framing reports cover all native frames plus closure. Crops remove only unused studio background; their geometry margins exceed the spatial feather width. Alpha depends only on distance to the image edge, never part color, so silver/gray parts are retained. H-frame uses its full 1280×720 source frame.

## Validation and visual review

FFmpeg/FFprobe and Python with NumPy/Pillow were used. Render reuse avoided native re-rendering entirely: **no build-1 job was started, interrupted or modified**. All compositor/encoder subprocesses run hidden; the compositor runs BelowNormal with four x264 threads.

`validate.py` completed full RGB decode of every output frame with `ffmpeg -v error -xerror`. FFprobe independently counted frames and checked all 414 presentation timestamps. Checks cover stream count (no audio), codec/profile/pixel format, dimensions, duration, frame count, 24-fps cadence, MP4 atom order, byte budgets, decoded motion, every-frame lower-area pixels, sampled reference error, poster agreement, and loop closure.

| Output | Decoded / unique frames | Safe-area min / mean | Seam MAD (0–255 RGB) | Max sampled encode MAD |
| --- | ---: | ---: | ---: | ---: |
| 1280×800 | 414 / 410 | 255 / 255.000000 | 0.000000000 | 0.824830 |
| 720×1280 | 414 / 414 | 255 / 255.000000 | 0.000004340 | 0.734871 |

The source first/last canvases are white. Landscape decodes to exactly white at both ends. The portrait final P-frame has two pixels with a 2/255 residual (six RGB channels); its mean is 254.99999566/255 and seam MAD is 0.00000434/255. The seam threshold is 0.01/255; endpoint tolerance is a maximum 2/255 and mean error below 0.001/255. This is invisible lossy H.264 residue. The lower text-safe areas decode to exactly 255 throughout both videos.

Decoded contact sheets cover 24 times per output, including every component pass, entry, exploded/held pose, contraction/exit and the final frame. First/last/neighbor seam sheets and six full-resolution held poses per layout were visually inspected. All ten catalog components are identifiable, with no busy multi-item collage or baked text.

- [Landscape decoded contact sheet](blender/buildrobots/mission-480/evidence/decoded-landscape-contact-sheet.jpg)
- [Portrait decoded contact sheet](blender/buildrobots/mission-480/evidence/decoded-portrait-contact-sheet.jpg)
- [Landscape loop seam](blender/buildrobots/mission-480/evidence/loop-seam-landscape.jpg)
- [Portrait loop seam](blender/buildrobots/mission-480/evidence/loop-seam-portrait.jpg)
- [Acceptance and exact decode commands](blender/buildrobots/mission-480/evidence/acceptance.json)

## Reproduction

Existing source paths are intentionally explicit and fail on hash mismatch. On Legion with those preserved worktrees available:

```powershell
$python = 'python' # Python 3.12 with NumPy and Pillow; FFmpeg and FFprobe on PATH
& $python blender/buildrobots/mission-480/compose.py preview
# Inspect previews. Encode only in a fresh destination/worktree without the four final media files:
& $python blender/buildrobots/mission-480/compose.py encode
& $python blender/buildrobots/mission-480/validate.py
```

This report covers media generation and validation only. Frontend playback, HTML text placement and hosted resource behavior require integration testing. Intentional clipping occurs only while products enter/leave. Native arm/task/H-frame operational loops are illustrative, not engineering CAD validation.

## Tool/source hashes

| File | SHA256 |
| --- | --- |
| `blender/buildrobots/mission-480/compose.py` | `f3a9156a434f6fe455891384f4b25bc1dadc8773e6e0c99bac9e361762e14202` |
| `blender/buildrobots/mission-480/inspect_sources.py` | `03757166de2b2ed4e9099d3dbb95d5cc6e8249f13d896de0ca65803a1a11d279` |
| `blender/buildrobots/mission-480/validate.py` | `e2e452a7dd817a78e9057a64d13626295018f1e777f5aede26f242e769d26c95` |


The [delivery manifest](blender/buildrobots/mission-480/evidence/handoff-manifest.json) records the SHA256 and byte size of each source, media and validation deliverable. Text files use LF line endings.

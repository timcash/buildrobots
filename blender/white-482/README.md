# White component media, issue #482

This recipe renders the existing native component geometry as RGBA, then composites it over exact white. No color key, brightness threshold, pixel opacity adjustment, rectangular feather or background fade is used. Original scenes and dark hero media are preserved.

## Source changes

- Seven component pairs: remove the gray compositor backplate and route the native Render Layers image directly to output.
- AI chips and batteries: hide only the exact `Studio ground` from camera rays and enable transparent film.
- Rosie and Rosie tasks: also disable camera visibility and the shadow-catcher contribution of the exact `Studio | shadow receiver`. Other ray visibility and the native material remain unchanged.
- H-frame: hide only the exact `Studio ground` from camera rays, retaining its original material and indirect-light interaction. The cell deck, `Recessed deck floor`, fixtures and robots remain visible.
- Desktop presentation captions, rails and callout leaders parented to the scene camera are removed. Hardware markings remain. Each preservation report inventories the exact removed objects.

The source builder compares original and corrected object geometry, animation, sampled visible poses, cameras, lights, materials and render settings, accepts only the documented differences, reopens each new copy, and verifies that the original source hash remains unchanged.

## Rendering and composition

There are 21 scene variants in `scenes-flat`: ten desktop, ten portrait and the original wide H-frame camera used by the mission. `plan.json` specifies 5,248 native frames, including closure checks. Source frame cadence, dimensions, sample counts, camera motion and portrait framing are unchanged. Ray tracing uses OptiX. The source denoiser is retained and runs on the GPU; the CPU-versus-GPU OpenImageDenoise preview comparison retained identical alpha and differed by no more than 1/255 in RGB.

`remote.ps1` starts at most two hidden, BelowNormal Blender workers with four CPU threads each. Each render chunk stops starting new frames after its deadline. Existing jobs are not interrupted. Resume requires a complete RGBA PNG and a matching frame, scene, settings and content-hash receipt. The receipt is published before the final PNG name.

`deliver.py` composites the native straight alpha over white and creates the existing component MP4/JPEG filenames. `compose_mission.py` retains the 414-frame timeline, source crops and entry/expansion/exit motion, using native alpha over a permanent white canvas. Crop-edge alpha must be zero before mission composition proceeds.

## Reproduction

Validated toolchain: Blender 5.1.2 with OptiX on an RTX 5090; FFmpeg/FFprobe 8.1.2 (Gyan full build); Python 3.13.9; NumPy 2.3.4. The recipes and source frames determine the composition; codec/build differences can change encoded byte hashes.

1. Materialize the original sources identified by `audit/scene-audit.json` and the wide H-frame source hash in `make_white.py`.
2. Run Blender in background mode with `make_white.py --sources <source-root> --out <new-scenes-folder> --key <key>` for every key in the plan. Never write over originals.
3. Stage `plan.json`, `render_white.py`, `remote.ps1` and the variants as `scenes/` in a fresh render directory. Run preview frames and inspect them before the final phase.
4. Download completed RGBA masters. Run `deliver.py encode --plan <plan> --frames <final-frames> --out <new-encoded-folder>` and `compose_mission.py encode --frames <final-frames> --out <new-mission-folder>` using Blender's bundled Python and installed FFmpeg.
5. Run `qa.py --plan <plan> --frames <final-frames> --out <encoded-folder> --reference <original-media> --mission <mission-folder>`. Inspect contact sheets and full-resolution frames, then record a hash-bound visual review.
6. Only after QA and visual review pass, `deliver.py install --out <encoded-folder> --site <isolated-site> --mission <mission-folder>` replaces the existing 66 light-media files. It does not deploy or change frontend metadata.

All FFmpeg codec and filter workers and NumPy math pools are capped at four threads. Full QA checks every decoded frame, codec, cadence, duration, dimensions, fast start, alpha-defined white background, native-master content agreement, loop closure and poster agreement. Mission QA also compares every encoded frame with its recomposed reference.

Selected small-rendition quality improvements are recorded in `encoding-overrides.json` and `encoding-quality-comparison.json`. The bounded CRF 24, 23, 22 sweep selects the first passing candidate within the original source-master byte budget, while retaining the product-error ceiling of 4. Native samples, geometry and motion are unchanged. `verify_frames.py` verifies native receipt/content identities; `verify_resize.py` confirms the sparse mission resize matches the original dense Lanczos result exactly.

The native canvas is exactly RGB 255 white. Lossy H.264 validation allows at most 0.001% of truly empty backdrop samples to differ by more than 2/255; hardware boundaries are measured separately against the native encode reference. Whole-frame mean absolute error is at most 3, component product error at most 4, native loop closure at most 0.5 and poster error below 3. Mission uses the stricter raw-composition reference with product error at most 5, safe-area and blank endpoint minima at least 253, and seam error at most 0.01. These are validation criteria, not pixel modifications.

Current file hashes and integration metadata are generated only after final validation. Prior component and mission-480 records describe historical originals, not the new white-media bytes.

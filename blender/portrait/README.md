# Native homepage portraits — issue 478

Nine 720×1280 native Blender remakes live in `scenes/<id>/<id>-portrait.blend`.
These are new editable scenes; `../components/` and desktop media are unchanged.
The tenth native portrait is the separately reviewed H-frame source in
`../components/h-frame/h-frame-portrait.blend`, integrated by a normal merge.
Its scene/framing/media checks remain with that source.

`scenes/<id>/framing.json` identifies the original packed source by SHA-256 and
records projected bounds checked at **every frame plus the closure frame**.
The servo uses a rolled camera. The three task stations move along the studio
floor into a vertical composition, preserving each arm, fixture, tool and
effect. Other models retain their native placement. Model geometry stays in
x=6–94%, y=40–94% (Blender bottom-up coordinates). The lower area is reserved
for readable HTML text. Landscape camera captions are removed from the remakes;
the original sources retain them. No video is cropped or stretched.

The film transparency and original compositor are preserved. Bounding excludes
the large studio shadow receiver, not the product. Empty axis-highlight curves
are checked using their visible tessellation, avoiding Blender's placeholder
bounding cube. `verify_native.py` compares geometry, materials, native local
animation poses, packed dependencies, dimensions and timing with the originals.

From the repository root:

```powershell
& $env:BLENDER -b --disable-autoexec --python-exit-code 1 --python blender/buildrobots/portrait/render_portrait.py -- --root blender/buildrobots --out <new-output-directory> --phase prepare
& $env:BLENDER -b --disable-autoexec --python-exit-code 1 --python blender/buildrobots/portrait/render_portrait.py -- --root blender/buildrobots --out <output-directory> --phase preview --device CPU
# Inspect the four preview PNGs per scene before rendering final frames.
```

The production render ran in `C:/amr-render/mobile-hud-478-20261109-r3` (eight
components) and `C:/amr-render/mobile-hud-478-20261109-r5` (final arm, including
the floor marks) on
build-1, Blender 5.1.2 / RTX 5090, Cycles 16 samples with OptiX denoising. It was
one sequential, BelowNormal process using four CPU threads. The explicit
`-ShareGpu` gate permits only the coordinated H-frame jobs and requires at least
8 GiB GPU memory free; it does not stop, change or overwrite their jobs/files.
The earlier r1/r2/r4 experiments remain separate from final deliverables.

```powershell
# On build-1, in a new directory containing the scripts and prepared scenes/:
powershell -NoProfile -File ./run_build1.ps1 -Root <task-directory> -Phase final -ShareGpu
# Download only final masters, scene metadata and selected verification PNGs.
python blender/buildrobots/portrait/optimize.py --masters <downloaded-scenes> --site buildrobots/v1
```

The bundled Blender FFmpeg first encodes the PNG masters. Legion re-encodes
silent H.264/yuv420p at CRF 22, slow preset and MP4 fast-start, retaining the
original 24 fps, duration and frame count. Posters show the two-thirds pose,
revealing the exploded components even when reduced motion leaves videos still.
`optimize.py` probes and decodes **every encoded frame**, verifies motion and the
mobile byte budget, and updates only the nine portrait manifest entries.

Run the source comparison through the repository CLI:

```powershell
./rosie.ps1 buildrobots v1 test --filter "28. Native portrait source validation"
```

Final site QA, exact artifact paths and the final H-frame integration are
recorded in `buildrobots/v1/MOBILE-HUD-478.md`.

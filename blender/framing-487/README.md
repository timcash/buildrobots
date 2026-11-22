# Mission component framing, issue #487 (edition r2)

These scripts recompose the homepage's fast multi-component mission, separately
for portrait (720×1280) and landscape (1280×800), from real Blender RGBA renders
only. They keep all 414 output frames, 24 fps, 17.25 s, the 4× source indices,
and the #480 entry, expansion and exit motion. There is no stretched or cropped
movie, no image rotation, no colour key and no recolouring.

## Sources

- **Portrait H-frame:** `make_portrait_camera.py` opens the hash-verified white
  #482 mission scene. It saves
  `scenes-portrait/h-frame/h-frame-mission-portrait-white.blend` with one added
  static orthographic "Portrait whole-cell camera" (azimuth 280°, elevation 45°)
  and nothing else changed. The camera is fitted to evaluated vertices of the
  whole cell (deck, positioner, H-frame, both arms, stands) over every mission
  frame, with a 3.5% margin. `provenance/portrait-camera.json` records the camera
  and the predicted pixel box per frame. build-1 rendered it with
  `../white-482/render_white.py` (byte-identical, so receipts carry the reviewed
  script hash) through `build1_render.ps1`, packaged by `prepare_portrait_build1.py`.
  See `provenance/build1-portrait-render.json`.
- **All other tiles** reuse the first pass's verified native caches of the #482
  build-1 masters. Each cache hash is checked against the first-pass
  `sources.json` (SHA256 `493f6227…3898`).
  - Landscape is unchanged.
  - Portrait uses the higher-resolution desktop renders for the servomotor,
    reducer, drive and camera.
  - Portrait stacks the desktop arms-at-work render's three workstations
    vertically. They are separated by empty alpha in every frame (checked), and
    their order matches the native portrait camera's own stack.

## Composition and QA

- `compose.py analyze` verifies every source and writes `sources.json`.
- `compose.py preview|encode` places each component on its alpha union through
  motion. Placements never exceed 1.0× native pixels. Portrait pairs share the
  band so that both reach the same fraction of their best solo fit.
- Products stay inside y < 992 in portrait and y < 520 in landscape.
- Encoding uses H.264 High yuv420p, CRF 18 in portrait and CRF 15 in landscape
  (see `provenance/encoding-sweep.json`), with a two-second GOP, a keyframe at
  frame 413 and fast-start.
- Every held pose is counted for clipping, and any clip stops the run.

`validate.py` decodes every frame of both movies and checks them against the
native-alpha reference. It covers cadence, fast-start, budgets (4 / 5.5 MiB),
seam, poster and the lower canvas. It measures occupancy and clipping from
decoded pixels (luma < 245 inside each component's tile). The "before"
comparison (`before482`) is not a decoded video. It is an uncompressed #482
frame rebuilt from the same caches with the #482 crop, slot and fit, at the
same output frame index, and measured the same way.
`install.py` replaces the four public assets only if they hold known bytes (#482
or the site's current manifest). It then writes `src/data/mission-media.json`
and copies provenance and evidence here.

## Reproduce on Legion

Use Blender 5.1's bundled Python with NumPy and FFmpeg 8.1.2 on PATH (four
threads everywhere; layouts are encoded one at a time). Run from the repository
root:

```powershell
$taskPython = 'C:/Program Files/Blender Foundation/Blender 5.1/5.1/python/bin/python.exe'
$evidence = 'buildrobots/v1/.render/component-framing-487'
& $taskPython blender/buildrobots/framing-487/compose.py analyze --reuse "$evidence/media-v2" --portrait-hframe "$evidence/portrait-package-r1/final-returned/final/h-frame-mission-portrait" --out "$evidence/media-v3"
& $taskPython blender/buildrobots/framing-487/compose.py preview --out "$evidence/media-v3"
foreach ($layout in 'portrait', 'landscape') {
  & $taskPython blender/buildrobots/framing-487/compose.py encode --layout $layout --out "$evidence/media-v3"
  & $taskPython blender/buildrobots/framing-487/validate.py --layout $layout --reuse "$evidence/media-v2" --out "$evidence/media-v3"
}
& $taskPython blender/buildrobots/framing-487/install.py --out "$evidence/media-v3" --site buildrobots/v1
```

Run `validate.py` from this folder, or with this folder on `PYTHONPATH`, so that
it can import `compose`. The scene is rebuilt with
`blender -b --factory-startup --disable-autoexec <white mission scene> --python make_portrait_camera.py`;
the builder refuses to overwrite an existing variant. Native frame caches and
packages stay under the ignored `.render` folder.

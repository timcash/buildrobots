# War Machine animated cell

Open `war-machine.blend` in Blender 5.1 or newer and press **Space** to play.
The active scene is `22 - War Machine ISO`, based on model #22 in the asset
catalog. The original starter scene is retained separately inside the file.

The native joint hierarchy and single slotted action animate both Rosie 1400
arms, J7/J8/J9, clamps, loader jaws, workpieces, growing weld beads, and the
welding arc. The original website MIG torch, copper nozzle, and electrode are
parented to the welder flange. No external files, add-ons, or Python handlers
are required for playback.

- Frames: **1–2211**, approximately 24 fps.
- Full loop: **92.09956808164611 seconds**, two alternating production cycles.
- Rig: **38** editable controls; controls live in the `ANIMATION` collection.
- Motion: `advanced-metal-research/amr-cad-work/war-machine-enclosure/anim/cycle.js`,
  the same deterministic planner used by `amr-website`.
- Torch: `advanced-metal-research/amr-website/assets/model/torch-mig.bin`,
  source blob `56077af379e40a1c1effd2e580bc635fac7175e8`.
- Checked ten motion samples against the planner; full-loop transforms match
  exactly. The torch TCP also matches the animated arc across both cycles.

The `.blend` is tracked with the repository's existing Git LFS rule. It is
authoring source, kept outside the website's `public/` and production bundle.
The template-style local deployment bundle includes it under `blender/`.

The main website loads only `public/models/war-machine.glb`, exported from this
exact file. It contains one synchronized, repeating animation for the full
92.099568-second production loop, including the MIG welding head. The globe,
campus and separate component models are excluded from the production bundle.
`web-model.json` records the native source and browser export checksums.

To regenerate from the project directory using Blender 5.1:

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe' --background --disable-autoexec blender/war-machine.blend --python blender/export_web.py
```

The exporter selects the War Machine scene, compresses mesh geometry with
Draco, and normalizes exported timestamps to the native loop. It never saves
changes to the `.blend`. The regular website build uses the checked-in export
and needs no Blender installation.

## Landing hero camera

The published landing videos are the `--hero` takes (render times, sizes and
the measured J9 sweep are in [ASSET-SOURCES.md](../ASSET-SOURCES.md)).
`scifi_weld.py --hero` renders the landing background over the same loop
window as `--loop` (source frames 601-1706, 553 frames at step 2, 24 fps,
23.04 s), with the same lighting, haze, glare and exposure. The camera
differs, and by default the hero renders without the enclosure: the frame,
panels, dividing screen, windows, roof, doors and guarding, plus the cable
trays and fume hood, the services cabinet, the scanners and the operator
console with its pendant are hidden for the render (`--hide-cell`, implied by
`--hero`). What stays is the two six-axis arms, the floor (table and deck), the
H-frame positioner, the parts and the loader's pedestals and stands. Nothing
is removed from the scene and the blend is not saved. Add `--show-cell` to a
`--hero` run to keep the enclosure in. The log prints a `HIDE CELL` line per
hidden object, their total, and `CELL hidden` or `CELL shown`. Hiding the cell
leaves the camera path, lighting, haze box, exposure, J9 check, frame range and
output names as they are. `--hide-cell` also works with `--loop`, `--probe` and
the `FRAMINGS` shots, which still show the cell unless asked.

The camera beats:

- 0-1 s: holds a close-up of the live weld at 85 mm, f/2.8 (70 mm in
  portrait). It aims a third of the way from the arc to the copper nozzle, read
  from the scene at frame 601, so the arc, wire and nozzle tip share the
  shallow focus.
- 1-9 s: dollies and zooms out while seam 2 finishes, reaching a 30 mm wide
  of the whole cell (26 mm in portrait) aimed at the J9 pivot.
- 9-10.5 s: orbits slowly while J9 turns the H-frame 180 degrees. This is the
  cell's own station swap, so nothing is added to the animation: an extra spin
  would pull the workpiece out from under the torch and break the loop's
  symmetry. The script measures J9, J7 and J8 across the window and prints
  them (`POSITIONER ...`). It refuses to render if J9 turns less than 150
  degrees.
- 10.5-21 s: medium hero angles from the other side while seam 1 is welded,
  then the rotisserie rolls 90 degrees.
- 21-23 s: eases back into the opening close-up as the arc strikes again.

Beats are listed in `HERO` in `scifi_weld.py`, with separate landscape and
portrait sets. They run through a periodic monotone spline, so the camera
never overshoots a beat and the last frame meets the first with the same pose
and zero velocity. Every pose is baked per frame, and the haze box is enlarged
to enclose the whole camera path at the same density.

Renders go to `buildrobots/v1/.render/`, which Git ignores. `scifi_weld.py`
refuses an `--out` under `public/`; only `encode_landing.py` writes there. No
script saves `war-machine.blend`.

From the repository root, first render probe stills (first frame, end of the
hold, mid swap, middle, last) in both formats and check them:

```powershell
$blender = 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe'
& $blender --background --disable-autoexec buildrobots/v1/blender/war-machine.blend `
    --python buildrobots/v1/blender/scifi_weld.py -- --hero --res 1280 `
    --engine BLENDER_EEVEE --probe 601,650,1070,1153,1705 `
    --out buildrobots/v1/.render/hero-probe-desktop
& $blender --background --disable-autoexec buildrobots/v1/blender/war-machine.blend `
    --python buildrobots/v1/blender/scifi_weld.py -- --hero --portrait --res 1280 `
    --engine BLENDER_EEVEE --probe 601,650,1070,1153,1705 `
    --out buildrobots/v1/.render/hero-probe-portrait
```

Then render both takes and encode them into `public/media`:

```powershell
& $blender --background --disable-autoexec buildrobots/v1/blender/war-machine.blend `
    --python buildrobots/v1/blender/scifi_weld.py -- --hero --step 2 --res 1280 `
    --engine BLENDER_EEVEE --out buildrobots/v1/.render/hero-desktop
& $blender --background --disable-autoexec buildrobots/v1/blender/war-machine.blend `
    --python buildrobots/v1/blender/scifi_weld.py -- --hero --portrait --step 2 `
    --res 1280 --engine BLENDER_EEVEE --out buildrobots/v1/.render/hero-portrait
& $blender --background --factory-startup `
    --python buildrobots/v1/blender/encode_landing.py -- `
    --desktop buildrobots/v1/.render/hero-desktop `
    --portrait buildrobots/v1/.render/hero-portrait `
    --out buildrobots/v1/public/media --ffmpeg ffmpeg.exe
```

`encode_landing.py` also runs under a standalone Python with the same
arguments. It checks that all 553 frames exist in each folder before it
writes either MP4 or poster. `--loop` and the `FRAMINGS` shots still work as
before.

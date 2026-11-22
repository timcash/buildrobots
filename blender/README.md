# buildrobots.us Blender sources

Every Blender scene behind a render or model on buildrobots.us, gathered in
one place (issue #460). Original gathered files are byte-identical copies and remain preserved.
The H-frame remake adds a new camera edit, scripts and validation evidence;
its updated README and catalog describe the current loop. `MANIFEST.json` records each file's origin, role, size and SHA-256,
and `SHA256SUMS` lists the same hashes. `.blend` files use the repository's
Git LFS rule, so run `git lfs pull` before opening them.

## Layout

| Path | Contents | Origin |
| --- | --- | --- |
| `components/<id>/` | Ten component and assembly scenes, with their build script, `verify.py`, README and licenses | `timcash/buildrobots` `blender/<id>/` |
| `component-renders/` | build-1 render, encode and validation scripts, plus the evidence for the AI-chip and battery renders | `timcash/buildrobots` `blender/component-renders/` and `renders/{ai-chips,batteries}/validation/*.json` |
| `war-machine/war-machine.blend` | The animated War Machine cell | `buildrobots/v1/blender/war-machine.blend` (same LFS object) |

The original copied READMEs are verbatim except the updated H-frame README. Their relative links and repository-root
commands refer to the `timcash/buildrobots` checkout, where the render
masters live. The War Machine tooling (`scifi_weld.py`, `weld_look.py`,
`export_web.py`, `encode_landing.py`, `verify.py`, `model.json`) stays in
`buildrobots/v1/blender/`, the directory that the website build uses.

## Website map

| Site use | Scene | Web media |
| --- | --- | --- |
| Homepage hero (dark welding loop) | `war-machine/war-machine.blend` via `scifi_weld.py --hero` | `media/war-machine-welding*.mp4`, `war-machine-poster*.jpg` |
| `/tour/` 3D cell | `war-machine/war-machine.blend` via `export_web.py` | `models/war-machine.glb` |
| Component: servomotor | `components/servomotor/servomotor.blend` | `media/component-servomotor-*` |
| Component: strain-wave reducer | `components/reducer/reducer.blend` | `media/component-reducer-*` |
| Component: EtherCAT servo drive | `components/ethercat-servo-drive/ethercat-servo-drive.blend` | `media/component-ethercat-servo-drive-*` |
| Component: industrial camera | `components/industrial-camera/industrial-camera.blend` | `media/component-industrial-camera-*` |
| Component: fiber laser | `components/industrial-fiber-laser/industrial-fiber-laser.blend` | `media/component-industrial-fiber-laser-*` |
| Component: AI chips | `components/ai-chips/ai-chips-loop.blend` | `media/component-ai-chips-*` |
| Component: battery pack | `components/batteries/batteries.blend` | `media/component-batteries-*` |
| Assembly: Rosie arm | `components/rosie/rosie.blend` | `media/component-rosie-*` |
| Assembly: Rosie at work | `components/rosie-tasks/rosie-tasks.blend` | `media/component-rosie-tasks-*` |
| Assembly: H-frame cell, current production loop | `components/h-frame/h-frame-loop.blend` | `media/component-h-frame-{small,large}.*`, `media/h-frame-loop.mp4`, `h-frame-poster.jpg` |
| Assembly: H-frame native portrait for mobile HUD | `components/h-frame/h-frame-portrait.blend` | `media/component-h-frame-portrait.{mp4,jpg}` |

For each original component, the master render in the buildrobots repository matches
the master SHA-256 in `buildrobots/v1/src/data/component-media.json`.

`components/ai-chips/ai-chips.blend` and `create_ai_chips.py` are the preserved
originals that `create_scene.py` turns into `ai-chips-loop.blend`. Only
`ai-chips-loop.blend` was rendered. `h-frame.blend` is built from
`war-machine.blend` by `components/h-frame/create_scene.py`. The preserved
source produces `h-frame-loop.blend` through `create_loop.py`; its current
master is `buildrobots/v1/public/media/h-frame-loop.mp4`. H-frame validation
evidence (including LFS images and seam clip) is in
`component-renders/render-validation/h-frame/`. Full PNG sequences stay on
build-1, as recorded in that folder's completion manifest.

## Not gathered

`MANIFEST.json` (`not_copied`) lists each of these with its hash:

- **Original generated output:** render masters, GIFs, posters, contact sheets and
  master frames stay in the buildrobots repository. Full frame sequences stay
  on build-1.
- **Backups:** `*.blend1` saves.
- **Duplicates:** agent scratch copies and the local deploy-bundle copy of
  `war-machine.blend`.
- **Historical:** the 2026-11-05 Deploy Robotic-era prototypes (`servo_motor`,
  `reducer`, `servo_drive`, `industrial_camera`, `fiber_laser`), superseded by
  the scenes here and not used by the site.

**Known gap:** `public/models/catalog/open-containers.glb`, a retained tour
reference that is not loaded in production, was adapted in Blender from
`factory-v1.glb`. No adapting `.blend` was found. `blender/v1/factory/` is a
likely upstream, but it is unverified.

## Verify

```powershell
python blender/buildrobots/verify_sources.py
python blender/buildrobots/verify_sources.py --blender 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe'
```

The first command checks every hash. It accepts an LFS pointer only when the
pointer's oid matches, and reports pointers separately. The second also opens
each real scene read-only with `--disable-autoexec`. It runs `check_blend.py`,
which fails on linked libraries or missing external files, and then the
scene's own verify script. Nothing is saved or rendered.

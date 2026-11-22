# Retained source assets

## Mission framing edition (#487)

The mission's four `mission-components-4x*` files come from
[`framing-487`](../../blender/buildrobots/framing-487/README.md) (edition
`component-framing-487-r2`). Component sections continue to use the #482 media
described below.

- **Portrait H-frame:** a fresh native render on build-1 (Blender 5.1.2, Cycles
  OptiX) of a new editable scene variant,
  `framing-487/scenes-portrait/h-frame/h-frame-mission-portrait-white.blend`. It
  is the white #482 mission scene with one added static orthographic camera
  (azimuth 280°, elevation 45°), so the whole cell's long axis reads vertically.
  There are 138 frames at native 601 + 8k, 900×1260, each with its receipt.
- **Everything else:** the hash-verified native #482 build-1 RGBA masters.
  Portrait uses the higher-resolution desktop renders for the servomotor,
  reducer, drive and camera. Its arms-at-work pass stacks the desktop render's
  three separate workstations vertically, as the native portrait camera arranges
  them, at 1.7× its resolution.
- **Fitting:** each component fits its complete alpha bounds through all its
  motion. Portrait pairs share the band so that both reach the same fraction of
  their best solo fit. Native pixels are never enlarged.
- **Layouts:** portrait (720×1280, products band y < 992) and landscape
  (1280×800, band y < 520) are composed independently. Both keep 414 frames,
  24 fps, 17.25 seconds and the original 4× sequence. There is no movie crop,
  stretch or rotation.

The current hashes, dimensions, sizes, bands, CRF and budgets are in
`src/data/mission-media.json`. A measured sweep chose CRF 18 portrait and CRF 15
landscape (`framing-487/provenance/encoding-sweep.json`): 3.6 MiB and 5.0 MiB,
under the 4 MiB and 5.5 MiB limits, with no visible difference from CRF 15/13.
Posters remain decoded frame 30. `framing-487/provenance/` records scene, receipt
and cache hashes, all-frame geometry, and decoded-pixel occupancy and clipping.
It also records full-decode reference QA (`validation.json`) and the build-1
render record (`build1-portrait-render.json`). The #482 mission hashes below
describe the prior edition.

## White-background media (#482)

The ten component sections (and, until #487, the mission clip) on the homepage use native
Blender renders composited over permanent, exact white (RGB 255) using each
render's own alpha. The page sets the same white behind them, so the clip reads
as the section's background. These are illustrative animations, not footage of
physical equipment.

**Composition.** Each frame is rendered as RGBA and composited once, with
straight alpha in display space, the way a browser draws a transparent image on
a white page: `out = C·α + 255·(1 − α)`. Alpha comes only from the Blender
render. No color key, brightness threshold, per-pixel opacity change,
rectangular feather, background fade, gray studio field or translucent wash is
used, and no pixel is classified by its color.

**Source changes.** The original scenes are preserved unchanged (their hashes
are re-verified). Each of the 21 current variants (ten desktop, ten portrait
and the wide H-frame camera used by the mission) is a separate editable copy in
[`scenes-flat/`](../../blender/buildrobots/white-482/scenes-flat/), with these
changes only:

- Seven components: the gray compositor backplate is removed, and the native
  Render Layers image goes straight to the output.
- AI chips and battery pack: only the exact `Studio ground` is hidden from
  camera rays, with transparent film enabled.
- Industrial arm and arms at work: the `Studio | shadow receiver` is also
  hidden from the camera and no longer acts as a shadow catcher. Its other ray
  visibility and native material are unchanged.
- H-frame: only `Studio ground` is hidden from camera rays. It keeps its
  original material and indirect-light interaction; the cell deck, recessed
  deck floor, fixtures and robots stay visible.
- Desktop presentation overlays parented to the scene camera (captions, rails
  and callout leaders: 144 objects in all) are removed; the HTML page now
  carries the titles and explanations. Markings that are part of the modeled
  hardware are kept. The portrait scenes had no such overlays.

Geometry, materials, native part motion, cameras, frame cadence, dimensions,
sample counts and desktop/portrait framing are unchanged. Each variant's
[preservation report](../../blender/buildrobots/white-482/scenes-flat/) lists the
exact removed objects; [`provenance/scenes.json`](../../blender/buildrobots/white-482/provenance/scenes.json)
records every original and current scene path and hash, and
[`validation/original-source-verification.json`](../../blender/buildrobots/white-482/validation/original-source-verification.json)
confirms the originals are unchanged.

**Recipe.** [`blender/buildrobots/white-482/README.md`](../../blender/buildrobots/white-482/README.md)
gives the toolchain (Blender 5.1.2 with OptiX, FFmpeg/FFprobe 8.1.2, Python
3.13.9, NumPy 2.3.4) and the reproduction steps:
[`make_white.py`](../../blender/buildrobots/white-482/make_white.py) builds the
variants, [`plan.json`](../../blender/buildrobots/white-482/plan.json) and
[`render_white.py`](../../blender/buildrobots/white-482/render_white.py) render
them, [`deliver.py`](../../blender/buildrobots/white-482/deliver.py) composites
and encodes the component files,
[`compose_mission.py`](../../blender/buildrobots/white-482/compose_mission.py)
builds the mission clip, and [`qa.py`](../../blender/buildrobots/white-482/qa.py),
[`verify_frames.py`](../../blender/buildrobots/white-482/verify_frames.py) and
[`verify_resize.py`](../../blender/buildrobots/white-482/verify_resize.py)
validate them. Raw rendered frames are a regenerable cache and are not kept.
Codec or build differences can change encoded byte hashes; the recipe and
source frames determine the picture.

**Validation.** [`validation/qa.json`](../../blender/buildrobots/white-482/validation/qa.json)
decodes every frame of all 33 public movies and the nine retained white
masters, checking codec, cadence, duration, dimensions, fast start, the white
background, agreement with the native master, loop closure and posters.
[`validation/visual-review.json`](../../blender/buildrobots/white-482/validation/visual-review.json)
records a hash-bound visual review of the final files, with
[contact sheets](../../blender/buildrobots/white-482/evidence/). The acceptance
criteria (validation thresholds, not pixel edits) are:

- empty backdrop: at most 0.001% of truly empty samples may differ from white
  by more than 2/255 after lossy H.264; hardware edges are measured separately;
- components: whole-frame mean absolute error at most 3, product error at most
  4, native loop closure at most 0.5, poster error below 3;
- mission: product error at most 5 against the raw composition, safe area and
  first/last frames at least 253, seam error at most 0.01.

**Encoding.** The URLs, dimensions, 24 fps cadence, durations and the encoders'
GOP, profile and fast-start settings are unchanged from the earlier pipelines.
Two quality choices differ from those defaults:

- Small renditions: a bounded CRF 24/23/22 sweep picks the first CRF that
  meets the product-error ceiling of 4 within the original master's byte
  budget. The selections, in
  [`encoding-overrides.json`](../../blender/buildrobots/white-482/encoding-overrides.json),
  are CRF 24 for the servomotor, reducer, fiber laser, AI chips and arms at
  work and CRF 23 for the industrial arm. The EtherCAT drive, camera and
  battery keep the default CRF 27; large renditions keep CRF 24, and the H-frame
  keeps its dedicated CRF 20 (small) and 22 (large). The measured
  originals and candidates are in
  [`encoding-quality-comparison.json`](../../blender/buildrobots/white-482/encoding-quality-comparison.json).
- Mission: CRF 13 (landscape) and CRF 15 (portrait) instead of CRF 21, which
  failed the product-error gate; frame 413 is a forced keyframe; and the
  landscape uses an x264 bitrate zone (frames 240-275, ×1.15) across the whole
  arms-at-work sequence. This changes only how the encoder spends bits, not the
  source pixels or composition. Settings are in
  [`mission-encoding-overrides.json`](../../blender/buildrobots/white-482/mission-encoding-overrides.json)
  and the measured comparison in
  [`mission-encoding-quality-comparison.json`](../../blender/buildrobots/white-482/mission-encoding-quality-comparison.json).
  Both encodes remain within the reviewed 4 MiB and 2.5 MiB budgets.

**Posters.** Desktop small/large posters and the H-frame posters are the first
frame, matching the start of the loop. The nine native portraits keep their
two-thirds exploded-pose poster. The mission posters are encoded frame 30.

**Masters.** The nine non-H-frame `master` records in
`src/data/component-media.json` keep the **original** source masters' paths,
hashes and metadata (for example AI chips `c6848999…` and battery `773c3edc…`);
they are provenance and are not relabelled as the new renders. The nine current
white desktop masters are kept outside the public site, as reproducible
provenance rather than downloads, at
[`white-482/masters/`](../../blender/buildrobots/white-482/masters/) and recorded in
[`provenance/white-render-masters.json`](../../blender/buildrobots/white-482/provenance/white-render-masters.json).
The H-frame master is shipped at `public/media/h-frame-loop.mp4` (with
`h-frame-poster.jpg`), so its `master` record describes the new white bytes.
Every rendition record in the manifest describes the current shipped file, with
its video and poster hash; unit tests check each one.

**Mission.** The mission keeps its 414-frame, 24 fps timeline at four times the
source speed, its source crops and its entry, expansion and exit motion,
composited with native alpha on a permanent white canvas; its lower text-safe
area is white. Crop-edge alpha is checked to be zero before composition
([`validation/mission/crop-edge-validation.json`](../../blender/buildrobots/white-482/validation/mission/crop-edge-validation.json),
[`provenance/mission-composition.json`](../../blender/buildrobots/white-482/provenance/mission-composition.json)).
The #482 mission files (superseded by #487 above; kept as history):

| File | Size | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `public/media/mission-components-4x.mp4` | 1280×800 | 4,145,346 | `7171917eab97fc4afc4f72b59e671f3819f58cf1f1ad104bef4316cdb95176d7` |
| `public/media/mission-components-4x-portrait.mp4` | 720×1280 | 2,333,722 | `1b315408d830aa78ba10bd67943ea42c3a0313a9f1f23ca9f1ace443f09ec856` |
| `public/media/mission-components-4x.jpg` | 1280×800 poster | 60,102 | `1fbfb979b34f48d7b68b72389a78340c2a92d59e2a054abdb718fa187ed52a1b` |
| `public/media/mission-components-4x-portrait.jpg` | 720×1280 poster | 42,801 | `79f108fc900c5598760410f2501c960b81a30580a134c86a7ff9b9451dc73b1a` |

Both clips are 17.25 s (414 frames at 24 fps), H.264 High yuv420p, fast-start
and silent. The current component files' hashes and sizes are in
`src/data/component-media.json`; [`media-entry-updates.json`](../../blender/buildrobots/white-482/media-entry-updates.json)
and [`publication-allowlist.json`](../../blender/buildrobots/white-482/publication-allowlist.json)
record the full measured metadata and the exact files of this edition.

**Caveats.** The renders are illustrative; the battery pack remains an original
illustrative model, not to scale. Removing the presentation overlays does not
remove markings that are part of the modeled hardware. H.264 is lossy, so the
white background is exact in the composited source and within the 2/255
tolerance above after encoding. Re-running the recipe with another FFmpeg or
x264 build can produce different encoded bytes from the same frames. The dark
hero clip is unchanged.

The sections below describe the **original sources and earlier editions**. They
remain accurate provenance, but their file hashes and descriptions of gray
grounds, washes or baked captions do not describe the files now at these URLs.

## Historical mission edition (#480), superseded by #482

The first mission edition played one light-ground animation of all ten
components: the seven components (servomotor through battery pack) expand and
reassemble from their native exploded views, and the industrial arm, arms at
work and H-frame cell enter, expand, contract and leave as whole objects, at
four times the source speed. Its sources, render records and validation are in
[`../../blender/buildrobots/mission-480/`](../../blender/buildrobots/mission-480/)
and [`MISSION-VIDEO-480.md`](../../MISSION-VIDEO-480.md); the white #482 edition
keeps its timeline and crops.

The #480 files, which **no longer** match the files at these URLs:

| File (historical #480 bytes) | Size | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `mission-components-4x.mp4` | 1280×800 | 1,626,151 | `e5c2d6948fc502d50baa589845004b6458893d1609bec98291d436cc20486f8c` |
| `mission-components-4x-portrait.mp4` | 720×1280 | 1,183,888 | `3df5f4c1d7ea7a8eb81bdf2528a07bee4b125367d07c845f112447f9f7515d57` |
| `mission-components-4x.jpg` | 1280×800 poster | 59,508 | `03466aa6eb2ab56fa6fd346979848a752d63c6b6787c1ca309ad613e6c849d84` |
| `mission-components-4x-portrait.jpg` | 720×1280 poster | 43,796 | `c781aba7826e542385c287cdb1085df09e272f6bebd68dcd9bdccb810a9d6095` |

That edition placed the products on a shared gray studio field with soft
edges, and the page of that time laid the mission copy over the moving products
under a translucent white wash. Both are historical: the #482 clip is composed
on white, and the page places the copy on white space beside the products.

## Original-source provenance and historical prior encodes (component renders)

This section records where the **original** component sources and masters came
from. Their master hashes remain in `src/data/component-media.json` as
provenance. The small/large encode sizes in the table below are those of the
earlier gray-ground encodes, not the current white files.

The component sections on the homepage (formerly `/components/`, which now
forwards there) were first built from web encodes of the finished Blender loops
in the public [timcash/buildrobots](https://github.com/timcash/buildrobots)
repository. The editable scenes are in `blender/<id>/` and the MP4 masters in
`renders/<id>/<id>-loop.mp4`. Eight masters were copied from a local checkout
at commit `cb6bf35a080c25a9393e80e03ce225529bde3770` (branch
`codex/ethercat-servo-drive`). Seven of those renders are on upstream `main`.
The EtherCAT drive render is only on that branch
([buildrobots#8](https://github.com/timcash/buildrobots/issues/8)), and its
slide links to that issue instead of a `main` path. During implementation,
neither the local source checkout nor GitHub could be read, so upstream
`main` was not rechecked for newer renders.

The AI-chip and battery renders are newer and are **not from that commit**.
They were rendered on build-1 with Blender 5.1.2 (Cycles/OptiX, RTX 5090).
Their editable scenes are `blender/ai-chips/ai-chips-loop.blend` and
`blender/batteries/batteries.blend` in the asset repository. When the page was
first built, neither had been committed upstream, so the original records
pointed to the upstream issues
([buildrobots#9](https://github.com/timcash/buildrobots/issues/9),
[buildrobots#10](https://github.com/timcash/buildrobots/issues/10)) rather
than to upstream paths. Copies of both scenes are now in this repository at
[`blender/buildrobots/components/`](../../blender/buildrobots/components/), with
their original render records in
[`component-renders/render-validation/`](../../blender/buildrobots/component-renders/render-validation/);
the #482 variants were built from those copies. The page itself links to no
source files. Both original loops are 240 frames at
24 fps, checked for full decode, visible motion and loop closure. The battery
is an original illustrative model, not supplier CAD. Its original desktop
render carried an "Illustrative / not to scale" caption; that presentation
caption was removed in #482, and the page's own copy says the pack is
illustrative and not to scale. The slide makes no rating, chemistry, safety or
origin claims.

| Slide | Upstream render | Original master (H.264, 24 fps) | Master SHA-256 | Historical small / large encode |
| --- | --- | --- | --- | --- |
| Servomotor | `renders/servomotor/` (main) | 1280×1024, 9 s, 2.39 MB | `2d50b618…` | 720×576 0.32 MB / 1280×1024 1.22 MB |
| Strain-wave reducer | `renders/reducer/` (main) | 1280×1024, 10 s, 3.58 MB | `ccfc070e…` | 720×576 0.40 MB / 1280×1024 1.60 MB |
| EtherCAT servo drive | `renders/ethercat-servo-drive/` (branch only) | 1280×1024, 10 s, 3.65 MB | `cc6e9790…` | 720×576 0.39 MB / 1280×1024 1.49 MB |
| Industrial camera | `renders/industrial-camera/` (main) | 1280×1024, 10 s, 3.76 MB | `33dd2023…` | 720×576 0.38 MB / 1280×1024 1.51 MB |
| Industrial fiber laser | `renders/industrial-fiber-laser/` (main) | 1280×1024, 10 s, 4.42 MB | `fdf4a15b…` | 720×576 0.40 MB / 1280×1024 1.73 MB |
| AI chips | `renders/ai-chips/` (build-1 render, not upstream at the time) | 1280×1024, 10 s, 2.19 MB | `c6848999…` | 720×576 0.22 MB / 1280×1024 0.76 MB |
| Battery pack (illustrative) | `renders/batteries/` (build-1 render, not upstream at the time) | 1280×1024, 10 s, 1.21 MB | `773c3edc…` | 720×576 0.16 MB / 1280×1024 0.48 MB |
| Rosie 1400 arm (assembly) | `renders/rosie/` (main) | 1280×960, 8 s, 1.47 MB | `9337e162…` | 720×540 0.13 MB / 1280×960 0.53 MB |
| Rosie at work (assembly) | `renders/rosie-tasks/` (main) | 1440×512, 6 s, 1.51 MB | `1896cf79…` | 720×256 0.11 MB / 1280×456 0.38 MB |
| H-frame welding cell (assembly) | `blender/buildrobots/components/h-frame/h-frame-loop.blend` (task #476, build-1 OptiX) | 1280 x 720, 23.04 s, 7.16 MB (#476 edition; the shipped #482 master differs) | `f4850a5b...` | 720 x 406 2.03 MB / 1280 x 720 3.60 MB |

The full hashes of every original non-H-frame master, and of every current
rendition, poster and the shipped H-frame master, are in
`src/data/component-media.json`. The prior encodes' hashes are in
[`white-482/provenance/historical-component-media.json`](../../blender/buildrobots/white-482/provenance/historical-component-media.json).
Unit tests check that each shipped file matches that manifest, is a fast-start
H.264 MP4 or a JPEG rather than a Git LFS pointer, and keeps the source's
aspect ratio, duration and 24 fps cadence.

The upstream `*-slides.gif` previews and the supplied PNG posters are not
used; the posters are regenerated from the encodes (see **Posters** above).

**Original encoding pipeline.** The original component masters stay outside the
site. The retained H-frame canonical MP4/poster URLs are an explicit exception:
the MP4 is the current master, hash-checked against the manifest. The homepage
automatically loads only component renditions. H-frame was regenerated locally
for task #476; it is not the old upstream render. Its original scripts and provenance
are in `blender/buildrobots/components/h-frame/` and
`blender/buildrobots/component-renders/render-validation/h-frame/`.

For the original components, only the derivatives are
written to `public/media/component-*`, which Git LFS stores like the rest of
`public/media/`. `scripts/encode-components.mjs` encodes from the original
gray-ground masters, so it reproduces the historical encodes, not the current
white files: do not run it for the ten existing components, whose current files
come from the #482 recipe above (which reuses its encoder settings). To add a
new finished render, copy
`renders/<id>/<id>-loop.mp4` under `.render/components-source/renders/`, add
the id to `scripts/encode-components.mjs` and a slide to
`src/components-data.ts`, then run:

```sh
node scripts/encode-components.mjs --ffmpeg=/path/to/ffmpeg --ffprobe=/path/to/ffprobe
```

The script preserves H-frame files and its existing manifest entry; only the
dedicated H-frame encoder updates those. For the other nine components, it
writes two silent renditions per render and regenerates
`src/data/component-media.json`:

- **small**: up to 720 px wide, CRF 27, for phone-width frames.
- **large**: up to 1280 px wide, CRF 24, for frames 560 CSS px or wider.

Both use H.264 High@4.0, yuv420p, `+faststart`, and a 2-second GOP at the
source frame rate. The script also writes a first-frame JPEG poster for each
size, so the still matches the start of the loop. H-frame uses its dedicated encoder at CRF 20 (small) and 22 (large)
to satisfy the decoded seam threshold. Its reviewed download budgets are
2.5 MiB (small), 4 MiB (large) and 10 MiB (canonical master), enforced by
unit tests. This deliberately prioritized the detailed fixture and smooth seam
(about 705 kbps for phones and 1.25 Mbps for desktop in the #476 edition). The
current byte counts and bit rates are in `src/data/component-media.json`.

## Tour and retained sources

The interactive tour loads **one 3D asset**, `public/models/war-machine.glb`, exported
from `blender/war-machine.blend` by `blender/export_web.py`. The 92.099568-second
native animation comes from the same AMR cycle planner as
[advancedmetalresearch.com](https://advancedmetalresearch.com/), with both arms,
positioner, gripper, clamps, workpieces, beads, arc, and the original MIG head.
`blender/web-model.json` records checksums and export details. The prior globe,
campus and standalone component sources below are retained for reference;
their public model files are excluded from production output and never loaded
by the tour.

Adapted at the owner's request from `timcash/deployrobotic`, commit `833a7b8bf4eb8c0fbf4e69d3dc13cf7f93130c8c`. Its full asset history remains in `C:/Users/timca/deployrobotic/docs/assets.md` and in the source repository. This adaptation does not change those asset licenses or provenance.

- `public/models/catalog/open-containers.glb` and its provenance: the existing Blender cutaway container row. The front row is rebuilt with power, AI, materials, and controls modules; sixteen simple shells complete the twenty-container yard.
- `public/models/rosie/links.glb`, provenance, and `src/models/data/rosie-kinematics.json`: the existing Rosie geometry and measured URDF joint hierarchy. It is posed through those same joint transforms.
- `src/models/data/weld-program.json`: the source's recorded simulation path. It animates the two-arm stop; it does not control hardware.
- `public/components/models/*.bin` and `src/models/data/component-drawings.json`: the six quantized CAD cutaways for generator, AI accelerator, servo motor, EtherCAT drive, fiber laser, and industrial camera. Their manifest sizes are checked before release.
- `src/models/`: retained TypeScript geometry for the AI racks, raw metal storage, robot hierarchy, servo, harmonic reducer, laser head, and overhead camera. The old container product code and source scene/navigation/editor systems are excluded.
- `src/line-drawing.ts`: a smaller drawing renderer adapted from the source's edge/silhouette approach, with depth-only occlusion, enclosure cutaways, and a closed-mesh check before adding silhouettes.
- `src/data/land.h3.json`: the source's 11,216 H3 land cells, originally from the owner's Gradient CLI globe. `china.geojson.json` and `states.geojson.json` retain the source geographic boundaries; the latter comes from Census 2024 generalized state boundaries.
- `public/data/*-site-map.json` and provenance: source Mojave and Salt Lake screening maps, based on Census TIGER roads/rail, OurAirports runway data, and Natural Earth lake data. The maps identify study cells, not acquired parcels.
- `src/data/robotics-summary.json` and `electricity-summary.json`: pinned source snapshots from IFR World Robotics 2025 and Ember Yearly Electricity Data. Charts show annual values. Their publisher, year, URLs, and source checksums remain in the JSON.
- `src/comparison-data.ts` and `src/comparison-chart.ts`: adapted from the sibling source's `comparison-data.ts`, `comparison-chart.ts`, and `robotics-data.ts`, inspected October 29, 2026. The source is hosted at `deployrobotic.com` (singular); `deployrobotics.com` did not resolve during review. The existing JSON snapshots are semantically identical to the source checkout. This adaptation charts annual values instead of the source site's running totals, omits ambiguous China zeros before 1999, uses a shared zero baseline, and provides attribution and CSV exports. The robot metric is installations in each country, not domestic robot production. The source repository is unchanged.
- Draco decoder files are copied during dev/build from the locked Three.js dependency into an ignored runtime directory. DM Sans and Space Grotesk are self-hosted from locked Fontsource packages.

All geographic study points, the laser/inspection tooling, and program goals remain illustrative. The plan explicitly identifies the proposed entity and tax recognition as not established. No private source-site database, signup records, Cloudflare account binding, or credentials are included.
# Native Blender animation

`blender/war-machine.blend` is the animated War Machine cell assembled in this
workspace from `advanced-metal-research/amr-cad-work` v3 geometry and the
website's shared cycle planner. It includes both arms, native joint keyframes,
positioner and loader motions, workpieces, weld beads, arc, and the original
`amr-website/assets/model/torch-mig.bin` welding head. `blender/model.json`
records the source file checksum and animation validation. It stays outside
the website's public assets; local CLI bundles include the native file.

The landing loop and its first-frame poster show the H-frame indexing between
the Rosie 1400 welder and loader, with the enclosure out of view. They come from the
[public H-frame Blender project](https://github.com/timcash/buildrobots/tree/main/blender/h-frame).
Both orientations use the same H.264 master and fit the full frame.

The previous welding backgrounds, `public/media/war-machine-welding.mp4` (1280x720) and
`war-machine-welding-mobile.mp4` (720x1280), are separately framed Blender
renders from the `--hero` camera in `blender/scifi_weld.py`, built on
`blender/weld_look.py`. They use Eevee with the neutral/red shop lighting and
attached original MIG torch. The camera holds a shallow-focus close-up of the
live weld for the first second, dollies and zooms out to the whole cell for
the J9 station swap, moves through medium hero angles while the next seam is
welded, and eases back to the opening close-up so the repeat has no cut. Each
format has its own beats, so portrait stays on the positioner on tall phones.
The arc object never drives the camera, because it parks at the origin between
weld passes; the weld aim is read from the arc once, on the window's first
frame. See [the Blender notes](blender/README.md#landing-hero-camera) for
the beats.

`--hero` now renders without the cell enclosure by default: only the two
six-axis arms, the floor (table and deck), the H-frame positioner, the parts
and the loader's pedestals and stands are visible. The enclosure is hidden for
the render only and the blend is not changed. Pass `--show-cell` to bring the
enclosure back. Hiding it changes nothing else: the camera, lighting, haze,
exposure, frame range and output names are the same, so `encode_landing.py`
still encodes 553 frames to the same MP4 settings. The MP4s and posters
described below were rendered before this default and still show the cell
until the takes are rendered again.

Each take samples frames 601-1706 at stride 2: 553 frames encoded at 24 fps,
or 23.041667 seconds, twice the original motion speed. Both MP4s are silent
H.264 High, yuv420p, with faststart: `war-machine-welding.mp4` is 1280x720 and
4,982,728 bytes, and `war-machine-welding-mobile.mp4` is 720x1280 and
4,399,860 bytes. The matching JPEG posters are extracted at two seconds:
`war-machine-poster.jpg` (27,856 bytes) and `war-machine-poster-mobile.jpg`
(33,455 bytes). All four public assets are stored in Git LFS. These depict
Blender animation, not footage of physical equipment. The page chooses the
source and poster by viewport aspect ratio and retains the Play/Pause choice
on rotation.

The published takes were rendered in parallel on an RTX 4070 SUPER with
`scifi_weld.py --hero --step 2 --res 1280 --engine BLENDER_EEVEE`, and the same
with `--portrait`: 5869 s for landscape (10.61 s a frame) and 5856 s for
portrait (10.59 s a frame). The script's positioner check measured J9 turning
180.0 degrees over source frames 1033-1109, and the rotisserie rolling 45.0
degrees on J7 and 135.0 degrees on J8 relative to J9. They were encoded with
`blender/encode_landing.py --desktop DESKTOP_DIR --portrait PORTRAIT_DIR --out
public/media --ffmpeg FFMPEG_PATH`, which checks all expected frames before
producing either video. Stills at 0, 5, 10, 15 and 22.9 seconds were checked:
weld close-up, pull-back, the wide cell during the J9 swap, a hero angle, and
back to the close-up. Render folders default to the ignored `.render/`
directory; the exact commands are in the Blender notes.

The hero takes replaced `--loop` takes from the same window, which kept the
camera at a fixed distance on a point between the weld contact patch and the
torch, with a critically damped spring (natural frequency 1.6 rad/s) over a
+/-5-degree horizontal and +/-1-degree vertical drift. `--loop` still renders
that take.

The take is one half of the cell's cycle, which is why it repeats without a
visible cut. The full animation is 2211 frames but is built from two half
cycles, and the half period is exactly 1106 frames: every joint at a frame and
at that frame plus 1106 agrees to better than 0.01 degrees once J9 is taken 180
degrees round and J7 and J8 are exchanged, because the station swap carries
each rotisserie table into where the other one was. The window is therefore one
period long and the frame after it is the frame it began on.

Where the window starts matters as much as how long it is. The arc is a
separate object that is parked and re-struck between passes, and it jumps about
1.6 m on four frames of the cycle; those four are the only discontinuities in
the animation. An earlier cut started on one of them and put the brightest
object in the shot moving across the single step a loop cannot hide. Frame 601
is a frame where the arc is simply travelling the seam, so the repeat is an
ordinary animation step. The hero camera is baked from a periodic spline whose
last pose and velocity meet its first, so its transform also closes across
the 1106-frame boundary. For the earlier `--loop` camera, motion was checked
at all 553 encoded poses in both formats: across all 407 active welding poses
the weld/nozzle region stayed in frame, including the visible crop on a
390x844 screen, peak camera turn was 1.35 degrees/second, travel stayed below
4.6 cm/second and acceleration below 1.3 cm/second squared.

The `--loop` take itself replaced a 34.208-second, 4.2 MB edit cut from the same cell with
`blender/shots.py` and `blender/shots.json`, which remain in the workspace.
# Mobile HUD portraits (issue #478): preserved source edition

The portrait sources described here are the preserved originals of the current
portrait files. The files now at these URLs are their #482 white renders (see
**Current white-background media** above); the #478 encode hashes are historical.

Nine additional native 720×1280 component remakes use the gathered editable
scenes in `../../blender/buildrobots/components/`. Their independently editable
portrait sources, original hashes, per-frame camera bounds, native geometry /
material / animation comparison, renderer, reproduction steps and encoding
validation are in `../../blender/buildrobots/portrait/`. The desktop masters and
web renditions remain intact. The separately produced H-frame portrait below completes all ten.

Each portrait file is `public/media/component-<id>-portrait.mp4` plus a JPEG
poster with the same stem. They are silent fast-start H.264/yuv420p, 720×1280 at
24 fps and the original loop duration. HTML overlays carry the title, sequence,
explanation, parts and play control. The native camera leaves room for them;
neither the web encode nor CSS crops the model. The hero's existing separately
rendered portrait loop and poster are retained.

## Native H-frame portrait addition (#478)

`media/component-h-frame-portrait.mp4` and `.jpg` come from
`blender/buildrobots/components/h-frame/h-frame-portrait.blend`, a native
720x1280 camera edit of the preserved H-frame production scene. They retain
the 1018-2122/2 production sequence (553 frames, 24 fps) and add no text or
geometry. Overview, turntable exchange, eased weld close-up and return share
the landscape loop timing. The original and landscape assets are preserved.
The H-frame entry in `src/data/component-media.json` adds `renditions.portrait`;
mobile HUD layout and portrait selection cover all ten components.
Source, GPU-frame hashes, full decode/seam metrics and visual review of that
#478 edition live in
`blender/buildrobots/component-renders/render-validation/h-frame-portrait/`.
The file now at that URL is the #482 white render of the same camera, from
`blender/buildrobots/white-482/scenes-flat/h-frame/h-frame-portrait-white.blend`.

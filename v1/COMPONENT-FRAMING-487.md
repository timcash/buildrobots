# Component framing #487: results (edition r2)

Branch `codex/component-framing-487`, base `761798bb28be6a6d8b258f3af9cef3537cd4efba`.
This is uncommitted and unpublished; Git, review and release belong to the coordinator.

The fast multi-component mission now shows each component as large as its
native render allows. The portrait (mobile) movie has a new vertical whole-cell
H-frame camera, rendered fresh on build-1.

## What changed

- **Portrait H-frame, native vertical view.** `framing-487/make_portrait_camera.py`
  builds `scenes-portrait/h-frame/h-frame-mission-portrait-white.blend` from the
  hash-verified white #482 mission scene. It adds one static orthographic camera
  (azimuth 280°, elevation 45°), fitted to evaluated vertices of the whole cell
  over every mission frame. Geometry, materials, lights, animation and render
  settings are untouched. build-1 rendered 4 preview and 138 final frames (OptiX,
  900×1260), verified by receipt, scene and script hashes
  (`framing-487/provenance/build1-portrait-render.json`).
- **Taller portrait products band.** The portrait products band is 720×992
  (77.5%, about the shape between the title and copy on a phone), up from 768.
  The page clips the blank canvas below it, as before.
- **No source upscaling.** Every placement is capped at 1.0× of native pixels.
  - Portrait uses the higher-resolution audited desktop renders for the
    servomotor, reducer, drive and camera.
  - Arms at work stacks the desktop render's three separate workstations
    vertically, which is the native portrait camera's own arrangement. Its gaps
    are verified empty in every frame. This is 1.7× the resolution of the
    portrait render the first pass enlarged 1.4×.
- **Pair allocation.** Each portrait pair gets one shared fraction of each
  member's best solo fit (maximin), instead of an inherited equal width.
- **Large desktops.** The landscape picture never enlarges the 1280×800 encode
  past max(1.25×, the #482 fit). That means 1.25× at 1920×1080 instead of 1.5×,
  and 2560×1440 unchanged from #482.
- **Encoding.** A measured CRF sweep (`provenance/encoding-sweep.json`) gave
  portrait CRF 18 at 3.63 MiB (limit 4) and landscape CRF 15 at 5.01 MiB
  (limit 5.5). That is down from 6.35 MiB in the first pass, with no visible
  difference at 2× zoom.

Unchanged: 414 frames, 24 fps, 17.25 s, 4× source speed, entry/expansion/exit
motion, white background, poster frame 30, left headings, bottom-left copy,
bottom-right 44 px control, and the media controller (responsive selection,
autoplay/pause/retry, reduced motion, data saving, no-JS posters, one playing
and at most 3 attached sources). No Utah, robot or component-section changes.

## Measured sizes

Non-white bounding box (luma < 245) inside each component's tile at its middle
held output frame (frame 344 for the H-frame), from `provenance/validation.json`:

- **r2** is measured on the actual decoded r2 movie.
- **#482** is not a decoded video. It is a reconstructed, uncompressed #482
  frame: the same verified native caches placed with the #482 crop, slot and
  fit at the same output frame index, then measured the same way.
- The portrait H-frame r2 value comes from the new vertical camera, so the two
  columns are different views of the same moment, not an identical pose.

| Component | Portrait #482 → r2 | Area | Landscape #482 → r2 | Area |
| --- | --- | ---: | --- | ---: |
| Servomotor | 271×235 → 556×414 | 3.6× | 354×308 → 531×395 | 1.9× |
| Reducer | 373×235 → 639×329 | 2.4× | 490×308 → 610×315 | 1.3× |
| EtherCAT drive | 314×252 → 640×446 | 3.6× | 412×330 → 575×402 | 1.7× |
| Industrial camera | 435×254 → 635×320 | 1.8× | 506×295 → 575×290 | 1.1× |
| Fiber laser | 364×247 → 561×381 | 2.4× | 478×324 → 603×408 | 1.6× |
| AI chips | 270×262 → 569×550 | 4.4× | 354×343 → 506×489 | 2.0× |
| Battery pack | 255×274 → 530×569 | 4.3× | 334×359 → 456×489 | 1.9× |
| Industrial arm | 360×256 → 497×353 | 1.9× | 447×318 → 543×386 | 1.5× |
| Arms at work | 167×472 → 291×940 | 3.5× | 110×313 → 1235×277 | 9.9× |
| H-frame cell | 520×309 → 685×849 | 3.6× | 648×385 → 798×475 | 1.5× |

On screen (`provenance/browser-occupancy.json`), the two columns come from
different sources:

- **r2:** the H-frame box measured in the browser on the page's own decoded
  playback sample taken near output frame 330 (the first sample at or after
  13.75 s; the held pose index varies slightly per run), times the page's drawn
  scale.
- **#482:** the reconstructed, uncompressed #482 frame-344 box above, times the
  #482 page scale at that viewport. It was never played in the browser.

The comparison shows size at nearby held poses; it is not an identical-pose
measurement.

| Viewport | #482 | r2 | Area |
| --- | --- | --- | ---: |
| 320×568 | 161×95 | 202×279 | 3.7× |
| 360×800 | 253×150 | 340×469 | 4.2× |
| 390×844 | 266×158 | 368×508 | 4.5× |
| 844×390 | 244×145 | 355×211 | 2.1× |
| 1440×900 | 627×373 | 904×538 | 2.1× |
| 1920×1080 | 758×450 | 1005×598 | 1.8× |
| 2560×1440 | 1049×624 | 1302×774 | 1.5× |

## Validation

- **Media QA: PASS.** All 828 frames were decoded and compared with their native
  reference.
  - Exact 24 fps timestamps.
  - Maximum frame MAE 1.04 (portrait) / 0.64 (landscape); product MAE 2.41 / 2.28.
  - Seam 0; lower canvas 255.
- **Clipping, counted:** 0 of 516 held appearances per layout, by geometry, and
  0 by decoded pixels. Decoded ink stays within 2.7 px of the native-alpha
  geometry. In landscape, 7 held poses that a partner's six-frame exit slides
  across are checked by geometry only.
- **npm check: PASS.** 117/117 tests, TypeScript, production build and Worker dry
  run. The unit test ties the public bytes, budgets and bands to
  `mission-media.json` and that file to `validation.json`.
- **Browser: PASS 103/103** (60 + 43, two halves), with 0 flaky and 0 skipped.
  It includes the 1920×1080 and 2560×1440 cases.
- **Utah fixture: PASS 11/11** on fresh task-owned servers.
- **Go: PASS.** `go test -count=1 ./...` (package ok, 1.568 s) and `go vet ./...`
  in `buildrobots/v1`, both exit 0. They ran with task-local `GOCACHE` and
  `GOTMPDIR` outside the source tree, so generated sources were not scanned and
  the shared cache was not used.
- **Independent review: no blockers** (`provenance/independent-review.json`).

Committed evidence: `../../blender/buildrobots/framing-487/evidence/`, which holds:

- Contact sheets.
- `before-after-hframe-*.png`: left is the reconstructed, uncompressed #482
  frame 344; right is the decoded r2 frame 344.
- Decoded r2 frames.
- Browser screenshots at seven sizes, taken near frame 330.

The `provenance/` folder is also committed. Logs under
`.render/component-framing-487/` are local only and are not committed.

Remaining limits:
- Portrait arms-at-work stations are about 160 CSS px wide each on a 390 px
  phone. Native resolution limits them, not the band; a closer re-render could
  enlarge them.
- At 2560×1440, the landscape movie keeps #482's 1.62× scale.

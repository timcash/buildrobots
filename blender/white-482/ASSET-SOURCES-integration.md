# White-482 asset-source integration template

This is an integration draft, not evidence that final media or publication is complete.
Use it only after `finalize_metadata.py` succeeds against final QA/visual-review PASS.
All hashes, byte counts, dimensions, durations, frame counts and bitrates must come
from its generated `media-entry-updates.json`; do not copy older numbers below it.

## Current white-background media (#482)

The current component and mission films are native Blender renders composited over
permanent, exact white using their rendered alpha. There is no color key, gray studio
field, temporal background fade, edge feather, translucent wash or baked presentation
caption. HTML owns the presentation text. Product geometry, materials, native part
motion and existing desktop/portrait framing are retained. Hardware markings remain
where present in the native source. These are illustrative animations, not footage.

Original sources are preserved. Each of the 21 editable current variants lives under
`../../blender/buildrobots/white-482/scenes-flat/`. The source-to-variant paths and
SHA-256 hashes, exact removed overlay inventory, retained labels and approved source
changes are recorded in `../../blender/buildrobots/white-482/provenance/scenes.json`
and the corresponding preservation reports. Studio receivers are hidden from camera
rays at source; the final Rosie receiver is not a shadow catcher. H-frame retains
its original ground material and other ray interactions, with camera visibility off.
Equipment surfaces such as the reducer mounting face and H-frame deck remain intact.

The nine current white desktop intermediates are retained outside public assets at
`../../blender/buildrobots/white-482/masters/<id>-loop.mp4`. They are reproducible
white-render provenance, not webpage downloads. Their measured records are kept
separately in `whiteRenderProvenance` and `provenance/white-render-masters.json`.
The nine non-H-frame `manifest.master` records retain their original source-master
paths, hashes and metadata unchanged, including the AI-chip `c6848999...` and
battery `773c3edc...` hashes. They must not be relabeled as new white-render hashes.
Only their rendition records describe the new shipped component media.
The H-frame canonical master/poster remain at the
existing `public/media/h-frame-loop.mp4` and `public/media/h-frame-poster.jpg` URLs.
Because that master is shipped, its manifest metadata is updated to the new white bytes.
All component small/large/portrait video/poster URLs also remain unchanged.

The mission retains its 414-frame, 24-fps timeline and native four-times source
cadence, at 1280x800 and 720x1280. Its lower text-safe area is permanently white.
The current measured mission video/poster pins come from the `mission` and
`publicFilePins` objects in the new metadata, not the historical #480 table.

Selected mission encoding uses CRF 13 for landscape and CRF 15 for portrait, with
frame 413 forced to a keyframe. The landscape uses the standard x264 bitrate zone
`240,275,b=1.15` across the entire Rosie task-station sequence. This allocates
encoder quality only; it does not alter source pixels, native composition or the
unchanged product-error ceiling of 5. Portable per-layout settings are read from
`mission-encoding-overrides.json`; the original-versus-selected hashes, byte
budgets and full measured QA are in `mission-encoding-quality-comparison.json`.

Reproduction recipes, normalized frame plan, measured render settings, full-decode
QA, matching visual-review hashes and selected final contact sheets are under
`../../blender/buildrobots/white-482/`. Raw rendered frames are a regenerable cache
and are not retained in the publication set. `publication-allowlist.json` enumerates
only final source variants, recipes, concise provenance/evidence and media, with
hashes of the actual LF-normalized text or binary bytes.

## Required edits to the site's existing ASSET-SOURCES.md

1. Insert the current section above, with measured tables generated from the new
   metadata if desired. Use the helper's `entries` object for
   `src/data/component-media.json`, preserving its nested `master` and `renditions`
   schema. It deliberately keeps all nine original non-H-frame `master` objects
   byte-for-byte equivalent in meaning, and updates the shipped H-frame master.
   Keep `whiteRenderProvenance` separate from those original-master records.
2. Label the existing mission #480 section and its four old hash/byte rows
   **Historical mission edition, superseded by #482**. Its old shared studio field,
   fade and “translucent wash” description must explicitly be historical. Do not
   leave the old hashes looking like pins for the current URLs.
3. Label the existing component source/render tables and upstream Blender/render
   links **Original-source provenance and historical prior encodes**. Keep the
   original-master provenance active as provenance, without implying those source
   hashes are the new white-render hashes. Point current white-media reproducibility
   to `scenes-flat` and the retained white intermediates. Likewise label #478's old portrait provenance as
   the preserved source edition, not the current white render.
4. Change any claim that all component posters are first-frame posters: current
   desktop/H-frame posters follow their existing start-pose convention; the nine
   native portraits retain the two-thirds exploded-pose convention. Mission
   posters use encoded frame 30. Verify against the final recipes/QA.
5. Preserve the existing AI-chip/battery original-master pins unchanged. Update all
   four mission video/poster pins from `testPins.missionFiles`; the helper repeats
   the original component pins only for verification, not replacement. Update the
   shipped H-frame master metadata. Retain URL names, codec/cadence/dimensions,
   decode checks and reviewed download-budget checks. Do not weaken a failing
   budget or visual check to fit new bytes without separate review.
6. Keep original source files unchanged. Do not copy raw caches, trial previews,
   temporary folders, process logs or machine-specific paths into the deliverable.
   Apply the explicit allowlist, then verify installed public bytes and run the
   frontend's required checks before calling integration complete.

## Finalization command and measured input

Run from this directory after final assets are ready:

```text
python finalize_metadata.py --encoded <final-encode-directory> --mission <final-mission-directory> --render-provenance <measured-render-provenance.json>
```

The measured render record must have `status: "PASS"`, `blenderVersion`, `device`,
and `scenes` keyed by all 21 plan job names. Each scene record must include
`sceneSha256`, actual completed `frames` (including any closure), `samples` and
`denoiser`. Additional measured comparison/settings data may be included, without
private absolute paths. Missing measurements are a blocker, never guessed values.

The helper changes only its white-482 metadata/provenance area, normalizes the
frame-plan/preservation JSON, sanitizes the source audit, and retains nine masters
plus final contact sheets. It does not edit rendering scripts, frontend files or
public media. Rendering recipes must already be UTF-8/LF. After the separate media
installation, rerun with `--verify-installed` to check all 66 destination hashes.
The allowlist itself has no self-hash; frontend/document integration is reviewed
separately. No publication is performed by this helper.

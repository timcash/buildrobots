# Issue 478: mobile HUD integration notes

Owner worktree: `C:/Users/timca/gradient-cli-mobile-hud`, branch
`codex/mobile-hud-20261109`. Final integration owns the reviewed H-frame merge and final release gates.
Production is published only by the existing GitHub Actions workflow after review and checks.

## Integrated H-frame handoff

The reviewed native H-frame landscape and portrait assets are integrated by
normal merge from `codex/hframe-loop-20261109`. Its `renditions.portrait`
metadata uses the same shape as the other nine entries. Original source,
render, decode and preservation evidence stays with `components/h-frame/`
and `component-renders/render-validation/h-frame-portrait/`.

## Inventory and approach

The ten original component sources are packed editable Blender scenes in
`blender/buildrobots/components/<id>/`. Existing web renditions are 720px and
1280px landscape H.264 files. Nine separate native portrait scenes are remade
by `blender/buildrobots/portrait/render_portrait.py`; originals remain intact.
Every animation frame plus closure is checked against the portrait camera.
Camera-parented landscape captions become accessible HTML. All actual parts,
materials, lights, native animation and effects remain. The servo camera rolls
to fit the exploded assembly; three complete task stations are stacked in
camera space. The lower 40% of each render is clear for the HTML HUD.

The hero already has a separately rendered 720x1280 native portrait rendition:
`public/media/war-machine-welding-mobile.mp4` and
`public/media/war-machine-poster-mobile.jpg`. Its camera/loop are retained.

Mobile uses ordinary scrolling sections at least one small viewport tall.
Intrinsic grid rows grow on short screens and text enlargement. Whole portrait
frames are contained behind the HUD; no center crop, sticky stage, scroll snap
or scroll-jacking. Desktop keeps its original layout and landscape media.

## Completed assets

Nine native 720×1280 / 24 fps H.264 videos total **3,470,003 bytes**, plus
**327,241 bytes** of JPEG posters. Durations remain 9 s (servomotor), 10 s
(reducer, drive, camera, laser, AI chips, batteries), 8 s (arm) and 6 s (tasks).
The original hero portrait, every desktop rendition and the complete H-frame
manifest entry are unchanged. The Utah copy from main is preserved.

`blender/buildrobots/portrait/asset-inventory.csv` lists every final video's,
poster's, editable scene's, framing report's and native master's **absolute
path**, size and video hash. All nine MP4s were completely decoded: **1,992
frames**, verified cadence, dimensions, fast-start and motion. Native framing
checked **2,001 poses** including each closure. Comparison with the originals
checks geometry, materials, timing, packed dependencies and four native poses
per component. `native-validation.json`, `media-validation.json` and
`seam-validation.json` record the checks. Native closure-frame error is below
0.01 per RGB channel on the 0–255 scale. Final posters reveal the two-thirds
pose so stills show the internals.

`website-verification.json` preserves the six passing CLI check records and
benchmark summaries before the test inventory's runtime fields are reset for
the commit.

The portrait camera remains bounded within the first viewport if text grows;
the section continues scrolling, and an offscreen picture pauses even while its
long HUD remains visible. A stale observer result after a fragment jump is
rechecked against current geometry before any prefetch.

## Review artifacts on Legion

All paths below are complete. Screenshot folders are intentionally local QA
artifacts, outside the shipped site and Git history.

| Artifact | Path |
| --- | --- |
| Editable native scenes and checked framing | `C:/Users/timca/gradient-cli-mobile-hud/blender/buildrobots/portrait/scenes/` |
| Absolute-path inventory | `C:/Users/timca/gradient-cli-mobile-hud/blender/buildrobots/portrait/asset-inventory.csv` |
| Web videos and posters | `C:/Users/timca/gradient-cli-mobile-hud/buildrobots/v1/public/media/component-*-portrait.{mp4,jpg}` |
| Downloaded native masters, final source copies, closure PNGs and media validation | `C:/Users/timca/gradient-cli-mobile-hud/.render/mobile-hud-478/delivery/` |
| Final 360×800, 390×844 and 1440×900 screenshots (all nine components plus hero) | `C:/Users/timca/gradient-cli-mobile-hud/buildrobots/v1/.render/mobile-hud-478/browser/` |
| All-nine phone screenshot contact sheet | `C:/Users/timca/gradient-cli-mobile-hud/.render/mobile-hud-478/final-browser-contact.jpg` |
| Existing responsive/contrast/scroll matrix screenshots | `C:/Users/timca/gradient-cli-mobile-hud/buildrobots/v1/.render/qa-homepage-465/final/` |
| Performance aggregates and raw runs | `C:/Users/timca/gradient-cli-mobile-hud/buildrobots/v1/.render/mobile-hud-478/performance/` |
| Exact test and render logs | `C:/Users/timca/gradient-cli-mobile-hud/.render/mobile-hud-478/` |

Full PNG sequences remain on build-1 in
`C:/amr-render/mobile-hud-478-20261109-r3/scenes/<id>/final/`, except the final
arm in `C:/amr-render/mobile-hud-478-20261109-r5/scenes/rosie/final/`. The CSV
expands those paths for each asset. r1/r2/r4 are superseded experiments. The
local `delivery/` contains the final combined handoff; the earlier r3-only ZIP
predates the final arm and should not be used as the combined handoff.

## Verification

Run from `C:/Users/timca/gradient-cli-mobile-hud`:

```powershell
./rosie.ps1 buildrobots v1 test --filter "25. Website release check"
./rosie.ps1 buildrobots v1 test --filter "23. Landing page browser tests"
./rosie.ps1 buildrobots v1 test --filter "24. Homepage component slides browser tests"
./rosie.ps1 buildrobots v1 test --filter "26. Mobile HUD browser QA"
./rosie.ps1 buildrobots v1 test --filter "28. Native portrait source validation"
$env:BENCH_REPS='1'
$env:BENCH_STRATEGIES='near'
$env:BENCH_RESULTS='.render/mobile-hud-478/performance'
./rosie.ps1 buildrobots v1 test --filter "27. Homepage media benchmark"
```

The release check passes **111 unit tests**, strict TypeScript, production
build and Wrangler **dry run**. Landing browser QA passes **14 tests**; the
component matrix passes **24**; HUD QA passes **5**, including the requested
360×800 and 390×844 screens, desktop, reduced motion, responsive sources,
rotation with pause preserved, large text, model clearance above the HUD and
offscreen pause while reading it. Screenshots were rendered and inspected,
including every component in the contact sheet, the hero, desktop and arm floor
marks. The matrix also covers 320×568, 430×932, 844×390 and 820×1180, measured
text contrast, real dispatched touch gestures, retries and slow/failed media.

Performance: one cold-cache near-buffer run per condition, both valid. Mobile
Chrome emulation uses 390×844 / DPR 3, 4× CPU throttle, 9 Mbit/s down, 1.5 Mbit/s
up and 60 ms latency; this is not a physical-device measurement. Mobile read
p95 is 16.7 ms, revisit p95 16.8 ms; desktop both 16.7 ms. Both keep at most
**3 loaded / 1 playing**, **0 offscreen playback** and **0 hidden-tab playback**.
The full read/revisit/fling sequence transfers 12.18 MB mobile and 23.14 MB
desktop, including the retained hero and H-frame assets. Initial mobile media
is 2,549 KiB from the existing portrait hero. These single runs establish
behavior and a performance sample, not a statistical comparison.

## Final integration and release gates

The reviewed branch `codex/hframe-loop-20261109` at
`206da57cd8fd760edf71657a0532cb5f36d58718` was merged normally in
`a9bdbc0b1`, retaining its complete history. All ten components now require
native portrait renditions; there is no temporary H-frame test exception.
Its dedicated installers and generic encoder protections remain intact.
The latest Utah copy and all optional shared slide-media APIs are retained.

Portrait sections now carry a cardless HUD: index and playback in safe-area
top corners, with title, summary, tags and loop duration directly over a
bottom gradient. Text stays HTML, desktop keeps its landscape arrangement,
and large text or short screens continue in ordinary document scroll.
The figure stays within the first viewport and pauses when offscreen.
No approved video was regenerated. H-frame framing uses Blender bottom-up
bounds: the full cell reaches 65.01% down the image; the weld TCP stays near
its center. The copy clears that bound, including letterboxing.

Final checks are the exact CLI rows 23–26 and 28–31. Rows 29–30 validate the
merged H-frame sources, protected installers, full decode/cadence/seam/motion,
posters, preservation, and impacted playback. Row 31 exercises Utah against
its isolated fixture export. The HUD suite also checks 320×568 alongside
360×800, 390×844 and desktop, top controls, cardless gradient, model clearance,
rotation, reduced motion, decoder budget and enlarged-text scrolling.

Final integration logs are in `.render/mobile-hud-478/final-*.log` at the
worktree root. Screenshots include all ten components under
`buildrobots/v1/.render/mobile-hud-478/browser/`. Independent Claude review,
exact pushed head, PR CI, main merge and deployment must be recorded before
claiming release. Until those gates pass, PR #479 remains draft.

# Homepage media strategy benchmark

Test-only tooling. It compares three ways of handling the homepage's eleven
clips (the hero, then seven components and three assemblies, each in its own
in-flow section) on the real homepage, with the same assets and scrolling
sequence. The harness loads `/`
and serves `bench.ts` in place of `/src/home.ts`, so the baselines never exist
in the site's code. It fails if its component list differs from the page.

```sh
npm run bench:components                               # both conditions, default repetitions (3 mobile, 2 desktop)
npm run bench:components -- -g mobile                  # one condition
npm run bench:components --bench_reps=1 -- -g desktop  # a shorter run
npm run bench:components --bench_strategies=near       # one strategy
```

The config starts its own Vite dev server on port 5457 (`BENCH_PORT`) and
stops it afterwards. `BENCH_REPS` and `BENCH_STRATEGIES=eager,near,active`
(or npm's `--bench_reps` and `--bench_strategies`) override the defaults.
Repetitions must be a whole number from 1 to 10, and strategies must be
known; anything else stops the run. Aggregates are written to
`results/in-flow/<condition>.json`. Per-run raw results go to
`results/in-flow/raw/`, and screenshots from the first repetition go to the
ignored `.render/bench/`. Neither location is inside `test-results/`, which
every Playwright run clears. `results/*.json`, `results/raw/` and
`results/superseded-split-layout/` measured earlier page designs and are kept
only as superseded history (see the end of this file).

## Strategies

| | Loading | Playback | Unloading |
| --- | --- | --- | --- |
| `eager` (baseline only) | Every clip's source set at load, `preload="auto"`, `autoplay` | All eleven | Never |
| `near` (shipped) | The active section's clip, plus clips within the width-based preload margin prefetched with `preload="metadata"` into free slots | Active clip only | At most 3 sources attached. Only the active clip may displace a source: the least recently viewed one. Prefetches never displace a nearby or viewed source. |
| `active` | Active clip only | Active clip only | `pause()`, remove `src`, `load()` as soon as its section stops being active |

The active clip is chosen from the video rectangles themselves: the one
most in view, once at least half of its picture is on screen (the playing clip
holds on down to a quarter, so it does not flicker at a boundary). Text in a
section never makes its clip active. For `near` and `active`, a clip without
an attached source is attached only after it has stayed active for 180 ms. This addresses churn first
observed in the superseded fixed-stage design: a fast scroll carried every section across its centre-line
trigger and started and abandoned a download for each of them. In that historical homepage run that meant
34 MB and 26 media players on desktop; with it, 24.7 MB and 16. A clip that
is still attached resumes at once, and a visitor's play press never waits.
With reduced motion or data saving, nothing loads until play is pressed.

## Method

Each run uses a fresh browser context (cold HTTP cache), then:

1. Load `/`, which starts on the hero, and wait 2.5 s (initial bytes and videos).
2. **read**: scroll from the hero through the index into each of the ten
   component sections in turn at 1,200 px/s, and stay 1.2 s on each. At each
   stop the harness measures the section's own `<video>` rectangle against
   the viewport: at least half of it in view and no other video more in view.
   It records whether the clip was ready, the time until its `currentTime`
   advances, and (for `near` and `active`) that no other video is playing.
3. **revisit**: from the middle (AI chips) section, eight fast two-section
   swings up and down at 4,000 px/s.
4. **fling**: up to the hero and back down to the last component at 6,000 px/s.
5. **hidden tab**: simulate a hidden page, count playing videos, then return.

Scrolling uses CDP `Input.synthesizeScrollGesture`, and each gesture must
actually move the page. A run counts only if every reading stop passed those
rectangle checks and its clip's `currentTime` advanced within 4 s. Invalid
runs stay in `results/in-flow/raw/` with their reasons and are excluded from
the aggregates. None of the runs below were excluded.

Measurements:

- Bytes come from CDP Network events (encoded bytes on the wire). The Vite dev
  server asks the browser to revalidate every file, so re-fetches of evicted
  clips probably cost more bytes here than they would against the production
  asset cache.
- Loaded, playing and "offscreen playing" videos are sampled every 100 ms.
  "Offscreen" means a playing video whose own rectangle has no part inside
  the viewport.
- Frame times are `requestAnimationFrame` deltas. Long tasks come from
  `PerformanceObserver`.
- Players and decoders come from Chrome's Media domain (the data behind
  `chrome://media-internals`). If it reports no players for a page that
  played video, the summary says "unavailable" rather than 0.
- The JS heap comes from `Performance.getMetrics`.

## Current results: in-flow homepage, one repetition per strategy (Chrome 157.0.8103.38 headless via Playwright, Windows 11, 2026-11-07 UTC)

These six runs (`npm run bench:components --bench_reps=1`, run serially)
measure the current page: ordinary sections, each with its own render box and
copy, and no fixed stage. They are a bounded check, one run per strategy and
condition, so single-run noise is not averaged out. All six runs were valid:
at all 10 reading stops of every run the section's own video was at least half
and most in view and its `currentTime` advanced, and for `near` and `active`
no other video was playing. Raw files: `results/in-flow/raw/`; aggregates:
`results/in-flow/mobile.json` and `results/in-flow/desktop.json`.

### Mobile viewport/device emulation, synthetic wheel scrolling (in-flow page)

Same emulation as below: 390×844 CSS px, DPR 3, `isMobile`, 4× CPU
throttling, 9 Mbit/s down / 1.5 Mbit/s up / 60 ms latency, in desktop Chrome.
This is not a phone. The browser suite separately checks real touch-event
swipes (CDP `Input.dispatchTouchEvent`) for the one-clip and three-source
limits, but touch scrolling is not part of these timings.

| | eager | **near (shipped)** | active-only |
| --- | ---: | ---: | ---: |
| Media in the first 2.5 s | 5,387 KB | **2,433 KB** | 2,523 KB |
| Videos loaded / playing on the hero | 11 / 11 | **2 / 1** | 1 / 1 |
| Media over the whole sequence (incl. revisits) | 7.18 MB | **9.87 MB** | 9.22 MB |
| Media requests | 11 | **18** | 30 |
| Max videos loaded / playing | 11 / 11 | **3 / 1** | 1 / 1 |
| Time with an off-screen video playing | 37.3 s (up to 10 at once) | **0** | 0 |
| Playing while the tab is hidden | 11 | **0** | 0 |
| Media players created / destroyed / max alive | 11 / 0 / 11 | **15 / 12 / 3** | 30 / 29 / 1 |
| Frame delta p95, read / revisit / fling | 33.4 / 16.7 / 16.8 ms | **16.7 / 16.8 / 16.7 ms** | 16.7 / 16.8 / 16.8 ms |
| Frames over 20 ms (read, revisit) | 257, 2 | **1, 0** | 1, 0 |
| Long tasks (page load) | 2, 468 ms | 2, 452 ms | 2, 457 ms |
| Stops valid / clip ready on arrival | 10/10, 10/10 | 10/10, 10/10 | 10/10, 10/10 |
| Stop to visible motion, median / max | 13 / 13 ms | 11 / 13 ms | 11 / 12 ms |
| JS heap at end | 3.51 MB | 3.18 MB | 3.53 MB |

### Desktop (in-flow page)

1440×900, DPR 1, no CPU or network throttling (loopback), synthetic wheel
scrolling. Desktop renders use the 1280 px encodes.

| | eager | **near (shipped)** | active-only |
| --- | ---: | ---: | ---: |
| Media in the first 2.5 s | 15,962 KB | **3,072 KB** | 2,048 KB |
| Videos loaded / playing on the hero | 11 / 11 | **2 / 1** | 1 / 1 |
| Media over the whole sequence (incl. revisits) | 16.80 MB | **21.86 MB** | 40.45 MB |
| Media requests | 11 | **18** | 38 |
| Max videos loaded / playing | 11 / 11 | **3 / 1** | 1 / 1 |
| Time with an off-screen video playing | 36.4 s (up to 10 at once) | **0** | 0 |
| Playing while the tab is hidden | 11 | **0** | 0 |
| Media players created / destroyed / max alive | 11 / 0 / 11 | **16 / 13 / 3** | 38 / 37 / 1 |
| Frame delta p95, read / revisit / fling | 33.4 / 16.8 / 16.8 ms | **16.7 / 16.7 / 16.7 ms** | 16.7 / 16.8 / 16.7 ms |
| Frames over 20 ms (read, revisit) | 228, 2 | **0, 0** | 0, 0 |
| Long tasks | 1, 58 ms | 1, 58 ms | 1, 60 ms |
| Stops valid / clip ready on arrival | 10/10, 10/10 | 10/10, 10/10 | 10/10, 10/10 |
| Stop to visible motion, median / max | 14 / 15 ms | 14 / 14 ms | 14 / 15 ms |
| JS heap at end | 3.06 MB | 2.99 MB | 3.68 MB |

Every player reported the software `FFmpegVideoDecoder`.

**Policy kept: `near` (3 sources, 1 playing, 180 ms settle).** On the in-flow
page it is the only strategy with both a bounded decoder count (max 3 alive,
1 playing, nothing off screen or in a hidden tab) and little re-fetch churn:
15–16 players for the whole sequence against 30–38 for active-only, which on
desktop re-downloaded 40 MB to `near`'s 22 MB. Its first screen costs about
half (mobile) to a fifth (desktop) of eager's. Eager downloads each clip only
once, so it moves the fewest bytes over this revisit-heavy sequence, but it
keeps eleven decoders running (ten of them off screen for ~37 s) and missed
over 200 frames while reading on both conditions. The in-flow layout also
removed the full-screen gradient layers the fixed-stage overlay needed:
`near` missed 0–1 frames over 20 ms here, against 7 and 26 on desktop for the
fixed-stage overlay. The opt-in `unloadFar` flag added for shared use is not
enabled on the homepage, so these numbers use the default.

The sections below measured earlier page designs and are **superseded**; they
are kept only as history and do not describe the current page.

## Superseded: fixed-stage overlay homepage (#459/#463), one repetition per strategy

These measured the previous homepage, where a fixed full-viewport stage swapped
renders behind the scrolling copy. Raw files are in `results/raw/` and the
aggregates in `results/mobile.json` and `results/desktop.json`.

### Mobile viewport/device emulation with synthetic wheel scrolling: 1 run per strategy

This is emulation in desktop Chrome, not a phone: a 390×844 CSS px
viewport, DPR 3, `isMobile`, 4× CPU throttling, and 9 Mbit/s down /
1.5 Mbit/s up / 60 ms latency. Scrolling is synthetic wheel gestures, because
synthesized touch gestures did not scroll the page under this emulation.
Physical touch scrolling, real phone hardware, hardware decoders, and
Safari/iOS are **not measured**. Phone-width renders use the 720 px encodes,
and the hero uses its portrait encode.

| | eager | **near (shipped)** | active-only |
| --- | ---: | ---: | ---: |
| Media in the first 2.5 s | 5,612 KB | **2,856 KB** | 2,549 KB |
| Videos loaded / playing on the hero | 11 / 11 | **2 / 1** | 1 / 1 |
| Media over the whole sequence | 7.18 MB | **10.68 MB** | 9.44 MB |
| Media requests | 11 | 18 | 45 |
| Max videos loaded / playing | 11 / 11 | **3 / 1** | 1 / 1 |
| Time with a hidden-layer clip playing | 41.9 s | **0** | 0 |
| Playing while the tab is hidden | 11 | **0** | 0 |
| Media players created / destroyed / max alive | 11 / 0 / 11 | **16 / 13 / 3** | 45 / 44 / 1 |
| Frame delta p95, read / revisit / fling | 16.8 / 16.8 / 16.7 ms | 16.7 / 16.8 / 16.8 ms | 16.8 / 16.8 / 16.7 ms |
| Frames over 20 ms (read, revisit) | 16, 0 | 7, 1 | 5, 0 |
| Long tasks (all during page load) | 2, 489 ms | 2, 498 ms | 3, 559 ms |
| Sections centred, own render shown, clip playing | 10/10 | 10/10 | 10/10 |
| Stop to visible motion, median / max | 10 / 12 ms | 8 / 10 ms | 9 / 11 ms |
| JS heap at end | 2.78 MB | 2.43 MB | 4.34 MB |

### Desktop: 1 run per strategy

Desktop Chrome at 1440×900, DPR 1, with no CPU or network throttling
(loopback) and synthetic wheel scrolling. Desktop renders use the 1280 px
encodes, and the hero uses its landscape encode.

| | eager | **near (shipped)** | active-only |
| --- | ---: | ---: | ---: |
| Media in the first 2.5 s | 15,962 KB | **2,048 KB** | 2,944 KB |
| Videos loaded / playing on the hero | 11 / 11 | **2 / 1** | 1 / 1 |
| Media over the whole sequence | 16.80 MB | **21.80 MB** | 67.35 MB |
| Media requests | 11 | 18 | 46 |
| Max videos loaded / playing | 11 / 11 | **3 / 1** | 1 / 1 |
| Time with a hidden-layer clip playing | 41.0 s | **0** | 0.1 s (one sample) |
| Playing while the tab is hidden | 11 | **0** | 0 |
| Media players created / destroyed / max alive | 11 / 0 / 11 | **16 / 13 / 3** | 46 / 45 / 1 |
| Frame delta p95, read / revisit / fling | 16.8 / 33.4 / 33.4 ms | **16.7 / 16.8 / 16.8 ms** | 16.8 / 16.7 / 16.7 ms |
| Frame delta p99, revisit | 50 ms | **33.4 ms** | 16.8 ms |
| Frames over 20 ms (read, revisit) | 55, 109 | **7, 26** | 10, 1 |
| Long tasks | 1, 61 ms | 1, 56 ms | 1, 60 ms |
| Sections centred, own render shown, clip playing | 10/10 | 10/10 | 10/10 |
| Stop to visible motion, median / max | 18 / 32 ms | 13 / 18 ms | 13 / 14 ms |

Every player reported the software `FFmpegVideoDecoder`. Raw numbers are
in `results/raw/` (repetition 0), and the aggregates in
`results/mobile.json` and `results/desktop.json`.

### What the fixed-stage overlay cost: measured design variants (desktop, `near`, one run each)

The overlay was first built with a blurred, enlarged copy of the poster
behind each render and a CSS mask feathering the edges of the playing video.
Both are drawn again with every frame of software compositing, and they
showed in the frame times. Each line below changes only the overlay styles.

| Overlay variant | Frames over 20 ms (read, revisit) |
| --- | ---: |
| Blurred poster fill + mask on the video (rejected) | 33, 101 |
| Mask on the video only (rejected) | 12, 65 |
| Neither (no edge feathering) | 0, 6 |
| **Final: ground-colour layer + static gradient frame above the picture** | 0, 10 in a separate run; 7, 26 in the final comparison above |
| Earlier split layout, for reference (2 runs, median) | 0, 2 |

The final overlay keeps the frame rate at about 60 Hz on desktop (16.7 ms
p95 in every phase). It still misses more frames in fast revisits than the
plain split layout did, because large gradient layers sit over the playing
video. These are single runs, and the same build measured 10 and 26 revisit
frames over 20 ms in two runs.

## Limits of these measurements (current and superseded)

- **Not a phone.** Mobile numbers are viewport/device emulation with CPU and
  network throttling in desktop Chrome. Real phone CPUs and GPUs, hardware
  video decoders, iOS Safari and its autoplay/power rules, and GPU or decoder
  memory are not measured.
- **Frame timing.** rAF deltas measure main-thread frame cadence, not GPU or
  compositor stalls; headless Chrome decodes (`FFmpegVideoDecoder`) and
  composites in software.
- **Scrolling input.** Timings use synthetic wheel gestures. Real touch-event
  swipes are exercised only by the browser suite's limit checks, not timed.
- **Memory.** The JS heap is the only memory figure available; live players
  (max 3 for `near`, 11 for eager) are the proxy for decoder memory.
- **Bytes.** The Vite dev server asks the browser to revalidate, so re-fetches
  of evicted clips likely cost more here than against the production asset
  cache. With reduced motion or data saving no video is requested until play
  is pressed.
- **Noise.** One run per strategy and condition.

## Superseded: split layout (3 mobile and 2 desktop runs per strategy)

Before the fixed-stage overlay redesign, each render sat beside or above an
opaque copy panel. Those fuller runs are kept in `results/superseded-split-layout/`
(aggregates and raw files) as earlier evidence; they do not measure the final
page. On that layout `near` showed 3 / 1 loaded / playing, 0 hidden-layer
playback, 16 players, and 0–2 frames over 20 ms. Media was 2.8 MB in the
first 2.5 s and 10.7 MB in total in mobile emulation; on desktop it was
4.4 MB and 24.7 MB.

# Build Robots v1

The folder follows the self-contained command layout from `template/v2`,
with its source revision recorded in `template-source.json`. It includes the
Go action runner, Python client, Rust subprocess worker, and Vite test dashboard.
The shared workflow uses `test.json`, a compact test list, and per-run log pages.
All project files stay within this folder; the root CLI only dispatches to it.

```sh
./rosie.sh buildrobots v1 install
./rosie.sh buildrobots v1 lint
./rosie.sh buildrobots v1 format
./rosie.sh buildrobots v1 build
./rosie.sh buildrobots v1 test
./rosie.sh buildrobots v1 test --filter "06. Python unit tests"
./rosie.sh buildrobots v1 test --filter "23. Landing page browser tests"
./rosie.sh buildrobots v1 clean
./rosie.sh buildrobots v1 deploy
./rosie.sh buildrobots v1 dev --port 5192
./rosie.sh buildrobots v1 render-test --port 5195
```

The dashboard opens at `http://127.0.0.1:5192/buildrobots/v1/` and waits for
**Start tests**. Its compact, mobile-friendly rows show only the test name,
description, status, elapsed time, and a log link. Each execution gets a unique
`test-id` and a page at `/buildrobots/v1/logs/?test-id=<id>` with its command,
description, status, timing, group, notes, raw log link, and live output.
Run metadata and output are saved in `logs/<id>.json` and `logs/<id>.log`;
rerunning tests or using `clean` preserves these archives and existing log URLs.
Command output and lifecycle records also stream to stdout.
The dashboard server forwards the same output to its terminal. Captured command
output is retained in `test.json` for failure diagnostics, and a Go selector
that matches no tests fails the row. The CLI and dashboard both read the same
`test.json` inventory; archived run URLs continue to work after the rename.
`build` builds the CLI, Rust
worker, dashboard, and existing website. `deploy` creates a local bundle in
`deploy/local/`, including the website and Blender source; the existing
`npm run deploy` command remains the explicit Cloudflare publication command.

The runner discovers Cargo in `CARGO_HOME/bin` or `~/.cargo/bin`, and checks
standard per-user Python installations on Windows while skipping Store aliases.
These compatibility adjustments change only the command's process environment.
On Windows, UI dependencies use `npm install` so tests can run while Vite keeps
its native bindings open; other platforms retain `npm ci`.
The Python/Rust arithmetic example is retained from the template as a tested
subprocess boundary. Website development still uses the existing npm commands below.

The animated [War Machine Blender model](blender/war-machine.blend) contains
the two Rosie arms, positioner, clamps, gripper, workpieces, weld beads, and
the original MIG head, copper nozzle, and electrode. Its 92.099568-second loop
uses editable native keyframes and needs no plugin. See [model notes](blender/README.md).

The homepage opens on the fast component-swapping film, framed
separately for portrait and landscape screens, then scrolls through the
component index, the ten component renders, the plan and the join
form as one ordinary scrolling page: each render and its text sit in their own
section and scroll together. The opening slide combines the brand, U.S. component
mission and Join CTA with one fast-video playback control. All sections use black
text on white, without gradient overlays. The old `#mission` link aliases `#top`.

The interactive tour at `/tour/` uses one Three.js canvas and one animated 3D asset: the War
Machine cell exported from the saved Blender model. Both arms, positioner,
clamps, gripper, workpieces, growing weld beads and arc follow the native
92.099568-second loop used on advancedmetalresearch.com. The original MIG
head remains attached to the welder flange. The 22 story stops, comparison
charts and join link are retained; changing slides never swaps the model
or restarts its animation. Old globe, campus and component model files remain
as local references and are excluded from the production bundle.

## Run

To render a short weld technique video from the existing recorded simulation,
see [video/README.md](video/README.md). It builds a CadQuery coupon and path
drawing through Pixi, then captures the site's 3D cell view and produces an MP4
plus a source-timed edit manifest. Publishing uses the existing
`rosie youtube v1` command.

Use Node 24 or newer.

```sh
cd buildrobots/v1
npm ci
npm run build
npm run dev:api
# In another terminal:
npm run dev
```

Open http://127.0.0.1:5190. The API process provides a local Cloudflare D1 database for the join form. Local join requests stay in `.wrangler/`; they are not production records.

```sh
npm run check
npm run test:browser
```

For the router workflow on Windows, `scripts/check-homepage.ps1` provides a
repeatable verification command. Configure it as the checkout's router test override. It installs locked dependencies,
runs the full npm check and browser suite,
and checks the local Go runner (`go test -count=1 -v ./...` and `go vet ./...`
inside this folder). The Build Robots GitHub workflow expects the npm checks;
it does not run the monorepo Go suite. From the repository root, after committing,
run `ai-app-router submit test --cwd . --timeout 45m`; explicit `--cwd .` lets the
router resolve a checkout-specific test override. Use `submit review --cwd .`
and `submit pr --cwd .` for independent Claude review and publication.

The layout browser checks cover every section at 320x568, 360x800, 390x844,
844x390 and 1440x900, plus enlarged text (52px headings / 32px copy), keyboard-height
screens and a 320x256 viewport representing 400% zoom. They check top-left headings,
bottom-left supporting content, bottom-right 44px playback controls, no overlap or
sideways overflow, free scrolling and simulated landscape safe-area insets. Keyboard
focus follows the visual order: the hero's Join link, Details link, then playback button.
Playback checks include repeated keyboard play/pause, manual pause across scrolling
with autoplay enabled, retry placement, offscreen pausing and bounded video sources.
No-JS checks retain headings, posters, anchors and the disabled form; reduced motion
shows stills until play is requested. Existing landing tests cover Join navigation,
mocked form failure/retry and local Worker persistence. Form requests stay on loopback.

Screenshots and reports are ignored by Git under
`buildrobots/v1/.render/left-layout-485/`: `layout/` holds top and bottom views of
every section at each viewport; `large-text/`, `safe-area/`, `nojs/`, `controls/`,
`playing/` and `offscreen/` hold the corresponding evidence. The script requires fresh
`browser-results.json` totals and saves complete command output
in `check-commands.log`, plus a PowerShell transcript in `check-homepage.log`.
The keyboard-height checks emulate viewport resizing; a physical phone keyboard is
outside these automated checks.

Issue #487 fits the mission's components individually to their complete native
alpha bounds, with independently composed portrait and landscape media. The
portrait H-frame is a fresh build-1 render from a new vertical whole-cell
camera. The mission sizes its visible products band (77.5% of the portrait
encode, 65% of the landscape one) to the room between the HUD corners. Large
desktops never enlarge the 1280×800 encode past 1.25× or the #482 fit. Exact
asset hashes, bands and budgets are in `src/data/mission-media.json`; the
source/QA recipe is [`framing-487`](../../blender/buildrobots/framing-487/README.md).
`test/browser/component-framing.spec.ts` plays the real clip at seven sizes,
from 320×568 to 2560×1440. It checks that the server serves the installed
bytes and samples all six passes in loop-safe windows. It measures the H-frame
on the page's own decoded playback sample near output frame 330. It compares
that with a reconstructed, uncompressed #482 frame-344 baseline at the #482
page's scale (nearby held poses, not an identical pose). Results:
[COMPONENT-FRAMING-487.md](COMPONENT-FRAMING-487.md).

`check` runs the tour/asset parity, drawing, cabinet placement, homepage markup and media policy, and join-request tests, strict TypeScript checking, the production build, and a Wrangler dry run. Browser checks cover every tour stop, model loading, the component order and mounted drive, layer navigation, deep links/history, phone layout, plan links, the homepage's in-flow sections (render and copy scrolling together) and their media lifecycle, legacy links, and a join request through the real local Worker. Chrome is used locally. GitHub installs Chromium for the same tests.

## Pages and code

`/utah/` is Robotics in Utah, a proposed state policy, as a native page in the
homepage's style. Nothing on it is read from Google Slides or any other outside
service: it is a static asset, built like the homepage and served without the
Worker. Its prose is in `utah/index.html`. The five components with their 100
parts, the installation figures and the policy's tables (pipeline, roles,
funding, measures, timeline, risks, sources) are in `src/utah-data.ts`, and
`src/utah-markup.ts` renders them into the page at build time, so every heading,
table and poster is there before any script runs. Its six video sections (the
welding cell, then one per component) reuse the homepage's renders through
`renderVideoScreen` and the same media controller. The text sections between
them are ordinary page flow (`src/utah.css`); tables stack into labelled rows on
phones, and each component's part list is a `<details>` that a link to it opens.
To change the policy, edit `utah/index.html` or `src/utah-data.ts` and deploy.

- `/`: one ordinary scrolling page of in-flow sections. Nothing is fixed or sticky; each section owns its media.
  - **Corners:** every section has the same hierarchy. The title spans the top row; bottom-left supporting content and the bottom-right playback control occupy separate grid columns. Wrapped or enlarged copy grows the section without covering its button. Its title, a real heading (the hero's h1, then one h2 per section), sits left-aligned in the top left; its play/pause/retry button, if it has a clip, in the bottom right; and every other piece of text in the bottom left. A clip is its section's backdrop: a white backdrop covers the whole section, edge to edge, behind both corners, and the picture sits inside it in the row after the title's real height, so an enlarged, wrapped or zoomed title moves the picture down (and grows the section) instead of covering a product. The box the media controller watches is exactly the drawn picture (the mission's products band), so a clip, autoplayed or started by hand, pauses as soon as its picture leaves the screen. Light sections and clip boxes are pure white (#fff) with no gradient, mask, blur or wash: the picture is contained in the negative space between the corners instead.
  - **Opening slide (`#top`, legacy `#mission`):** brand and mission share one white screen with the fast component-swapping clip. The black "Build Robots" title sits top left, the combined U.S. supply-chain mission and "Join the trade group" link bottom left, and Details/playback bottom right. One controller selects portrait or landscape `public/media/mission-components-4x*`; the early-priority poster remains visible with reduced motion or no JavaScript. The watched products band is contained below the title. Enlarged text or short viewports grow the section without covering its controls. No gradient overlays or duplicated video remain.
  - **Component index (`#components`):** a white screen of its own (at least one viewport tall, growing with large text): the title top left, and in the bottom left the links to the ten component sections.
  - **Component sections:** one per render, `#servomotor` through `#h-frame`. Seven are components (servomotor, strain-wave reducer, EtherCAT servo drive, industrial camera, fiber laser, AI chips and an illustrative battery pack) and three are assemblies (industrial arm, industrial arms at work and the H-frame cell). The two arm sections keep their `#rosie` and `#rosie-tasks` IDs and media file names for existing links and provenance. Each section has its name at the top left, its render as the backdrop, and its number and summary at the bottom left. Its Details link sits immediately above its 44 px play/pause button on the right. The opening slide links to the component index.
  - **Plan (`#plan`)** and **join form (`#join`):** plain white sections with the same corners: the title top left and the content bottom left. Old `#signup` links land on the form.
  - **Layout:**
    - The renders are cutaways shown whole (contained, never cropped) as their section's white backdrop. Each is a native render composited over exact white with its own alpha, with the earlier gray studio grounds and baked presentation captions removed at source and the modeled hardware markings kept (see `ASSET-SOURCES.md`), so the picture meets the white section without a visible edge. Native mobile remakes reserve negative space for accessible HTML text. No masks or blurs: the benchmark measured both costing frames.
    - Phones and portrait tablets: native 9:16 remakes in a section at least one small viewport tall. The frame starts below the title row's room, so at the default text size no model reaches under the title and the bottom-left copy begins below every checked model bound. Whole frames are contained, including on phones taller than 9:16. The frame's size comes from the screen, never the text: short screens and enlarged text grow the section below the picture.
    - Landscape phones, landscape tablets and desktops: the render is contained between the actual title row and the room kept for the bottom-left copy. The media controller watches the exact picture box, not the full white backdrop, so a clip pauses when its picture scrolls out of view even if the section remains visible.
    - Sections are as tall as their content, so text zoom or longer copy simply makes them longer. Scrolling is free (no snapping) and anchor jumps are instant, so Back/Forward return to the right section.
  - **Join links:** the hero's "Join the trade group" link scrolls to the form and focuses the email field. Without JavaScript it is a plain `#join` anchor. The homepage has no links labeled Skip.
  - **Form:** a multiline "What are you building?" box (field `building`, 200 characters, line breaks sent as `\n`), one role, and email, plus a Join us button on its own line below the email box. On phones (760 px wide or less) the form fills the screen below its title inside the safe area and the building box takes the height the other fields leave, keeping at least three lines; on short or keyboard-height screens the section grows and scrolls rather than clipping. This is CSS only. Wider screens keep the compact three-line form, at most 40rem wide, in the bottom left. The browser tests check keyboard height by shrinking the emulated viewport; real phone keyboards still need a check on a device. Its only text besides the form is its visible title, "Join Build Robots". It sends a join request (see below) as a JSON POST from `src/join-form.ts`, keeps the values for retry on errors, and confirms with "Thanks. We received your request to join."
  - **Without JavaScript:** the text, posters, index and anchors all remain, and each component section shows its own poster. The form cannot send without its script, so Join us ships disabled and only the script enables it. In that case the only extra text is "Turn on JavaScript to send this form." The form is `method="post"`, so typed details never go into a URL or the history.
  - The homepage does not load Three.js or any GLB.
- **Homepage media:** one controller (`src/slide-media.ts`) handles the opening slide and all ten renders.
  - It observes each render box itself, so the clip that plays is the one whose picture is actually on screen, never one whose section text happens to be.
  - It keeps at most 3 sources attached and 1 playing: the render most in view once half of it is on screen (the playing one holds on down to a quarter). A clip pauses as soon as its picture leaves the screen, and long copy below an off-screen render plays nothing.
  - It prepares clips within a `100% 0px` IntersectionObserver preload margin, whose vertical percentage resolves against viewport width (390 px above/below on a 390 px-wide phone). The three-source cap still applies, and it releases the least recently viewed source when a new one is needed.
  - It pauses everything in hidden tabs and on page exit, and keeps a visitor's pause for each clip.
  - With reduced motion, data saving or a rejected autoplay it shows stills until play is pressed. A media error leaves the still and a Retry button.
  - The opening slide and remade components follow the screen orientation (native portrait and landscape encodes). Landscape component frames get 720 px encodes or 1280 px when displayed wider. Rotation and resizing reselect loaded sources, preserve manual pause, and release distant sources instead of downloading a new size offscreen.
  - Media provenance and encoding steps are in `ASSET-SOURCES.md`. The strategy comparison behind this policy is in `test/bench/README.md` (`npm run bench:components`).
- `/tour/`: opens on War Machine (`#navigate`) with the message “Build robots in the U.S.” The same animated cell stays visible throughout the story; Home returns to the opening copy and End opens the final story stop. Explicit slide and site deep links remain available, including redirects from old `/#...` bookmarks. The China (`#china`) and electricity (`#power`) slides show annual China–U.S. line charts with source links and downloadable CSV data. Drag to orbit the cell. Scroll, pinch, arrows, Pause/Play and Space control story navigation independently of the production cycle. Reduced-motion preferences freeze the model; hidden tabs suspend its clock.
- `/components/`: forwards to the homepage. `/components/` opens `#components`, and a deep link such as `/components/#reducer` opens `/#reducer`. The forward replaces the history entry. Without JavaScript the page links to every component section.
- `/components/<slug>/`: opens that component, part or material at the top and places its immediate constituents in the sections below. Details links continue through the graph to raw feedstocks such as chalcopyrite, hematite and bauxite. Vite emits a static page per catalog entry for direct links, reloads and navigation without JavaScript. Unrendered nodes use a static constituent or material graphic. Rendered nodes use their own existing media and the same playback controller as the homepage. See [issue #490 verification and material references](COMPONENT-DETAILS-490.md).
- `/plan/`: the proposed manufacturing network and its operating gates. Its join links open `/#join`.
- `/video/`: the authenticated multi-track video composer (`video/index.html`, `src/video.ts`, `src/video.css`, `public/video/catalog.json`). Supports `V1`/`MIX`/`V2`/`A1` lanes, drag-to-reorder clips, left/right trim handles, blend zone dragging, bi-directional `Video` / `Rendered MP4` / timeline playhead sync, `Source` preview + `Set In-Point` (`safe_end`-clamped), `Clip Settings` inspector, `Menu` (`Light Mode`, 7-step `Run Test Tour`, `Download Video`, `Open in Drive`, `Clear Timeline`), `Config` (`Ambient Audio`, `Timeline Zoom`), in-browser `<canvas>` + WebAudio `MediaRecorder` export (`media-src 'self' blob:` in `public/_headers`), and Cloudflare D1 persistence (`GET/POST /api/video/project`). Automated end-to-end coverage runs via `npm run test:video` (`test/browser/video.spec.ts`) and against production via `npm run test:video:live` (`scripts/video-live-test.mjs`, which also checks live Git LFS MP4 byte-range delivery and restores the user's saved D1 project).
- `/signup/`: forwards to the homepage form (`/#join`). Without JavaScript it shows a link to the form. `/join` and `/join/` redirect here.
- `src/tour.ts`: all stop titles, descriptions, layer numbers, and seven candidate regions.
- `src/main.ts`: scroll/pinch/keyboard navigation, deep links, and automatic playback. The tour starts on load, advances every nine seconds, and loops through all 22 stops. Pause/Play and Space toggle playback; manual navigation or dragging pauses it. Hidden tabs suspend the timer and resume on return when playback is enabled. Automatic advances replace the current history entry. Video capture mode keeps automatic playback disabled.
- `src/home.ts` and `src/home-page.ts`: the homepage entry, which covers legacy tour bookmarks, the join links and the media controller. Posters are native lazy images.
- `src/components-markup.ts` and `src/components-data.ts`: the index, the component sections (each with its render box and button) and the hero's button, generated into `index.html` at build time.
- `src/join-form.ts`: the join form. `src/forward.ts`: the `/components/` and `/signup/` forwarding pages.
- `src/home.css`: the shared corner layout, opening slide, index and component sections. The plan and form keep their rules in `src/style.css`. `public/media/` contains the optimized videos and posters, stored in Git LFS and fetched by CI before the build.
- `src/comparison-data.ts` and `src/comparison-chart.ts`: annual robot installations (1999–2024, IFR World Robotics 2025) and annual electricity generation (2000–2025, Ember September 2026 snapshot), adapted from the source site's chart code and pinned data. Installations measure robots put into use in each country, including imports. The chart excludes unqualified China zeros before 1999 and uses annual observations rather than the source site's cumulative totals.
- `src/geography.ts`: H3 globe, state boundaries, and source road/rail/runway maps.
- `src/globe-geometry.ts`: H3 cell fills and perimeter outlines, plus camera clipping planes for each viewing distance.
- `src/scene.ts` and `src/war-machine-scene.ts`: the single-model scene entry point, responsive isometric camera, native Three.js animation playback, and model loading. `public/models/war-machine.glb` is the only model requested. Decoder files come from the locked Three.js dependency.
- `src/line-drawing.ts`: crease edges, closed-mesh silhouettes, hidden rear edges, and enclosure cutaways.
- `src/component-placement.ts`: fits the EtherCAT drive inside the catalog electrical cabinet.
- `src/models/`: the retained factory/robot geometry and binary component decoder.
- `worker/index.ts` and `worker/join-email.ts`: join-request validation, rate limiting, D1 persistence, and automatic notifications to the organizer at `timcash@gmail.com`. No record-reading API is exposed.

The original seven-layer story data and all 22 source stops are checked in
`test/tour.test.ts`. They now provide copy and chart navigation around the one
War Machine scene. Geographic and component construction modules are retained
as source references, without being imported by the live scene. Current
priorities are recorded at the top of [the Build Robots goals](../GOAL.md).

The DAG editor, CAD authoring workspace, local CI database/agent, video compositor, and source deployment CLI are omitted. The normal build needs no sibling checkout, Blender, ClassCAD account, or API credentials. Runtime assets and fonts come from this folder or locked npm dependencies. See `ASSET-SOURCES.md`.

The cell uses crease edges and closed-mesh silhouettes with depth-only surfaces
hiding rear edges. The enclosure stays a faint cutaway, keeping both arms and
the welding head visible. The isometric camera fits the assembly on desktop
and phone layouts. Add `?profile=1` for rendering statistics. The model manifest
and animation tests verify the source checksum, welding-head attachment,
motion on both arms, exact clip duration and seamless loop closure.

## Signup and deployment

The production Worker uses the dedicated `buildrobots-v1-signups` D1 database created in the AMR Cloudflare account. Its explicit database ID in `wrangler.toml` lets deployments reuse it without provisioning a database. The Worker initializes its schema and preserves existing records before the first write. `signups` holds one contact per normalized email, with the latest specialty, roles, message and source hostname, the original UTC creation time, and the `consent_version` it was created with.

The homepage form sends a **join request**. It asks for no consent and subscribes nobody. The worker ignores any `consent` value an old cached page might send. The `consent_version` column is kept for schema compatibility and as a historical record:
- Values starting `buildrobots-interest-` mean the visitor agreed to email updates on the earlier newsletter forms.
- `join-request-2026-11` marks a contact first created by a join request, with no consent to email updates.
- A later join request never overwrites an existing contact's value, so historical consent is neither erased nor extended. `messages` retains each distinct nonempty message and its submission context, including the original messages from before this table existed. Identical retries do not create duplicate messages. Contact and message writes run in one D1 transaction. Keep production exports private.

Inspect contacts and message history privately in Cloudflare → Storage & databases → D1 SQLite Database → `buildrobots-v1-signups` → Console or Explore Data. For example:

```sql
SELECT s.email, m.created_at, m.component, m.roles, m.message, m.source
FROM messages AS m JOIN signups AS s ON s.id = m.signup_id
ORDER BY m.created_at DESC;
```

Each accepted join request is saved to D1 and emailed to the organizer at
`timcash@gmail.com` from `join@buildrobots.us`, with the visitor as Reply-To.
Nothing is sent to the visitor. The "new join request" email includes every
form field, the source hostname and the UTC submission time. It states that the
visitor did not agree to receive email updates. Notifications queued earlier by
the newsletter forms still report the consent those visitors gave. The `JOIN_EMAIL` binding is restricted to this one verified
destination. Contact, message, and email outbox writes share one transaction.
Failed sends stay in `signup_email_outbox`; a five-minute cron retries pending
notifications. Identical normalized retries use one outbox entry, while changed
details create a new notification. Spam traps and rejected forms never email.
Existing historical contacts are retained without sending a backlog.

Domain email uses Cloudflare Email Routing: the catch-all for `@buildrobots.us`
also forwards incoming mail to `timcash@gmail.com`. Incoming email routing and
form notification delivery are configured independently.

GitHub Actions runs checks and browser tests on pull requests. Pushes to `main` that change this folder deploy the built `dist/` and Worker using the existing repository secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. The token needs Workers deployment and Workers Routes permissions for the AMR account and `buildrobots.us` zone. Signup writes use the Worker's D1 binding; CI does not export signup records. No source-site credentials or mail bindings were copied.

The Worker handles every path on `buildrobots.us` and `www.buildrobots.us` using zone routes. Both hostnames must have proxied DNS records in Cloudflare. Their origin is unused while these routes are active. The wildcard parking record is independent. The registrar transfer is complete.

## Tailnet preview

The preview is mounted at https://legion.tail3786ed.ts.net/buildrobots/v1/. Start Vite with `VITE_BASE_PATH=/buildrobots/v1/` and proxy that prefix to `http://127.0.0.1:5190/buildrobots/v1/` with Tailscale Serve. Its API runs on loopback port 5191. The preview processes must be running on Legion. The production build uses `/` as its base path.

# Build Robots

Standalone repository for the [buildrobots.us](https://buildrobots.us) web platform, Cloudflare Worker API & D1 backend, Blender component sources, and multi-language test toolchain.

## Layout

- [`v1/`](v1/) — Web application (Vite + TypeScript + Three.js + H3), Cloudflare Worker (`worker/`), Playwright browser test suite, Go CLI & test runner (`cli.go`, `test.json`), Rust worker (`rust/`), Python client (`python/`), and test dashboard (`ui/`).
- [`blender/`](blender/) — Blender master scenes, component renders, framing provenance, and verification scripts (`MANIFEST.json`, `SHA256SUMS`, `check_blend.py`, `verify_sources.py`).
- [`GOAL.md`](GOAL.md) — Site and component drawing goals.
- [`.github/workflows/buildrobots-v1.yml`](.github/workflows/buildrobots-v1.yml) — CI/CD workflow running `npm run check`, Playwright browser tests, and Cloudflare Workers deployment.

## Quick start

```bash
cd v1
npm ci
npm run check          # Node unit tests, tsc, Vite build, wrangler dry-run
npm run test:browser   # Playwright browser test suite
npm run test:video     # End-to-end Playwright suite for /video/
npm run test:video:live # Live end-to-end Playwright runner against https://buildrobots.us/video/
npm run test:admin     # Playwright browser test for /admin/ D1 permissions DB editor
go test ./...          # Go CLI and module tests
go run . dev           # Start the interactive test dashboard (http://127.0.0.1:5192/buildrobots/v1/)
go run . test          # Run test.json inventory rows
```

## Video Composer (`/video/`)

The `/video/` multi-track studio (`v1/video/index.html`, `v1/src/video.ts`, `v1/src/video.css`) provides a sharp rectilinear editor with `V1`, `MIX`, `V2`, and `A1` lanes persisted per user in Cloudflare D1 (`GET/POST /api/video/project`):

- **Direct timeline editing:** drag clip blocks horizontally to reorder, drag left/right clip edge handles to trim start (`ss`) and duration (`dur`), drag `MIX` blend zones to adjust transition frames (`0f–30f`), and click `A1` audio blocks to select clips.
- **Bi-directional Video ↔ Timeline sync:** moving the `Video` scrubber, stepping `-1f` / `+1f`, toggling `Play` / `Pause` (`Space`), dragging the timeline playhead handle, or seeking `Rendered MP4` keeps the live composited preview, active clip highlight, timecode, and `Clip Settings` inspector in sync.
- **Source preview & Clip Settings:** preview any of the 39 catalog assets in `Source`, `+ Add` directly or `Set In-Point` (with automatic `safe_end` clamping), and edit Start, Duration, Framing, Blend transition/frames, Audio bed, Left/Right order, Duplicate, and Remove.
- **Menu, Config & In-Browser Render:** `Menu` holds `Light Mode`, the 7-step `Run Test Tour`, `Download Video`, `Open in Drive`, `Clear Timeline`, and site navigation; `Config` holds `Ambient Audio` and `Timeline Zoom`; `Render` composites `1280×720` video + procedural WebAudio in-browser via `<canvas>` + `MediaRecorder` and loads the `blob:` output directly into `Rendered MP4` and `Download Video`.

### End-to-end automation

- `cd v1 && npm run test:video` runs [`v1/test/browser/video.spec.ts`](v1/test/browser/video.spec.ts) (5 serial Playwright tests exercising every `/video/` control, reload persistence, the 7/7 test tour, and real in-browser rendering with zero console/page errors).
- `cd v1 && npm run test:video:live` runs [`v1/scripts/video-live-test.mjs`](v1/scripts/video-live-test.mjs) directly against `https://buildrobots.us/video/`, verifying real Git LFS MP4 binary + HTTP byte-range delivery, every interactive control, live Cloudflare D1 persistence across reload, and clean backup/restore of the saved D1 project.

## Admin Access & Permissions Database (`/admin/`)

Hosted entirely on Cloudflare Workers + D1 (`buildrobots-v1-signups`), `/admin/` (`v1/admin/index.html`, `v1/src/admin.ts`, `v1/worker/admin.ts`) provides an owner-only database editor for managing user access across every gated site page (`render`, `video`, `supply-chain`, `generate`, `assembler`, `map`, `contracts`, `policy`, `workforce`, `mesh`):

- **D1 tables:** `access_groups`, `user_groups`, and `user_page_permissions` alongside `invited_users`, `rate_limit_settings`, and `usage_ledger`.
- **Query & filter:** filter users, groups, and pages by text/tokens (`group:<slug>`, `page:<slug>`, `status:active`), group dropdown, page dropdown, and access state (`Allowed` / `Denied`).
- **1-click toggles:** turn any page `ON` / `OFF` per user (explicit override `ON*` / `OFF*`) or per group (`Groups` table), bulk-toggle a page across filtered users, assign/remove group chips inline, and enforce HTTP `403` at the Cloudflare Worker edge on both HTML pages and `/api/render/*` + `/api/video/*`.

## Deployment

Pushes to `main` deploy automatically via GitHub Actions once `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` repository secrets are configured. The workflow pulls Git LFS assets (`v1/blender/war-machine.blend`, `v1/public/media/*`, `v1/public/video/*`), runs `npm run check` and `npm run test:browser`, and deploys to Cloudflare Workers.

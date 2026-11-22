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
go test ./...          # Go CLI and module tests
go run . dev           # Start the interactive test dashboard (http://127.0.0.1:5192/buildrobots/v1/)
go run . test          # Run test.json inventory rows
```

## Deployment

Pushes to `main` deploy automatically via GitHub Actions once `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` repository secrets are configured.

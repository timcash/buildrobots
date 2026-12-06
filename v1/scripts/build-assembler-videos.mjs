#!/usr/bin/env node
/**
 * Build Robots End-to-End Assembler Video Pipeline (Zero Blender, Persistent Per-Clip Cache).
 *
 * - Renders & encodes each clip independently via WebCodecs + mediabunny into a
 *   content-addressed disk cache at `v1/.cache/assembler-clips/<aspect>/<clipId>-<hash>.json`.
 * - Unchanged clips skip WebGL rendering & WebCodecs encoding completely and mux
 *   directly into fast-start H.264 MP4s for all requested aspect ratios:
 *     - landscape (1280x720) -> v1/public/media/buildrobots-reel-landscape.{mp4,jpg}
 *     - square    (960x960)  -> v1/public/media/buildrobots-reel-square.{mp4,jpg}
 *     - portrait  (720x1280) -> v1/public/media/buildrobots-reel-portrait.{mp4,jpg}
 *
 * Usage:
 *   node v1/scripts/build-assembler-videos.mjs [--aspects landscape,square,portrait] [--fps 24] [--no-cache]
 */

import crypto from "node:crypto";
import http from "node:http";
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));
const v1Dir = resolve(__dirname, "..");
const distDir = join(v1Dir, "dist");
const mediaDir = join(v1Dir, "public", "media");
const cacheRoot = join(v1Dir, ".cache", "assembler-clips");

const ASPECTS = {
  landscape: { width: 1280, height: 720 },
  square: { width: 960, height: 960 },
  portrait: { width: 720, height: 1280 },
};

const args = process.argv.slice(2);
const flagVal = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};
const hasFlag = (name) => args.includes(name);

const requestedAspects = flagVal("--aspects", "landscape,square,portrait")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s in ASPECTS);
const fps = Number(flagVal("--fps", "24"));
const noCache = hasFlag("--no-cache");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
};

function computeSourceHash() {
  const h = crypto.createHash("sha256");
  for (const rel of [
    "src/assembler/scenes.ts",
    "src/assembler/cad-workplane.ts",
    "src/assembler/video-encoder.ts",
    "src/assembler-video.ts",
  ]) {
    const p = join(v1Dir, rel);
    if (existsSync(p)) h.update(readFileSync(p));
  }
  return h.digest("hex").slice(0, 16);
}

function startStaticServer(rootDir) {
  return new Promise((resolveServer) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      let filePath = join(rootDir, urlPath);
      if (existsSync(filePath) && statSync(filePath).isDirectory()) {
        filePath = join(filePath, "index.html");
      }
      if (!existsSync(filePath)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      res.end(readFileSync(filePath));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port });
    });
  });
}

function saveDataUrlJpg(dataUrl, outPath) {
  const b64 = dataUrl.replace(/^data:image\/jpeg;base64,/, "");
  writeFileSync(outPath, Buffer.from(b64, "base64"));
}

async function main() {
  if (!existsSync(join(distDir, "assembler-video", "index.html"))) {
    throw new Error("v1/dist/assembler-video/index.html missing; run `./buildrobots.sh build` first.");
  }
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(cacheRoot, { recursive: true });

  const sourceHash = computeSourceHash();
  const { server, port } = await startStaticServer(distDir);
  const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const launchOpts = {
    headless: true,
    args: ["--use-gl=angle", "--enable-webgl", "--ignore-gpu-blocklist"],
  };
  if (existsSync(chromePath)) launchOpts.executablePath = chromePath;

  const browser = await chromium.launch(launchOpts);
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on("pageerror", (err) => console.error("PAGEERROR:", err));
    await page.goto(`http://127.0.0.1:${port}/assembler-video/?headless=1&w=1280&h=720`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__assemblerVideo));

    const clips = await page.evaluate(() => window.__assemblerVideo.getDefaultClips());
    console.log(`Assembler Video Pipeline (sourceHash=${sourceHash}, fps=${fps}, aspects=${requestedAspects.join(",")})`);

    for (const aspectName of requestedAspects) {
      const { width, height } = ASPECTS[aspectName];
      const aspectCacheDir = join(cacheRoot, aspectName);
      mkdirSync(aspectCacheDir, { recursive: true });

      // 1. Poster frame
      const posterDataUrl = await page.evaluate(
        ({ w, h }) => window.__assemblerVideo.renderFrame("workcell-clean", 0.52, w, h),
        { w: width, h: height },
      );
      saveDataUrlJpg(posterDataUrl, join(mediaDir, `buildrobots-reel-${aspectName}.jpg`));

      // 2. Per-clip cached encoding
      const cachedClips = [];
      let hits = 0;
      let misses = 0;
      for (const clip of clips) {
        const fp = `${clip.id}-${width}x${height}x${fps}-${clip.durationSec}s-${sourceHash}`;
        const cacheFile = join(aspectCacheDir, `${fp}.json`);
        if (!noCache && existsSync(cacheFile)) {
          cachedClips.push(JSON.parse(readFileSync(cacheFile, "utf8")));
          hits++;
        } else {
          const encoded = await page.evaluate(
            ({ c, w, h, f, key }) => window.__assemblerVideo.encodeClip(c, w, h, f, key),
            { c: clip, w: width, h: height, f: fps, key: fp },
          );
          writeFileSync(cacheFile, JSON.stringify(encoded));
          cachedClips.push(encoded);
          misses++;
        }
      }

      // 3. Mux cached per-clip packets into final fast-start H.264 MP4
      const muxed = await page.evaluate(
        ({ list, f }) => window.__assemblerVideo.muxClipsBase64(list, f),
        { list: cachedClips, f: fps },
      );
      const mp4Buf = Buffer.from(muxed.base64, "base64");
      const outPath = join(mediaDir, `buildrobots-reel-${aspectName}.mp4`);
      writeFileSync(outPath, mp4Buf);
      console.log(
        `  [${aspectName} ${width}x${height}] ${outPath} (${(mp4Buf.length / 1024).toFixed(0)} KB, ${muxed.frameCount} frames, ${muxed.durationSec.toFixed(1)}s, mux=${muxed.muxTimeMs}ms, cache=${hits}/${clips.length} hits, encoded=${misses})`,
      );
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

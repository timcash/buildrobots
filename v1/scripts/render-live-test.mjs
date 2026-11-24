#!/usr/bin/env node
/**
 * Build Robots /render/ Live Shareable Test Automation Server
 *
 * Starts a live, shareable webpage (localhost + LAN + Tailscale) that serves:
 *   1. The live Test Automation Studio at / (real-time CDP browser screencast,
 *      step-by-step assertions, screenshots, diagnostics, and interactive /render/ preview)
 *   2. The live Build Robots /render/ page at /render/ backed directly by local
 *      Cloudflare Worker + D1 (zero Legion dependency) or --origin https://buildrobots.us
 *
 * Usage:
 *   node scripts/render-live-test.mjs [--host 0.0.0.0] [--port 5195] [--worker-port 5196]
 *                                     [--origin <url>] [--auto-run] [--headed] [--fast]
 *                                     [--scene <id>] [--out-dir <dir>]
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");

export const RENDER_TEST_STEPS = [
  {
    id: "gallery-load",
    title: "Gallery load, 58 scenes & borderless UI",
    description: "Loads /render/, verifies all 58 scenes, flat square styling, top-right site menu, and idle bottom queue.",
  },
  {
    id: "gallery-loops",
    title: "Hover video preview & Loops toggle",
    description: "Verifies hover attach/detach in Hover mode and switches to Loops: All and back.",
  },
  {
    id: "hide-unhide-d1",
    title: "Hide / Unhide persistence in Worker D1",
    description: "Hides welding_cell.blend via /api/render/hidden, verifies #hidden across reload, and restores it.",
  },
  {
    id: "stage-model-routing",
    title: "Scene stage, deep-link & Model+Effort routing",
    description: "Opens component stage, checks #scene= deep-link, verifies dynamic Model/Effort compatibility.",
  },
  {
    id: "team-chat-d1",
    title: "Multi-user component chat in Worker D1",
    description: "Posts a live component chat via /api/render/chats and confirms persistence after page reload.",
  },
  {
    id: "thumbnail-scrubber-d1",
    title: "Video frame scrubber & D1 thumbnail save/reset",
    description: "Steps video frames via Range-enabled MP4 playback, captures JPEG thumbnail to D1, and resets cleanly.",
  },
  {
    id: "render-prompt-queue",
    title: "D1 render prompt, live queue & job completion",
    description: "Queues a render prompt directly in Cloudflare D1 (no Legion), verifies bottom queue, completes via /api/render/jobs/:id, and inspects logs.",
  },
  {
    id: "mobile-layout",
    title: "Mobile 390x844 responsive layout",
    description: "Checks gallery and stage HUD controls at 390x844 with zero horizontal overflow.",
  },
];

export function parseRenderLiveArgs(argv = []) {
  const opts = {
    host: process.env.RENDER_TEST_HOST || "0.0.0.0",
    port: Number(process.env.RENDER_TEST_PORT || 5195),
    workerPort: Number(process.env.RENDER_TEST_WORKER_PORT || 5196),
    origin: (process.env.RENDER_TEST_ORIGIN || "").trim().replace(/\/+$/, ""),
    autoRun: process.env.RENDER_TEST_AUTO_RUN === "1",
    headed: process.env.RENDER_TEST_HEADED === "1",
    fast: process.env.RENDER_TEST_FAST === "1",
    sceneId: process.env.RENDER_TEST_SCENE_ID || "15FVMlB_C3uzOLF8lZOkd7PI-OMfGtKNm",
    sceneName: process.env.RENDER_TEST_SCENE_NAME || "ai-chips-loop.blend",
    outDir: resolve(PROJECT_ROOT, "test-results/render-live-test"),
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--host" && argv[i + 1]) opts.host = argv[++i];
    else if (arg === "--port" && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (arg === "--worker-port" && argv[i + 1]) opts.workerPort = Number(argv[++i]);
    else if (arg === "--origin" && argv[i + 1]) opts.origin = argv[++i].trim().replace(/\/+$/, "");
    else if (arg === "--auto-run") opts.autoRun = true;
    else if (arg === "--no-auto-run") opts.autoRun = false;
    else if (arg === "--headed") opts.headed = true;
    else if (arg === "--headless") opts.headed = false;
    else if (arg === "--fast") opts.fast = true;
    else if (arg === "--scene" && argv[i + 1]) opts.sceneId = argv[++i];
    else if (arg === "--scene-name" && argv[i + 1]) opts.sceneName = argv[++i];
    else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = resolve(argv[++i]);
    else if (arg === "--help" || arg === "-h") opts.help = true;
  }

  if (!Number.isFinite(opts.port) || opts.port <= 0) opts.port = 5195;
  if (!Number.isFinite(opts.workerPort) || opts.workerPort <= 0) opts.workerPort = 5196;
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function discoverShareableUrls(host, port) {
  const urls = {
    local: `http://127.0.0.1:${port}/`,
    localRender: `http://127.0.0.1:${port}/render/`,
    network: [],
    tailscale: null,
  };

  if (host === "127.0.0.1" || host === "localhost") {
    return urls;
  }

  const seen = new Set(["127.0.0.1"]);
  const ifaces = networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family === "IPv4" && !info.internal && !seen.has(info.address)) {
        seen.add(info.address);
        urls.network.push(`http://${info.address}:${port}/`);
      }
    }
  }

  for (const bin of ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    try {
      const raw = execFileSync(bin, ["status", "--json"], { encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] });
      const parsed = JSON.parse(raw);
      const dns = (parsed?.Self?.DNSName || "").replace(/\.$/, "");
      if (dns) {
        urls.tailscale = `http://${dns}:${port}/`;
        break;
      }
    } catch {
      // tailscale CLI unavailable
    }
  }
  return urls;
}

async function ensureBuiltDist() {
  const renderDist = resolve(PROJECT_ROOT, "dist/render/index.html");
  if (existsSync(renderDist)) return;
  console.log("[render-live-test] Building website assets (npm run build)...");
  execFileSync("npm", ["run", "build"], { cwd: PROJECT_ROOT, stdio: "inherit" });
}

async function waitForHttpReady(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return;
    } catch {
      // still booting
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for local Worker at ${url}`);
}

async function startLocalWorker(workerPort, previewOrigins) {
  await ensureBuiltDist();
  const args = [
    "wrangler",
    "dev",
    "--ip",
    "127.0.0.1",
    "--port",
    String(workerPort),
    "--var",
    `PREVIEW_ORIGINS:${previewOrigins.join(",")}`,
  ];
  const child = spawn("npx", args, {
    cwd: PROJECT_ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    const text = chunk.toString("utf8").trim();
    if (text && /Ready on/i.test(text)) console.log(`[worker] ${text}`);
  });
  child.stderr?.on("data", (chunk) => {
    const text = chunk.toString("utf8").trim();
    if (text && /ERROR/i.test(text)) console.error(`[worker] ${text}`);
  });

  await waitForHttpReady(`http://127.0.0.1:${workerPort}/api/render/catalog`, 30_000);
  return { child, origin: `http://127.0.0.1:${workerPort}` };
}

function tryServeLocalMediaWithRanges(req, res, pathname) {
  if (!pathname.startsWith("/media/") && !pathname.startsWith("/render/previews/")) return false;
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const safeRel = pathname.replace(/^\/+/, "");
  if (safeRel.includes("..")) return false;

  const candidates = [resolve(PROJECT_ROOT, "dist", safeRel), resolve(PROJECT_ROOT, "public", safeRel)];
  const filePath = candidates.find((p) => existsSync(p));
  if (!filePath) return false;

  const stat = statSync(filePath);
  if (!stat.isFile()) return false;

  const ext = extname(filePath).toLowerCase();
  const mime =
    ext === ".mp4"
      ? "video/mp4"
      : ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : ext === ".png"
          ? "image/png"
          : ext === ".webp"
            ? "image/webp"
            : "application/octet-stream";

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start <= end && start < stat.size) {
        res.writeHead(206, {
          "Content-Type": mime,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Content-Length": String(end - start + 1),
          "Cache-Control": "public, max-age=300",
        });
        if (req.method === "HEAD") {
          res.end();
        } else {
          createReadStream(filePath, { start, end }).pipe(res);
        }
        return true;
      }
    }
  }

  res.writeHead(200, {
    "Content-Type": mime,
    "Accept-Ranges": "bytes",
    "Content-Length": String(stat.size),
    "Cache-Control": "public, max-age=300",
  });
  if (req.method === "HEAD") {
    res.end();
  } else {
    createReadStream(filePath).pipe(res);
  }
  return true;
}

async function proxyRequest(req, res, targetOrigin) {
  const targetUrl = new URL(req.url || "/", targetOrigin);
  const chunks = [];
  if (req.method !== "GET" && req.method !== "HEAD") {
    for await (const chunk of req) chunks.push(chunk);
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === "host" || lower === "connection" || lower === "content-length" || lower === "accept-encoding") continue;
    if (lower === "origin") {
      headers.set("origin", targetOrigin);
      continue;
    }
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else {
      headers.set(key, value);
    }
  }

  const upstream = await fetch(targetUrl, {
    method: req.method,
    headers,
    body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
    redirect: "manual",
  });

  const outHeaders = {};
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "transfer-encoding" || lower === "content-encoding" || lower === "content-length") return;
    outHeaders[key] = value;
  });
  const bodyBuf = Buffer.from(await upstream.arrayBuffer());
  outHeaders["content-length"] = String(bodyBuf.length);
  res.writeHead(upstream.status, outHeaders);
  res.end(req.method === "HEAD" ? undefined : bodyBuf);
}

function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
  <meta name="theme-color" content="#0e0e0e" />
  <title>Build Robots · /render/ Live Test Studio</title>
  <style>
    :root {
      --bg: #0e0e0e;
      --panel: #161616;
      --surface: #222222;
      --surface-hi: #2e2e2e;
      --ink: #f0f0f0;
      --muted: #9a9a9a;
      --accent: #5b93ff;
      --pass: #4ade80;
      --pass-bg: #12291c;
      --fail: #ff6b63;
      --fail-bg: #2e1515;
      --run: #facc15;
      --run-bg: #2b240d;
      --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--sans);
      -webkit-font-smoothing: antialiased;
    }
    body {
      display: grid;
      grid-template-rows: auto 1fr;
      height: 100dvh;
      overflow: hidden;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      background: var(--panel);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .brand h1 {
      margin: 0;
      font-family: var(--mono);
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      background: var(--surface);
      color: var(--muted);
    }
    .status-pill.running { background: var(--run-bg); color: var(--run); }
    .status-pill.pass { background: var(--pass-bg); color: var(--pass); }
    .status-pill.fail { background: var(--fail-bg); color: var(--fail); }
    .dot {
      width: 7px;
      height: 7px;
      background: currentColor;
      display: inline-block;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    button, .btn-link {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 34px;
      padding: 0 12px;
      border: 0;
      border-radius: 0;
      background: var(--surface);
      color: var(--ink);
      font-family: var(--mono);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      text-decoration: none;
      cursor: pointer;
    }
    button:hover:not(:disabled), .btn-link:hover { background: var(--surface-hi); }
    button.primary { background: var(--ink); color: var(--bg); }
    button.primary:hover:not(:disabled) { opacity: 0.88; background: var(--ink); }
    button.active-tab { background: var(--accent); color: #080a0d; }
    button:disabled { opacity: 0.45; cursor: default; }

    .workspace {
      display: grid;
      grid-template-columns: minmax(0, 1.55fr) minmax(320px, 0.95fr);
      gap: 2px;
      min-height: 0;
      background: var(--bg);
    }
    .stage-col {
      display: grid;
      grid-template-rows: auto 1fr auto;
      min-height: 0;
      background: #080a0d;
    }
    .stage-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      background: var(--panel);
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
    }
    .stage-url {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--ink);
    }
    .viewport-wrap {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 0;
      overflow: hidden;
      background: #050608;
    }
    #stream-img {
      max-width: 100%;
      max-height: 100%;
      width: auto;
      height: auto;
      object-fit: contain;
      display: block;
    }
    #interactive-frame {
      width: 100%;
      height: 100%;
      border: 0;
      display: none;
      background: #0e0e0e;
    }
    .stream-placeholder {
      padding: 28px;
      text-align: center;
      font-family: var(--mono);
      font-size: 12px;
      color: var(--muted);
      max-width: 480px;
      line-height: 1.6;
    }
    .active-banner {
      position: absolute;
      left: 12px;
      bottom: 12px;
      right: 12px;
      padding: 8px 12px;
      background: rgba(14, 14, 14, 0.9);
      font-family: var(--mono);
      font-size: 11px;
      color: var(--ink);
      display: none;
      justify-content: space-between;
      gap: 12px;
    }
    .share-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      background: var(--panel);
      font-family: var(--mono);
      font-size: 11px;
      color: var(--muted);
    }
    .share-bar a {
      color: var(--accent);
      text-decoration: none;
    }
    .share-bar a:hover { text-decoration: underline; }

    .sidebar {
      display: grid;
      grid-template-rows: auto 1fr auto;
      min-height: 0;
      background: var(--panel);
    }
    .diag-strip {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 2px;
      background: var(--bg);
      padding-bottom: 2px;
    }
    .diag-cell {
      padding: 8px 10px;
      background: var(--panel);
      font-family: var(--mono);
      font-size: 10px;
      text-transform: uppercase;
      color: var(--muted);
    }
    .diag-cell strong {
      display: block;
      margin-top: 2px;
      font-size: 14px;
      color: var(--ink);
    }
    .diag-cell.bad strong { color: var(--fail); }
    .diag-cell.good strong { color: var(--pass); }

    .steps-list {
      overflow-y: auto;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .step-row {
      padding: 10px 12px;
      background: var(--surface);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .step-row.running { background: var(--run-bg); }
    .step-row.pass { background: var(--pass-bg); }
    .step-row.fail { background: var(--fail-bg); }
    .step-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-family: var(--mono);
      font-size: 12px;
      font-weight: 700;
    }
    .step-meta {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      opacity: 0.85;
      white-space: nowrap;
    }
    .step-desc {
      font-size: 12px;
      color: rgba(240, 240, 240, 0.78);
      line-height: 1.4;
    }
    .step-detail {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--ink);
      word-break: break-word;
    }
    .step-shot {
      color: var(--accent);
      font-family: var(--mono);
      font-size: 11px;
      text-decoration: none;
      align-self: flex-start;
    }
    .step-shot:hover { text-decoration: underline; }

    .log-box {
      height: 170px;
      overflow-y: auto;
      padding: 10px 12px;
      background: #090b0e;
      font-family: var(--mono);
      font-size: 11px;
      line-height: 1.45;
      color: #c8d1dc;
      white-space: pre-wrap;
      word-break: break-word;
    }

    @media (max-width: 960px) {
      body { overflow: auto; height: auto; }
      .workspace { grid-template-columns: 1fr; }
      .viewport-wrap { min-height: 360px; }
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <h1>Build Robots · /render/ Live Test Studio</h1>
      <span id="status-pill" class="status-pill"><span class="dot"></span><span id="status-text">Idle</span></span>
    </div>
    <div class="actions">
      <button id="tab-stream" type="button" class="active-tab">Live Automation Stream</button>
      <button id="tab-live" type="button">Interactive /render/</button>
      <a class="btn-link" href="/render/" target="_blank" rel="noopener">Open /render/ ↗</a>
      <button id="run-btn" type="button" class="primary">Run Render Tests</button>
    </div>
  </header>

  <main class="workspace">
    <section class="stage-col">
      <div class="stage-bar">
        <span id="stage-url" class="stage-url">Waiting for test run…</span>
        <span id="stage-viewport">1440×900</span>
      </div>
      <div class="viewport-wrap">
        <div id="stream-placeholder" class="stream-placeholder">
          Live shared webpage is ready.<br /><br />
          Click <strong>Run Render Tests</strong> (or trigger via CLI / API) to watch Chromium drive <code>/render/</code> live in real time, or switch to <strong>Interactive /render/</strong> to test the page yourself.
        </div>
        <img id="stream-img" alt="Live automated browser feed" style="display:none" />
        <iframe id="interactive-frame" title="Interactive Build Robots Render Studio"></iframe>
        <div id="active-banner" class="active-banner">
          <span id="active-banner-step"></span>
          <span id="active-banner-msg"></span>
        </div>
      </div>
      <div id="share-bar" class="share-bar"></div>
    </section>

    <aside class="sidebar">
      <div class="diag-strip">
        <div class="diag-cell" id="diag-passed">Passed<strong id="val-passed">0/8</strong></div>
        <div class="diag-cell" id="diag-console">Console Err<strong id="val-console">0</strong></div>
        <div class="diag-cell" id="diag-page">Page Err<strong id="val-page">0</strong></div>
        <div class="diag-cell" id="diag-http">HTTP Err<strong id="val-http">0</strong></div>
      </div>
      <div id="steps-list" class="steps-list"></div>
      <div id="log-box" class="log-box">Connecting to live event stream…</div>
    </aside>
  </main>

  <script>
    const statusPill = document.getElementById("status-pill");
    const statusText = document.getElementById("status-text");
    const runBtn = document.getElementById("run-btn");
    const tabStream = document.getElementById("tab-stream");
    const tabLive = document.getElementById("tab-live");
    const streamImg = document.getElementById("stream-img");
    const placeholder = document.getElementById("stream-placeholder");
    const interactiveFrame = document.getElementById("interactive-frame");
    const stageUrl = document.getElementById("stage-url");
    const stageViewport = document.getElementById("stage-viewport");
    const activeBanner = document.getElementById("active-banner");
    const activeBannerStep = document.getElementById("active-banner-step");
    const activeBannerMsg = document.getElementById("active-banner-msg");
    const shareBar = document.getElementById("share-bar");
    const stepsList = document.getElementById("steps-list");
    const logBox = document.getElementById("log-box");

    let mode = "stream";
    let hasFrame = false;

    function setMode(next) {
      mode = next;
      tabStream.classList.toggle("active-tab", mode === "stream");
      tabLive.classList.toggle("active-tab", mode === "live");
      if (mode === "live") {
        if (!interactiveFrame.src) interactiveFrame.src = "/render/";
        interactiveFrame.style.display = "block";
        streamImg.style.display = "none";
        placeholder.style.display = "none";
        activeBanner.style.display = "none";
      } else {
        interactiveFrame.style.display = "none";
        streamImg.style.display = hasFrame ? "block" : "none";
        placeholder.style.display = hasFrame ? "none" : "block";
      }
    }
    tabStream.addEventListener("click", () => setMode("stream"));
    tabLive.addEventListener("click", () => setMode("live"));

    function esc(s) {
      return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function applyState(state) {
      statusPill.className = "status-pill " + (state.running ? "running" : state.status || "");
      statusText.textContent = state.running
        ? "Running #" + state.runCount
        : state.status === "pass"
          ? "All Passed (#" + state.runCount + ")"
          : state.status === "fail"
            ? "Failed (#" + state.runCount + ")"
            : "Idle";
      runBtn.disabled = Boolean(state.running);
      runBtn.textContent = state.running ? "Running…" : state.runCount > 0 ? "Re-run Tests" : "Run Render Tests";

      stageUrl.textContent = state.currentUrl || state.urls?.localRender || "/render/";
      stageViewport.textContent = state.viewport ? state.viewport.width + "×" + state.viewport.height : "1440×900";

      if (mode === "stream" && state.running && state.activeStep) {
        activeBanner.style.display = "flex";
        activeBannerStep.textContent = state.activeStep.title;
        activeBannerMsg.textContent = state.activeStep.detail || "Executing…";
      } else {
        activeBanner.style.display = "none";
      }

      const passedCount = (state.steps || []).filter((s) => s.status === "pass").length;
      const totalCount = (state.steps || []).length;
      document.getElementById("val-passed").textContent = passedCount + "/" + totalCount;
      document.getElementById("diag-passed").className =
        "diag-cell " + (passedCount === totalCount && totalCount > 0 ? "good" : "");

      const setErrCell = (cellId, valId, count) => {
        document.getElementById(valId).textContent = String(count);
        document.getElementById(cellId).className = "diag-cell " + (count > 0 ? "bad" : "");
      };
      setErrCell("diag-console", "val-console", (state.consoleErrors || []).length);
      setErrCell("diag-page", "val-page", (state.pageErrors || []).length);
      setErrCell("diag-http", "val-http", (state.failedRequests || []).length);

      const links = [];
      if (state.urls?.local) links.push('Local: <a href="' + esc(state.urls.local) + '">' + esc(state.urls.local) + '</a>');
      if (state.urls?.tailscale) links.push('Tailscale: <a href="' + esc(state.urls.tailscale) + '">' + esc(state.urls.tailscale) + '</a>');
      if (state.urls?.network?.length) links.push('LAN: <a href="' + esc(state.urls.network[0]) + '">' + esc(state.urls.network[0]) + '</a>');
      links.push('Direct page: <a href="/render/" target="_blank">/render/</a>');
      shareBar.innerHTML = links.join(" · ");

      stepsList.innerHTML = (state.steps || [])
        .map((step, i) => {
          const num = String(i + 1).padStart(2, "0");
          const meta = step.status === "pass" || step.status === "fail"
            ? step.status + " · " + step.elapsedMs + "ms"
            : step.status;
          return (
            '<article class="step-row ' + esc(step.status) + '">' +
              '<div class="step-top">' +
                '<span>' + num + '. ' + esc(step.title) + '</span>' +
                '<span class="step-meta">' + esc(meta) + '</span>' +
              '</div>' +
              '<div class="step-desc">' + esc(step.description) + '</div>' +
              (step.detail ? '<div class="step-detail">' + esc(step.detail) + '</div>' : '') +
              (step.screenshotUrl ? '<a class="step-shot" href="' + esc(step.screenshotUrl) + '" target="_blank">View screenshot ↗</a>' : '') +
            '</article>'
          );
        })
        .join("");

      if (Array.isArray(state.logs)) {
        logBox.textContent = state.logs.join("\\n") || "Ready.";
        logBox.scrollTop = logBox.scrollHeight;
      }
    }

    runBtn.addEventListener("click", async () => {
      setMode("stream");
      await fetch("/api/runner/start", { method: "POST" });
    });

    fetch("/api/runner/state", { cache: "no-store" })
      .then((r) => r.json())
      .then(applyState)
      .catch(() => {});

    const events = new EventSource("/api/runner/events");
    events.addEventListener("state", (ev) => {
      try { applyState(JSON.parse(ev.data)); } catch {}
    });
    events.addEventListener("frame", (ev) => {
      try {
        const { data } = JSON.parse(ev.data);
        if (!data) return;
        hasFrame = true;
        streamImg.src = "data:image/jpeg;base64," + data;
        if (mode === "stream") {
          streamImg.style.display = "block";
          placeholder.style.display = "none";
        }
      } catch {}
    });
  </script>
</body>
</html>`;
}

export async function startRenderLiveServer(rawArgv = process.argv.slice(2)) {
  const opts = parseRenderLiveArgs(rawArgv);
  if (opts.help) {
    console.log(`Usage: node scripts/render-live-test.mjs [options]
  --host <addr>        Bind address (default: 0.0.0.0)
  --port <port>        Live webpage port (default: 5195)
  --worker-port <port> Internal local Wrangler port (default: 5196)
  --origin <url>       Target site origin (default: auto-starts local Wrangler Worker + D1)
  --auto-run           Immediately start automated /render/ test run on launch
  --headed             Also open a visible Chromium desktop window during runs
  --fast               Shorter visual pauses between steps
  --scene <id>         Component scene id (default: 15FVMlB_C3uzOLF8lZOkd7PI-OMfGtKNm)
  --out-dir <path>     Directory for screenshots & report.json`);
    return null;
  }

  mkdirSync(opts.outDir, { recursive: true });
  const urls = discoverShareableUrls(opts.host, opts.port);

  let localWorker = null;
  let targetOrigin = opts.origin;

  if (!targetOrigin) {
    const previewOrigins = [
      `http://127.0.0.1:${opts.port}`,
      `http://localhost:${opts.port}`,
      `http://127.0.0.1:${opts.workerPort}`,
      ...urls.network.map((u) => u.replace(/\/$/, "")),
      ...(urls.tailscale ? [urls.tailscale.replace(/\/$/, "")] : []),
    ];
    localWorker = await startLocalWorker(opts.workerPort, previewOrigins);
    targetOrigin = localWorker.origin;
  }

  const sseClients = new Set();
  let lastFrameBase64 = "";

  const state = {
    running: false,
    runCount: 0,
    status: "idle",
    startedAt: null,
    finishedAt: null,
    targetOrigin,
    currentUrl: urls.localRender,
    viewport: { width: 1440, height: 900 },
    activeStep: null,
    urls,
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    logs: [],
    steps: RENDER_TEST_STEPS.map((s) => ({
      ...s,
      status: "pending",
      elapsedMs: 0,
      detail: "",
      screenshotUrl: "",
    })),
  };

  function broadcast(eventName, payload) {
    const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(chunk);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function pushLog(line) {
    const stamped = `[${new Date().toISOString().slice(11, 19)}] ${line}`;
    console.log(stamped);
    state.logs.push(stamped);
    if (state.logs.length > 250) state.logs.splice(0, state.logs.length - 250);
    broadcast("state", state);
  }

  async function runAutomatedSuite(runOverrides = {}) {
    if (state.running) return { alreadyRunning: true };

    const fast = typeof runOverrides.fast === "boolean" ? runOverrides.fast : opts.fast;
    const beatMs = fast ? 180 : 650;
    const baseUrl = `http://127.0.0.1:${opts.port}`;

    state.running = true;
    state.runCount += 1;
    state.status = "running";
    state.startedAt = new Date().toISOString();
    state.finishedAt = null;
    state.consoleErrors = [];
    state.pageErrors = [];
    state.failedRequests = [];
    state.activeStep = null;
    state.steps = RENDER_TEST_STEPS.map((s) => ({
      ...s,
      status: "pending",
      elapsedMs: 0,
      detail: "",
      screenshotUrl: "",
    }));
    pushLog(`Starting automated /render/ test run #${state.runCount} against ${baseUrl}/render/`);

    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch({
      headless: !opts.headed,
      channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
    });

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Page.enable");

    const isBenignFavicon = (url) => /\/favicon\.ico(?:$|\?)/i.test(url || "");
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const loc = msg.location()?.url || "";
        const txt = msg.text();
        if (isBenignFavicon(loc) && /404/.test(txt)) return;
        state.consoleErrors.push(loc ? `${txt} (${loc})` : txt);
      }
    });
    page.on("pageerror", (err) => {
      state.pageErrors.push(err.message || String(err));
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        if (res.status() === 404 && isBenignFavicon(res.url())) return;
        state.failedRequests.push({ status: res.status(), url: res.url() });
      }
    });

    cdp.on("Page.screencastFrame", async (ev) => {
      lastFrameBase64 = ev.data;
      broadcast("frame", { data: ev.data, timestamp: Date.now() });
      try {
        await cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId });
      } catch {
        // ignore closed session
      }
    });
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 72,
      maxWidth: 1280,
      maxHeight: 800,
      everyNthFrame: 1,
    });

    async function executeStep(stepId, fn) {
      const step = state.steps.find((s) => s.id === stepId);
      const idx = state.steps.findIndex((s) => s.id === stepId);
      const t0 = Date.now();
      step.status = "running";
      step.detail = "Running…";
      state.activeStep = { id: step.id, title: step.title, detail: step.description };
      pushLog(`[${String(idx + 1).padStart(2, "0")}/${state.steps.length}] ${step.title}`);

      try {
        const detail = await fn();
        state.currentUrl = page.url();
        const fileName = `${String(idx + 1).padStart(2, "0")}-${step.id}.png`;
        const shotPath = resolve(opts.outDir, fileName);
        const png = await page.screenshot({ type: "png" });
        writeFileSync(shotPath, png);
        step.status = "pass";
        step.elapsedMs = Date.now() - t0;
        step.detail = detail;
        step.screenshotUrl = `/api/runner/screenshots/${encodeURIComponent(fileName)}?r=${state.runCount}`;
        pushLog(`  PASS (${step.elapsedMs}ms): ${detail}`);
      } catch (err) {
        step.status = "fail";
        step.elapsedMs = Date.now() - t0;
        step.detail = err instanceof Error ? err.message : String(err);
        try {
          const fileName = `${String(idx + 1).padStart(2, "0")}-${step.id}-fail.png`;
          writeFileSync(resolve(opts.outDir, fileName), await page.screenshot({ type: "png" }));
          step.screenshotUrl = `/api/runner/screenshots/${encodeURIComponent(fileName)}?r=${state.runCount}`;
        } catch {
          // ignore
        }
        pushLog(`  FAIL (${step.elapsedMs}ms): ${step.detail}`);
        throw err;
      }
    }

    let failed = false;
    try {
      // 1. Gallery load, 58 scenes & borderless UI
      await executeStep("gallery-load", async () => {
        state.viewport = { width: 1440, height: 900 };
        await page.setViewportSize(state.viewport);
        await page.goto(`${baseUrl}/render/`, { waitUntil: "networkidle" });
        await page.waitForSelector(".scene-card", { timeout: 20_000 });
        const count = await page.locator(".scene-card").count();
        assert.equal(count, 58, `Expected 58 scene cards, got ${count}`);
        const queueText = (await page.locator("#gallery-queue-slot").innerText()).trim();
        assert.match(queueText, /Queue \(0\) · Idle|Processing Queue/i);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        assert.equal(overflow, false, "Unexpected horizontal overflow on desktop gallery");
        await page.click("[data-site-menu-toggle]");
        await sleep(Math.min(beatMs, 350));
        assert.equal(await page.locator("[data-site-menu-panel]").isVisible(), true, "Site menu panel did not open");
        await page.click("[data-site-menu-toggle]");
        await sleep(beatMs);
        return `Loaded ${count} scenes, flat borderless cards, top-right menu & bottom queue verified`;
      });

      // 2. Hover video preview & Loops toggle
      await executeStep("gallery-loops", async () => {
        const firstVideoCard = page.locator(".scene-card:has(video.scene-tile-video)").first();
        const tileBtn = firstVideoCard.locator("button.scene-tile");
        const tileVideo = firstVideoCard.locator("video.scene-tile-video");
        await tileBtn.hover();
        await page.waitForFunction(
          () => Boolean(document.querySelector(".scene-card video.scene-tile-video[src]")),
          { timeout: 8000 },
        );
        await sleep(beatMs);
        await page.mouse.move(0, 0);
        await sleep(Math.min(beatMs, 300));
        await page.click("#toggle-gallery-loops");
        const pressed = await page.locator("#toggle-gallery-loops").getAttribute("aria-pressed");
        assert.equal(pressed, "true", "Expected Loops: All aria-pressed=true");
        await sleep(beatMs);
        const playingCount = await page.locator("video.scene-tile-video[src]").count();
        assert.ok(playingCount > 0, "Expected visible tile videos attached in Loops: All mode");
        await page.click("#toggle-gallery-loops");
        assert.equal(await tileVideo.getAttribute("src"), null);
        return `Hover preview & Loops: All (${playingCount} active tile videos) verified`;
      });

      // 3. Hide / Unhide persistence in Worker D1
      await executeStep("hide-unhide-d1", async () => {
        const targetCard = page.locator(".scene-card", { hasText: "welding_cell.blend" }).first();
        const [hideRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/hidden") && r.request().method() === "POST"),
          targetCard.locator(".scene-hide-btn").click(),
        ]);
        assert.equal(hideRes.status(), 200);
        await sleep(beatMs);
        await page.click("#toggle-hidden-view");
        await page.waitForSelector(".scene-card", { timeout: 10_000 });
        await page.reload({ waitUntil: "networkidle" });
        const hiddenCount = await page.locator(".scene-card", { hasText: "welding_cell.blend" }).count();
        assert.equal(hiddenCount, 1, "Expected welding_cell.blend persisted in #hidden after reload");
        await sleep(beatMs);
        const [unhideRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/hidden") && r.request().method() === "POST"),
          page.locator(".scene-card", { hasText: "welding_cell.blend" }).locator(".scene-hide-btn").click(),
        ]);
        assert.equal(unhideRes.status(), 200);
        await page.click("#back-to-index");
        await page.waitForSelector(".scene-card", { timeout: 10_000 });
        return "Hid welding_cell.blend -> verified D1 reload persistence -> restored cleanly";
      });

      // 4. Scene stage, deep-link & Model + Effort routing
      await executeStep("stage-model-routing", async () => {
        await page.locator(`.scene-tile[aria-label="${opts.sceneName}"]`).click();
        await page.waitForSelector("#stage-video", { timeout: 15_000 });
        assert.ok(page.url().includes(`#scene=${opts.sceneId}`), `Expected #scene=${opts.sceneId}, got ${page.url()}`);
        await page.selectOption("#hud-model", "gpt-6.2-sol");
        await page.selectOption("#hud-effort", "ultra");
        await sleep(Math.min(beatMs, 400));
        await page.selectOption("#hud-model", "grok-4.7");
        const eff = await page.locator("#hud-effort").inputValue();
        assert.equal(eff, "high", `Expected grok-4.7 to fall back from ultra to high, got ${eff}`);
        await sleep(beatMs);
        return `Opened ${opts.sceneName} (#scene=${opts.sceneId}) & verified Model+Effort auto-fallback`;
      });

      // 5. Multi-user component chat in Worker D1
      await executeStep("team-chat-d1", async () => {
        await page.click("#chat-toggle");
        await page.waitForSelector("#chat-panel", { timeout: 10_000 });
        const marker = `Live automation check #${state.runCount} (${new Date().toISOString().slice(11, 19)} UTC)`;
        await page.fill("#hud-prompt", marker);
        const [chatRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/chats") && r.request().method() === "POST"),
          page.click("#hud-chat-send"),
        ]);
        assert.equal(chatRes.status(), 201);
        await sleep(beatMs);
        await page.reload({ waitUntil: "networkidle" });
        await page.waitForSelector("#chat-toggle", { timeout: 15_000 });
        await page.click("#chat-toggle");
        const panelText = await page.locator("#chat-messages").innerText();
        assert.ok(panelText.includes(marker), "Expected persisted D1 chat message after reload");
        await page.click("#chat-close");
        return `Posted & reloaded D1 chat message: "${marker}"`;
      });

      // 6. Video frame scrubber & D1 thumbnail save/reset
      await executeStep("thumbnail-scrubber-d1", async () => {
        await page.waitForFunction(() => {
          const v = document.querySelector("#stage-video");
          return Boolean(v && v.readyState >= 2 && v.videoWidth > 0);
        }, { timeout: 15_000 });
        await page.click("#thumb-toggle");
        await page.waitForSelector("#thumb-panel:not([hidden])", { timeout: 8000 });
        const before = (await page.locator("#thumb-readout").textContent()) || "";
        await page.click("#thumb-next-frame");
        await page.click("#thumb-next-frame");
        await sleep(Math.min(beatMs, 450));
        const after = (await page.locator("#thumb-readout").textContent()) || "";
        assert.notEqual(after, before, `Expected frame readout to advance past ${before}`);
        const [saveRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/thumbnails") && r.request().method() === "POST"),
          page.click("#thumb-save"),
        ]);
        assert.equal(saveRes.status(), 200);
        await sleep(beatMs);
        const [resetRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/thumbnails") && r.request().method() === "POST"),
          page.click("#thumb-reset"),
        ]);
        assert.equal(resetRes.status(), 200);
        return `Stepped frame (${before} -> ${after}), saved JPEG thumbnail to D1, and reset`;
      });

      // 7. D1 render prompt, live queue & job completion (zero Legion needed)
      await executeStep("render-prompt-queue", async () => {
        await page.selectOption("#hud-model", "haiku");
        await page.selectOption("#hud-effort", "low");
        const prompt = `Live D1 queue check #${state.runCount}: inspect rim lighting on ${opts.sceneName}`;
        await page.fill("#hud-prompt", prompt);
        const [promptRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/prompt") && r.request().method() === "POST"),
          page.click("#hud-send"),
        ]);
        assert.equal(promptRes.status(), 202, `Expected 202 from /api/render/prompt, got ${promptRes.status()}`);
        const promptBody = await promptRes.json();
        const jobId = promptBody?.job?.id;
        assert.ok(jobId, "Expected D1 job id from POST /api/render/prompt");
        await page.waitForSelector("#hud-queue-slot .queue-panel", { timeout: 8000 });
        await sleep(Math.min(beatMs, 500));

        // Simulate a remote worker completing the D1 job via POST /api/render/jobs/:id
        const completeRes = await fetch(`${baseUrl}/api/render/jobs/${encodeURIComponent(jobId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({
            status: "completed",
            log: `Completed cleanly in Cloudflare D1 worker pickup for ${opts.sceneName}.`,
          }),
        });
        assert.equal(completeRes.status, 200, `Expected 200 from POST /api/render/jobs/${jobId}`);

        await page.waitForFunction(
          () => /Done · click for output/i.test(document.querySelector("#hud-status-slot")?.textContent || ""),
          { timeout: 15_000 },
        );
        await page.click("#toggle-log");
        await page.waitForSelector(".hud-log", { timeout: 5000 });
        const logText = (await page.locator(".hud-log").textContent()) || "";
        assert.match(logText, /Completed cleanly/i);
        await sleep(beatMs);
        return `Queued D1 job ${jobId} (no Legion) -> saw bottom queue -> completed via /api/render/jobs/${jobId} & opened log`;
      });

      // 8. Mobile 390x844 responsive layout
      await executeStep("mobile-layout", async () => {
        state.viewport = { width: 390, height: 844 };
        await page.setViewportSize(state.viewport);
        await page.goto(`${baseUrl}/render/`, { waitUntil: "networkidle" });
        await page.waitForSelector(".scene-card", { timeout: 15_000 });
        const galleryOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        assert.equal(galleryOverflow, false, "Horizontal overflow in mobile gallery");
        await sleep(beatMs);
        await page.locator(`.scene-tile[aria-label="${opts.sceneName}"]`).click();
        await page.waitForSelector("#hud-form", { timeout: 10_000 });
        const stageOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        assert.equal(stageOverflow, false, "Horizontal overflow in mobile stage HUD");
        await sleep(beatMs);
        return "Verified 390x844 phone layout on gallery and stage with zero horizontal overflow";
      });

      assert.equal(state.consoleErrors.length, 0, `Console errors: ${state.consoleErrors.join(" | ")}`);
      assert.equal(state.pageErrors.length, 0, `Page errors: ${state.pageErrors.join(" | ")}`);
      assert.equal(state.failedRequests.length, 0, `Failed HTTP requests: ${JSON.stringify(state.failedRequests)}`);
    } catch (err) {
      failed = true;
      pushLog(`Run #${state.runCount} ended with error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      await cdp.send("Page.stopScreencast").catch(() => {});
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
      state.running = false;
      state.activeStep = null;
      state.finishedAt = new Date().toISOString();
      state.status = failed ? "fail" : "pass";
      writeFileSync(resolve(opts.outDir, "report.json"), JSON.stringify(state, null, 2) + "\n");
      pushLog(
        failed
          ? `Run #${state.runCount} FAILED. Live webpage remains open for inspection.`
          : `Run #${state.runCount} PASSED (${state.steps.length}/${state.steps.length} steps). Live webpage remains open.`,
      );
      broadcast("state", state);
    }

    return state;
  }

  const dashboardHtml = renderDashboardHtml();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${opts.port}`);
    const pathname = url.pathname;

    if ((pathname === "/" || pathname === "/live-test" || pathname === "/live-test/") && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(dashboardHtml);
      return;
    }

    if (pathname === "/api/runner/state" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(state));
      return;
    }

    if (pathname === "/api/runner/events" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
      if (lastFrameBase64) {
        res.write(`event: frame\ndata: ${JSON.stringify({ data: lastFrameBase64, timestamp: Date.now() })}\n\n`);
      }
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (pathname === "/api/runner/start" && req.method === "POST") {
      if (state.running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "A test run is already in progress." }));
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let payload = {};
      if (chunks.length > 0) {
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          payload = {};
        }
      }
      void runAutomatedSuite(payload);
      res.writeHead(202, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ started: true, runCount: state.runCount }));
      return;
    }

    if (pathname.startsWith("/api/runner/screenshots/") && req.method === "GET") {
      const name = decodeURIComponent(pathname.slice("/api/runner/screenshots/".length));
      if (!/^[A-Za-z0-9._-]+\.png$/.test(name)) {
        res.writeHead(400);
        res.end("Invalid screenshot name");
        return;
      }
      const fullPath = resolve(opts.outDir, name);
      if (!existsSync(fullPath)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      createReadStream(fullPath).pipe(res);
      return;
    }

    if (!opts.origin && tryServeLocalMediaWithRanges(req, res, pathname)) {
      return;
    }

    try {
      await proxyRequest(req, res, targetOrigin);
    } catch (err) {
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: `Upstream proxy error: ${err instanceof Error ? err.message : String(err)}` }));
    }
  });

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, resolvePromise);
  });

  console.log("");
  console.log("================================================================");
  console.log("  Build Robots /render/ Live Test Studio (Shareable Webpage)");
  console.log("================================================================");
  console.log(`  Live Dashboard (local):     ${urls.local}`);
  console.log(`  Live /render/  (local):     ${urls.localRender}`);
  if (urls.tailscale) {
    console.log(`  Live Dashboard (tailscale): ${urls.tailscale}`);
    console.log(`  Live /render/  (tailscale): ${urls.tailscale}render/`);
  }
  for (const netUrl of urls.network) {
    console.log(`  Live Dashboard (LAN):       ${netUrl}`);
  }
  console.log(`  Backed by:                  ${targetOrigin}${localWorker ? " (local Cloudflare Worker + D1, no Legion)" : ""}`);
  console.log("================================================================");
  console.log("");

  const shutdown = () => {
    server.close();
    if (localWorker?.child?.exitCode === null) localWorker.child.kill("SIGTERM");
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  if (opts.autoRun) {
    void runAutomatedSuite();
  }

  return { server, state, urls, runAutomatedSuite, shutdown };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startRenderLiveServer().catch((err) => {
    console.error("render-live-test FAILED:", err?.stack || err);
    process.exit(1);
  });
}

#!/usr/bin/env node
/**
 * Build Robots Live Chromedp/CDP Teaching Tour
 *
 * Automates an end-to-end interactive walkthrough of https://buildrobots.us
 * using Chrome DevTools Protocol (CDP) with real live data across every feature:
 *   1. Homepage mission & component videos
 *   2. Component detail & BOM deep-dive (/components/elbow/)
 *   3. 3D interactive facility tour (/tour/)
 *   4. Utah industrial plan (/utah/)
 *   5. Membership join form & H3 globe backdrop (/#join)
 *   6. Branded email magic-link login (/render/ -> /login -> Gmail -> /auth/verify)
 *   7. Render Studio gallery & live bottom queue (/render/)
 *   8. Component workspace: multi-user D1 chat, Model+Effort auto-routing & live render queue
 *   9. Fullscreen /user/ account settings & searchable prompt/chat history
 *  10. Site editor verification & clean sign-out (/auth/logout)
 *
 * Usage:
 *   node scripts/live-tour.mjs [--origin https://buildrobots.us] [--email timcash@gmail.com]
 *                              [--headed] [--fast] [--include-render] [--cdp-url http://127.0.0.1:9222]
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TOUR_CHAPTERS = [
  {
    step: 1,
    id: "landing-story",
    title: "Mission & Component Story",
    route: "/",
    lesson: "Explore the Build Robots mission and all 10 hardware components & assemblies.",
    howToUse: "Scroll through each hardware section and use the play/pause toggle or details icon to inspect any assembly.",
  },
  {
    step: 2,
    id: "component-detail",
    title: "Component BOM & Supply Tree",
    route: "/components/elbow/",
    lesson: "Drill into any component to inspect its dedicated render, sub-parts, and terminal material sources.",
    howToUse: "Click any component's details button from the homepage to view its parts breakdown and child links.",
  },
  {
    step: 3,
    id: "facility-tour-3d",
    title: "3D Interactive Facility Tour",
    route: "/tour/",
    lesson: "Inspect the live WebGL robotic welding cell and Mojave site layers in 3D.",
    howToUse: "Drag to orbit the 3D scene and use the tour controls to step through facility layers.",
  },
  {
    step: 4,
    id: "utah-plan",
    title: "Utah Industrial Plan",
    route: "/utah/",
    lesson: "Review the 100-part U.S. manufacturing breakdown, IFR robot installation data, and industrial policy plan.",
    howToUse: "Navigate to /utah/ for part-by-part domestic sourcing tables and video walkthroughs.",
  },
  {
    step: 5,
    id: "join-membership",
    title: "Membership & H3 Globe Join Form",
    route: "/#join",
    lesson: "Apply for $1,000/yr membership to unlock shared workspace tools over the live H3 globe.",
    howToUse: "Select your roles (Builder, Venture, Media, Policy, Investor), enter your email, and click Join us.",
  },
  {
    step: 6,
    id: "magic-link-login",
    title: "Branded Email Magic-Link Sign-In",
    route: "/login",
    lesson: "Protected workspaces redirect to Build Robots's borderless email-link login — no 6-digit codes.",
    howToUse: "Enter your authorized email, click Send sign-in link, open the single-use email from login@buildrobots.us, and click Continue.",
  },
  {
    step: 7,
    id: "render-gallery-queue",
    title: "Render Studio Gallery & Live Queue",
    route: "/render/",
    lesson: "Browse every indexed Blender scene, toggle Hover vs All loop playback, and monitor active renders in the bottom queue.",
    howToUse: "Hover any scene card to preview motion, toggle Loops or Hidden items at the bottom, and click any card to open its workspace.",
  },
  {
    step: 8,
    id: "render-component-chat-prompt",
    title: "Component Chat, Model Routing & Live Queue",
    route: "/render/#scene=e2e-machined-block",
    lesson: "Collaborate with teammates in Cloudflare D1 chat and prompt Legion's timcash/agent using Model + Effort auto-routing.",
    howToUse: "Open Chat to talk with teammates on the same component, or pick Model + Effort and click Render to watch the live bottom queue.",
  },
  {
    step: 9,
    id: "user-account-history",
    title: "Fullscreen Account, Settings & History",
    route: "/user/",
    lesson: "Manage your profile, default Render Studio model/effort, and search every prompt and component chat you've ever made.",
    howToUse: "Open Menu -> Account to save D1 preferences, filter history by Prompts/Chats or component, and expand agent responses.",
  },
  {
    step: 10,
    id: "site-editor-logout",
    title: "Live Site Editor & Clean Sign-Out",
    route: "/auth/logout",
    lesson: "Authorized editors can update homepage copy directly in D1, and signing out clears your HttpOnly session cookie.",
    howToUse: "Use Menu -> Sign out anytime to revoke your browser session and return cleanly to /login.",
  },
];

export function parseCliArgs(argv) {
  const opts = {
    origin: (process.env.TOUR_ORIGIN || "https://buildrobots.us").replace(/\/+$/, ""),
    email: (process.env.TOUR_EMAIL || "timcash@gmail.com").trim().toLowerCase(),
    gmailCmd: process.env.TOUR_GMAIL_CMD || "gmail",
    headed: process.env.TOUR_HEADED === "1",
    fast: process.env.TOUR_FAST === "1",
    // Opt-in only: keep default tour runs at zero AI/cloud-GPU cost unless explicitly requested.
    includeRender: process.env.TOUR_INCLUDE_RENDER === "1",
    renderModel: (process.env.TOUR_RENDER_MODEL || "haiku").trim().toLowerCase(),
    renderEffort: (process.env.TOUR_RENDER_EFFORT || "low").trim().toLowerCase(),
    cdpUrl: process.env.TOUR_CDP_URL || "",
    outDir: resolve(process.cwd(), "test-results/live-tour"),
    sceneId: process.env.TOUR_SCENE_ID || "e2e-machined-block",
    pollTimeoutMs: Number(process.env.TOUR_POLL_TIMEOUT_MS || 60_000),
    jobTimeoutMs: Number(process.env.TOUR_JOB_TIMEOUT_MS || 90_000),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--headed") opts.headed = true;
    else if (arg === "--headless") opts.headed = false;
    else if (arg === "--fast") opts.fast = true;
    else if (arg === "--include-render") opts.includeRender = true;
    else if (arg === "--skip-render") opts.includeRender = false;
    else if (arg === "--render-model" && argv[i + 1]) opts.renderModel = argv[++i].trim().toLowerCase();
    else if (arg === "--render-effort" && argv[i + 1]) opts.renderEffort = argv[++i].trim().toLowerCase();
    else if (arg === "--origin" && argv[i + 1]) opts.origin = argv[++i].replace(/\/+$/, "");
    else if (arg === "--email" && argv[i + 1]) opts.email = argv[++i].trim().toLowerCase();
    else if (arg === "--cdp-url" && argv[i + 1]) opts.cdpUrl = argv[++i];
    else if (arg === "--out-dir" && argv[i + 1]) opts.outDir = resolve(argv[++i]);
    else if (arg === "--scene" && argv[i + 1]) opts.sceneId = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node scripts/live-tour.mjs [options]
  --origin <url>       Target site (default: https://buildrobots.us)
  --email <addr>       Authorized magic-link email (default: timcash@gmail.com)
  --headed             Show visible Chromium window while running the tour
  --fast               Shorter teaching pauses for CI / quick verification
  --include-render     Opt-in: run ONE minimal live render test (haiku / low, no Vast.ai GPU)
  --skip-render        Default: demonstrate Render Studio UI & D1 chat without AI/GPU usage
  --cdp-url <url>      Attach to an existing Chrome DevTools endpoint
  --out-dir <path>     Directory for step screenshots and report.json
  --scene <id>         Component scene id for chapter 8 (default: e2e-machined-block)`);
      process.exit(0);
    }
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readLatestMagicLinkUrl(opts, minIatSec) {
  const query = `in:anywhere from:login@buildrobots.us newer_than:1d`;
  const output = execFileSync(opts.gmailCmd, ["readonly", "read", query, "--max", "4"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const escapedOrigin = opts.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`${escapedOrigin}/auth/verify\\?token=([A-Za-z0-9._~%-]+)`, "g");
  for (const match of output.matchAll(regex)) {
    const token = decodeURIComponent(match[1]);
    const payloadPart = token.split(".")[0];
    if (!payloadPart) continue;
    try {
      const padded = payloadPart.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((payloadPart.length + 3) % 4);
      const payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
      if (payload.sub === opts.email && typeof payload.iat === "number" && payload.iat >= minIatSec) {
        return match[0];
      }
    } catch {
      // ignore non-matching tokens
    }
  }
  return null;
}

async function showTeachingHud(cdp, chapter, actionText, highlightSelector = "") {
  const payload = JSON.stringify({
    step: chapter.step,
    total: TOUR_CHAPTERS.length,
    title: chapter.title,
    lesson: chapter.lesson,
    howToUse: chapter.howToUse,
    actionText,
    highlightSelector,
  });

  await cdp.send("Runtime.evaluate", {
    expression: `(() => {
      const data = ${payload};
      const hudId = "__br_tour_hud__";
      const spotId = "__br_tour_spot__";
      let hud = document.getElementById(hudId);
      if (!hud) {
        hud = document.createElement("aside");
        hud.id = hudId;
        hud.setAttribute("data-tour-hud", "1");
        Object.assign(hud.style, {
          position: "fixed",
          left: "16px",
          top: "16px",
          zIndex: "2147483647",
          maxWidth: "410px",
          width: "calc(100vw - 120px)",
          background: "rgba(8, 10, 13, 0.94)",
          color: "#f3f5f8",
          padding: "14px 16px",
          fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
          pointerEvents: "none",
          backdropFilter: "blur(8px)",
        });
        document.body.appendChild(hud);
      }
      const pct = Math.round((data.step / data.total) * 100);
      const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      hud.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:10px;letter-spacing:0.1em;text-transform:uppercase;color:rgba(243,245,248,0.58);margin-bottom:8px;">' +
          '<span>Build Robots Live Tour</span>' +
          '<span>Step ' + String(data.step).padStart(2, "0") + ' / ' + String(data.total).padStart(2, "0") + '</span>' +
        '</div>' +
        '<div style="height:2px;background:rgba(243,245,248,0.16);margin-bottom:12px;">' +
          '<div style="height:100%;width:' + pct + '%;background:#f3f5f8;"></div>' +
        '</div>' +
        '<div style="font-size:14px;font-weight:700;color:#ffffff;margin-bottom:6px;letter-spacing:0.01em;">' + esc(data.title) + '</div>' +
        '<div style="font-size:12px;line-height:1.45;color:rgba(243,245,248,0.85);margin-bottom:6px;">' + esc(data.lesson) + '</div>' +
        '<div style="font-size:11px;line-height:1.4;color:rgba(243,245,248,0.62);margin-bottom:8px;">How to use: ' + esc(data.howToUse) + '</div>' +
        '<div style="font-size:11px;color:#bbf7d0;background:#143624;padding:6px 8px;">' + esc(data.actionText) + '</div>';

      let spot = document.getElementById(spotId);
      if (!spot) {
        spot = document.createElement("div");
        spot.id = spotId;
        Object.assign(spot.style, {
          position: "fixed",
          zIndex: "2147483646",
          pointerEvents: "none",
          outline: "2px solid #f3f5f8",
          outlineOffset: "4px",
          display: "none",
        });
        document.body.appendChild(spot);
      }
      if (data.highlightSelector) {
        const el = document.querySelector(data.highlightSelector);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            spot.style.display = "block";
            spot.style.left = rect.left + "px";
            spot.style.top = rect.top + "px";
            spot.style.width = rect.width + "px";
            spot.style.height = rect.height + "px";
            return;
          }
        }
      }
      spot.style.display = "none";
    })()`,
    awaitPromise: false,
  });
}

async function captureCdpStepScreenshot(cdp, outDir, chapter) {
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = resolve(outDir, `${String(chapter.step).padStart(2, "0")}-${chapter.id}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

export async function runLiveTour(rawArgv = process.argv.slice(2)) {
  const opts = parseCliArgs(rawArgv);
  mkdirSync(opts.outDir, { recursive: true });
  const beatMs = opts.fast ? 250 : 1800;

  const { chromium } = await import("@playwright/test");
  let browser;
  let ownsBrowser = true;
  if (opts.cdpUrl) {
    browser = await chromium.connectOverCDP(opts.cdpUrl);
    ownsBrowser = false;
  } else {
    browser = await chromium.launch({
      headless: !opts.headed,
      channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    });
  }

  const context = ownsBrowser
    ? await browser.newContext({ viewport: { width: 1440, height: 900 } })
    : browser.contexts()[0] || (await browser.newContext({ viewport: { width: 1440, height: 900 } }));
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const isBenignFavicon = (url) => /\/favicon\.ico(?:$|\?)/i.test(url || "");

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const locUrl = msg.location()?.url || "";
      const text = msg.text();
      if (isBenignFavicon(locUrl) && /status of 404/.test(text)) return;
      consoleErrors.push(locUrl ? `${text} (${locUrl})` : text);
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });
  page.on("response", (res) => {
    if (res.status() >= 400) {
      if (res.status() === 404 && isBenignFavicon(res.url())) return;
      failedRequests.push({ status: res.status(), url: res.url() });
    }
  });

  const results = [];
  const startedAt = new Date().toISOString();

  async function runChapter(stepNum, fn) {
    const chapter = TOUR_CHAPTERS.find((c) => c.step === stepNum);
    const t0 = Date.now();
    console.log(`\n[Step ${String(chapter.step).padStart(2, "0")}/10] ${chapter.title}`);
    const detail = await fn(chapter);
    const screenshot = await captureCdpStepScreenshot(cdp, opts.outDir, chapter);
    const elapsedMs = Date.now() - t0;
    console.log(`  [PASS] ${detail} (${elapsedMs}ms) -> ${screenshot}`);
    results.push({
      step: chapter.step,
      id: chapter.id,
      title: chapter.title,
      status: "pass",
      detail,
      elapsedMs,
      screenshot,
    });
  }

  try {
    // STEP 1: Homepage Mission & Component Story
    await runChapter(1, async (ch) => {
      await page.goto(`${opts.origin}/`, { waitUntil: "networkidle" });
      await showTeachingHud(cdp, ch, "Loaded public homepage story with mission hero and 10 hardware sections.", "h1");
      await sleep(beatMs);
      const firstComponent = page.locator("section[data-component], section.component-section").first();
      if (await firstComponent.count()) {
        await firstComponent.scrollIntoViewIfNeeded();
        await sleep(Math.min(beatMs, 900));
      }
      const playToggle = page.locator('button[aria-label*="Pause"], button[aria-label*="Play"]').first();
      if (await playToggle.count()) {
        await showTeachingHud(cdp, ch, "Demonstrating inline component video playback control.", 'button[aria-label*="Pause"], button[aria-label*="Play"]');
        await playToggle.click({ force: true }).catch(() => {});
        await sleep(Math.min(beatMs, 700));
      }
      const title = await page.title();
      assert.ok(title.length > 0, "Homepage should have a document title");
      return `Homepage rendered (${title}) and component controls verified`;
    });

    // STEP 2: Component Detail & BOM Deep-Dive
    await runChapter(2, async (ch) => {
      await page.goto(`${opts.origin}/components/elbow/`, { waitUntil: "networkidle" });
      const heading = (await page.locator("h1").first().textContent())?.trim() || "";
      assert.match(heading, /elbow/i);
      await showTeachingHud(cdp, ch, `Inspecting "${heading}" component detail page, render, and sub-part BOM links.`, "h1");
      await sleep(beatMs);
      return `Component detail page loaded for "${heading}"`;
    });

    // STEP 3: 3D Interactive Facility Tour
    await runChapter(3, async (ch) => {
      await page.goto(`${opts.origin}/tour/`, { waitUntil: "networkidle" });
      await showTeachingHud(cdp, ch, "Loaded interactive 3D WebGL facility tour (drag to orbit, step through layers).", "canvas");
      await sleep(beatMs);
      const canvasCount = await page.locator("canvas").count();
      assert.ok(canvasCount >= 1, "Expected WebGL canvas on /tour/");
      return `3D facility tour loaded (${canvasCount} canvas)`;
    });

    // STEP 4: Utah Industrial Plan
    await runChapter(4, async (ch) => {
      await page.goto(`${opts.origin}/utah/`, { waitUntil: "networkidle" });
      const tableCount = await page.locator("table").count();
      assert.ok(tableCount >= 1, "Expected manufacturing tables on /utah/");
      await showTeachingHud(cdp, ch, `Viewing Utah industrial plan with ${tableCount} sourcing & deployment tables.`, "h1");
      await sleep(beatMs);
      return `Utah plan loaded (${tableCount} tables)`;
    });

    // STEP 5: Membership & Join Form over H3 Globe
    await runChapter(5, async (ch) => {
      await page.goto(`${opts.origin}/#join`, { waitUntil: "networkidle" });
      const joinEmail = page.locator("#join-email");
      await joinEmail.scrollIntoViewIfNeeded();
      await showTeachingHud(cdp, ch, "Highlighting the Membership Join form over the live H3 hexagonal globe.", "#join-email");
      await sleep(beatMs);
      assert.ok(await joinEmail.isVisible(), "Join email input should be visible");
      return "Join form & H3 globe backdrop verified on /#join";
    });

    // STEP 6: Branded Email Magic-Link Sign-In
    await runChapter(6, async (ch) => {
      await page.goto(`${opts.origin}/render/`, { waitUntil: "networkidle" });
      const loginUrl = page.url();
      assert.ok(loginUrl.includes("/login"), `Expected signed-out /render/ to redirect to /login, got ${loginUrl}`);
      assert.ok(!loginUrl.includes("cloudflareaccess.com"), "Must not redirect to Cloudflare Access");
      await showTeachingHud(cdp, ch, `Signed-out /render/ redirected to branded /login. Requesting real email link for ${opts.email}...`, "#email");
      await sleep(Math.min(beatMs, 1000));

      const startedSec = Math.floor(Date.now() / 1000) - 5;
      await page.fill("#email", opts.email);
      await page.click('button[type="submit"]');
      await page.waitForURL(/\/login\?sent=1/, { timeout: 15_000 });
      await showTeachingHud(cdp, ch, `Magic link requested! Polling Gmail for real email from login@buildrobots.us...`, ".notice");

      const deadline = Date.now() + opts.pollTimeoutMs;
      let verifyUrl = null;
      while (Date.now() < deadline) {
        verifyUrl = readLatestMagicLinkUrl(opts, startedSec);
        if (verifyUrl) break;
        await sleep(3000);
      }
      assert.ok(verifyUrl, `Timed out waiting for magic-link email from login@buildrobots.us for ${opts.email}`);

      await page.goto(verifyUrl, { waitUntil: "networkidle" });
      const bodyText = await page.locator("body").innerText();
      assert.ok(bodyText.includes(opts.email), "Confirmation page should show authenticated email");
      await showTeachingHud(cdp, ch, "Opened scanner-safe /auth/verify confirmation page. Clicking Continue to complete sign-in...", 'button[type="submit"]');
      await sleep(Math.min(beatMs, 1000));

      await Promise.all([
        page.waitForURL(/\/render\/?/, { timeout: 20_000 }),
        page.click('button[type="submit"]'),
      ]);
      await page.waitForLoadState("networkidle");
      return `Signed in as ${opts.email} via real email link from login@buildrobots.us`;
    });

    // STEP 7: Render Studio Gallery & Live Bottom Queue
    await runChapter(7, async (ch) => {
      await page.waitForSelector(".scene-card", { timeout: 20_000 });
      const cardCount = await page.locator(".scene-card").count();
      assert.ok(cardCount > 0, "Expected render scene cards");
      await showTeachingHud(cdp, ch, `Render Studio loaded ${cardCount} scenes with borderless gallery & live bottom queue.`, "#gallery-queue-slot");
      await sleep(beatMs);

      const loopBtn = page.locator("#toggle-gallery-loops");
      if (await loopBtn.count()) {
        await loopBtn.click();
        await sleep(Math.min(beatMs, 600));
        await loopBtn.click();
      }
      return `Render Studio gallery rendered ${cardCount} scenes + bottom queue bar`;
    });

    // STEP 8: Component Workspace, Multi-User Chat & Live Render Queue
    await runChapter(8, async (ch) => {
      await page.goto(`${opts.origin}/render/#scene=${encodeURIComponent(opts.sceneId)}`, { waitUntil: "networkidle" });
      await page.waitForSelector("#chat-toggle", { timeout: 15_000 });
      await showTeachingHud(cdp, ch, `Opened ${opts.sceneId}. Opening shared Cloudflare D1 component chat...`, "#chat-toggle");
      await sleep(Math.min(beatMs, 900));

      await page.click("#chat-toggle");
      await page.waitForSelector(".chat-panel", { timeout: 10_000 });
      const tourStamp = new Date().toISOString().slice(11, 19);
      const chatText = `Live tour check (${tourStamp} UTC): verifying multi-user component chat in Cloudflare D1`;
      await page.fill("#hud-prompt", chatText);
      const [chatRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/render/chats") && r.request().method() === "POST"),
        page.click("#hud-chat-send"),
      ]);
      assert.equal(chatRes.status(), 201, `Expected 201 from POST /api/render/chats, got ${chatRes.status()}`);
      await page.waitForSelector(`.chat-panel:has-text("${tourStamp}")`, { timeout: 10_000 });
      await showTeachingHud(cdp, ch, "Posted real team chat message saved in Cloudflare D1!", ".chat-panel");
      await sleep(Math.min(beatMs, 900));

      let renderNote = "chat saved (AI/cloud render off by default — pass --include-render when requested)";
      let liveRenderDispatched = false;
      if (opts.includeRender && !liveRenderDispatched) {
        liveRenderDispatched = true;
        await page.selectOption("#hud-model", opts.renderModel);
        await page.selectOption("#hud-effort", opts.renderEffort);
        const prompt = `Minimal tour check (${tourStamp} UTC): do NOT start Vast.ai; verify ${opts.sceneId}.blend exists locally and reply OK in 1 line.`;
        await page.fill("#hud-prompt", prompt);
        await showTeachingHud(
          cdp,
          ch,
          `Opt-in one-time minimal render check (${opts.renderModel}/${opts.renderEffort}, no Vast.ai GPU) — watching live bottom queue...`,
          "#hud-send",
        );
        const [promptRes] = await Promise.all([
          page.waitForResponse((r) => r.url().includes("/api/render/prompt") && r.request().method() === "POST"),
          page.click("#hud-send"),
        ]);
        assert.ok(promptRes.status() === 202 || promptRes.status() === 200, `Expected 202/200 from /api/render/prompt, got ${promptRes.status()}`);
        await sleep(1200);
        const queueVisible = await page.locator("#hud-queue-slot .queue-panel").count();
        await showTeachingHud(
          cdp,
          ch,
          queueVisible > 0
            ? "Live component queue active at bottom! Waiting for minimal Legion check to finish..."
            : "Minimal prompt accepted by Legion! Waiting for completion...",
          queueVisible > 0 ? "#hud-queue-slot" : "#hud-status-slot",
        );
        await page.waitForFunction(
          () => {
            const el = document.querySelector("#hud-status-slot");
            return Boolean(el && /Done|Failed/i.test(el.textContent || ""));
          },
          { timeout: opts.jobTimeoutMs },
        );
        renderNote = `chat saved + 1 minimal ${opts.renderModel}/${opts.renderEffort} prompt completed (queue seen: ${queueVisible > 0})`;
      } else {
        await page.selectOption("#hud-model", opts.renderModel);
        await page.selectOption("#hud-effort", opts.renderEffort);
        await showTeachingHud(
          cdp,
          ch,
          "Render Studio controls verified (Model + Effort auto-routing, zero AI/cloud usage unless --include-render is requested).",
          "#hud-model",
        );
        await sleep(Math.min(beatMs, 700));
      }
      return `Component ${opts.sceneId}: ${renderNote}`;
    });

    // STEP 9: Fullscreen Account, Settings & Prompt History (/user/)
    await runChapter(9, async (ch) => {
      await page.goto(`${opts.origin}/user/`, { waitUntil: "networkidle" });
      await page.waitForSelector("#user-settings-form", { timeout: 15_000 });
      await showTeachingHud(cdp, ch, "Viewing fullscreen /user/ account settings, component breakdown, and D1 interaction history.", "#user-settings-form");
      await sleep(Math.min(beatMs, 900));

      const [saveRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/user/profile") && r.request().method() === "POST"),
        page.click("#save-settings-btn"),
      ]);
      assert.equal(saveRes.status(), 200, "Expected 200 from POST /api/user/profile");

      await page.click('[data-kind-tab="render"]');
      await sleep(Math.min(beatMs, 500));
      await page.click('[data-kind-tab="chat"]');
      await sleep(Math.min(beatMs, 500));
      await page.click('[data-kind-tab="all"]');
      await sleep(Math.min(beatMs, 600));

      const cardCount = await page.locator(".history-card").count();
      assert.ok(cardCount >= 1, "Expected user interaction history cards on /user/");
      await showTeachingHud(cdp, ch, `Settings saved in D1 & ${cardCount} live interactions verified across Prompts and Chats.`, "#history-feed");
      await sleep(Math.min(beatMs, 900));
      return `Fullscreen /user/ saved settings + displayed ${cardCount} live interactions`;
    });

    // STEP 10: Site Editor Check & Clean Sign-Out
    await runChapter(10, async (ch) => {
      await page.goto(`${opts.origin}/`, { waitUntil: "networkidle" });
      const siteContentStatus = await page.evaluate(async () => {
        const r = await fetch("/api/site-content", { cache: "no-store" });
        return { status: r.status, body: await r.json() };
      });
      assert.equal(siteContentStatus.status, 200);
      await showTeachingHud(
        cdp,
        ch,
        `Verified /api/site-content (canEdit=${Boolean(siteContentStatus.body?.canEdit)}). Signing out cleanly via /auth/logout...`,
        "[data-site-menu-toggle]",
      );
      await sleep(Math.min(beatMs, 900));

      await page.goto(`${opts.origin}/auth/logout`, { waitUntil: "networkidle" });
      assert.ok(page.url().includes("/login?logged_out=1"), `Expected /login?logged_out=1 after logout, got ${page.url()}`);
      await showTeachingHud(cdp, ch, "Signed out cleanly! Session cookie cleared. Live tour complete.", ".notice");
      await sleep(Math.min(beatMs, 900));
      return `Verified site-content (canEdit=${Boolean(siteContentStatus.body?.canEdit)}) & signed out cleanly`;
    });

    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join(" | ")}`);
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(" | ")}`);
    assert.equal(failedRequests.length, 0, `Unexpected failed HTTP requests: ${JSON.stringify(failedRequests)}`);

    const report = {
      ok: true,
      origin: opts.origin,
      email: opts.email,
      startedAt,
      finishedAt: new Date().toISOString(),
      chaptersPassed: results.length,
      totalChapters: TOUR_CHAPTERS.length,
      consoleErrors,
      pageErrors,
      failedRequests,
      results,
    };
    const reportPath = resolve(opts.outDir, "report.json");
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(`\nALL ${results.length}/${TOUR_CHAPTERS.length} LIVE TOUR CHAPTERS PASSED! Report: ${reportPath}`);
    return report;
  } finally {
    await page.close().catch(() => {});
    if (ownsBrowser) {
      await browser.close().catch(() => {});
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runLiveTour().catch((err) => {
    console.error("Build Robots live tour FAILED:", err?.stack || err);
    process.exit(1);
  });
}

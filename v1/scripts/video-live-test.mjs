#!/usr/bin/env node
/**
 * Live end-to-end Playwright automation runner for https://buildrobots.us/video/
 *
 * Exercises every function of the /video/ multi-track composer against the live site
 * (or a custom --origin), verifies real MP4 delivery (not Git LFS pointers) and byte-range
 * seeking, backs up and restores the user's live D1 project cleanly in finally, saves
 * dark/light verification screenshots, and exits non-zero on any failure.
 *
 * Usage:
 *   npm run test:video:live
 *   node scripts/video-live-test.mjs --origin https://buildrobots.us --email timcash@gmail.com
 */

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { acquireBuildrobotsSessionCookie } from "./cloud-vast-render.mjs";

function parseArgs(argv) {
  const out = {
    origin: "https://buildrobots.us",
    email: "timcash@gmail.com",
    headed: false,
    screenshotDir: resolve(process.cwd(), ".render/video-live-e2e"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--origin" && argv[i + 1]) out.origin = argv[++i].replace(/\/+$/, "");
    else if (a === "--email" && argv[i + 1]) out.email = argv[++i];
    else if (a === "--headed") out.headed = true;
    else if (a === "--screenshot-dir" && argv[i + 1]) out.screenshotDir = resolve(argv[++i]);
  }
  return out;
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const args = parseArgs(process.argv.slice(2));
mkdirSync(args.screenshotDir, { recursive: true });
const host = new URL(args.origin).hostname;
const isHttps = args.origin.startsWith("https://");

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - t0;
    results.push({ name, status: "PASS", ms, detail });
    console.log(`PASS [${ms}ms] ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (err) {
    const ms = Date.now() - t0;
    results.push({ name, status: "FAIL", ms, error: String(err?.message || err) });
    console.error(`FAIL [${ms}ms] ${name} — ${err?.message || err}`);
    throw err;
  }
}

let cookieHeader = "";
let originalProject = null;
let browser = null;

try {
  await step("Auth magic-link session & D1 project backup", async () => {
    cookieHeader = await acquireBuildrobotsSessionCookie(args.origin, args.email);
    const res = await fetch(`${args.origin}/api/video/project`, {
      headers: { Cookie: cookieHeader },
    });
    assert(res.ok, `GET /api/video/project failed: HTTP ${res.status}`);
    const data = await res.json();
    originalProject = data.project ?? data;
    return `backed up ${originalProject?.clips?.length ?? 0} live clips`;
  });

  await step("Live MP4 binary integrity & HTTP Range delivery check", async () => {
    const checks = [];
    for (const p of ["/video/rosie-showcase.mp4", "/video/media/drv_robot_shop_edit_1.mp4", "/video/media/v3d_rosie_moves.mp4"]) {
      const r = await fetch(`${args.origin}${p}`, {
        headers: { Cookie: cookieHeader, Range: "bytes=0-127" },
      });
      const buf = new Uint8Array(await r.arrayBuffer());
      const headText = new TextDecoder().decode(buf.slice(0, 64));
      assert(!headText.includes("git-lfs.github.com"), `${p} is a Git LFS pointer file instead of real MP4!`);
      assert(r.status === 206, `${p} expected HTTP 206 Partial Content for Range request, got HTTP ${r.status}`);
      assert(r.headers.get("accept-ranges") === "bytes", `${p} missing Accept-Ranges: bytes`);
      assert(headText.includes("ftyp"), `${p} missing MP4 ftyp header`);
      checks.push(`${p.split("/").pop()}:${r.status}(${r.headers.get("content-range")})`);
    }
    return checks.join(", ");
  });

  const eqIdx = cookieHeader.indexOf("=");
  const cookieName = cookieHeader.slice(0, eqIdx);
  const cookieValue = cookieHeader.slice(eqIdx + 1);

  try {
    browser = await chromium.launch({ headless: !args.headed, channel: "chrome" });
  } catch {
    browser = await chromium.launch({ headless: !args.headed });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([
    {
      name: cookieName,
      value: cookieValue,
      domain: host,
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
    },
  ]);

  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const isBenignFavicon = (url) => /\/favicon\.ico(?:$|\?)/i.test(url);
  page.on("console", (m) => {
    if (m.type() === "error") {
      const locUrl = m.location()?.url || "";
      if (isBenignFavicon(locUrl) && /404/.test(m.text())) return;
      consoleErrors.push(locUrl ? `${m.text()} (${locUrl})` : m.text());
    }
  });
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await step("Homepage top-right Menu -> Video link", async () => {
    await page.goto(`${args.origin}/`, { waitUntil: "domcontentloaded" });
    await page.click("[data-site-menu-toggle]");
    const videoLink = page.locator('.site-menu-list a[href="/video/"]');
    await videoLink.waitFor({ state: "visible", timeout: 10000 });
    assert((await videoLink.textContent())?.trim() === "Video", "Menu link text mismatch");
    return "/video/ visible in homepage menu";
  });

  await step("Catalog load (39 clips), 0 broken thumbs, 0px radius, no filters/ruler", async () => {
    await page.goto(`${args.origin}/video/`, { waitUntil: "networkidle" });
    await page.waitForSelector(".asset-card", { timeout: 15000 });
    await page.waitForTimeout(600);
    const info = await page.evaluate(() => ({
      cards: document.querySelectorAll(".asset-card").length,
      brokenImgs: [...document.querySelectorAll(".asset-card img")].filter((i) => i.complete && i.naturalWidth === 0).length,
      radius: getComputedStyle(document.querySelector(".btn-primary")).borderRadius,
      filters: document.querySelectorAll(".bin-tabs, #binSearch").length,
      ruler: document.querySelectorAll(".timeline-toolbar, .ruler").length,
    }));
    assert(info.cards >= 39, `Expected >= 39 cards, got ${info.cards}`);
    assert(info.brokenImgs === 0, `Broken thumbnails: ${info.brokenImgs}`);
    assert(info.radius === "0px", `Expected 0px radius, got ${info.radius}`);
    assert(info.filters === 0, `Expected 0 filters, got ${info.filters}`);
    assert(info.ruler === 0, `Expected 0 ruler bars, got ${info.ruler}`);
    return `${info.cards} clips, 0 broken, 0px radius`;
  });

  await step("Menu -> Clear Timeline & Source tab (image + video preview, + Add, Set In-Point)", async () => {
    await page.click("#btnMenu");
    await page.click("#btnClearTimeline");
    assert(await page.locator("#liveEmpty").isVisible(), "Expected #liveEmpty visible");

    await page.locator('.asset-card:has(button[data-add="drv_robot_robot_01"]) .asset-thumb-wrap').click();
    assert(await page.locator("#sourceImg").isVisible(), "Expected #sourceImg visible");
    await page.click("#btnAddFromSource");

    await page.locator('.asset-card:has(button[data-add="drv_robot_shop_edit_1"]) .asset-thumb-wrap').click();
    assert(await page.locator("#sourceVideo").isVisible(), "Expected #sourceVideo visible");
    await page.click("#btnAddFromSource");
    await page.evaluate(async () => {
      const v = document.querySelector("#sourceVideo");
      if (v.readyState < 1) {
        await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true }));
      }
      v.pause();
      await new Promise((r) => {
        const t = setTimeout(r, 4000);
        v.addEventListener("seeked", () => { clearTimeout(t); r(); }, { once: true });
        v.currentTime = 2.2;
      });
    });
    await page.click("#btnSetInFromSource");
    const ss = Number(await page.locator("#inspSs").inputValue());
    assert(Math.abs(ss - 2.2) < 0.15, `Expected ss ~2.2, got ${ss}`);
    return `Set In-Point synced ss=${ss}s`;
  });

  let persistedSs = 0;
  let persistedDur = 0;

  await step("Timeline drag-move, right/left trim handles & blend zone drag", async () => {
    await page.click("#btnMenu");
    await page.click("#btnClearTimeline");
    for (const id of ["drv_robot_shop_edit_1", "v3d_rosie_moves", "drv_robot_robot_01", "br_wm_welding"]) {
      await page.click(`button[data-add="${id}"]`);
    }
    const c1 = await page.locator('#laneV1 .clip-block[data-index="0"]').boundingBox();
    const c3 = await page.locator('#laneV1 .clip-block[data-index="2"]').boundingBox();
    await page.mouse.move(c1.x + c1.width / 2, c1.y + c1.height / 2);
    await page.mouse.down();
    await page.mouse.move(c3.x + c3.width * 0.8, c1.y + c1.height / 2, { steps: 10 });
    await page.mouse.up();
    const firstLbl = (await page.locator('#laneV1 .clip-block[data-index="0"] .clip-label').textContent())?.trim();
    assert(firstLbl?.includes("Rosie 1400"), `Expected #1 Rosie 1400, got ${firstLbl}`);

    const sel = page.locator(".clip-block.selected");
    const dur0 = Number(await page.locator("#inspDur").inputValue());
    const rh = await sel.locator(".clip-resize-right").boundingBox();
    await page.mouse.move(rh.x + rh.width / 2, rh.y + rh.height / 2);
    await page.mouse.down();
    await page.mouse.move(rh.x + 66, rh.y + rh.height / 2, { steps: 8 });
    await page.mouse.up();
    const dur1 = Number(await page.locator("#inspDur").inputValue());
    assert(dur1 > dur0 + 0.5, `Right trim failed (${dur0} -> ${dur1})`);

    const ss0 = Number(await page.locator("#inspSs").inputValue());
    const lh = await sel.locator(".clip-resize-left").boundingBox();
    await page.mouse.move(lh.x + lh.width / 2, lh.y + lh.height / 2);
    await page.mouse.down();
    await page.mouse.move(lh.x + 44, lh.y + lh.height / 2, { steps: 8 });
    await page.mouse.up();
    persistedSs = Number(await page.locator("#inspSs").inputValue());
    persistedDur = Number(await page.locator("#inspDur").inputValue());
    assert(persistedSs > ss0 + 0.3, `Left trim failed (${ss0} -> ${persistedSs})`);

    const bz = page.locator("#laneMix .blend-zone").first();
    const bzBox = await bz.boundingBox();
    await page.mouse.move(bzBox.x + bzBox.width / 2, bzBox.y + bzBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(bzBox.x + bzBox.width / 2 + 16, bzBox.y + bzBox.height / 2, { steps: 4 });
    await page.mouse.up();
    const blendTxt = (await bz.textContent())?.trim();
    assert(/\d+f/.test(blendTxt || ""), `Blend text invalid: ${blendTxt}`);
    return `reordered #1->#4, dur ${dur0}->${dur1}->${persistedDur}s, ss=${persistedSs}s, blend=${blendTxt}`;
  });

  await step("Bi-directional Video <-> Timeline <-> Rendered MP4 sync, Play/Pause/Space, -1f/+1f, A1 click", async () => {
    await page.click('.mtab[data-mtab="live"]');
    const maxF = Number(await page.locator("#liveScrubber").getAttribute("max"));
    await page.evaluate((f) => {
      const s = document.querySelector("#liveScrubber");
      s.value = String(f);
      s.dispatchEvent(new Event("input", { bubbles: true }));
    }, Math.round(maxF * 0.9));
    assert((await page.locator("#inspectorBody .insp-name").textContent())?.includes("#4 Shop Edit 1"), "Scrubber -> #4 failed");

    const ph = await page.locator("#playheadHandle").boundingBox();
    const cv = await page.locator("#timelineCanvas").boundingBox();
    await page.mouse.move(ph.x + ph.width / 2, ph.y + ph.height / 2);
    await page.mouse.down();
    await page.mouse.move(cv.x + 25, ph.y + ph.height / 2, { steps: 6 });
    await page.mouse.up();
    assert((await page.locator("#inspectorBody .insp-name").textContent())?.includes("#1 Rosie 1400"), "Playhead drag -> #1 failed");

    const f0 = Number(await page.locator("#liveScrubber").inputValue());
    await page.click("#btnStepNext");
    assert(Number(await page.locator("#liveScrubber").inputValue()) === f0 + 1, "+1f failed");
    await page.click("#btnStepPrev");
    assert(Number(await page.locator("#liveScrubber").inputValue()) === f0, "-1f failed");

    await page.click("#btnLivePlay");
    await page.waitForTimeout(550);
    await page.keyboard.press("Space");
    const f1 = Number(await page.locator("#liveScrubber").inputValue());
    assert(f1 > f0 + 5, `Play/Space did not advance (${f0} -> ${f1})`);

    await page.locator("#laneA1 .audio-block").nth(2).click();
    assert((await page.locator("#inspectorBody .insp-name").textContent())?.includes("#3 War Machine"), "A1 click select failed");

    await page.click('.mtab[data-mtab="program"]');
    await page.evaluate(async () => {
      const pv = document.querySelector("#programVideo");
      if (pv.readyState < 1) await new Promise((r) => pv.addEventListener("loadedmetadata", r, { once: true }));
      await new Promise((r) => {
        const t = setTimeout(r, 4000);
        pv.addEventListener("seeked", () => { clearTimeout(t); r(); }, { once: true });
        pv.currentTime = 4.5;
      });
    });
    const phProg = parseFloat(await page.locator("#playhead").evaluate((el) => getComputedStyle(el).left));
    assert(phProg > 150, `Rendered MP4 seek did not sync playhead (${phProg}px)`);
    await page.click('.mtab[data-mtab="live"]');

    await page.screenshot({ path: resolve(args.screenshotDir, "live-dark.png") });
    return `Play/Space ${f0}->${f1}f, scrubber/playhead/RenderedMP4(${Math.round(phProg)}px)/A1 synced`;
  });

  await step("Clip Settings (Framing, Blend, Audio, Left/Right, Duplicate, Remove), Config & live D1 reload persistence", async () => {
    await page.locator('#laneV1 .clip-block[data-index="0"]').click();
    await page.selectOption("#inspMode", "native");
    await page.selectOption("#inspTrans", "wipeleft");
    await page.selectOption("#inspAudio", "weld");
    await page.click("#btnMoveRight");
    await page.click("#btnMoveLeft");
    await page.click("#btnDupClip");
    assert((await page.locator(".clip-block").count()) === 5, "Duplicate failed");
    await page.click("#btnDelClip");
    assert((await page.locator(".clip-block").count()) === 4, "Remove failed");

    await page.click("#btnConfig");
    await page.locator("#chkAmbient").uncheck();
    await page.locator("#chkAmbient").check();
    await page.evaluate(() => {
      const z = document.querySelector("#tlZoom");
      z.value = "66";
      z.dispatchEvent(new Event("input", { bubbles: true }));
    });
    assert((await page.locator("#cfgZoomVal").textContent())?.trim() === "66px/s", "Zoom update failed");
    await page.keyboard.press("Escape");

    await page.waitForTimeout(1100);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector('#laneV2 .clip-block[data-index="3"]');
    await page.click('#laneV2 .clip-block[data-index="3"]');
    const relSs = Number(await page.locator("#inspSs").inputValue());
    const relDur = Number(await page.locator("#inspDur").inputValue());
    assert(Math.abs(relSs - persistedSs) < 0.05, `Reload ss mismatch (${relSs} vs ${persistedSs})`);
    assert(Math.abs(relDur - persistedDur) < 0.05, `Reload dur mismatch (${relDur} vs ${persistedDur})`);
    return `D1 persisted ss=${relSs}s dur=${relDur}s + Framing/Blend/Audio`;
  });

  await step("Menu -> Light Mode, Run Test Tour (7/7), and In-Browser Canvas+WebAudio Render (Video+Image)", async () => {
    await page.click("#btnMenu");
    await page.click("#btnTheme");
    assert((await page.locator("html").getAttribute("data-theme")) === "light", "Light mode failed");
    await page.screenshot({ path: resolve(args.screenshotDir, "live-light.png") });

    // Short 2-clip mixed (image + real MP4 video) timeline for fast tour + real MediaRecorder render
    await page.click("#btnMenu");
    await page.click("#btnClearTimeline");
    await page.click('button[data-add="drv_robot_robot_01"]');
    await page.click('button[data-add="v3d_rosie_moves"]');
    for (let i = 0; i < 2; i++) {
      await page.locator(`.clip-block[data-index="${i}"]`).click();
      await page.evaluate(() => {
        const dur = document.querySelector("#inspDur");
        dur.value = "0.8";
        dur.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    await page.click("#btnMenu");
    await page.click("#btnTour");
    await page.waitForFunction(
      () => (document.querySelector("#statusText")?.textContent || "").includes("Test tour passed (7/7 steps)"),
      null,
      { timeout: 25000 },
    );
    assert((await page.locator(".clip-block").count()) === 2, "Tour did not restore 2-clip timeline");

    await page.click("#btnRender");
    await page.waitForFunction(
      () => (document.querySelector("#statusText")?.textContent || "").includes("ready in Rendered MP4"),
      null,
      { timeout: 30000 },
    );
    const src1 = await page.locator("#programVideo").getAttribute("src");
    const dl1 = await page.locator("#btnDownload").getAttribute("href");
    assert(src1?.startsWith("blob:"), `Expected blob: render src, got ${src1}`);
    assert(dl1 === src1, "Download href not updated to rendered blob");

    // Drag-reorder clips AFTER first render, duplicate a video clip, and re-render -> composed video updates itself
    const c0 = await page.locator('#laneV1 .clip-block[data-index="0"]').boundingBox();
    const c1 = await page.locator('#laneV2 .clip-block[data-index="1"]').boundingBox();
    await page.mouse.move(c0.x + c0.width / 2, c0.y + c0.height / 2);
    await page.mouse.down();
    await page.mouse.move(c1.x + c1.width * 0.85, c0.y + c0.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.locator('#laneV1 .clip-block[data-index="0"]').click();
    await page.click("#btnDupClip");
    await page.click("#btnRender");
    await page.waitForFunction(
      (prevSrc) => {
        const st = document.querySelector("#statusText")?.textContent || "";
        const curSrc = document.querySelector("#programVideo")?.getAttribute("src") || "";
        return st.includes("ready in Rendered MP4") && curSrc.startsWith("blob:") && curSrc !== prevSrc;
      },
      src1,
      { timeout: 35000 },
    );
    const src2 = await page.locator("#programVideo").getAttribute("src");
    const dl2 = await page.locator("#btnDownload").getAttribute("href");
    assert(src2 && src2 !== src1, "Re-render after reorder/duplicate did not produce a new blob");
    assert(dl2 === src2, "Download href not updated after second render");
    return `7/7 Tour passed + rendered & re-rendered after reorder/duplicate (${src1.slice(0, 18)} -> ${src2.slice(0, 18)})`;
  });

  await step("Zero browser console or page errors", async () => {
    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`);
    return "0 console errors, 0 page errors";
  });

  console.log(`\nALL ${results.length} LIVE /video/ E2E STEPS PASSED (${args.origin}/video/)`);
} finally {
  if (browser) await browser.close();
  if (cookieHeader && originalProject) {
    const res = await fetch(`${args.origin}/api/video/project`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookieHeader,
        Origin: args.origin,
      },
      body: JSON.stringify(originalProject),
    });
    console.log(`Restored original live D1 project: HTTP ${res.status}`);
  }
}

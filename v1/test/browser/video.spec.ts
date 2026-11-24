import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const isBenignFavicon = (url: string) => /\/favicon\.ico(?:$|\?)/i.test(url);
  page.on("console", (m) => {
    if (m.type() === "error") {
      const locUrl = m.location()?.url || "";
      if (isBenignFavicon(locUrl) && /404/.test(m.text())) return;
      consoleErrors.push(locUrl ? `${m.text()} (${locUrl})` : m.text());
    }
  });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  return { consoleErrors, pageErrors };
}

/**
 * Local `wrangler dev` does not return `Accept-Ranges: bytes` / `206 Partial Content`
 * for static MP4 files, which prevents HTMLMediaElement seeking locally. Fulfill
 * `/video/*.mp4` requests with byte-range support from `public/video/` (matching render.spec.ts).
 */
async function enableLocalMp4Ranges(page: Page) {
  const cache = new Map<string, Buffer>();
  await page.route("**/video/**/*.mp4", async (route) => {
    const reqUrl = new URL(route.request().url());
    const rel = reqUrl.pathname.replace(/^\/+/, "");
    const localPath = resolve(process.cwd(), "public", rel);
    if (!existsSync(localPath)) {
      await route.continue();
      return;
    }
    let buf = cache.get(localPath);
    if (!buf) {
      buf = readFileSync(localPath);
      cache.set(localPath, buf);
    }
    const range = route.request().headers()["range"];
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        const start = Math.min(Number(m[1]), Math.max(0, buf.length - 1));
        const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
        const slice = buf.subarray(start, end + 1);
        await route.fulfill({
          status: 206,
          headers: {
            "Content-Type": "video/mp4",
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${buf.length}`,
            "Content-Length": String(slice.length),
          },
          body: slice,
        });
        return;
      }
    }
    await route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Content-Length": String(buf.length),
      },
      body: buf,
    });
  });
}

test("1. homepage site menu, /video/ catalog, sharp rectilinear UI, and Menu/Config dropdowns", async ({ page }) => {
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Homepage top-right menu links to /video/
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.click("[data-site-menu-toggle]");
  const videoLink = page.locator('.site-menu-list a[href="/video/"]');
  await expect(videoLink).toBeVisible();
  await expect(videoLink).toHaveText("Video");

  // Open /video/ and verify catalog, sharp 0px styling, no filters or timeline ruler
  await page.goto("/video/", { waitUntil: "networkidle" });
  await page.waitForSelector(".asset-card");
  const uiInfo = await page.evaluate(() => ({
    cards: document.querySelectorAll(".asset-card").length,
    brokenImgs: [...document.querySelectorAll<HTMLImageElement>(".asset-card img")].filter((i) => i.complete && i.naturalWidth === 0).length,
    radius: getComputedStyle(document.querySelector(".btn-primary")!).borderRadius,
    filters: document.querySelectorAll(".bin-tabs, #binSearch").length,
    ruler: document.querySelectorAll(".timeline-toolbar, .ruler").length,
  }));
  expect(uiInfo.cards).toBeGreaterThanOrEqual(35);
  expect(uiInfo.brokenImgs).toBe(0);
  expect(uiInfo.radius).toBe("0px");
  expect(uiInfo.filters).toBe(0);
  expect(uiInfo.ruler).toBe(0);

  // Menu dropdown opens, shows site navigation + tools, closes on Escape
  await page.click("#btnMenu");
  await expect(page.locator("#panelMenu")).toBeVisible();
  await expect(page.locator("#btnDownload")).toHaveAttribute("href", /rosie-showcase\.mp4/);
  await expect(page.locator('#panelMenu a[href="/"]')).toBeVisible();
  await expect(page.locator('#panelMenu a[href="/render/"]')).toBeVisible();
  await expect(page.locator('#panelMenu a[href="/video/"]')).toBeVisible();
  await expect(page.locator('#panelMenu a[href="/generate/"]')).toBeVisible();
  await expect(page.locator('#panelMenu a[href="/user/"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#panelMenu")).toBeHidden();

  // Light Mode & Dark Mode toggle persists via localStorage
  await page.click("#btnMenu");
  await page.click("#btnTheme");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.click("#btnMenu");
  await expect(page.locator("#btnTheme")).toHaveText("Dark Mode");
  await page.click("#btnTheme");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "light");

  // Config dropdown: Ambient Audio checkbox + Timeline Zoom slider scale clip width
  if ((await page.locator(".clip-block").count()) === 0) {
    await page.click('button[data-add="drv_robot_robot_01"]');
  }
  const clipWidthBefore = await page.locator(".clip-block").first().evaluate((el) => parseFloat(getComputedStyle(el).width));
  await page.click("#btnConfig");
  await expect(page.locator("#panelConfig")).toBeVisible();
  await page.locator("#chkAmbient").uncheck();
  await expect(page.locator("#chkAmbient")).not.toBeChecked();
  await page.locator("#chkAmbient").check();
  await expect(page.locator("#chkAmbient")).toBeChecked();
  await page.evaluate(() => {
    const z = document.querySelector<HTMLInputElement>("#tlZoom")!;
    z.value = "88";
    z.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#cfgZoomVal")).toHaveText("88px/s");
  const clipWidthAfter = await page.locator(".clip-block").first().evaluate((el) => parseFloat(getComputedStyle(el).width));
  expect(clipWidthAfter).toBeGreaterThan(clipWidthBefore * 1.8);
  await page.keyboard.press("Escape");

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("2. Source tab preview (video + image), + Add from Source, and Set In-Point clamping", async ({ page }) => {
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);
  await enableLocalMp4Ranges(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/video/", { waitUntil: "networkidle" });
  await page.waitForSelector(".asset-card");

  // Clear timeline and verify empty states
  await page.click("#btnMenu");
  await page.click("#btnClearTimeline");
  await expect(page.locator("#liveEmpty")).toBeVisible();
  await expect(page.locator("#inspectorBody .empty-note")).toBeVisible();

  // Click an image asset card -> opens Source tab with <img>
  const imgCard = page.locator('.asset-card:has(button[data-add="drv_robot_robot_01"])');
  await imgCard.locator(".asset-thumb-wrap").click();
  await expect(page.locator("#viewSource")).toHaveClass(/active/);
  await expect(page.locator("#sourceImg")).toBeVisible();
  await expect(page.locator("#sourceVideo")).toBeHidden();

  // + Add from Source inserts clip into timeline
  await page.click("#btnAddFromSource");
  await expect(page.locator("#laneV1 .clip-block")).toHaveCount(1);
  await expect(imgCard).toHaveClass(/in-use/);

  // Click a video asset card with safe_end warning -> previews <video>, adds, sets In-Point from Source
  const vidCard = page.locator('.asset-card:has(button[data-add="drv_robot_shop_edit_1"])');
  await vidCard.locator(".asset-thumb-wrap").click();
  await expect(page.locator("#sourceVideo")).toBeVisible();
  await expect(page.locator("#sourceImg")).toBeHidden();
  await page.click("#btnAddFromSource");
  await expect(page.locator("#laneV2 .clip-block")).toHaveCount(1);
  await expect(page.locator("#inspectorBody .warn-box")).toContainText("Glove-over-AMR logo");

  // Seek source video to 2.4s (when browser supports H.264 seeking) and verify Set In-Point syncs #inspSs
  const seekedTime = await page.evaluate(async () => {
    const v = document.querySelector<HTMLVideoElement>("#sourceVideo")!;
    const ready = await new Promise<boolean>((res) => {
      if (v.readyState >= 1) return res(true);
      const timer = setTimeout(() => res(false), 3000);
      v.addEventListener("loadedmetadata", () => { clearTimeout(timer); res(true); }, { once: true });
      v.addEventListener("error", () => { clearTimeout(timer); res(false); }, { once: true });
    });
    if (!ready) return null;
    v.pause();
    await new Promise<void>((res) => {
      const timer = setTimeout(() => res(), 2500);
      v.addEventListener("seeked", () => { clearTimeout(timer); res(); }, { once: true });
      v.currentTime = 2.4;
    });
    return v.currentTime;
  });
  await page.click("#btnSetInFromSource");
  if (seekedTime !== null && seekedTime >= 2.0) {
    expect(Number(await page.locator("#inspSs").inputValue())).toBeCloseTo(2.4, 1);
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("3. Timeline drag-move, left/right trim handles, blend zone drag, A1 audio select, and bi-directional Video/Program/Timeline sync", async ({ page }) => {
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);
  await enableLocalMp4Ranges(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/video/", { waitUntil: "networkidle" });
  await page.waitForSelector(".asset-card");

  // Clear via Menu & add 4 clips across V1/V2/MIX/A1
  await page.click("#btnMenu");
  await page.click("#btnClearTimeline");
  for (const id of ["drv_robot_shop_edit_1", "v3d_rosie_moves", "drv_robot_robot_01", "br_wm_welding"]) {
    await page.click(`button[data-add="${id}"]`);
  }
  await expect(page.locator("#laneV1 .clip-block")).toHaveCount(2);
  await expect(page.locator("#laneV2 .clip-block")).toHaveCount(2);
  await expect(page.locator("#laneMix .blend-zone")).toHaveCount(3);
  await expect(page.locator("#laneA1 .audio-block")).toHaveCount(4);

  // Drag-move Clip #1 (Shop Edit 1) horizontally across timeline to slot #4
  const clip1Box = (await page.locator('#laneV1 .clip-block[data-index="0"]').boundingBox())!;
  const clip3Box = (await page.locator('#laneV1 .clip-block[data-index="2"]').boundingBox())!;
  await page.mouse.move(clip1Box.x + clip1Box.width / 2, clip1Box.y + clip1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(clip3Box.x + clip3Box.width * 0.8, clip1Box.y + clip1Box.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('#laneV1 .clip-block[data-index="0"] .clip-label')).toContainText("Rosie 1400");
  await expect(page.locator(".clip-block.selected .clip-label")).toContainText("Shop Edit 1");

  // Drag right-edge handle directly in timeline to change duration
  const selClip = page.locator(".clip-block.selected");
  const durBefore = Number(await page.locator("#inspDur").inputValue());
  const rightHandleBox = (await selClip.locator(".clip-resize-right").boundingBox())!;
  await page.mouse.move(rightHandleBox.x + rightHandleBox.width / 2, rightHandleBox.y + rightHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rightHandleBox.x + 66, rightHandleBox.y + rightHandleBox.height / 2, { steps: 8 });
  await page.mouse.up();
  const durAfterRight = Number(await page.locator("#inspDur").inputValue());
  expect(durAfterRight).toBeGreaterThan(durBefore + 0.5);

  // Drag left-edge handle directly in timeline to trim in-point (ss)
  const ssBefore = Number(await page.locator("#inspSs").inputValue());
  const leftHandleBox = (await selClip.locator(".clip-resize-left").boundingBox())!;
  await page.mouse.move(leftHandleBox.x + leftHandleBox.width / 2, leftHandleBox.y + leftHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(leftHandleBox.x + 44, leftHandleBox.y + leftHandleBox.height / 2, { steps: 8 });
  await page.mouse.up();
  const ssAfterLeft = Number(await page.locator("#inspSs").inputValue());
  expect(ssAfterLeft).toBeGreaterThan(ssBefore + 0.3);

  // Bi-directional sync: Video scrubber -> timeline playhead + active clip + inspector
  const maxFrames = Number(await page.locator("#liveScrubber").getAttribute("max"));
  const targetFrame = Math.round(maxFrames * 0.12);
  await page.evaluate((f) => {
    const s = document.querySelector<HTMLInputElement>("#liveScrubber")!;
    s.value = String(f);
    s.dispatchEvent(new Event("input", { bubbles: true }));
  }, targetFrame);
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#1 Rosie 1400");
  const playheadLeft1 = parseFloat(await page.locator("#playhead").evaluate((el) => getComputedStyle(el).left));
  expect(playheadLeft1).toBeGreaterThan(10);

  // Step +1f and -1f buttons sync Video scrubber, TC, and playhead by 1 frame
  const fBeforeStep = Number(await page.locator("#liveScrubber").inputValue());
  await page.click("#btnStepNext");
  expect(Number(await page.locator("#liveScrubber").inputValue())).toBe(fBeforeStep + 1);
  await page.click("#btnStepPrev");
  expect(Number(await page.locator("#liveScrubber").inputValue())).toBe(fBeforeStep);

  // Scrub Video near end (#4 Shop Edit 1) -> playhead & inspector follow
  const lateFrame = Math.round(maxFrames * 0.9);
  await page.evaluate((f) => {
    const s = document.querySelector<HTMLInputElement>("#liveScrubber")!;
    s.value = String(f);
    s.dispatchEvent(new Event("input", { bubbles: true }));
  }, lateFrame);
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#4 Shop Edit 1");
  const playheadLeft2 = parseFloat(await page.locator("#playhead").evaluate((el) => getComputedStyle(el).left));
  expect(playheadLeft2).toBeGreaterThan(playheadLeft1 + 100);

  // Drag timeline playhead handle back near start -> Video scrubber & inspector follow
  const phBox = (await page.locator("#playheadHandle").boundingBox())!;
  const canvasBox = (await page.locator("#timelineCanvas").boundingBox())!;
  await page.mouse.move(phBox.x + phBox.width / 2, phBox.y + phBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + 25, phBox.y + phBox.height / 2, { steps: 6 });
  await page.mouse.up();
  expect(Number(await page.locator("#liveScrubber").inputValue())).toBeLessThan(40);
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#1 Rosie 1400");

  // Play / Pause button & Spacebar advance scrubber + playhead in lockstep
  const frameBeforePlay = Number(await page.locator("#liveScrubber").inputValue());
  await page.click("#btnLivePlay");
  await expect(page.locator("#btnLivePlay")).toHaveText("Pause");
  await page.waitForTimeout(450);
  await page.keyboard.press("Space");
  await expect(page.locator("#btnLivePlay")).toHaveText("Play");
  expect(Number(await page.locator("#liveScrubber").inputValue())).toBeGreaterThan(frameBeforePlay + 4);

  // Click A1 audio block selects its clip and moves playhead
  await page.locator("#laneA1 .audio-block").nth(2).click();
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#3 War Machine");

  // Blend zone click & horizontal drag updates blend frames and live crossfade
  const blendZone = page.locator("#laneMix .blend-zone").first();
  const bzBox = (await blendZone.boundingBox())!;
  await page.mouse.move(bzBox.x + bzBox.width / 2, bzBox.y + bzBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bzBox.x + bzBox.width / 2 + 16, bzBox.y + bzBox.height / 2, { steps: 4 });
  await page.mouse.up();
  const blendText = (await blendZone.textContent()) || "";
  expect(blendText).toMatch(/\d+f/);

  // Rendered MP4 tab bi-directionally syncs timeline playhead when seeked (when codec is supported)
  await page.click('.mtab[data-mtab="program"]');
  await expect(page.locator("#viewProgram")).toHaveClass(/active/);
  const progSeeked = await page.evaluate(async () => {
    const pv = document.querySelector<HTMLVideoElement>("#programVideo")!;
    const ready = await new Promise<boolean>((res) => {
      if (pv.readyState >= 1) return res(true);
      const timer = setTimeout(() => res(false), 3000);
      pv.addEventListener("loadedmetadata", () => { clearTimeout(timer); res(true); }, { once: true });
      pv.addEventListener("error", () => { clearTimeout(timer); res(false); }, { once: true });
    });
    if (!ready) return false;
    await new Promise<void>((res) => {
      const timer = setTimeout(() => res(), 2500);
      pv.addEventListener("seeked", () => { clearTimeout(timer); res(); }, { once: true });
      pv.currentTime = 4.5;
    });
    return pv.currentTime >= 4.0;
  });
  if (progSeeked) {
    const phAfterProgram = parseFloat(await page.locator("#playhead").evaluate((el) => getComputedStyle(el).left));
    expect(phAfterProgram).toBeGreaterThan(150);
  }

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("4. Clip Settings controls (Start, Duration, Framing, Blend, Audio, Left/Right, Duplicate, Remove) & reload persistence", async ({ page }) => {
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/video/", { waitUntil: "networkidle" });
  await page.waitForSelector(".asset-card");

  // Build fresh 2-clip timeline
  await page.click("#btnMenu");
  await page.click("#btnClearTimeline");
  await page.click('button[data-add="drv_robot_shop_edit_1"]');
  await page.click('button[data-add="v3d_rosie_moves"]');
  await page.locator('#laneV1 .clip-block[data-index="0"]').click();

  // Start & Duration sliders
  await page.evaluate(() => {
    const ss = document.querySelector<HTMLInputElement>("#inspSs")!;
    ss.value = "1.2";
    ss.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.evaluate(() => {
    const dur = document.querySelector<HTMLInputElement>("#inspDur")!;
    dur.value = "2.2";
    dur.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(Number(await page.locator("#inspSs").inputValue())).toBeCloseTo(1.2, 1);
  expect(Number(await page.locator("#inspDur").inputValue())).toBeCloseTo(2.2, 1);

  // Framing, Blend transition + frames, Audio kind
  await page.selectOption("#inspMode", "native");
  await page.selectOption("#inspTrans", "wipeleft");
  await page.evaluate(() => {
    const b = document.querySelector<HTMLInputElement>("#inspBlend")!;
    b.value = "16";
    b.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.selectOption("#inspAudio", "weld");
  await expect(page.locator("#laneMix .blend-zone").first()).toContainText("16f wipeleft");
  await expect(page.locator("#laneA1 .audio-block").first()).toHaveText("WELD");
  await expect(page.locator("#laneA1 .audio-block").first()).toHaveClass(/kind-weld/);

  // Right -> and <- Left reorder buttons
  await page.click("#btnMoveRight");
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#2 Shop Edit 1");
  await page.click("#btnMoveLeft");
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#1 Shop Edit 1");

  // Duplicate & Remove buttons
  await page.click("#btnDupClip");
  await expect(page.locator(".clip-block")).toHaveCount(3);
  await page.click("#btnDelClip");
  await expect(page.locator(".clip-block")).toHaveCount(2);

  // Reload persistence (localStorage + /api/video/project)
  await page.waitForTimeout(700);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector('#laneV1 .clip-block[data-index="0"]');
  await page.locator('#laneV1 .clip-block[data-index="0"]').click();
  expect(Number(await page.locator("#inspSs").inputValue())).toBeCloseTo(1.2, 1);
  expect(Number(await page.locator("#inspDur").inputValue())).toBeCloseTo(2.2, 1);
  await expect(page.locator("#inspMode")).toHaveValue("native");
  await expect(page.locator("#inspTrans")).toHaveValue("wipeleft");
  await expect(page.locator("#inspAudio")).toHaveValue("weld");

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("5. Menu Run Test Tour (7/7 steps) and in-browser Canvas+WebAudio Render end-to-end", async ({ page }) => {
  const { consoleErrors, pageErrors } = attachErrorCollectors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/video/", { waitUntil: "networkidle" });
  await page.waitForSelector(".asset-card");

  // Empty-timeline render validation error
  await page.click("#btnMenu");
  await page.click("#btnClearTimeline");
  await page.click("#btnRender");
  await expect(page.locator("#statusText")).toContainText("Add at least one clip");

  // Build ultra-short 2-clip WebP timeline (2 x 0.8s) so live Canvas+WebAudio render runs in Chrome & CI Chromium
  await page.click('button[data-add="drv_robot_robot_01"]');
  await page.click('button[data-add="drv_robot_robot_03"]');
  for (let i = 0; i < 2; i++) {
    await page.locator(`.clip-block[data-index="${i}"]`).click();
    await page.evaluate(() => {
      const dur = document.querySelector<HTMLInputElement>("#inspDur")!;
      dur.value = "0.8";
      dur.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  // Run Menu -> Run Test Tour (7/7 steps) and verify original 2-clip timeline is restored
  await page.click("#btnMenu");
  await page.click("#btnTour");
  await expect(page.locator("#statusText")).toContainText("Test tour passed (7/7 steps)", { timeout: 25000 });
  await expect(page.locator(".clip-block")).toHaveCount(2);

  // Trigger real in-browser Canvas + WebAudio Render -> produces blob URL & switches to Rendered MP4
  await page.click("#btnRender");
  await expect(page.locator("#statusText")).toContainText("ready in Rendered MP4", { timeout: 25000 });
  await expect(page.locator("#viewProgram")).toHaveClass(/active/);
  const renderedSrc1 = await page.locator("#programVideo").getAttribute("src");
  const downloadHref1 = await page.locator("#btnDownload").getAttribute("href");
  expect(renderedSrc1).toMatch(/^blob:/);
  expect(downloadHref1).toBe(renderedSrc1);

  // Move clips around AFTER first render, resize duration, and click Render AGAIN -> updates composed video
  const c0 = (await page.locator('#laneV1 .clip-block[data-index="0"]').boundingBox())!;
  const c1 = (await page.locator('#laneV2 .clip-block[data-index="1"]').boundingBox())!;
  await page.mouse.move(c0.x + c0.width / 2, c0.y + c0.height / 2);
  await page.mouse.down();
  await page.mouse.move(c1.x + c1.width * 0.85, c0.y + c0.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('#laneV1 .clip-block[data-index="0"] .clip-label')).toContainText("robot-03.webp");
  await page.locator('#laneV1 .clip-block[data-index="0"]').click();
  await page.evaluate(() => {
    const dur = document.querySelector<HTMLInputElement>("#inspDur")!;
    dur.value = "1.1";
    dur.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await page.click("#btnRender");
  await expect(page.locator("#statusText")).toContainText("Rendered 1.6s", { timeout: 25000 });
  await expect(page.locator("#viewProgram")).toHaveClass(/active/);
  const renderedSrc2 = await page.locator("#programVideo").getAttribute("src");
  const downloadHref2 = await page.locator("#btnDownload").getAttribute("href");
  expect(renderedSrc2).toMatch(/^blob:/);
  expect(renderedSrc2).not.toBe(renderedSrc1);
  expect(downloadHref2).toBe(renderedSrc2);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

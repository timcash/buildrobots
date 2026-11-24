import { test, expect } from "@playwright/test";

test.describe.configure({ mode: "serial" });

test("homepage menu links to /video/ and supports timeline drag-move, trim handles, and bi-directional Video-Timeline sync", async ({ page }) => {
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

  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. Verify Video link in top-right menu on homepage
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.click("[data-site-menu-toggle]");
  const videoLink = page.locator('.site-menu-list a[href="/video/"]');
  await expect(videoLink).toBeVisible();
  await expect(videoLink).toHaveText("Video");

  // 2. Navigate to /video/ and verify 39 clips & sharp 0px rectilinear UI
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

  // 3. Clear via Menu & build 4-clip mixed V1/V2/MIX/A1 timeline
  await page.click("#btnMenu");
  await page.click("#btnClearTimeline");
  for (const id of ["drv_robot_shop_edit_1", "v3d_rosie_moves", "drv_robot_robot_01", "br_wm_welding"]) {
    await page.click(`button[data-add="${id}"]`);
  }
  await expect(page.locator("#laneV1 .clip-block")).toHaveCount(2);
  await expect(page.locator("#laneV2 .clip-block")).toHaveCount(2);
  await expect(page.locator("#laneMix .blend-zone")).toHaveCount(3);
  await expect(page.locator("#laneA1 .audio-block")).toHaveCount(4);

  // 4. DRAG-MOVE Clip #1 (Shop Edit 1) horizontally across the timeline to slot #3
  const clip1Box = (await page.locator('#laneV1 .clip-block[data-index="0"]').boundingBox())!;
  const clip3Box = (await page.locator('#laneV1 .clip-block[data-index="2"]').boundingBox())!;
  await page.mouse.move(clip1Box.x + clip1Box.width / 2, clip1Box.y + clip1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(clip3Box.x + clip3Box.width * 0.8, clip1Box.y + clip1Box.height / 2, { steps: 10 });
  await page.mouse.up();

  // First clip should now be Rosie 1400 Kinematics (was #2), and Shop Edit 1 moved later
  await expect(page.locator('#laneV1 .clip-block[data-index="0"] .clip-label')).toContainText("Rosie 1400");
  await expect(page.locator(".clip-block.selected .clip-label")).toContainText("Shop Edit 1");

  // 5. DRAG RIGHT-EDGE HANDLE directly in timeline to resize clip duration & check inspector + playhead sync
  const selClip = page.locator(".clip-block.selected");
  const durBefore = Number(await page.locator("#inspDur").inputValue());
  const rightHandleBox = (await selClip.locator(".clip-resize-right").boundingBox())!;
  await page.mouse.move(rightHandleBox.x + rightHandleBox.width / 2, rightHandleBox.y + rightHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rightHandleBox.x + 66, rightHandleBox.y + rightHandleBox.height / 2, { steps: 8 });
  await page.mouse.up();
  const durAfterRight = Number(await page.locator("#inspDur").inputValue());
  expect(durAfterRight).toBeGreaterThan(durBefore + 0.5);

  // 6. DRAG LEFT-EDGE HANDLE directly in timeline to trim in-point (ss) & duration while syncing Video window
  const ssBefore = Number(await page.locator("#inspSs").inputValue());
  const leftHandleBox = (await selClip.locator(".clip-resize-left").boundingBox())!;
  await page.mouse.move(leftHandleBox.x + leftHandleBox.width / 2, leftHandleBox.y + leftHandleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(leftHandleBox.x + 44, leftHandleBox.y + leftHandleBox.height / 2, { steps: 8 });
  await page.mouse.up();
  const ssAfterLeft = Number(await page.locator("#inspSs").inputValue());
  expect(ssAfterLeft).toBeGreaterThan(ssBefore + 0.3);

  // 7. BI-DIRECTIONAL SYNC: Video scrubber -> moves timeline playhead & selects active clip + inspector
  const maxFrames = Number(await page.locator("#liveScrubber").getAttribute("max"));
  const targetFrame = Math.round(maxFrames * 0.12); // Inside Clip #1 (Rosie 1400)
  await page.evaluate((f) => {
    const s = document.querySelector<HTMLInputElement>("#liveScrubber")!;
    s.value = String(f);
    s.dispatchEvent(new Event("input", { bubbles: true }));
  }, targetFrame);
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#1 Rosie 1400");
  const playheadLeft1 = parseFloat(await page.locator("#playhead").evaluate((el) => getComputedStyle(el).left));
  expect(playheadLeft1).toBeGreaterThan(10);

  // Scrub Video window near end (Clip #4, which is now Shop Edit 1 after drag-move) -> timeline playhead & inspector follow
  const lateFrame = Math.round(maxFrames * 0.9);
  await page.evaluate((f) => {
    const s = document.querySelector<HTMLInputElement>("#liveScrubber")!;
    s.value = String(f);
    s.dispatchEvent(new Event("input", { bubbles: true }));
  }, lateFrame);
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#4 Shop Edit 1");
  const playheadLeft2 = parseFloat(await page.locator("#playhead").evaluate((el) => getComputedStyle(el).left));
  expect(playheadLeft2).toBeGreaterThan(playheadLeft1 + 100);

  // 8. BI-DIRECTIONAL SYNC: Drag timeline playhead handle back to start -> Video scrubber & TC follow
  const phBox = (await page.locator("#playheadHandle").boundingBox())!;
  const canvasBox = (await page.locator("#timelineCanvas").boundingBox())!;
  await page.mouse.move(phBox.x + phBox.width / 2, phBox.y + phBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + 25, phBox.y + phBox.height / 2, { steps: 6 });
  await page.mouse.up();
  const scrubAfterTimelineDrag = Number(await page.locator("#liveScrubber").inputValue());
  expect(scrubAfterTimelineDrag).toBeLessThan(40);
  await expect(page.locator("#inspectorBody .insp-name")).toContainText("#1 Rosie 1400");

  // 9. Blend zone click & drag + Config Zoom + Menu Light Mode
  const blendZone = page.locator("#laneMix .blend-zone").first();
  const bzBox = (await blendZone.boundingBox())!;
  await page.mouse.move(bzBox.x + bzBox.width / 2, bzBox.y + bzBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bzBox.x + bzBox.width / 2 + 12, bzBox.y + bzBox.height / 2, { steps: 4 });
  await page.mouse.up();
  const blendText = (await blendZone.textContent()) || "";
  expect(blendText).toMatch(/\d+f/);

  await page.click("#btnMenu");
  await page.click("#btnTheme");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

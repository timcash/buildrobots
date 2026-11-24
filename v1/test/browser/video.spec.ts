import { test, expect } from "@playwright/test";

test.describe.configure({ mode: "serial" });

test("homepage menu links to /video/ and Video Composer runs full timeline & blend tour", async ({ page }) => {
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

  // 2. Navigate to /video/ and check 39 clips & sharp 0px rectilinear UI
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

  // 3. Clear via Menu & build mixed V1/V2/MIX/A1 timeline
  await page.click("#btnMenu");
  await page.click("#btnClearTimeline");
  for (const id of ["drv_robot_shop_edit_1", "v3d_rosie_moves", "drv_robot_robot_01", "br_wm_welding"]) {
    await page.click(`button[data-add="${id}"]`);
  }
  await expect(page.locator("#laneV1 .clip-block")).toHaveCount(2);
  await expect(page.locator("#laneV2 .clip-block")).toHaveCount(2);
  await expect(page.locator("#laneMix .blend-zone")).toHaveCount(3);
  await expect(page.locator("#laneA1 .audio-block")).toHaveCount(4);

  // 4. Clip Settings + glove-logo warning + live Blend Preview
  await page.locator("#laneV1 .clip-block").first().click();
  await expect(page.locator(".warn-box")).toBeVisible();
  await page.selectOption("#inspTrans", "dissolve");
  await page.evaluate(() => {
    const b = document.querySelector<HTMLInputElement>("#inspBlend")!;
    b.value = "14";
    b.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#laneMix .blend-zone").first()).toContainText("14f dissolve");

  await page.locator("#laneMix .blend-zone").first().click();
  await expect(page.locator(".mtab.active")).toHaveText("Blend Preview");
  const tcBefore = (await page.locator("#monitorTc").textContent())?.trim();
  await page.click("#btnStepNext");
  const tcAfter = (await page.locator("#monitorTc").textContent())?.trim();
  expect(tcAfter).not.toBe(tcBefore);

  // 5. Config Zoom & Menu Light Mode toggle
  const wBefore = await page.locator("#laneV1 .clip-block").first().evaluate((el) => el.getBoundingClientRect().width);
  await page.click("#btnConfig");
  await page.evaluate(() => {
    const z = document.querySelector<HTMLInputElement>("#tlZoom")!;
    z.value = "74";
    z.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const wAfter = await page.locator("#laneV1 .clip-block").first().evaluate((el) => el.getBoundingClientRect().width);
  expect(wAfter).toBeGreaterThan(wBefore * 1.4);

  await page.click("#btnMenu");
  await page.click("#btnTheme");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

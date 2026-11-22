import { expect, test } from "@playwright/test";

for (const [width, height] of [[320, 568], [390, 844], [430, 932]]) {
  test(`component details, video placement and browser history at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#servomotor");
    const toggles = page.locator(".landing-main [data-media-toggle]");
    await expect(toggles).toHaveCount(11);
    await expect(page.locator(".panel-parts, .panel-loop")).toHaveCount(0);
    const placements = await toggles.evaluateAll((buttons) => buttons.map((button) => {
      const link = button.previousElementSibling!;
      const upper = link.getBoundingClientRect();
      const lower = button.getBoundingClientRect();
      return {
        hasIcon: Boolean(link.querySelector("svg.icon-details")),
        sameSize: Math.abs(upper.width - lower.width) < 1 && Math.abs(upper.height - lower.height) < 1,
        above: upper.bottom <= lower.top,
        aligned: Math.abs(upper.left - lower.left) < 1 && Math.abs(upper.right - lower.right) < 1,
      };
    }));
    expect(placements).toEqual(Array(11).fill({ hasIcon: true, sameSize: true, above: true, aligned: true }));
    const centers = await page.locator(".landing-main video").evaluateAll((videos) => videos.map((video) => {
      const rect = video.getBoundingClientRect();
      return { center: rect.left + rect.width / 2, position: getComputedStyle(video).objectPosition.split(" ")[0] };
    }));
    for (const { center, position } of centers) {
      expect(Math.abs(center - width / 2)).toBeLessThan(1);
      expect(position).toBe("50%");
    }
    await page.locator("#servomotor").getByRole("link", { name: "Details: Servomotor" }).click();
    await expect(page).toHaveURL(/\/components\/servomotor\/$/);
    await expect(page.locator("main > section").first().getByRole("heading", { level: 1 })).toHaveText("Servomotor");
    await expect(page.locator("main > section").nth(1).getByRole("heading", { level: 2 })).toHaveText("Stator");
    const breakdown = page.getByRole("link", { name: "Details: Servomotor breakdown" });
    await expect(breakdown).toHaveAttribute("href", "#breakdown");
    const video = page.locator("main video");
    await expect(video).toHaveCount(1);
    await expect(video).not.toHaveAttribute("src");
    await page.getByRole("button", { name: "Play Servomotor video" }).click();
    await expect(video).toHaveAttribute("src", /component-servomotor-portrait\.mp4$/);
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
    await breakdown.click();
    await expect(page).toHaveURL(/#breakdown$/);
    await expect(page.getByRole("heading", { name: "Stator", exact: true })).toBeInViewport();
    await page.getByRole("heading", { name: "Encoder" }).scrollIntoViewIfNeeded();
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
    await expect(video).not.toHaveAttribute("src");
    await page.getByRole("link", { name: "Details: Stator" }).click();
    await expect(page).toHaveURL(/\/components\/stator\/$/);
    await page.getByRole("link", { name: "Details: Copper" }).click();
    await expect(page).toHaveURL(/\/components\/copper\/$/);
    await page.getByRole("link", { name: "Details: Chalcopyrite" }).click();
    await expect(page).toHaveURL(/\/components\/chalcopyrite\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Chalcopyrite");
    await expect(page.locator("video, [data-media-toggle]")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Copper");
    await page.goForward();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Chalcopyrite");
    expect((await page.reload())?.status()).toBe(200);
  });
}

test("deep routes work without JavaScript and invalid slugs return a real 404", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    expect((await page.goto("/components/rotor/"))?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Rotor");
    await page.getByRole("link", { name: "Details: Permanent magnet" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Permanent magnet");
    for (const path of ["unknown/", "servomotor/extra/", "constructor/", "404/"]) {
      expect((await page.goto(`/components/${path}`))?.status()).toBe(404);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
      await expect(page.getByRole("link", { name: "All components" })).toBeVisible();
    }
  } finally {
    await context.close();
  }
});

test("related rendered components keep their own video and only one plays at a time", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/components/elbow/");
  const hero = page.locator("main > section").first();
  await expect(hero.getByRole("heading", { level: 1 })).toHaveText("Elbow");
  await expect(hero.locator("video")).toHaveCount(0);
  const videos = page.locator("main video");
  await expect(videos).toHaveCount(3);
  const playing = () => videos.evaluateAll((items: HTMLVideoElement[]) => items.filter((video) => !video.paused).map((video) => video.getAttribute("src")));
  for (const [name, slug] of [["Servomotor", "servomotor"], ["Strain-wave reducer", "reducer"], ["EtherCAT servo drive", "ethercat-servo-drive"]]) {
    await page.getByRole("button", { name: `Play ${name} video` }).click();
    await expect.poll(playing).toEqual([`/media/component-${slug}-portrait.mp4`]);
  }
  await hero.scrollIntoViewIfNeeded();
  await expect.poll(playing).toEqual([]);
  await expect(videos.last()).not.toHaveAttribute("src");
});

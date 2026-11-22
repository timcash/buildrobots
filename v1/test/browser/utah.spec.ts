// /utah/: the native Robotics in Utah page. Homepage-style video sections, then the policy as text.
import { test, expect, type Page } from "@playwright/test";

const SECTIONS = ["top", "moment", "dependence", "components", "servomotor", "reducer", "drive", "laser", "camera",
  "stages", "policy", "pipeline", "roles", "funding", "metrics", "timeline", "risks", "parts", "open", "sources"];
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 1024, height: 600 }, { width: 844, height: 390 }, { width: 390, height: 844 }, { width: 320, height: 568 }];

/** Requests that left the site, and console errors, while the page was used. */
function watch(page: Page, site: string) {
  const foreign: string[] = [], errors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== new URL(site).origin) foreign.push(request.url());
  });
  // The site has no favicon; Chrome's own request for one is not the page's.
  page.on("console", (message) => { if (message.type() === "error" && !message.location().url.endsWith("/favicon.ico")) errors.push(`${message.text()} ${message.location().url}`); });
  page.on("pageerror", (error) => errors.push(String(error)));
  return { foreign, errors };
}

test("the page is native: twenty titled sections, no request leaves the site, and nothing mentions slides", async ({ page, baseURL }) => {
  const seen = watch(page, baseURL!);
  const response = await page.goto("/utah/");
  expect(response!.status()).toBe(200);
  expect(response!.headers()["x-utah-source"]).toBeUndefined();
  await expect(page).toHaveTitle("Robotics in Utah · Build Robots");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Robotics in Utah");
  expect(await page.$$eval(".landing-main > section", (sections) => sections.map((section) => section.id))).toEqual(SECTIONS);
  for (const id of SECTIONS) await expect(page.locator(`#${id}`)).toHaveAccessibleName(/\S/);
  await expect(page.locator("#top .panel-summary")).toContainText("Utah has the opportunity to lead the nation");
  await expect(page.locator("#moment")).toContainText("Mathematics now comes from computers.");
  await expect(page.locator("#dependence dd")).toHaveText(["295,045", "34,168", "54%"]);
  const body = await page.locator("body").innerText();
  expect(body).not.toMatch(/google|slide|\bdeck\b|presentation|rosie|blender/i);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForLoadState("networkidle");
  expect(seen.foreign).toEqual([]);
  expect(seen.errors).toEqual([]);
  expect((await page.request.get("/api/utah")).status()).toBe(404);
});

test("six video sections use the homepage renders and buttons", async ({ page }) => {
  await page.goto("/utah/");
  await expect(page.locator("video")).toHaveCount(6);
  const names = ["Robotics in Utah", "Servomotor", "Gear reducer", "EtherCAT servo drive", "Industrial fiber laser", "Machine-vision camera"];
  // Each button names the render it plays, as on the homepage.
  const renders = ["H-frame welding cell", "Servomotor", "Strain-wave reducer", "EtherCAT servo drive", "Industrial fiber laser", "Industrial camera"];
  for (const [index, id] of ["top", "servomotor", "reducer", "drive", "laser", "camera"].entries()) {
    const section = page.locator(`#${id}`);
    await expect(section.locator("[data-slide-media]")).toHaveAttribute("data-large", /^\/media\/component-[a-z-]+-large\.mp4$/);
    await expect(section.getByRole("button")).toHaveAccessibleName(`Play ${renders[index]} video`);
    if (index) {
      await expect(section.getByRole("heading", { level: 2 })).toHaveText(names[index]);
      await expect(section.locator(".panel-summary")).toContainText("Of its 20 parts,");
    }
  }
  // Pressing play attaches that section's clip and no other.
  const servo = page.locator("#servomotor");
  await servo.scrollIntoViewIfNeeded();
  await servo.getByRole("button").click();
  await expect(servo.locator("video")).toHaveAttribute("src", /component-servomotor-(small|large|portrait)\.mp4$/);
  await expect(page.locator("#camera video")).not.toHaveAttribute("src", /mp4/);
});

test("component links open that component's part list, and the index lands on its section", async ({ page }) => {
  await page.goto("/utah/");
  const index = page.getByRole("navigation", { name: "Components" }).getByRole("link");
  expect(await index.evaluateAll((links) => links.map((link) => link.getAttribute("href")))).toEqual(["#servomotor", "#reducer", "#drive", "#laser", "#camera"]);
  await expect(index.locator("small")).toHaveText(["8 of 20 parts Utah-made", "9 of 20 parts Utah-made", "6 of 20 parts Utah-made", "7 of 20 parts Utah-made", "9 of 20 parts Utah-made"]);
  await index.nth(2).click();
  await expect(page.locator("#drive")).toBeInViewport();
  const list = page.locator("#parts-drive");
  await expect(list).not.toHaveAttribute("open", "");
  await page.locator("#drive").getByRole("link", { name: "Details: EtherCAT servo drive parts" }).click();
  await expect(list).toHaveAttribute("open", "");
  await expect(list).toBeInViewport();
  await expect(list.locator("li")).toHaveCount(20);
  await expect(list.locator("li").first()).toHaveText(/Three-phase power MOSFETs\s*Buy U\.S\./);
  expect(await list.locator("ol").first().getAttribute("start")).toBe("41");
  await expect(page.locator(".part-list li")).toHaveCount(100);
  // A direct link to a part list also opens it.
  await page.goto("/utah/#parts-camera");
  await expect(page.locator("#parts-camera")).toHaveAttribute("open", "");
});

test("the policy links reach every policy section", async ({ page }) => {
  await page.goto("/utah/");
  await page.getByRole("link", { name: "Details: The policy" }).click();
  await expect(page.locator("#policy")).toBeInViewport();
  const links = page.getByRole("navigation", { name: "Policy sections" }).getByRole("link");
  expect(await links.evaluateAll((all) => all.map((link) => link.getAttribute("href")))).toEqual(["#pipeline", "#roles", "#funding", "#metrics", "#timeline", "#risks", "#parts", "#open", "#sources"]);
  await expect(page.locator("#pipeline .gate-flow > li")).toHaveCount(5);
  await expect(page.locator("#pipeline .gate strong")).toHaveText(["Gate 1", "Gate 2", "Gate 3", "Gate 4", "Rule"]);
  await expect(page.getByRole("table")).toHaveCount(6);
  await expect(page.getByRole("table", { name: "Timeline" }).getByRole("row")).toHaveCount(9);
  await expect(page.getByRole("link", { name: "Join the trade group" })).toHaveAttribute("href", "/#join");
});

test("no viewport scrolls sideways or clips text, and tables stack on phones", async ({ page }) => {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.goto("/utah/");
    await page.locator(".part-list").evaluateAll((lists) => lists.forEach((list) => ((list as HTMLDetailsElement).open = true)));
    const label = `${viewport.width}x${viewport.height}`;
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label).toBe(true);
    // The column headings are visually hidden on phones (each cell carries its own label instead).
    expect(await page.$$eval(".utah-section *:not(thead, thead *)", (nodes) => nodes
      .filter((node) => node.getBoundingClientRect().right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 1)
      .map((node) => `${node.tagName}.${node.className}`)), label).toEqual([]);
    const stacked = await page.locator(".utah-table td").first().evaluate((cell) => getComputedStyle(cell).display === "block");
    expect(stacked, label).toBe(viewport.width <= 760);
  }
});

test("without JavaScript every section, table and poster is still there", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/utah/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Robotics in Utah");
  await expect(page.locator(".landing-main > section")).toHaveCount(SECTIONS.length);
  await expect(page.locator("#top img.render-poster")).toHaveAttribute("src", /component-h-frame-small\.jpg$/);
  await expect(page.locator("#risks tbody tr")).toHaveCount(9);
  await page.locator("#parts-laser summary").click();
  await expect(page.locator("#parts-laser li")).toHaveCount(20);
  await context.close();
});

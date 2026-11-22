import { test, expect } from "@playwright/test";
import { stops, defaultStopIndex } from "../../src/tour.ts";

// Keep SwiftShader WebGL /tour/ tests serial so parallel Chromium instances never starve software 3D rendering on CI.
test.describe.configure({ mode: "serial" });

test("tour automatically visits every slide, loops, and can pause and resume", async ({ page }) => {
  const tour = [...stops.slice(defaultStopIndex), ...stops.slice(0, defaultStopIndex)];
  const now = new Date("2026-10-29T12:00:00Z");
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  await page.goto("/tour/");
  await expect(page.getByRole("button", { name: "Pause tour", exact: true })).toBeVisible();
  const historyLength = await page.evaluate(() => history.length);
  await page.clock.fastForward(8999);
  await expect(page.locator("#title")).toHaveText(tour[0].title);
  await expect(page.locator("#scene")).toHaveAttribute("data-focus", "controls");
  await page.clock.fastForward(1);
  await expect(page.locator("#title")).toHaveText(tour[1].title);
  for (const stop of [...tour.slice(2), tour[0]]) {
    await page.clock.fastForward(9000);
    await expect(page).toHaveURL(new RegExp(`#${stop.id}$`));
    await expect(page.locator("#title")).toHaveText(stop.title);
  }
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await page.getByRole("button", { name: "Pause tour", exact: true }).click();
  await page.clock.fastForward(18000);
  await expect(page).toHaveURL(/#navigate$/);
  await page.getByRole("button", { name: "Play tour", exact: true }).click();
  await page.clock.fastForward(9000);
  await expect(page).toHaveURL(/#servos$/);
  await page.getByRole("button", { name: "Next stop", exact: true }).click();
  await expect(page).toHaveURL(/#supply-servo-motor$/);
  await page.clock.fastForward(18000);
  await expect(page).toHaveURL(/#supply-servo-motor$/);
  await expect(page.getByRole("button", { name: "Play tour", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Join the trade group" })).toBeVisible();
});

test("video capture keeps the tour stationary until manually advanced", async ({ page }) => {
  const now = new Date("2026-10-29T12:00:00Z");
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now);
  await page.goto("/tour/?video=1#servos");
  await page.clock.fastForward(18000);
  await expect(page).toHaveURL(/#servos$/);
  await expect(page.locator(".tour-nav")).toBeHidden();
  await expect(page.getByRole("link", { name: "Join the trade group" })).toBeHidden();
});

test("annual China and U.S. charts show source data and fit desktop and phone layouts", async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const [id, latest, source] of [["china", "295,045", "IFR"], ["power", "10,577.71", "Ember"]]) {
      await page.goto(`/tour/#${id}`);
      const panel = page.locator("#comparison-panel");
      await expect(panel).toBeVisible();
      await expect(panel.locator("polyline")).toHaveCount(2);
      await expect(panel.locator("svg")).toHaveAttribute("aria-label", new RegExp(latest));
      await expect(panel.getByRole("link", { name: new RegExp(source) })).toHaveAttribute("href", /^https:\/\//);
      const csv = await panel.getByRole("link", { name: "Download annual data" }).getAttribute("href");
      expect(decodeURIComponent(csv!)).toContain(id === "china" ? "2024,295045,34168,robots" : "2025,10577.71,4519.79,TWh");
      const bounds = await panel.boundingBox();
      const join = await page.locator("#join-trade-group").boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual((await page.locator(".story").boundingBox())!.y);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(join!.y);
      expect(await panel.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  await page.goto("/tour/");
  await expect(page.locator("#comparison-panel")).toBeHidden();
  await expect(page.locator("#scene")).toHaveAttribute("data-focus", "controls");
});

test("story navigation keeps the single War Machine model and its welding head", async ({ page }) => {
  const models: string[] = [];
  page.on("request", request => {
    if (/\.(glb|bin)(\?|$)/.test(request.url())) models.push(new URL(request.url()).pathname);
  });
  await page.goto("/tour/#servos");
  // Pause autoplay first: a slow model load can outlast its 9 s tick, which would advance the stop between a URL check and a click.
  await page.getByRole("button", { name: "Pause tour", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play tour", exact: true })).toBeVisible();
  await expect(page.locator("#scene")).toHaveAttribute("data-models", "ready", { timeout: 60000 });
  await expect(page.locator("#scene")).toHaveAttribute("data-model-count", "1");
  await expect(page.locator("#scene")).toHaveAttribute("data-animation-clips", "1");
  await expect(page.locator("#scene")).toHaveAttribute("data-mig-head", "true");
  for (const id of ["servos", "supply-servo-motor", "gears", "links", "supply-servo-drive", "cameras", "supply-industrial-camera", "lasers", "supply-fiber-laser"]) {
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
    await expect(page.locator("#scene")).toHaveAttribute("data-drawing-mode", "hidden-line");
    await expect(page.locator("#scene")).toHaveAttribute("data-model", "war-machine");
    await page.getByRole("button", { name: "Next stop", exact: true }).click();
  }
  expect(models).toEqual(["/models/war-machine.glb"]);
});

test("War Machine plays continuously with reduced motion off and freezes with it on", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tour/");
  await expect(page.locator("#scene")).toHaveAttribute("data-models", "ready", { timeout: 60000 });
  await page.getByRole("button", { name: "Pause tour", exact: true }).click();
  await expect(page.locator("#scene")).toHaveAttribute("data-animation-playing", "true");
  const first = await page.locator("#scene").getAttribute("data-animation-time");
  await expect.poll(() => page.locator("#scene").getAttribute("data-animation-time")).not.toBe(first);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("#scene")).toHaveAttribute("data-animation-playing", "false");
  const frozen = await page.locator("#scene").getAttribute("data-animation-time");
  await page.getByRole("button", { name: "Next stop", exact: true }).click();
  await expect(page.locator("#scene")).toHaveAttribute("data-animation-time", frozen!);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator("#scene")).toHaveAttribute("data-animation-playing", "true");
});
test("full-screen view has clear arrows and supports scroll, keyboard, and history", async ({
  page,
}) => {
  await page.goto("/tour/");
  const viewport = page.viewportSize()!;
  await expect(page.locator("#scene")).toHaveCSS("width", `${viewport.width}px`);
  await expect(page.locator("#scene")).toHaveCSS("height", `${viewport.height}px`);
  expect(await page.locator("#scene").boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
  await expect(page.locator("header, footer, aside, details")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Tour navigation" })).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(3);
  await page.getByRole("button", { name: "Next stop", exact: true }).click();
  await expect(page).toHaveURL(/#servos$/);
  await page.getByRole("button", { name: "Previous stop", exact: true }).click();
  await expect(page).toHaveURL(/#navigate$/);
  await expect(page.locator(".story").locator(":scope > *")).toHaveCount(2);
  await page.locator("#scene").focus();
  await page.keyboard.press("Home");
  await expect(page).toHaveURL(/#navigate$/);
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#servos$/);
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await page.mouse.wheel(0, 120);
  await expect(page).toHaveURL(/#supply-servo-motor$/);
  await page.goBack();
  await expect(page.locator("#title")).toHaveText("Build the American motion supply chain.");
});
test("plan and signup work on a phone and persist through the real local Worker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tour/");
  expect(await page.locator("#scene").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await page.getByRole("button", { name: "Next stop", exact: true }).click();
  await expect(page).toHaveURL(/#servos$/);
  await page.getByRole("button", { name: "Previous stop", exact: true }).click();
  await expect(page).toHaveURL(/#navigate$/);
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 100, y: 400, id: 1 }, { x: 200, y: 400, id: 2 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 70, y: 400, id: 1 }, { x: 240, y: 400, id: 2 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page).toHaveURL(/#servos$/);
  await touch.detach();
  await page.goto("/plan/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator("h1")).toContainText("Build robots in the U.S.");
  await expect(page.locator(".plan-section")).toHaveCount(8);
  // The plan's join link opens the homepage form, which saves a join request through the real local Worker.
  await page.getByRole("link", { name: "Join the U.S. robotics network" }).click();
  await expect(page).toHaveURL(/\/#join$/);
  // The URL commits before the homepage has loaded its stylesheet; measuring then sees unstyled posters at
  // their natural width. Wait for the new document's load and for its layout rules to apply.
  await page.waitForLoadState("load");
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".landing-main")!).position === "relative" && getComputedStyle(document.querySelector(".render-frame")!).overflow === "hidden");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByLabel("What are you building?").fill("CNC links");
  await page.getByRole("radio", { name: "Builder", exact: true }).check();
  await page.getByLabel("Email address", { exact: true }).fill(`browser-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Join us" }).click();
  await expect(page.locator("#join-success")).toBeVisible();
});

test("site deep links survive reload and resume the tour at the site layer", async ({ page }) => {
  await page.goto("/tour/#site/salt-lake");
  await page.reload();
  await expect(page.locator("#title")).toHaveText("Salt Lake");
  await expect(page.locator("#subtitle")).toHaveText("A candidate region for building robots in the U.S.");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#factory-scale$/);
  await page.goto("/tour/#site/austin");
  await page.reload();
  await expect(page.locator("#title")).toHaveText("Austin");
  await expect(page.locator("#scene")).toHaveAttribute("data-layer", "3");
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#site-selection$/);
});

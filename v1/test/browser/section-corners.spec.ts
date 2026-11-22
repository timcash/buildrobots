// Issue #485: every homepage section has its title (a real heading) in its top left, its play button (if
// any) in its bottom right, and every other piece of text in its bottom left, with its clip as the backdrop
// behind both corners. Light sections use a white ground. Evidence is saved under
// .render/left-layout-485.
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const QA = ".render/left-layout-485";
const SLIDES = ["servomotor", "reducer", "ethercat-servo-drive", "industrial-camera", "industrial-fiber-laser", "ai-chips", "batteries", "rosie", "rosie-tasks", "h-frame"];
const SECTIONS = ["top", ...SLIDES, "plan", "membership", "join"];
const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];
// The supporting copy of each kind of section: everything that is not the title or a control.
const COPY: Record<string, string> = { top: ".landing-statement", plan: ".corner-copy", membership: ".corner-copy", join: "#join-form" };
const copyOf = (id: string) => `#${id} ${COPY[id] ?? ".panel"}`;

const show = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((node) => (node.id === "top" ? scrollTo({ top: 0, behavior: "instant" }) : node.scrollIntoView({ block: "start", behavior: "instant" })));
const decode = (page: Page, id: string) =>
  page.locator(`#${id} img`).evaluateAll((images) =>
    Promise.all(
      images.map(async (node) => {
        const image = node as HTMLImageElement;
        if (!image.complete || !image.naturalWidth) {
          await new Promise<void>((resolve) => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
          });
        }
        await image.decode().catch(() => {});
      }),
    ),
  );

/** Where a section's title, copy and button sit, relative to the section and its safe inner edges. */
const corners = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((section, copySelector) => {
    const rect = (element: Element | null) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
    };
    // The visible picture: cover fills its box; contain can leave space around the source.
    const drawn = (image: HTMLImageElement | null) => {
      if (!image || !image.naturalWidth) return null;
      const box = image.getBoundingClientRect();
      if (getComputedStyle(image).objectFit === "cover") return rect(image);
      const ratio = image.naturalWidth / image.naturalHeight;
      const [width, height] = [Math.min(box.width, box.height * ratio), Math.min(box.height, box.width / ratio)];
      const [x, y] = getComputedStyle(image).objectPosition.split(" ").map((value) => parseFloat(value) / 100);
      const left = box.left + (box.width - width) * x, top = box.top + (box.height - height) * y;
      return { top, bottom: top + height, left, right: left + width, width, height };
    };
    const title = section.querySelector(":is(h1, h2).corner-title")!;
    // The watched box (data-slide-media) and the full-section backdrop it sits in.
    const media = section.querySelector<HTMLElement>("[data-slide-media]");
    const backdrop = section.querySelector(".mission-frame, .mission-media, .render-media");
    return {
      backdrop: rect(backdrop),
      section: rect(section)!,
      title: rect(title)!,
      titleTag: title.tagName,
      titleAlign: getComputedStyle(title).textAlign,
      copy: rect(document.querySelector(copySelector))!,
      details: rect(section.querySelector(".details-link")),
      button: rect(section.querySelector("[data-media-toggle]")),
      cta: rect(section.querySelector(".join-cta")),
      media: rect(media),
      fit: media ? getComputedStyle(media.querySelector("img")!).objectFit : null,
      picture: drawn(media?.querySelector("img") ?? null),
      grounds: [getComputedStyle(section).backgroundColor, backdrop ? getComputedStyle(backdrop).backgroundColor : null],
    };
  }, copyOf(id));
const inside = (inner: { left: number; right: number; top: number; bottom: number }, outer: { left: number; right: number; top: number; bottom: number }) =>
  inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
/**
 * The mission and every component keep their uncropped picture centered between the title and copy
 * across both landscape and portrait viewports.
 */
function expectPictureBox(box: Awaited<ReturnType<typeof corners>>, id: string, viewport: { width: number; height: number }, label: string) {
  const picture = box.picture!, media = box.media!;
  expect(box.fit, label).toBe("contain");
  const portrait = viewport.width <= viewport.height;
  const end = id === "top"
    ? (portrait ? 0.775 : 0.65)
    : (portrait && id !== "h-frame" ? 0.64 : 1);
  expect(picture.top, `${label} picture under the title`).toBeGreaterThanOrEqual(box.title.bottom - 1);
  expect(box.copy.top, `${label} copy below the products`).toBeGreaterThanOrEqual(picture.top + picture.height * end - 1);
  expect(Math.abs(media.top - picture.top), `${label} watched box top ${media.top} vs picture ${picture.top}`).toBeLessThanOrEqual(1);
  const bottom = picture.top + picture.height * end;
  expect(Math.abs(media.bottom - bottom), `${label} watched box bottom ${media.bottom} vs picture ${bottom}`).toBeLessThanOrEqual(1.5);
  if (id !== "top") expect(Math.abs(media.left - picture.left) + Math.abs(media.right - picture.right), `${label} watched box width`).toBeLessThanOrEqual(2);
  expect(media.height, `${label} watched box height`).toBeLessThanOrEqual(viewport.height + 1);
  // Centered both horizontally and vertically between title and bottom copy.
  const mediaCenterX = media.left + media.width / 2;
  expect(Math.abs(mediaCenterX - viewport.width / 2), `${label} horizontal center`).toBeLessThanOrEqual(2);
  const gapAbove = media.top - box.title.bottom;
  const gapBelow = box.copy.top - media.bottom;
  expect(Math.abs(gapAbove - gapBelow), `${label} vertical center (${gapAbove} vs ${gapBelow})`).toBeLessThanOrEqual(2);
}

const overlap = (a: { left: number; right: number; top: number; bottom: number }, b: { left: number; right: number; top: number; bottom: number }) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test("no JavaScript keeps every title left aligned, posters and Join anchors, without playback or Skip links", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const videos: string[] = [];
  page.on("request", request => { if (/\.mp4($|\?)/.test(request.url())) videos.push(request.url()); });
  try {
    await page.goto("/");
    await expect(page.getByRole("link", { name: /skip/i })).toHaveCount(0);
    for (const id of SECTIONS) {
      await show(page, id);
      await decode(page, id);
      const box = await corners(page, id);
      expect(box.titleAlign).toBe("left");
      expect(box.title.left - box.section.left).toBeCloseTo(20, 0);
      expect(box.copy.left - box.section.left).toBeCloseTo(20, 0);
      expect(box.copy.top).toBeGreaterThanOrEqual(box.title.bottom);
      expect(box.copy.bottom).toBeLessThanOrEqual(box.section.bottom);
      await expect(page.locator(`#${id} [data-media-toggle]`)).toBeHidden();
      for (const image of await page.locator(`#${id} img`).all()) {
        expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      }
    }
    expect(videos).toEqual([]);
    await page.getByRole("link", { name: "Join the trade group" }).click();
    await expect(page).toHaveURL(/#join$/);
    await expect(page.getByRole("button", { name: "Join us" })).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }])
  test(`bottom-right keyboard playback, repeated pause and retry at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const requests: string[] = [];
    page.on("request", request => { if (/\.mp4($|\?)/.test(request.url())) requests.push(request.url()); });
    await page.goto("/");
    expect(requests).toEqual([]);
    // Tab follows Join on the left and Details and playback on the right.
    await page.keyboard.press("Tab");
    await expect(page.locator("#join-cta")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#top .details-link")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#video-playback")).toBeFocused();
    for (const id of ["top", ...SLIDES]) {
      await show(page, id);
      const toggle = page.locator(`#${id} [data-media-toggle]`);
      const video = page.locator(`#${id} video`);
      for (let repeat = 0; repeat < 2; repeat++) {
        await toggle.focus();
        await expect(toggle).toBeFocused();
        expect(await toggle.evaluate(node => getComputedStyle(node).outlineStyle)).toBe("solid");
        await page.keyboard.press(repeat ? "Enter" : "Space");
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2 && v.currentTime > 0), { timeout: 20000 }).toBe(true);
        await expect(toggle).toHaveAccessibleName(/^Pause /);
        await page.keyboard.press("Space");
        await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
        await expect(toggle).toHaveAccessibleName(/^Play /);
      }
      // Enable autoplay before revisiting: a stored manual pause must still win.
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await show(page, "join");
      await show(page, id);
      await page.waitForTimeout(250);
      expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
      await page.emulateMedia({ reducedMotion: "reduce" });
      const budget = await page.$$eval("video", videos => ({ playing: videos.filter(v => !v.paused).length, loaded: videos.filter(v => v.hasAttribute("src")).length }));
      expect(budget.playing).toBe(0);
      expect(budget.loaded).toBeLessThanOrEqual(3);
    }
    // A network error and retry reuse the same bottom-right button and keep a poster visible.
    await page.route("**/media/*.mp4", route => route.abort("failed"));
    await page.reload();
    const toggle = page.locator("#video-playback");
    await show(page, "top");
    await toggle.click();
    await expect(toggle).toHaveAccessibleName("Retry background video");
    const failed = await corners(page, "top");
    expect(Math.abs(failed.button!.right - (failed.section.right - (viewport.width > 760 ? viewport.width * 0.05 : 20)))).toBeLessThanOrEqual(2);
    expect(failed.section.bottom - failed.button!.bottom).toBeCloseTo(20, 0);
    expect(overlap(failed.button!, failed.copy)).toBe(false);
    await expect(page.locator("#top img")).toBeVisible();
    mkdirSync(`${QA}/controls`, { recursive: true });
    await page.screenshot({ path: `${QA}/controls/${viewport.width}x${viewport.height}-retry.png` });
    await page.unroute("**/media/*.mp4");
    await toggle.click();
    await expect(toggle).toHaveAccessibleName("Pause background video");
    await expect.poll(() => page.locator("#top video").evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0), { timeout: 20000 }).toBe(true);
    await page.screenshot({ path: `${QA}/controls/${viewport.width}x${viewport.height}-playing.png` });
  });

test("landscape safe-area insets keep titles, copy and playback controls clear of device edges", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const session = await page.context().newCDPSession(page);
  // Override the browser's real CSS env() values, including a notch and home indicator.
  await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 28, left: 48, right: 48, bottom: 34 } });
  try {
    await page.goto("/");
    mkdirSync(`${QA}/safe-area`, { recursive: true });
    for (const id of SECTIONS) {
      await show(page, id);
      await decode(page, id);
      const box = await corners(page, id);
      expect(box.title.left - box.section.left, `${id} notch clearance`).toBeCloseTo(48, 0);
      expect(box.title.top - box.section.top, `${id} top clearance`).toBeGreaterThanOrEqual(28);
      expect(box.copy.left - box.section.left).toBeCloseTo(48, 0);
      if (box.button) {
        expect(box.section.right - box.button.right, `${id} button notch clearance`).toBeCloseTo(48, 0);
        expect(box.section.bottom - box.button.bottom, `${id} home indicator clearance`).toBeGreaterThanOrEqual(34);
        expect(overlap(box.button, box.copy)).toBe(false);
        expect(inside(box.button, box.section)).toBe(true);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await session.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
    await session.detach();
  }
});

for (const viewport of VIEWPORTS)
  test(`every section has its title top left and its copy bottom left, without overflow, at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByRole("link", { name: /skip/i })).toHaveCount(0);
    // One h1 (the hero), then one h2 per later section, all visible: none of the titles is hidden.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Build Robots"]);
    expect(await page.$$eval(".landing-main > section", (sections) => sections.map((section) => section.querySelector(":scope > h2, :scope h2.corner-title, :scope > h1")?.textContent?.trim())))
      .toEqual(["Build Robots", "Servomotor", "Strain-wave reducer", "EtherCAT servo drive", "Industrial camera", "Industrial fiber laser", "AI chips", "Battery pack", "Industrial arm", "Industrial arms at work", "H-frame welding cell", "The plan", "Membership", "Join Build Robots"]);
    for (const id of SECTIONS) {
      await show(page, id);
      await decode(page, id);
      const box = await corners(page, id);
      // The safe inner margin: 20 px on phones, 5% of the width on wider screens.
      const edge = viewport.width > 760 ? viewport.width * 0.05 : 20;
      const [left, right] = [box.section.left + edge, box.section.right - edge];
      const label = `${viewport.width}x${viewport.height} #${id}`;
      // The title: a visible heading, left-aligned against the section's left edge, at its top.
      await expect(page.locator(`#${id} .corner-title`)).toBeVisible();
      expect(box.titleAlign, `${label} title alignment`).toBe("left");
      expect(Math.abs(box.title.left - left), `${label} title left edge ${box.title.left} vs ${left}`).toBeLessThanOrEqual(2);
      expect(box.title.top - box.section.top, `${label} title top`).toBeLessThanOrEqual(50);
      // The copy: left-aligned at the section's left edge, ending at its bottom. In the hero the join link
      // follows the statement, also at the left edge, and ends the section.
      const lastLeft = id === "top" ? box.cta! : box.copy;
      expect(Math.abs(box.copy.left - left), `${label} copy left edge ${box.copy.left} vs ${left}`).toBeLessThanOrEqual(2);
      expect(Math.abs(lastLeft.left - left), `${label} last bottom-left item`).toBeLessThanOrEqual(2);
      expect(box.section.bottom - lastLeft.bottom, `${label} copy bottom`).toBeLessThanOrEqual(66);
      expect(box.copy.top, `${label} copy below the title`).toBeGreaterThanOrEqual(box.title.bottom - 1);
      if (id === "top") {
        expect(box.cta!.top, `${label} join link under the statement`).toBeGreaterThanOrEqual(box.copy.bottom);
        expect(box.cta!.top - box.copy.bottom).toBeLessThanOrEqual(24);
      }
      if (box.cta && box.button) expect(overlap(box.cta, box.button), `${label} playback over Join link`).toBe(false);
      // Every section after the hero is white, and the component index is a screen of its own.
      expect(box.grounds[0], `${label} ground`).toBe("rgb(255, 255, 255)");
      if (id === "components") expect(box.section.height, `${label} index height`).toBeGreaterThanOrEqual(viewport.height - 1);
      // Buttons never collide with the title or the copy, and fit in the section.
      for (const control of [box.details, box.button, box.cta].filter((item) => item !== null)) {
        expect(overlap(control, box.title), `${label} control over title`).toBe(false);
        expect(overlap(control, box.copy), `${label} control over copy`).toBe(false);
        expect(control.left).toBeGreaterThanOrEqual(box.section.left);
        expect(control.right).toBeLessThanOrEqual(box.section.right + 0.5);
      }
      if (box.button) {
        // Playback, pause and retry all use this bottom-right slot, at least 44 px.
        expect(Math.abs(box.button.right - right), `${label} button right`).toBeLessThanOrEqual(2);
        expect(box.section.bottom - box.button.bottom, `${label} button bottom`).toBeGreaterThanOrEqual(16);
        expect(box.section.bottom - box.button.bottom, `${label} button bottom`).toBeLessThanOrEqual(40.5);
        expect(inside(box.button, box.section), `${label} button inside section`).toBe(true);
        expect(Math.min(box.button.width, box.button.height)).toBeGreaterThanOrEqual(44);
        expect(box.details!.bottom, `${label} Details above playback`).toBeLessThanOrEqual(box.button.top);
        expect(box.details!.right, `${label} Details aligned with playback`).toBeCloseTo(box.button.right, 0);
      }
      if (box.media) {
        // The clip's backdrop covers the whole section, edge to edge, behind the title, the copy and the
        // controls alike, which lie over it.
        const backdrop = box.backdrop!;
        expect(Math.abs(backdrop.top - box.section.top), `${label} backdrop top`).toBeLessThanOrEqual(1);
        const backdropBottom = box.fit === "cover" && id !== "top" ? box.section.top + viewport.height : box.section.bottom;
        expect(Math.abs(backdrop.bottom - backdropBottom), `${label} backdrop bottom`).toBeLessThanOrEqual(1);
        expect(backdrop.left, `${label} backdrop left`).toBeLessThanOrEqual(0.5);
        expect(backdrop.right, `${label} backdrop right`).toBeGreaterThanOrEqual(viewport.width - 0.5);
        expect(inside(box.title, backdrop), `${label} title on the backdrop`).toBe(true);
        expect(inside(box.copy, backdrop), `${label} copy on the backdrop`).toBe(true);
        for (const control of [box.details, box.button, box.cta].filter((item) => item !== null)) expect(inside(control, backdrop), `${label} control on the backdrop`).toBe(true);
        if (id !== "top") {
          expect(box.grounds[1], `${label} backdrop ground`).toBe("rgb(255, 255, 255)");
          expectPictureBox(box, id, viewport, label);
        }
      }
      // Nothing in the section is wider than the screen.
      expect(await page.locator(`#${id}`).evaluate((section) => [section, ...section.querySelectorAll("*")].filter((node) => node.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(node).position !== "absolute").map((node) => node.className))).toEqual([]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Natural scrolling: nothing fixed or sticky outside the bottom-right site menu, no scroll snapping.
    expect(await page.$$eval("body *", (nodes) => nodes.filter((node) => !node.closest("[data-site-menu]") && /fixed|sticky/.test(getComputedStyle(node).position)).length)).toBe(0);
    expect(await page.evaluate(() => [getComputedStyle(document.documentElement).scrollSnapType, getComputedStyle(document.body).scrollSnapType])).toEqual(["none", "none"]);
  });

for (const viewport of VIEWPORTS)
  test(`light sections are flat: no gradient, mask, blur or filter on any element or pseudo-element at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const found = await page.$$eval(".landing-main > section", (sections) =>
      sections.flatMap((section) =>
        [section, ...section.querySelectorAll("*")].flatMap((node) =>
          [null, "::before", "::after"].flatMap((pseudo) => {
            const style = getComputedStyle(node, pseudo);
            const problems = [
              style.backgroundImage !== "none" && `background-image ${style.backgroundImage}`,
              style.maskImage !== "none" && `mask-image ${style.maskImage}`,
              (style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage && (style as CSSStyleDeclaration & { webkitMaskImage?: string }).webkitMaskImage !== "none" && "webkit mask",
              style.backdropFilter !== "none" && `backdrop-filter ${style.backdropFilter}`,
              style.filter !== "none" && `filter ${style.filter}`,
            ].filter(Boolean);
            return problems.map((problem) => `${section.id} ${node.tagName}.${(node as HTMLElement).className}${pseudo ?? ""}: ${problem}`);
          }),
        ),
      ),
    );
    expect(found).toEqual([]);
    // Light sections and their clip boxes are pure white (#fff), never grey and never translucent.
    const grounds = await page.$$eval(".landing-main > section, .landing-main > section [data-slide-media]", (nodes) => nodes.map((node) => `${node.closest("section")!.id} ${node.tagName}: ${getComputedStyle(node).backgroundColor}`));
    expect(grounds.length).toBe(SECTIONS.length + 11);
    for (const ground of grounds) expect(ground).toMatch(/: rgb\(255, 255, 255\)$/);
  });

test("large text and a short keyboard-height screen keep titles clear of buttons and every section reachable", async ({ page }) => {
  for (const viewport of [{ width: 390, height: 300 }, { width: 320, height: 256 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    if (viewport.height !== 256) await page.addStyleTag({ content: ".landing-main :is(p, li, label, legend, a, input, textarea, button) { font-size: 32px !important; } .landing-main :is(p, li, label, legend, a) * { font-size: inherit !important; } .landing-main :is(h1, h2) { font-size: 52px !important; }" });
    for (const id of ["top", "servomotor", "h-frame", "plan", "join"]) {
      await show(page, id);
      await decode(page, id);
      const box = await corners(page, id);
      const label = `${viewport.width}x${viewport.height} #${id}`;
      for (const control of [box.button, box.cta].filter((item) => item !== null)) {
        expect(overlap(control, box.title), `${label} control over title`).toBe(false);
        expect(overlap(control, box.copy), `${label} control over copy`).toBe(false);
      }
      expect(box.copy.top, `${label} copy below the title`).toBeGreaterThanOrEqual(box.title.bottom - 1);
      if (box.cta && box.button) expect(overlap(box.cta, box.button), `${label} playback over Join link`).toBe(false);
      expect(box.titleAlign, `${label} enlarged title alignment`).toBe("left");
      expect(box.title.left - box.section.left).toBeCloseTo(20, 0);
      if (box.button) {
        expect(box.section.right - box.button.right).toBeCloseTo(20, 0);
        expect(box.section.bottom - box.button.bottom).toBeLessThanOrEqual(40.5);
        expect(inside(box.button, box.section)).toBe(true);
      }
      expect(box.copy.bottom, `${label} copy inside the section`).toBeLessThanOrEqual(box.section.bottom + 1);
      expect(await page.locator(`#${id}`).evaluate((section) => section.scrollHeight <= section.clientHeight + 1)).toBe(true);
      if (box.media && id !== "top") {
        expectPictureBox(box, id, viewport, label);
        expect(Math.abs(box.backdrop!.top - box.section.top), `${label} backdrop top`).toBeLessThanOrEqual(1);
        expect(Math.abs(box.backdrop!.bottom - box.section.bottom), `${label} backdrop bottom`).toBeLessThanOrEqual(1);
      }
      for (const selector of [`#${id} .corner-title`, copyOf(id)]) {
        await page.locator(selector).first().evaluate((node) => node.scrollIntoView({ block: "nearest", behavior: "instant" }));
        await expect(page.locator(selector).first()).toBeInViewport();
      }
    }
    expect(await page.$$eval("body *:not(.trap, .trap *)", (nodes) => nodes.filter((node) => node.getBoundingClientRect().right > innerWidth + 1 || (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === "visible" && node.tagName !== "TEXTAREA")).map((node) => `${innerWidth} ${node.closest("section")?.id} ${node.tagName}.${node.className} ${node.scrollWidth}/${node.clientWidth}`))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

// Check the visible picture through the mission and the first renders on mobile (with enlarged text) and desktop.
for (const [viewport, large] of [[{ width: 390, height: 844 }, true], [{ width: 1440, height: 900 }, false]] as const)
  test(`no clip plays once its picture has left the screen${large ? " with enlarged text" : ""} at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    if (large) await page.addStyleTag({ content: ".backdrop-section :is(p, li) { font-size: 32px !important; } .backdrop-section :is(p, li) * { font-size: inherit !important; } .backdrop-section h2 { font-size: 52px !important; }" });
    const start = await page.locator("#top").evaluate((node) => node.getBoundingClientRect().top + scrollY);
    const end = await page.locator("#reducer").evaluate((node) => node.getBoundingClientRect().bottom + scrollY);
    const state = () =>
      page.$$eval(".landing-main [data-slide-media]", (figures) =>
        figures.map((figure) => {
          const video = figure.querySelector("video")!;
          const clip = figure.getBoundingClientRect();
          return { id: figure.closest("section")!.id, playing: !video.paused, loaded: video.hasAttribute("src"), shown: Math.min(clip.bottom, innerHeight) - Math.max(clip.top, 0) };
        }),
      );
    let checked = 0;
    let played = 0;
    for (let y = start; y <= end; y += Math.round(viewport.height / 3)) {
      await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
      await expect.poll(async () => (await state()).filter((item) => item.playing && item.shown <= 0).map((item) => `${item.id} at ${y}`), { timeout: 3000 }).toEqual([]);
      await page.waitForTimeout(150);
      const items = await state();
      expect(items.filter((item) => item.playing && item.shown <= 0).map((item) => `${item.id} at ${y}`)).toEqual([]);
      expect(items.filter((item) => item.playing).length).toBeLessThanOrEqual(1);
      expect(items.filter((item) => item.loaded).length).toBeLessThanOrEqual(3);
      played += items.filter((item) => item.playing).length;
      checked++;
    }
    expect(checked).toBeGreaterThan(4);
    expect(played, "clips did play along the way").toBeGreaterThan(0);
  });

// With reduced motion on, manually play representative clips, then scroll their visible bottom 5 px above the screen.
test("a clip played by hand pauses once its picture is 5 px above the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  for (const id of ["top", "servomotor"]) {
    await show(page, id);
    const video = page.locator(`#${id} [data-slide-media] video`);
    const toggle = page.locator(`#${id} [data-media-toggle]`);
    await page.waitForTimeout(100);
    expect(await video.evaluate((element: HTMLVideoElement) => element.paused), `${id} autoplayed`).toBe(true);
    await toggle.click();
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => !element.paused && element.readyState >= 2 && element.currentTime > 0.2), { timeout: 20000 }).toBe(true);
    const pictureBottom = await page.locator(`#${id} [data-slide-media]`).evaluate((box) => box.getBoundingClientRect().bottom);
    await page.evaluate((by) => scrollBy({ top: by, behavior: "instant" }), Math.ceil(pictureBottom + 5));
    const after = await page.locator(`#${id} [data-slide-media]`).evaluate((box) => box.getBoundingClientRect().bottom);
    expect(after, `${id} picture bottom after scrolling`).toBeLessThanOrEqual(-4);
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused), { timeout: 500, message: `${id} kept playing with its picture off screen` }).toBe(true);
    const paused = await video.evaluate((element: HTMLVideoElement) => element.currentTime);
    await page.waitForTimeout(300);
    const later = await video.evaluate((element: HTMLVideoElement) => ({ paused: element.paused, time: element.currentTime, visible: getComputedStyle(element).visibility, display: getComputedStyle(element).display }));
    expect(later.paused, `${id} resumed off screen`).toBe(true);
    expect(later.time, `${id} time advanced off screen`).toBeCloseTo(paused, 2);
    expect([later.visible, later.display], `${id} hidden instead of paused`).toEqual(["visible", "block"]);
  }
});

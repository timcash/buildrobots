// The ten component renders on the homepage: ordinary in-flow sections, each with its own render, copy
// and play button, and one media controller that plays only the clip whose picture is in view.
import { test, expect, type Locator, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
const missionMedia = JSON.parse(readFileSync(new URL("../../src/data/mission-media.json", import.meta.url), "utf8"));

const SLIDES = ["servomotor", "reducer", "ethercat-servo-drive", "industrial-camera", "industrial-fiber-laser", "ai-chips", "batteries", "rosie", "rosie-tasks", "h-frame"];
const NAMES = ["Servomotor", "Strain-wave reducer", "EtherCAT servo drive", "Industrial camera", "Industrial fiber laser", "AI chips", "Battery pack", "Industrial arm", "Industrial arms at work", "H-frame welding cell"];
const KINDS = [...Array(7).fill("Component"), ...Array(3).fill("Assembly")];
const position = (index: number) => `${String(index + 1).padStart(2, "0")} / ${String(SLIDES.length).padStart(2, "0")}`;
const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1440, height: 900 },
];
// Final screenshots for review; .render/ is ignored by Git and not cleared by Playwright.
const QA = ".render/qa-homepage-465/final";

type Media = { id: string; src: string | null; playing: boolean; ready: boolean; state: string; time: number; loadstarts: number; ratio: number; near: boolean };
// Every clip, named by its section ("top" is the hero), with the share of its picture on screen.
const media = (page: Page): Promise<Media[]> =>
  page.$$eval(".landing-main [data-slide-media]", (figures) =>
    figures.map((figure) => {
      const video = figure.querySelector("video")!;
      const box = figure.getBoundingClientRect();
      const shown = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
      return {
        id: figure.closest("section")!.id,
        src: video.getAttribute("src"),
        playing: !video.paused,
        ready: (figure as HTMLElement).dataset.ready === "true",
        state: (figure as HTMLElement).dataset.media!,
        time: video.currentTime,
        loadstarts: Number((video as HTMLVideoElement & { loadstarts?: number }).loadstarts ?? 0),
        ratio: box.height > 0 && shown > 0 ? Math.min(1, shown / Math.min(box.height, innerHeight)) : 0,
        // IntersectionObserver resolves vertical rootMargin percentages against the root's WIDTH.
        near: box.bottom > -document.documentElement.clientWidth && box.top < innerHeight + document.documentElement.clientWidth,
      };
    }),
  );
const loaded = async (page: Page) => (await media(page)).filter((item) => item.src).map((item) => item.id);
const playing = async (page: Page) => (await media(page)).filter((item) => item.playing).map((item) => item.id);
// Scroll a section's top to the top of the screen, as an anchor does.
const show = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((element) => (element.id === "top" ? scrollTo({ top: 0, behavior: "instant" }) : element.scrollIntoView({ behavior: "instant", block: "start" })));
const figure = (page: Page, id: string) => page.locator(`#${id} [data-slide-media]`);
const time = (page: Page, id: string) => figure(page, id).locator("video").evaluate((video: HTMLVideoElement) => video.currentTime);
const toggle = (page: Page, id: string) => page.locator(`#${id} [data-media-toggle]`);
const frames = (page: Page, count = 2) => page.evaluate((count) => new Promise<void>((resolve) => { const step = (n: number) => (n ? requestAnimationFrame(() => step(n - 1)) : resolve()); step(count); }), count);
// Counts source attachments per video, so revisits that reuse a loaded source are visible.
const countLoads = (page: Page) =>
  page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      document.querySelectorAll("video").forEach((video) => {
        video.addEventListener("loadstart", () => {
          const counted = video as HTMLVideoElement & { loadstarts?: number };
          if (video.getAttribute("src")) counted.loadstarts = (counted.loadstarts ?? 0) + 1;
        });
      });
    });
  });
const hide = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
// Every MP4 request with the bytes actually received for it.
const mp4Traffic = (page: Page) => {
  // Recorded when sent, so a clip still streaming counts; bytes are filled in once it finishes.
  const requests: { path: string; bytes: number; range: string | null }[] = [];
  const entries = new Map<object, { path: string; bytes: number; range: string | null }>();
  page.on("request", (request) => {
    if (!/\.mp4(\?|$)/.test(request.url())) return;
    const entry = { path: new URL(request.url()).pathname, bytes: 0, range: request.headers()["range"] ?? null };
    entries.set(request, entry);
    requests.push(entry);
  });
  page.on("requestfinished", async (request) => {
    const entry = entries.get(request);
    if (entry) entry.bytes = (await request.sizes().catch(() => ({ responseBodySize: 0 }))).responseBodySize;
  });
  return requests;
};
const mp4Requests = (page: Page) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (/\.mp4(\?|$)/.test(request.url())) requests.push(new URL(request.url()).pathname);
  });
  return requests;
};
/**
 * The controller's rule, checked against the page as it is: at most one clip plays; nothing plays whose
 * picture is off screen; the clip most in view plays once it is at least half in view; nothing plays once
 * every picture is less than a quarter in view.
 */
function checkRule(items: Media[], autoplay = true) {
  const on = items.filter((item) => item.playing);
  expect(on.length, "clips playing").toBeLessThanOrEqual(1);
  for (const item of on) expect(item.ratio, `${item.id} plays off screen`).toBeGreaterThanOrEqual(0.25);
  const best = Math.max(...items.map((item) => item.ratio));
  if (best < 0.25) expect(on).toEqual([]);
  else if (best >= 0.5 && autoplay) expect(items.filter((item) => item.ratio >= best - 0.02).map((item) => item.id)).toContain(on[0]?.id);
}
// WCAG contrast of black text against what is actually behind a piece of copy: hide all of the section's
// text, including the top-right title that sits outside the panel (keeping every background), screenshot the
// copy's box and use the 10th-percentile (darkest) luminance there.
async function backdropContrast(page: Page, copy: Locator) {
  const box = (await copy.boundingBox())!;
  const id = await copy.evaluate((element) => element.closest("section")!.id);
  const style = await page.addStyleTag({ content: `#${id} :is(h2, .panel, .panel *) { color: transparent !important; text-shadow: none !important; border-color: transparent !important; text-decoration-color: transparent !important; }` });
  const shot = await page.screenshot({ clip: box });
  await style.evaluate((element) => (element as Element).remove());
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const linear = (value: number) => ((value /= 255) <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    const luminance: number[] = [];
    for (let i = 0; i < data.length; i += 4) luminance.push(0.2126 * linear(data[i]) + 0.7152 * linear(data[i + 1]) + 0.0722 * linear(data[i + 2]));
    luminance.sort((a, b) => a - b);
    return (luminance[Math.floor(luminance.length * 0.1)] + 0.05) / 0.05;
  }, shot.toString("base64"));
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("all ten components are in-flow sections, each owning its render, copy and button, with honest source links", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".landing-main > section")).toHaveCount(SLIDES.length + 4);
  expect(await page.$$eval(".landing-main > section", (sections) => sections.map((section) => section.id))).toEqual(["top", ...SLIDES, "plan", "membership", "join"]);
  // There is no background stage: every video on the page is inside its own section, and nothing that
  // holds media is fixed or sticky.
  expect(await page.locator("video").count()).toBe(SLIDES.length + 1);
  expect(await page.$$eval("video", (videos) => videos.every((video) => video.closest(".landing-main > section")))).toBe(true);
  expect(await page.$$eval("[data-slide-media]", (figures) => figures.flatMap((figure) => {
    const pinned: string[] = [];
    for (let node: Element | null = figure; node && node !== document.body; node = node.parentElement)
      for (const element of [node, ...node.querySelectorAll("img, video")])
        if (/fixed|sticky/.test(getComputedStyle(element).position)) pinned.push(`${figure.closest("section")!.id}: ${element.tagName}.${element.className}`);
    return pinned;
  }))).toEqual([]);
  // Nothing in the page content floats over the page: no fixed or sticky element outside the bottom-right site menu.
  expect(await page.$$eval("body *", (elements) => elements.filter((element) => !element.closest("[data-site-menu]") && /fixed|sticky/.test(getComputedStyle(element).position)).map((element) => `${element.tagName}#${element.id}.${element.className}`))).toEqual([]);
  await expect(page.locator("#top #join-cta")).toHaveAttribute("href", "#join");
  for (const [i, id] of SLIDES.entries()) {
    const section = page.locator(`#${id}`);
    await expect(section.getByRole("heading", { level: 2 })).toHaveText(NAMES[i]);
    await expect(section.locator(".panel-index")).toHaveText(`${position(i)} · ${KINDS[i]}`);
    await expect(section.locator("video")).toHaveCount(1);
    await expect(section.getByRole("img")).toHaveAttribute("alt", new RegExp(`^${NAMES[i]} render showing the `));
    await expect(section.getByRole("link", { name: `Details: ${NAMES[i]}` })).toHaveAttribute("href", `/components/${id}/`);
    await expect(section.getByRole("button")).toHaveAccessibleName(`Play ${NAMES[i]} video`);
  }
  // Only the catalog links appear in the component sections.
  await expect(page.locator(".screen-render a")).toHaveCount(SLIDES.length);
  expect(await page.locator(".screen-render").allInnerTexts()).not.toContainEqual(expect.stringMatching(/blender/i));
  await expect(page.locator("#batteries .panel-summary")).toContainText("illustrative");
  await expect(page.locator("#batteries .panel-summary")).toContainText("not to scale");
  expect(await page.locator("body").innerText()).not.toMatch(/Coming next|In progress|still being modeled/i);
});

test("the hero plays first, then each render plays as it comes into view, with nothing distant loaded", async ({ page }) => {
  const traffic = mp4Traffic(page);
  const posters: string[] = [];
  page.on("request", (request) => {
    if (/component-[\w-]+\.jpg(\?|$)/.test(request.url())) posters.push(new URL(request.url()).pathname);
  });
  await countLoads(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  // The hero is the only clip playing at load: portrait phones get the portrait hero. Nothing further
  // down than the width-based preload margin is prepared.
  await expect.poll(() => playing(page)).toEqual(["top"]);
  await page.waitForTimeout(500);
  // Only the opening and the immediately adjacent first render (#servomotor) are within the preload margin.
  expect(["top", "servomotor"]).toEqual(expect.arrayContaining(await loaded(page)));
  expect(await loaded(page)).toContain("top");
  for (const request of traffic) expect(["/media/mission-components-4x-portrait.mp4", "/media/component-servomotor-portrait.mp4"]).toContain(request.path);
  await expect(toggle(page, "top")).toHaveAccessibleName("Pause background video");
  // Posters are native lazy images: the browser fetches the first few ahead of the scroll, never all ten.
  expect(new Set(posters).size).toBeLessThan(SLIDES.length);

  // The combined opening plays its portrait clip alone.
  await show(page, "top");
  await expect.poll(() => playing(page)).toEqual(["top"]);
  await expect.poll(() => figure(page, "top").locator("video").evaluate((video: HTMLVideoElement) => video.currentSrc)).toMatch(/mission-components-4x-portrait\.mp4$/);
  // The clip is encoded at 4x; the page plays it at normal rate.
  expect(await figure(page, "top").locator("video").evaluate((video: HTMLVideoElement) => [video.playbackRate, video.muted, video.loop])).toEqual([1, true, true]);
  await expect(toggle(page, "top")).toHaveAccessibleName("Pause background video");
  checkRule(await media(page));

  // No text-only Components slide: #components anchors directly on the first component render (#servomotor).
  await expect(page.locator("section#components")).toHaveCount(0);

  for (const [index, id] of SLIDES.entries()) {
    await show(page, id);
    await expect.poll(() => playing(page)).toEqual([id]);
    const start = await time(page, id);
    await expect.poll(() => time(page, id)).toBeGreaterThan(start);
    await expect(figure(page, id)).toHaveAttribute("data-ready", "true");
    await expect(toggle(page, id)).toHaveAccessibleName(`Pause ${NAMES[index]} video`);
    const sources = await loaded(page);
    expect(sources.length).toBeLessThanOrEqual(3);
    expect(sources).toContain(id);
    // Sources more than two sections away are released (the mission counts as the section before the first render).
    const order = ["top", ...SLIDES];
    for (const other of sources) expect(Math.abs(order.indexOf(other) - (index + 1))).toBeLessThanOrEqual(2);
    checkRule(await media(page));
  }
  // Plan and form: nothing plays.
  for (const id of ["plan", "join"]) {
    await show(page, id);
    await expect.poll(() => playing(page)).toEqual([]);
  }
  // Phones get the 720 px renditions; responses are MP4s, not Git LFS pointers. Every byte received
  // belongs to a clip that was shown. The combined opening has a single video consumer.
  expect(traffic.filter((request) => request.path.includes("component-")).every((request) => request.path.endsWith("-portrait.mp4"))).toBe(true);
  const perClip = new Map<string, number>();
  for (const request of traffic) perClip.set(request.path, (perClip.get(request.path) ?? 0) + 1);
  expect(new Set(perClip.keys())).toEqual(new Set(["/media/mission-components-4x-portrait.mp4", ...SLIDES.map((id) => `/media/component-${id}-portrait.mp4`)]));
  for (const [path, count] of perClip) {
    expect(count, `${path} requests for one video element`).toBeLessThanOrEqual(3);
  }
  expect(traffic.reduce((sum, request) => sum + request.bytes, 0)).toBeGreaterThan(0);
  for (const path of ["/media/component-batteries-portrait.mp4", "/media/mission-components-4x-portrait.mp4"]) {
    const head = await page.evaluate(async (path) => {
      const response = await fetch(path, { headers: { Range: "bytes=0-11" } });
      return { type: response.headers.get("content-type"), box: new TextDecoder().decode((await response.arrayBuffer()).slice(4, 8)) };
    }, path);
    expect(head).toEqual({ type: expect.stringMatching(/video\/mp4/), box: "ftyp" });
  }
  // Scrolling back to the top resumes the hero.
  await show(page, "top");
  await expect.poll(() => playing(page)).toEqual(["top"]);
});

// A slow scroll through every boundary, down and back up: two neighbouring renders partly in view, a
// render leaving the top while the next enters, and long copy under a render that has gone.
for (const viewport of VIEWPORTS)
  test(`stepping through section boundaries plays only the render most in view (${viewport.width}x${viewport.height})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/#reducer");
    await expect.poll(() => playing(page)).toEqual(["reducer"]);
    const start = await page.evaluate(() => scrollY);
    const end = await page.locator("#batteries").evaluate((element) => element.getBoundingClientRect().top + scrollY);
    const step = Math.round(viewport.height / 7);
    const stops: number[] = [];
    for (let y = start; y <= end; y += step) stops.push(y);
    let seenBoundaries = 0;
    for (const y of [...stops, ...stops.slice().reverse()]) {
      await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
      // Off-screen clips are paused within two frames of the scroll.
      await frames(page);
      for (const item of await media(page)) if (item.playing) expect(item.ratio, `${item.id} still playing off screen at ${y}`).toBeGreaterThan(0);
      // Then, once settled, the rule holds.
      await expect.poll(async () => {
        try { checkRule(await media(page)); return true; } catch { return false; }
      }, { timeout: 3000 }).toBe(true);
      const items = await media(page);
      if (items.filter((item) => item.ratio > 0).length >= 2) seenBoundaries++;
      expect((await loaded(page)).length).toBeLessThanOrEqual(3);
    }
    // The sweep did cross boundaries where two pictures were partly in view.
    expect(seenBoundaries).toBeGreaterThan(3);
  });

test("reading long copy below a landscape render that has scrolled away plays nothing; scrolling back resumes it", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/#ai-chips");
  await expect.poll(() => playing(page)).toEqual(["ai-chips"]);
  // Text enlarged to about 250%, as a visitor's text-size setting would: the bottom-left copy under the
  // render is now longer than the screen, and still wraps inside the page.
  const summary = page.locator("#ai-chips .panel-summary");
  await summary.evaluate((element) => { element.textContent = `${element.textContent} `.repeat(3).trim(); });
  await page.addStyleTag({ content: ".screen-render :is(h2, .panel-index, .panel-summary) { font-size: 48px !important; line-height: 1.4 !important; }" });
  const panel = page.locator("#ai-chips .panel");
  expect((await panel.boundingBox())!.height).toBeGreaterThan(390);
  // The watched box is the picture and does not grow with the copy, which runs on below it.
  const picture = (await figure(page, "ai-chips").boundingBox())!;
  expect(picture.height).toBeLessThanOrEqual(390 + 1);
  const panelBox = (await panel.boundingBox())!;
  expect(panelBox.y + panelBox.height).toBeGreaterThan(picture.y + picture.height + 1.5 * 390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Read down through the copy a third of a screen at a time. Once the render has gone, its clip is
  // paused within two frames, and nothing plays until the next render is half in view.
  const top = await panel.evaluate((element) => element.getBoundingClientRect().top + scrollY);
  const bottom = await summary.evaluate((element) => element.getBoundingClientRect().bottom + scrollY);
  let readWithoutPicture = 0;
  for (let y = top - 200; y + 390 <= bottom + 300; y += 130) {
    await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
    await frames(page);
    const items = await media(page);
    const chips = items.find((entry) => entry.id === "ai-chips")!;
    if (chips.ratio === 0) expect(chips.playing, `ai-chips plays with its picture gone at ${y}`).toBe(false);
    if (items.every((entry) => entry.ratio === 0)) {
      readWithoutPicture++;
      await page.waitForTimeout(250);
      expect(await playing(page)).toEqual([]);
    }
  }
  expect(readWithoutPicture).toBeGreaterThan(0);
  // The whole copy can be read: its last line scrolls fully into view, and only then may the next render play.
  await page.evaluate((bottom) => scrollTo({ top: bottom - innerHeight + 24, behavior: "instant" }), bottom);
  await expect.poll(() => summary.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThan(390);
  await page.waitForTimeout(300);
  checkRule(await media(page));
  expect(await playing(page)).not.toContain("ai-chips");
  // Back up to the render: it resumes from its kept source.
  await figure(page, "ai-chips").evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect.poll(() => playing(page)).toEqual(["ai-chips"]);
});

test("fast wheel flings never play more than one clip, keep three sources at most and skip what they pass", async ({ page }) => {
  const requests = mp4Requests(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect.poll(() => playing(page)).toEqual(["top"]);
  // The fling is the browser's own mouse-wheel gesture, timed by the browser at a fixed speed. Separate
  // page.mouse.wheel calls are each a protocol round trip, so on a slow runner every step lingered past the
  // controller's 180 ms settle time and the "fast" fling became a slow scroll that rightly loaded everything.
  const cdp = await page.context().newCDPSession(page);
  const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  const fling = async (distance: number) => {
    const before = await page.evaluate(() => scrollY);
    // 24000 px/s passes a 900 px section in under 40 ms; yDistance is negative to scroll down.
    await cdp.send("Input.synthesizeScrollGesture", { x: 720, y: 450, yDistance: -distance, speed: 24000, gestureSourceType: "mouse", preventFling: true });
    const moved = (await page.evaluate(() => scrollY)) - before;
    // A gesture that did not scroll would pass vacuously.
    expect(Math.abs(moved), `wheel fling of ${distance}px`).toBeGreaterThan(Math.abs(distance) * 0.9);
  };
  const samples: Media[][] = [];
  const sample = setInterval(() => void media(page).then((items) => samples.push(items), () => {}), 50);
  try {
    // Down the whole page in one fast wheel fling, then back up, then down again.
    for (const direction of [1, -1, 1]) await fling(direction * height);
    await page.waitForTimeout(800);
  } finally {
    clearInterval(sample);
  }
  for (const items of samples) {
    expect(items.filter((item) => item.playing).length).toBeLessThanOrEqual(1);
    expect(items.filter((item) => item.src).length).toBeLessThanOrEqual(3);
  }
  checkRule(await media(page));
  // The flings passed every render, but the settle time kept most of them from downloading.
  expect(new Set(requests).size).toBeLessThan(SLIDES.length);
});

test("touch-style flings on an emulated phone keep the same limits", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: "no-preference" });
  const page = await context.newPage();
  const requests = mp4Requests(page);
  // Requests include navigation, so proximity evidence must too. In particular,
  // a hero prefetch can precede the browser's initial fragment jump. Recording
  // only after the first component starts playing misses that valid near view.
  await page.addInitScript(() => {
    const near = new Set<string>();
    (window as unknown as { navigationNear: Set<string> }).navigationNear = near;
    const sample = () => {
      for (const figure of document.querySelectorAll("[data-slide-media]")) {
        const box = figure.getBoundingClientRect();
        if (box.bottom > -innerWidth && box.top < innerHeight + innerWidth) near.add(figure.closest("section")!.id);
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.goto("/#servomotor");
  await expect.poll(() => playing(page)).toEqual(["servomotor"]);
  const cdp = await context.newCDPSession(page);
  // A quick swipe from raw touch events (start, eight moves 16 ms apart, end), which leaves a fling.
  const swipe = async (dy: number) => {
    const before = await page.evaluate(() => scrollY);
    const [x, from] = [195, dy > 0 ? 700 : 150];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from - (dy * i) / 8 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
    return (await page.evaluate(() => scrollY)) - before;
  };
  const samples: Media[][] = [];
  const sample = setInterval(() => void media(page).then((items) => samples.push(items), () => {}), 50);
  const moved: number[] = [];
  try {
    for (const dy of [500, 500, 500, -500, -500, 500, 500, 500]) moved.push(await swipe(dy));
    // A fling's momentum can still be moving the page; once it settles the rule holds. Sampling continues
    // until then, so a clip the last fling settles near is seen coming near before it is requested.
    await expect.poll(async () => {
      try { checkRule(await media(page)); return true; } catch { return false; }
    }, { timeout: 15000 }).toBe(true);
  } finally {
    clearInterval(sample);
  }
  samples.push(await media(page));
  // Touch input must actually scroll the page, or this would pass on an idle page.
  expect(moved.filter((distance) => Math.abs(distance) >= 300).length, `swipes moved ${moved.join(", ")} px`).toBeGreaterThanOrEqual(6);
  for (const items of samples) {
    expect(items.filter((item) => item.playing).length).toBeLessThanOrEqual(1);
    expect(items.filter((item) => item.src).length).toBeLessThanOrEqual(3);
    for (const item of items) if (item.playing) expect(item.ratio).toBeGreaterThan(0);
  }
  expect((await loaded(page)).length).toBeLessThanOrEqual(3);
  // Each swipe stops long enough on a render to load it, so several clips load; but none is requested
  // that was never within the width-based preload margin, and none is fetched over and over.
  const nearby = new Set(samples.flatMap((items) => items.filter((item) => item.near).map((item) => item.id)));
  for (const id of await page.evaluate(() => [...(window as unknown as { navigationNear: Set<string> }).navigationNear])) nearby.add(id);
  const requested = (path: string) => SLIDES.find((id) => path.includes(`component-${id}-`)) ?? "top";
  for (const path of new Set(requests)) expect(nearby, `${path} requested without coming near`).toContain(requested(path));
  for (const path of new Set(requests)) expect(requests.filter((item) => item === path).length, `${path} requests`).toBeLessThanOrEqual(4);
  await context.close();
});

test("rapid revisits reuse buffered sources, keep one clip playing and honor a manual pause", async ({ page }) => {
  await countLoads(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#reducer");
  await expect.poll(() => playing(page)).toEqual(["reducer"]);
  // Back-and-forth across three neighbouring sections, twice: once early and once over the AI chip and battery clips.
  for (const [group, last] of [[["ethercat-servo-drive", "reducer", "industrial-camera", "reducer"], "reducer"], [["industrial-fiber-laser", "ai-chips", "batteries", "ai-chips"], "ai-chips"]] as const) {
    await show(page, group[0]);
    const before = Object.fromEntries((await media(page)).map((item) => [item.id, item.loadstarts]));
    for (let round = 0; round < 6; round++) {
      for (const id of group) {
        await show(page, id);
        await page.waitForTimeout(60);
        expect((await playing(page)).length).toBeLessThanOrEqual(1);
        expect((await loaded(page)).length).toBeLessThanOrEqual(3);
      }
    }
    await expect.poll(() => playing(page)).toEqual([last]);
    // Six rounds reuse the buffered sources: at most a prefetch and an attach each, not one per visit.
    const after = Object.fromEntries((await media(page)).map((item) => [item.id, item.loadstarts]));
    for (const id of new Set(group)) expect(after[id] - before[id], `${id} reloaded`).toBeLessThanOrEqual(2);
  }

  // A far jump releases older sources and stays within the bound.
  await show(page, "h-frame");
  await expect.poll(() => playing(page)).toEqual(["h-frame"]);
  expect((await loaded(page)).length).toBeLessThanOrEqual(3);

  // Pause and play repeatedly with the section's own button, then by keyboard.
  for (let round = 0; round < 3; round++) {
    await expect(toggle(page, "h-frame")).toHaveAccessibleName("Pause H-frame welding cell video");
    await toggle(page, "h-frame").click();
    await expect(toggle(page, "h-frame")).toHaveAccessibleName("Play H-frame welding cell video");
    expect(await playing(page)).toEqual([]);
    await toggle(page, "h-frame").click();
    await expect.poll(() => playing(page)).toEqual(["h-frame"]);
  }
  await toggle(page, "h-frame").click();
  // The pause belongs to that clip: other clips still play, and coming back keeps it paused.
  await show(page, "rosie-tasks");
  await expect.poll(() => playing(page)).toEqual(["rosie-tasks"]);
  await show(page, "h-frame");
  await page.waitForTimeout(300);
  expect(await playing(page)).toEqual([]);
  await expect(toggle(page, "h-frame")).toHaveAccessibleName("Play H-frame welding cell video");
  await toggle(page, "h-frame").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => playing(page)).toEqual(["h-frame"]);
});

test("hidden tabs pause everything and returning resumes only the visible clip", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#industrial-camera");
  await expect.poll(() => playing(page)).toEqual(["industrial-camera"]);
  await hide(page, true);
  expect(await playing(page)).toEqual([]);
  const frozen = await time(page, "industrial-camera");
  await page.waitForTimeout(400);
  expect(await time(page, "industrial-camera")).toBe(frozen);
  // Scrolling while hidden starts nothing.
  await show(page, "batteries");
  await page.waitForTimeout(300);
  expect(await playing(page)).toEqual([]);
  await show(page, "industrial-camera");
  await hide(page, false);
  await expect.poll(() => playing(page)).toEqual(["industrial-camera"]);

  // An explicit pause survives hiding and returning.
  await toggle(page, "industrial-camera").click();
  await hide(page, true);
  await hide(page, false);
  await page.waitForTimeout(300);
  expect(await playing(page)).toEqual([]);

  // Leaving the page and coming back restores the visible clip.
  await show(page, "batteries");
  await expect.poll(() => playing(page)).toEqual(["batteries"]);
  await page.goto("/plan/");
  await page.goBack();
  await expect(page).toHaveURL(/\/#industrial-camera$|\/$/);
  await expect.poll(() => playing(page)).toEqual(["batteries"]);
});

for (const preference of ["reduced motion", "data saving"] as const) {
  test(`${preference} shows stills until a clip is played explicitly`, async ({ page }) => {
    const requests = mp4Requests(page);
    if (preference === "reduced motion") await page.emulateMedia({ reducedMotion: "reduce" });
    else
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, "connection", { configurable: true, get: () => Object.assign(new EventTarget(), { saveData: true }) });
      });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(toggle(page, "top")).toHaveAccessibleName("Play background video");
    for (const id of ["components", ...SLIDES, "plan"]) await show(page, id);
    await show(page, "reducer");
    await page.waitForTimeout(300);
    expect(requests).toEqual([]);
    expect(await loaded(page)).toEqual([]);
    // The section's own poster has loaded.
    await expect.poll(() => figure(page, "reducer").locator("img").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(toggle(page, "reducer")).toHaveAccessibleName("Play Strain-wave reducer video");
    await toggle(page, "reducer").click();
    await expect.poll(() => playing(page)).toEqual(["reducer"]);
    expect(await loaded(page)).toEqual(["reducer"]);
    // Scrolling on does not start the next clip, and coming back plays the chosen one again.
    await show(page, "ethercat-servo-drive");
    await page.waitForTimeout(300);
    expect(await playing(page)).toEqual([]);
    expect(await loaded(page)).toEqual(["reducer"]);
    await show(page, "reducer");
    await expect.poll(() => playing(page)).toEqual(["reducer"]);
  });
}

test("a rejected autoplay keeps the still and a working play button", async ({ page }) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!navigator.userActivation.isActive) return Promise.reject(new DOMException("blocked", "NotAllowedError"));
      return play.call(this);
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForTimeout(500);
  expect(await playing(page)).toEqual([]);
  await expect(page.locator(".mission-frame picture img")).toBeVisible();
  await expect(toggle(page, "top")).toHaveAccessibleName("Play background video");
  await toggle(page, "top").click();
  await expect.poll(() => playing(page)).toEqual(["top"]);
  // Other clips wait for a click instead of retrying.
  await show(page, "servomotor");
  await page.waitForTimeout(300);
  expect(await playing(page)).toEqual([]);
  await expect(toggle(page, "servomotor")).toHaveAccessibleName("Play Servomotor video");
  await toggle(page, "servomotor").click();
  await expect.poll(() => playing(page)).toEqual(["servomotor"]);
});

for (const [id, name] of [["servomotor", "Servomotor"], ["ai-chips", "AI chips"], ["batteries", "Battery pack"]] as const) {
  test(`a media error on ${id} keeps the still, says so, and can be retried`, async ({ page }) => {
    await page.route(`**/component-${id}-*.mp4`, (route) => route.fulfill({ status: 404, body: "missing" }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/#${id}`);
    await expect(figure(page, id)).toHaveAttribute("data-media", "error");
    await expect(toggle(page, id)).toHaveAccessibleName(`Retry ${name} video`);
    expect(await figure(page, id).locator("img").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    expect(await loaded(page)).not.toContain(id);
    await page.unroute(`**/component-${id}-*.mp4`);
    await toggle(page, id).click();
    await expect.poll(() => playing(page)).toEqual([id]);
    await expect(figure(page, id)).toHaveAttribute("data-media", "playing");
  });
}

test("a media error on the mission keeps its still and copy, says so, and can be retried (#480)", async ({ page }) => {
  await page.route("**/mission-components-4x*.mp4", (route) => route.fulfill({ status: 404, body: "missing" }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#top");
  await expect(figure(page, "top")).toHaveAttribute("data-media", "error");
  await expect(toggle(page, "top")).toHaveAccessibleName("Retry background video");
  await expect(page.locator("#top h1")).toBeInViewport();
  expect(await loaded(page)).not.toContain("top");
  await page.unroute("**/mission-components-4x*.mp4");
  await toggle(page, "top").click();
  await expect.poll(() => playing(page)).toEqual(["top"]);
  await expect(figure(page, "top")).toHaveAttribute("data-media", "playing");
  // A manual pause holds through leaving and returning.
  await toggle(page, "top").click();
  await expect(toggle(page, "top")).toHaveAccessibleName("Play background video");
  await show(page, "servomotor");
  await expect.poll(() => playing(page)).toEqual(["servomotor"]);
  await show(page, "top");
  await page.waitForTimeout(300);
  expect(await playing(page)).toEqual([]);
  // The landscape clip on a landscape screen.
  await page.setViewportSize({ width: 1440, height: 900 });
  await show(page, "top");
  await toggle(page, "top").click();
  await expect.poll(() => figure(page, "top").locator("video").evaluate((video: HTMLVideoElement) => video.currentSrc)).toMatch(/mission-components-4x\.mp4$/);
  await expect.poll(() => playing(page)).toEqual(["top"]);
});

// A measured scroll through the mission with real playback: sources, playing count, decoded frames and
// every MP4 request, saved for review. The clip is the 4x encode, played at rate 1.
for (const viewport of VIEWPORTS)
  test(`scrolling through the mission plays its own clip alone within the source budget (${viewport.width}x${viewport.height}) (#480)`, async ({ page }) => {
    const traffic = mp4Traffic(page);
    await countLoads(page);
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect.poll(() => playing(page)).toEqual(["top"]);
    const portrait = viewport.height >= viewport.width;
    const end = await page.locator("#reducer").evaluate((element) => element.getBoundingClientRect().top + scrollY);
    const step = Math.round(viewport.height / 6);
    const stops: number[] = [];
    for (let y = 0; y <= end; y += step) stops.push(y);
    const samples: { y: number; playing: string[]; loaded: string[]; missionRatio: number; missionTime: number }[] = [];
    let missionPlayed = false;
    for (const y of [...stops, ...stops.slice().reverse()]) {
      await page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
      await frames(page);
      const items = await media(page);
      const mission = items.find((item) => item.id === "top")!;
      // Off screen means paused, within two frames.
      for (const item of items) if (item.playing) expect(item.ratio, `${item.id} plays off screen at ${y}`).toBeGreaterThan(0);
      await expect.poll(async () => { try { checkRule(await media(page)); return true; } catch { return false; } }, { timeout: 3000 }).toBe(true);
      const settled = await media(page);
      samples.push({ y, playing: settled.filter((item) => item.playing).map((item) => item.id), loaded: settled.filter((item) => item.src).map((item) => item.id), missionRatio: Math.round(mission.ratio * 100) / 100, missionTime: mission.time });
      expect(settled.filter((item) => item.playing).length).toBeLessThanOrEqual(1);
      expect(settled.filter((item) => item.src).length).toBeLessThanOrEqual(3);
      if (settled.find((item) => item.id === "top")!.playing) {
        missionPlayed = true;
        const start = await time(page, "top");
        await expect.poll(() => time(page, "top")).toBeGreaterThan(start);
      }
    }
    expect(missionPlayed).toBe(true);
    const video = figure(page, "top").locator("video");
    const clip = await video.evaluate((element: HTMLVideoElement) => {
      const quality = element.getVideoPlaybackQuality();
      return { src: element.getAttribute("src"), width: element.videoWidth, height: element.videoHeight, duration: element.duration, playbackRate: element.playbackRate, totalFrames: quality.totalVideoFrames, droppedFrames: quality.droppedVideoFrames };
    });
    expect(clip.src ?? "").toMatch(portrait ? /mission-components-4x-portrait\.mp4$/ : /mission-components-4x\.mp4$/);
    expect([clip.width, clip.height]).toEqual(portrait ? [720, 1280] : [1280, 800]);
    expect(clip.playbackRate).toBe(1);
    expect(Math.abs(clip.duration - 17.25)).toBeLessThan(0.1);
    // One opening video owns this URL, with at most three range requests.
    const missionRequests = traffic.filter((request) => request.path.includes("mission-components"));
    expect(new Set(missionRequests.map((request) => request.path))).toEqual(new Set([portrait ? "/media/mission-components-4x-portrait.mp4" : "/media/mission-components-4x.mp4"]));
    const sharedConsumers = (await media(page)).filter((item) => item.id === "top");
    expect(sharedConsumers).toHaveLength(1);
    for (const item of sharedConsumers) {
      expect(item.loadstarts, `${item.id} source attachments on round trip`).toBeLessThanOrEqual(2);
      expect(item.loadstarts).toBeGreaterThan(0);
    }
    expect(missionRequests.length).toBeLessThanOrEqual(3 * sharedConsumers.length);
    for (const request of missionRequests) expect(request.range).toMatch(/^bytes=\d+-\d*$/);
    // Finished network bodies must stay within one full copy per consumer;
    // cached/unfinished range requests report zero, so also retain the request and load caps.
    const assetBytes = missionMedia.variants[portrait ? "portrait" : "landscape"].video.bytes;
    expect(missionRequests.reduce((sum, request) => sum + request.bytes, 0)).toBeLessThanOrEqual(assetBytes * sharedConsumers.length);
    const resources = await page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => /\.(mp4|jpg)$/.test(new URL(entry.name).pathname)).map((entry) => {
      const timing = entry as PerformanceResourceTiming;
      return { path: new URL(timing.name).pathname, start: Math.round(timing.startTime), duration: Math.round(timing.duration), transferSize: timing.transferSize, decodedBodySize: timing.decodedBodySize };
    }));
    mkdirSync(".render/light-mission-480/perf", { recursive: true });
    writeFileSync(`.render/light-mission-480/perf/mission-scroll-${viewport.width}x${viewport.height}.json`, JSON.stringify({ viewport, clip, sharedConsumers, requests: traffic, resources, samples }, null, 1));
  });

test("a slow clip shows its poster until the first frame arrives, and scrolling past it does not wait", async ({ page }) => {
  await page.route("**/component-reducer-*.mp4", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.continue();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#reducer");
  await page.waitForTimeout(800);
  // Still waiting: the poster is shown and the empty video is transparent over it.
  expect(await figure(page, "reducer").getAttribute("data-ready")).toBeNull();
  expect(await figure(page, "reducer").locator("video").evaluate((video) => getComputedStyle(video).opacity)).toBe("0");
  await expect(figure(page, "reducer").locator("img")).toBeVisible();
  // Moving on plays the next clip at once; the slow one is not playing behind it.
  await show(page, "industrial-camera");
  await expect.poll(() => playing(page)).toEqual(["industrial-camera"]);
  await show(page, "reducer");
  await expect.poll(() => playing(page), { timeout: 10000 }).toEqual(["reducer"]);
  await expect(figure(page, "reducer")).toHaveAttribute("data-ready", "true");
});

test("anchors from the index arrive on their render and work with Back and Forward", async ({ page }) => {
  const requests = mp4Requests(page);
  await page.setViewportSize({ width: 390, height: 844 });
  // A direct deep link plays that render without downloading the ones above it.
  await page.goto("/#batteries");
  await expect.poll(() => playing(page)).toEqual(["batteries"]);
  await expect(figure(page, "batteries")).toBeInViewport({ ratio: 0.99 });
  for (const path of new Set(requests)) expect(path).toMatch(/component-(ai-chips|batteries|rosie)-portrait\.mp4$/);
  // Fragment navigation to #components lands on the first render (#servomotor) and works with Back/Forward.
  await page.goto("/");
  await page.evaluate(() => { location.hash = "components"; });
  await expect(page).toHaveURL(/#components$/);
  await expect(page.locator("#servomotor h2")).toBeInViewport();
  await expect.poll(() => playing(page)).toEqual(["servomotor"]);
  await page.evaluate(() => { location.hash = "industrial-camera"; });
  await expect(page).toHaveURL(/#industrial-camera$/);
  await expect(page.locator("#industrial-camera h2")).toBeInViewport();
  await expect.poll(() => playing(page)).toEqual(["industrial-camera"]);
  await page.evaluate(() => { location.hash = "batteries"; });
  await expect(page).toHaveURL(/#batteries$/);
  await expect.poll(() => playing(page)).toEqual(["batteries"]);
  await page.goBack();
  await expect(page).toHaveURL(/#industrial-camera$/);
  await expect(page.locator("#industrial-camera h2")).toBeInViewport();
  await expect.poll(() => playing(page)).toEqual(["industrial-camera"]);
  await page.goBack();
  await expect(page).toHaveURL(/#components$/);
  await expect.poll(() => playing(page)).toEqual(["servomotor"]);
  await page.goForward();
  await page.goForward();
  await expect(page).toHaveURL(/#batteries$/);
  await expect(page.locator("#batteries h2")).toBeInViewport();
  await expect.poll(() => playing(page)).toEqual(["batteries"]);
});

// Isolate viewport cases so the layout/contrast checks stay fast and parallelizable.
for (const viewport of VIEWPORTS) {
  test(`each render and its copy scroll together inside their section on ${viewport.name} (${viewport.width}x${viewport.height})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const shot = async (_id: string) => {};
    for (const id of ["top", "components"]) {
      await show(page, id);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    for (const id of SLIDES) {
      await show(page, id);
      const box = figure(page, id);
      const image = box.locator("img");
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
      const parts = { section: page.locator(`#${id}`), media: box, title: page.locator(`#${id} h2`), summary: page.locator(`#${id} .panel-summary`), button: toggle(page, id) };
      const boxes = async () => Object.fromEntries(await Promise.all(Object.entries(parts).map(async ([key, locator]) => [key, (await locator.boundingBox())!] as const)));
      // Scroll by a known delta: the render, its title, its copy and its button all move by exactly that
      // much, together with the section. Nothing is pinned while the page moves under it.
      const delta = Math.round(viewport.height / 4);
      const before = await boxes();
      const scrolled = await page.evaluate((delta) => { const y = scrollY; scrollBy({ top: delta, behavior: "instant" }); return scrollY - y; }, delta);
      expect(scrolled).toBe(delta);
      const after = await boxes();
      for (const key of Object.keys(parts)) {
        expect(Math.abs(before[key].y - after[key].y - delta), `${viewport.name} ${id} ${key} moved ${before[key].y - after[key].y} for ${delta}`).toBeLessThanOrEqual(1);
        expect(Math.abs(before[key].x - after[key].x), `${viewport.name} ${id} ${key} moved sideways`).toBeLessThanOrEqual(1);
      }
      // Each part stays inside its own section.
      for (const key of ["media", "title", "summary", "button"]) {
        const inner = after[key], outer = after.section;
        expect(inner.y >= outer.y - 1 && inner.y + inner.height <= outer.y + outer.height + 1 && inner.x >= outer.x - 1 && inner.x + inner.width <= outer.x + outer.width + 1, `${viewport.name} ${id} ${key} outside its section`).toBe(true);
      }
      await show(page, id);
      const geometry = await boxes();
      // Every viewport keeps the contained picture centered between the title and copy.
      const portrait = viewport.width <= viewport.height;
      const safe = portrait && id !== "h-frame" ? 0.64 : 1;
      const backdrop = (await page.locator(`#${id} figure.render-media`).boundingBox())!;
      expect(Math.abs(backdrop.y - geometry.section.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(backdrop.height - geometry.section.height)).toBeLessThanOrEqual(1);
      expect(geometry.media.height).toBeLessThanOrEqual(viewport.height + 1);
      expect(geometry.media.x).toBeGreaterThanOrEqual(-1);
      expect(geometry.media.x + geometry.media.width).toBeLessThanOrEqual(viewport.width + 1);
      const fit = await image.evaluate((element: HTMLImageElement, end: number) => {
        const box = element.getBoundingClientRect();
        const ratio = element.naturalWidth / element.naturalHeight;
        const fit = getComputedStyle(element).objectFit;
        const drawnHeight = Math.min(box.height, box.width / ratio);
        return { fit, top: box.top, bottom: box.top + drawnHeight * end };
      }, safe);
      expect(fit.fit).toBe("contain");
      expect(fit.top).toBeGreaterThanOrEqual(geometry.title.y + geometry.title.height - 1);
      // The watched box is the visible drawn picture: same top and bottom.
      expect(Math.abs(fit.top - geometry.media.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(fit.bottom - (geometry.media.y + geometry.media.height))).toBeLessThanOrEqual(1.5);
      // The title and the copy lie over the backdrop.
      expect(geometry.title.y).toBeGreaterThanOrEqual(backdrop.y);
      expect(geometry.summary.y + geometry.summary.height).toBeLessThanOrEqual(backdrop.y + backdrop.height + 1);
      // No awkward gaps: the section is not much taller than its render and copy laid out together.
      const details = (await page.locator(`#${id} .details-link`).boundingBox())!;
      const content = [geometry.media, geometry.title, geometry.summary, geometry.button, details];
      const used = Math.max(...content.map((item) => item.y + item.height)) - Math.min(...content.map((item) => item.y));
      expect(geometry.section.height - used, `${viewport.name} ${id} empty space`).toBeLessThanOrEqual(130);
      // Readable type: titles at least 24 px, copy at least 14 px, black on a light backdrop (WCAG 4.5:1).
      expect(await parts.title.evaluate((element) => getComputedStyle(element).color)).toBe("rgb(0, 0, 0)");
      expect(await parts.summary.evaluate((element) => getComputedStyle(element).color)).toBe("rgb(0, 0, 0)");
      expect(await parts.title.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(24);
      expect(await parts.summary.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14);
      for (const part of ["h2", ".panel-summary"]) {
        await page.locator(`#${id} ${part}`).scrollIntoViewIfNeeded();
        const backdrop = await backdropContrast(page, page.locator(`#${id} ${part}`));
        expect(backdrop, `${viewport.name} ${id} ${part} contrast`).toBeGreaterThanOrEqual(4.5);
      }
      // The play button is at least 44 px. Nothing in the copy is clipped sideways.
      expect(Math.min(geometry.button.width, geometry.button.height)).toBeGreaterThanOrEqual(44);
      expect(await page.locator(`#${id} .panel`).evaluate((panel) => [...panel.querySelectorAll("*")].every((child) => child.scrollWidth <= child.clientWidth + 1 || getComputedStyle(child).display === "inline"))).toBe(true);
      // Hit-test the play button and visible media away from the text overlays.
      for (const block of ["start", "end"] as const) {
        await page.locator(`#${id}`).evaluate((element, block) => element.scrollIntoView({ behavior: "instant", block }), block);
        const hidden = await page.locator(`#${id}`).evaluate((section) => {
          const targets: [string, Element, number, number][] = [];
          for (const [name, element] of [["button", section.querySelector("[data-media-toggle]")!]] as const) {
            const box = element.getBoundingClientRect();
            for (const [fx, fy] of [[0.1, 0.5], [0.5, 0.5], [0.9, 0.5]]) targets.push([name, element, box.left + box.width * fx, box.top + box.height * fy]);
          }
          const media = section.querySelector("[data-slide-media]")!;
          const image = media.querySelector("img")!;
          const frame = image.getBoundingClientRect();
          const ratio = image.naturalWidth / image.naturalHeight;
          const cover = getComputedStyle(image).objectFit === "cover";
          const [width, height] = cover ? [frame.width, frame.height] : [Math.min(frame.width, frame.height * ratio), Math.min(frame.height, frame.width / ratio)];
          const [px, py] = getComputedStyle(image).objectPosition.split(" ").map((value) => parseFloat(value) / 100);
          const box = { left: frame.left + (frame.width - width) * px, top: frame.top + (frame.height - height) * py, width, height };
          for (const [fx, fy] of [[0.5, 0.5], [0.05, 0.5], [0.95, 0.5]]) targets.push(["render", media, box.left + box.width * fx, box.top + box.height * fy]);
          return targets
            .filter(([, , x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)
            .filter(([, element, x, y]) => { const hit = document.elementFromPoint(x, y); return !hit || !(element === hit || element.contains(hit)); })
            .map(([name, , x, y]) => `${name} at ${Math.round(x)},${Math.round(y)} under ${document.elementFromPoint(x, y)?.className}`);
        });
        expect(hidden, `${viewport.name} ${id} covered at ${block}`).toEqual([]);
      }
      await show(page, id);
      await image.evaluate((element: HTMLImageElement) => element.decode().catch(() => {}));
      if (["servomotor", "ai-chips", "batteries", "rosie", "rosie-tasks", "h-frame"].includes(id)) await shot(id);
    }
    // A mid-scroll frame where one section's copy and the next render share the screen.
    await page.locator("#reducer .panel").evaluate((element) => scrollTo({ top: element.getBoundingClientRect().top + scrollY - innerHeight / 3, behavior: "instant" }));
    await page.waitForTimeout(100);
    await shot("boundary");
    for (const id of ["plan", "join"]) {
      await show(page, id);
      await page.waitForTimeout(100);
      await shot(id);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("resizing and rotating keep one visible clip playing and swap only the hero's framing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect.poll(() => playing(page)).toEqual(["top"]);
  expect(await figure(page, "top").locator("video").getAttribute("src")).toMatch(/mission-components-4x-portrait\.mp4$/);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => figure(page, "top").locator("video").getAttribute("src")).toMatch(/mission-components-4x\.mp4$/);
  await expect.poll(() => playing(page)).toEqual(["top"]);
  await show(page, "reducer");
  await expect.poll(() => playing(page)).toEqual(["reducer"]);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 568 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await show(page, "reducer");
    await expect.poll(() => playing(page)).toEqual(["reducer"]);
    expect((await loaded(page)).length).toBeLessThanOrEqual(3);
    checkRule(await media(page));
  }
  // A desktop shows renders large enough for the 1280 px rendition.
  await page.setViewportSize({ width: 1440, height: 900 });
  await show(page, "h-frame");
  await expect.poll(() => playing(page)).toEqual(["h-frame"]);
  expect(await figure(page, "h-frame").locator("video").getAttribute("src")).toMatch(/component-h-frame-large\.mp4$/);
});

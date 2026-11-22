// The homepage: the combined opening, the join link and form, no-JavaScript content and legacy links.
import { test, expect, type Locator, type Page } from "@playwright/test";

const STATEMENT = "Build every component for industrial robots here in the U.S. Join builders, suppliers, researchers, and operators building America's robotics supply chain.";
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1024, height: 600 }];
const SLIDES = ["servomotor", "reducer", "ethercat-servo-drive", "industrial-camera", "industrial-fiber-laser", "ai-chips", "batteries", "rosie", "rosie-tasks", "h-frame"];

const PHONES = [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 430, height: 932 }];
// QA screenshots of the join form; .render/ is ignored by Git.
const QA = ".render/qa-mobile-form-469";
const BUILDING = "What are you building?";
// QA screenshots of the component index without its summary paragraph (#473).
const INTRO_QA = ".render/qa-components-intro-473";

async function overlaps(a: Locator, b: Locator) {
  const [x, y] = [(await a.boundingBox())!, (await b.boundingBox())!];
  return x.x < y.x + y.width && y.x < x.x + x.width && x.y < y.y + y.height && y.y < x.y + x.height;
}

const showJoin = (page: Page) => page.locator("#join").evaluate(element => element.scrollIntoView({ behavior: "instant" }));

/** Nothing in the join section is cut off: no box is shorter than its content or wider than the screen. */
async function expectUnclipped(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const clipped = await page.locator("#join, #join-form, #join-form > *:not(.trap, .sr-only)").evaluateAll(nodes =>
    nodes.filter(node => node.scrollHeight > node.clientHeight + 1 && node.tagName !== "TEXTAREA").map(node => node.id || node.className));
  expect(clipped).toEqual([]);
}

/** Each control fits on the screen, can be scrolled fully into view and is not covered by anything else. */
async function expectReachable(page: Page, controls: Locator[]) {
  for (const control of controls) {
    expect((await control.boundingBox())!.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight));
    // Centre it rather than use scrollIntoViewIfNeeded(): that aligns a partly hidden control flush with the
    // nearest edge, and because scroll offsets are whole pixels while layout is fractional it can leave up to
    // about a pixel outside the viewport. Centred, the control must be entirely on screen.
    await control.evaluate(node => node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    expect(await control.evaluate((node, [x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && (node.contains(hit) || !!node.closest("label")?.contains(hit));
    }, [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
  }
}

test("no visible text or accessible label says Rosie; the section IDs and media paths keep it", async ({ page }) => {
  await page.goto("/");
  expect(await page.locator("body").innerText()).not.toMatch(/rosie/i);
  const labels = await page.locator("[aria-label], [alt], [title], [data-name]").evaluateAll(nodes =>
    nodes.flatMap(node => ["aria-label", "alt", "title", "data-name"].map(name => node.getAttribute(name) ?? "")));
  expect(labels.filter(label => /rosie/i.test(label))).toEqual([]);
  expect(await page.title()).not.toMatch(/rosie/i);
  await expect(page.locator("#rosie h2")).toHaveText("Industrial arm");
  await expect(page.locator("#rosie-tasks h2")).toHaveText("Industrial arms at work");
  await expect(page.locator("#rosie-tasks .panel-summary")).toHaveText("Three industrial arms, each at its own fixture: one paints, one cuts, and one welds.");
  await expect(page.getByRole("button", { name: "Play Industrial arm video" })).toHaveCount(1);
  await expect(page.locator("#rosie img.render-poster")).toHaveAttribute("src", /component-rosie-small\.jpg$/);
  await expect(page.locator("#rosie-tasks [data-slide-media]")).toHaveAttribute("data-large", /component-rosie-tasks-large\.mp4$/);
  // The site links to no Blender files (#471).
  await expect(page.locator("#rosie a")).toHaveAttribute("href", "/components/rosie/");
  await page.goto("/components/");
  expect(await page.locator("body").innerText()).not.toMatch(/rosie/i);
});

/** Everything a visitor or assistive technology can get from the page: text (including visually hidden
 * text), the accessibility tree, labels, alt and title text, and the head's title and metadata. */
async function readableText(page: Page) {
  const [text, attributes] = await page.evaluate(() => {
    const names = ["aria-label", "aria-description", "aria-roledescription", "alt", "title", "placeholder", "data-name", "content", "value"];
    return [
      [document.title, document.body.textContent ?? "", document.body.innerText].join("\n"),
      [...document.querySelectorAll("*")].flatMap(node => names.map(name => node.getAttribute(name) ?? "")).join("\n"),
    ];
  });
  return [text, attributes, await page.locator("body").ariaSnapshot()].join("\n");
}

test("no text, label, accessibility name or metadata mentions Blender, with or without JavaScript (#473)", async ({ browser }) => {
  for (const javaScriptEnabled of [true, false]) {
    for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      const context = await browser.newContext({ javaScriptEnabled, viewport, reducedMotion: "reduce" });
      const page = await context.newPage();
      for (const path of ["/", "/components/"]) {
        await page.goto(path);
        // With JavaScript /components/ forwards to the homepage; without it, its own links are checked.
        if (javaScriptEnabled && path === "/components/") await expect(page).toHaveURL(/\/#components$/);
        const readable = await readableText(page);
        expect(readable).not.toMatch(/blender/i);
        expect(readable).not.toMatch(/cutaways of the components|the parts the Build Robots group wants to build/i);
      }
      // The homepage goes straight from the hero into the component renders (no text-only Components index slide).
      await page.goto("/");
      await expect(page.locator("section#components")).toHaveCount(0);
      await expect(page.locator("#servomotor h2")).toBeVisible();
      await context.close();
    }
  }
});

test("on phones the join form fills the screen and the building box takes the height left over", async ({ page }) => {
  await page.goto("/");
  const field = page.getByRole("textbox", { name: BUILDING });
  const email = page.getByLabel("Email address", { exact: true });
  const submit = page.getByRole("button", { name: "Join us" });
  await expect(submit).toBeEnabled();
  // A labelled multiline box with the same name and limit the worker expects.
  expect(await field.evaluate((node: HTMLTextAreaElement) => [node.tagName, node.name, node.maxLength])).toEqual(["TEXTAREA", "building", 200]);
  const heights: number[] = [];
  for (const viewport of PHONES) {
    await page.setViewportSize(viewport);
    await showJoin(page);
    await expectUnclipped(page);
    const [section, title, form, box, submitBox] = await Promise.all([page.locator("#join"), page.locator("#join-title"), page.locator("#join-form"), field, submit].map(async element => (await element.boundingBox())!));
    // The section is the whole screen; its visible title is in the top left and the form spans the rest of
    // it, just below the title, inside a small safe-area margin.
    expect(Math.abs(section.y)).toBeLessThanOrEqual(1);
    expect(section.width).toBeGreaterThanOrEqual(viewport.width - 1);
    expect(section.height).toBeGreaterThanOrEqual(viewport.height - 1);
    await expect(page.getByRole("heading", { level: 2, name: "Join Build Robots" })).toBeInViewport({ ratio: 1 });
    expect(title.x).toBeCloseTo(20, 0);
    expect(title.y).toBeLessThanOrEqual(24);
    expect(form.x).toBeLessThanOrEqual(24);
    expect(form.x + form.width).toBeGreaterThanOrEqual(viewport.width - 24);
    expect(form.y).toBeGreaterThanOrEqual(title.y + title.height);
    expect(form.y).toBeLessThanOrEqual(title.y + title.height + 24);
    // The box absorbs the spare height, so Join us ends at the bottom margin instead of floating mid-screen.
    expect(submitBox.y + submitBox.height).toBeGreaterThanOrEqual(viewport.height - 32);
    expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(viewport.height);
    expect(box.width).toBeGreaterThanOrEqual(form.width - 1);
    expect(box.height).toBeGreaterThanOrEqual(viewport.height * 0.3);
    for (const control of [field, email, submit]) await expect(control).toBeInViewport({ ratio: 1 });
    heights.push(box.height);
    await page.screenshot({ path: `${QA}/${viewport.width}x${viewport.height}.png` });
  }
  // The taller the phone, the taller the box.
  expect(heights[1]).toBeGreaterThan(heights[0] + 200);
  expect(heights[2]).toBeGreaterThan(heights[1] + 50);
});

test("on desktop and landscape phones the join form keeps its compact layout in the bottom left, under its title", async ({ page }) => {
  await page.goto("/");
  const field = page.getByRole("textbox", { name: BUILDING });
  const email = page.getByLabel("Email address", { exact: true });
  const submit = page.getByRole("button", { name: "Join us" });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await showJoin(page);
    await expectUnclipped(page);
    const [section, title, form, box] = [(await page.locator("#join").boundingBox())!, (await page.locator("#join-title").boundingBox())!, (await page.locator("#join-form").boundingBox())!, (await field.boundingBox())!];
    // Compact (40rem at most), at the section's left margin, ending at its bottom margin; the title top left.
    expect(form.width).toBeLessThanOrEqual(640);
    expect(Math.abs(form.x - viewport.width * 0.05)).toBeLessThanOrEqual(1);
    expect(section.y + section.height - (form.y + form.height)).toBeLessThanOrEqual(24);
    expect(Math.abs(title.x - viewport.width * 0.05)).toBeLessThanOrEqual(1);
    expect(form.y).toBeGreaterThanOrEqual(title.y + title.height);
    // About three lines, not stretched to the screen.
    expect(box.height).toBeGreaterThanOrEqual(90);
    expect(box.height).toBeLessThanOrEqual(140);
    await page.screenshot({ path: `${QA}/${viewport.width}x${viewport.height}.png` });
    await expectReachable(page, [field, page.getByRole("radio", { name: "Policy" }), email, submit]);
  }
});

test("at an emulated keyboard height and with large text every control stays reachable", async ({ browser, page }) => {
  // Emulated only: Playwright shrinks the layout viewport the way a resizing on-screen keyboard does. Real
  // phone keyboards (iOS overlays the visual viewport) still need a check on a physical device.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const field = page.getByRole("textbox", { name: BUILDING });
  const email = page.getByLabel("Email address", { exact: true });
  const submit = page.getByRole("button", { name: "Join us" });
  await showJoin(page);
  await field.click();
  await page.keyboard.type("Robot arms\nfor welding");
  const tall = (await field.boundingBox())!.height;
  for (const height of [400, 300]) {
    await page.setViewportSize({ width: 390, height });
    await expect(field).toBeFocused();
    await expectUnclipped(page);
    // The box shrinks but keeps three usable lines; the section grows past the screen and scrolls.
    const box = (await field.boundingBox())!;
    expect(box.height).toBeLessThan(tall);
    expect(box.height).toBeGreaterThanOrEqual(90);
    expect(box.height).toBeLessThanOrEqual(height);
    await page.screenshot({ path: `${QA}/390x${height}-keyboard-emulated.png` });
    await page.keyboard.press("Tab");
    await expect(page.getByRole("radio", { name: "Investor" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(email).toBeFocused();
    await expect(email).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Tab");
    await expect(submit).toBeFocused();
    await expectReachable(page, [field, email, submit]);
    await field.focus();
  }
  // Closing the keyboard gives the height back to the box.
  await page.setViewportSize({ width: 390, height: 844 });
  await showJoin(page);
  await expect.poll(async () => (await field.boundingBox())!.height).toBeGreaterThanOrEqual(tall - 1);
  await expect(field).toHaveValue("Robot arms\nfor welding");

  // Large text: the form's text doubled (as an enlarged system font would), on the narrowest phone.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addStyleTag({ content: "#join label, #join legend, #join textarea, #join input, #join button { font-size: 36px !important; }" });
  await showJoin(page);
  await expectUnclipped(page);
  expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(3 * 36 * 1.4);
  await page.screenshot({ path: `${QA}/320x568-large-text.png`, fullPage: false });
  await expectReachable(page, [field, page.getByRole("radio", { name: "Policy" }), email, submit]);

  // 400% browser zoom of a 1280x1024 screen: a 320x256 CSS viewport.
  const context = await browser.newContext({ viewport: { width: 320, height: 256 }, deviceScaleFactor: 4, reducedMotion: "reduce" });
  const zoomed = await context.newPage();
  await zoomed.goto("/");
  await showJoin(zoomed);
  await expectUnclipped(zoomed);
  await zoomed.screenshot({ path: `${QA}/320x256-zoom-400.png` });
  await expectReachable(zoomed, [zoomed.getByRole("textbox", { name: BUILDING }), zoomed.getByRole("radio", { name: "Policy" }), zoomed.getByLabel("Email address", { exact: true }), zoomed.getByRole("button", { name: "Join us" })]);
  await context.close();
});

test("the building box takes line breaks, keeps them through an error and sends them on retry", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const bodies: Record<string, unknown>[] = [];
  // Both answers are mocked; nothing reaches the worker.
  await page.route("**/api/signup", async route => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Please try again." }) });
    else await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  const field = page.getByRole("textbox", { name: BUILDING });
  await showJoin(page);
  // Enter adds a line instead of sending, and the 200-character limit counts each break once.
  await field.fill("x".repeat(190));
  await field.press("End");
  await page.keyboard.type("\nabcdefghijk\n");
  await expect(field).toHaveValue(`${"x".repeat(190)}\nabcdefghi`);
  expect(bodies).toEqual([]);
  await page.getByRole("radio", { name: "Policy" }).check();
  await page.getByLabel("Email address", { exact: true }).fill("multiline@example.com");
  await page.getByRole("button", { name: "Join us" }).click();
  await expect(page.locator("#join-status")).toHaveText("Please try again.");
  await expect(field).toHaveValue(`${"x".repeat(190)}\nabcdefghi`);
  await page.screenshot({ path: `${QA}/390x844-error.png` });
  await page.getByRole("button", { name: "Join us" }).click();
  await expect(page.locator("#join-success")).toBeFocused();
  const building = `${"x".repeat(190)}\nabcdefghi`;
  expect(building).toHaveLength(200);
  expect(bodies).toEqual([1, 2].map(() => ({ email: "multiline@example.com", building, roles: ["policy"], website: "" })));
  await page.screenshot({ path: `${QA}/390x844-success.png` });
});

test("the homepage opens on the combined opening clip with its title, statement and controls", async ({ page }) => {
  const modelRequests: string[] = [];
  page.on("request", request => {
    if (/\.(glb|bin)(\?|$)/.test(request.url())) modelRequests.push(request.url());
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("header, footer")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Build Robots"]);
  const title = page.getByRole("heading", { level: 1, name: "Build Robots" });
  const statement = page.getByText(STATEMENT);
  const cta = page.getByRole("link", { name: "Join the trade group" });
  const toggle = page.locator("#video-playback");
  // The hero has no Components button; the component index simply follows it.
  await expect(page.locator("#top a[href='#components']")).toHaveCount(1);
  await expect(page.locator("#top").getByRole("link", { name: "Components", exact: true })).toHaveCount(0);
  await expect(cta).toHaveAttribute("href", "#join");
  // The join link is solid black with white text on the white homepage (light or dark OS mode), inverting on hover/focus.
  const look = () => cta.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.textShadow]; });
  expect(await look()).toEqual(["rgb(0, 0, 0)", "rgb(255, 255, 255)", "none"]);
  await expect(page.locator("#top .join-cta-price")).toHaveText("$1,000");
  await cta.hover();
  expect(await look()).toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)", "none"]);
  await page.mouse.move(0, 0);
  // The hero's playback follows its Details link and the Join link.
  await toggle.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#top .details-link")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(cta).toBeFocused();
  expect(await look()).toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)", "none"]);
  expect(await cta.evaluate(node => getComputedStyle(node).outlineStyle)).toBe("solid");
  await cta.blur();
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await look()).toEqual(["rgb(0, 0, 0)", "rgb(255, 255, 255)", "none"]);
  await cta.hover();
  expect(await look()).toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)", "none"]);
  await page.mouse.move(0, 0);
  await page.emulateMedia({ colorScheme: "light" });
  const visibleText = await page.locator("body").innerText();
  for (const removed of ["newsletter", "Sign up for", "on the list", "keep you posted", "agree to receive", "By signing up", "War Machine", "Blender animation", "Play background video", "Pause background video", String.fromCharCode(0x2014)])
    expect(visibleText).not.toContain(removed);
  const video = page.locator("#welding-video");
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
  expect(await video.evaluate((element: HTMLVideoElement) => ({ muted: element.muted, loop: element.loop, inline: element.playsInline })))
    .toEqual({ muted: true, loop: true, inline: true });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0);
  expect(await video.evaluate((element: HTMLVideoElement) => element.currentSrc)).toMatch(/mission-components-4x\.mp4$/);
  await page.getByRole("button", { name: "Pause background video" }).click();
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => scrollTo(0, 0));
    // The title sits in the top left with the play control in the bottom right; the statement and, under it,
    // the join link are bottom left, clear of the play control and the title (#482).
    for (const element of [title, statement, cta, toggle]) {
      await expect(element).toBeVisible();
      await expect(element).toBeInViewport({ ratio: 1 });
    }
    const titleBox = (await title.boundingBox())!;
    expect(titleBox.x).toBeLessThan(viewport.width / 10);
    expect(titleBox.y).toBeLessThan(viewport.height / 4);
    const toggleBoxTop = (await toggle.boundingBox())!;
    expect(toggleBoxTop.x + toggleBoxTop.width).toBeGreaterThan(viewport.width * 0.9);
    expect(toggleBoxTop.y + toggleBoxTop.height).toBeGreaterThan(viewport.height * 0.9);
    const statementBox = (await statement.boundingBox())!;
    expect(statementBox.x).toBeLessThan(viewport.width / 10);
    expect(statementBox.y + statementBox.height).toBeGreaterThan(viewport.height * 0.6);
    const ctaBox = (await cta.boundingBox())!;
    expect(Math.abs(ctaBox.x - statementBox.x)).toBeLessThanOrEqual(1);
    expect(ctaBox.y).toBeGreaterThanOrEqual(statementBox.y + statementBox.height);
    expect(ctaBox.y + ctaBox.height).toBeGreaterThan(viewport.height * 0.75);
    for (const [a, b] of [[cta, toggle], [cta, statement], [cta, title], [toggle, title], [toggle, statement], [title, statement]] as const) expect(await overlaps(a, b)).toBe(false);
    // Nothing floats over the page: the join link and the hero's play button are laid out in the hero, not
    // fixed or sticky, and scroll away with it.
    for (const element of [cta, toggle]) expect(await element.evaluate(node => getComputedStyle(node).position)).not.toMatch(/fixed|sticky/);
    expect(await cta.evaluate(node => node.closest("section")?.id)).toBe("top");
    expect(await toggle.evaluate(node => node.closest("section")?.id)).toBe("top");
    const ctaTop = ctaBox.y;
    await page.evaluate(() => scrollBy({ top: 100, behavior: "instant" }));
    expect(Math.round((await cta.boundingBox())!.y)).toBe(Math.round(ctaTop - 100));
    await page.evaluate(() => scrollTo(0, 0));
    const toggleBox = (await toggle.boundingBox())!;
    expect(Math.min(toggleBox.width, toggleBox.height)).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `test-results/landing-${viewport.width}x${viewport.height}.png` });
    // The mission follows the hero, then the component index, the components, the plan and the form.
    const tops = await page.$$eval(".landing-main > section", sections => sections.map(section => [section.id, section.getBoundingClientRect().top + scrollY] as const));
    expect(tops.map(([id]) => id)).toEqual(["top", ...SLIDES, "plan", "membership", "join"]);
    expect(tops[1][1]).toBeGreaterThanOrEqual(viewport.height - 1);
    for (let i = 1; i < tops.length; i++) expect(tops[i][1]).toBeGreaterThan(tops[i - 1][1]);
    const portrait = viewport.height >= viewport.width;
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentSrc))
      .toMatch(portrait ? /mission-components-4x-portrait\.mp4$/ : /mission-components-4x\.mp4$/);
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
    const size = await video.evaluate((element: HTMLVideoElement) => ({ width: element.videoWidth, height: element.videoHeight, paused: element.paused, duration: element.duration }));
    expect(size.height > size.width).toBe(portrait);
    // The visitor's pause holds across rotation and resizing.
    expect(size.paused).toBe(true);
    expect(size.duration).toBeGreaterThan(17);
    expect(size.duration).toBeLessThan(18);
  }
  expect(modelRequests).toEqual([]);
  await page.getByRole("button", { name: "Play background video" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentSrc)).toMatch(/mission-components-4x-portrait\.mp4$/);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(false);
  await video.evaluate((element: HTMLVideoElement) => { element.currentTime = element.duration - 0.2; });
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeLessThan(1);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`the join link takes visitors to the full-screen form and focuses the email box (${reducedMotion} motion)`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    for (const viewport of VIEWPORTS.slice(0, 2)) {
      await page.setViewportSize(viewport);
      await page.goto("/");
      const cta = page.getByRole("link", { name: "Join the trade group" });
      const email = page.getByLabel("Email address", { exact: true });
      await expect(email).not.toBeInViewport();
      await cta.click();
      await expect(email).toBeFocused();
      // The form is a full screen of its own and the scroll lands with its top on the viewport top.
      const join = page.locator("#join");
      await expect.poll(() => join.evaluate(element => Math.abs(Math.round(element.getBoundingClientRect().top)))).toBeLessThanOrEqual(1);
      const sectionBox = (await join.boundingBox())!;
      expect(sectionBox.height).toBeGreaterThanOrEqual(viewport.height - 1);
      expect(Math.abs(sectionBox.x + sectionBox.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(1);
      // The whole form and its title are on the screen it lands on.
      await expect(page.locator("#join-title")).toBeInViewport({ ratio: 1 });
      await expect(page.locator("#join-form")).toBeInViewport({ ratio: 1 });
      await expect(email).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "Join us" })).toBeInViewport({ ratio: 1 });
      // The link belongs to the hero: it scrolled away with it and comes back at the top.
      await expect(cta).not.toBeInViewport();
      await page.evaluate(() => scrollTo(0, 0));
      await expect(cta).toBeInViewport({ ratio: 1 });
      // The index keeps its component links; homepage Skip links have been removed.
      await expect(page.getByRole("link", { name: /skip/i })).toHaveCount(0);
    }
  });
}

test("Join us sits on its own line below the email box at every width, inside the screen", async ({ page }) => {
  await page.goto("/");
  const email = page.getByLabel("Email address", { exact: true });
  const submit = page.getByRole("button", { name: "Join us" });
  await expect(submit).toBeEnabled();
  for (const viewport of [{ width: 320, height: 568 }, ...VIEWPORTS]) {
    await page.setViewportSize(viewport);
    await page.locator("#join").evaluate(element => element.scrollIntoView({ behavior: "instant" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const [emailBox, submitBox] = [(await email.boundingBox())!, (await submit.boundingBox())!];
    // Below the email box, not beside it, and starting at the same left edge.
    expect(submitBox.y).toBeGreaterThanOrEqual(emailBox.y + emailBox.height + 8);
    expect(Math.abs(submitBox.x - emailBox.x)).toBeLessThanOrEqual(1);
    expect(await overlaps(email, submit)).toBe(false);
    // The email box spans the form; the button is a sensible size and fits on the narrowest phone.
    expect(emailBox.width).toBeGreaterThanOrEqual((await page.locator("#join-form").boundingBox())!.width - 1);
    expect(submitBox.width).toBeGreaterThanOrEqual(Math.min(200, emailBox.width) - 1);
    expect(submitBox.width).toBeLessThanOrEqual(emailBox.width + 1);
    expect(submitBox.height).toBeGreaterThanOrEqual(44);
    expect(submitBox.x + submitBox.width).toBeLessThanOrEqual(viewport.width);
    expect(await submit.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color]; }))
      .toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)"]);
  }
});

test("without JavaScript the story, posters, form and in-page links still work", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const videos: string[] = [];
  page.on("request", request => { if (/\.mp4(\?|$)/.test(request.url())) videos.push(request.url()); });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Build Robots" })).toBeVisible();
  for (const id of SLIDES) {
    const section = page.locator(`#${id}`);
    await section.scrollIntoViewIfNeeded();
    // Each component shows its own poster and copy in the page; there is no clip or button to press.
    const poster = section.locator("img.render-poster");
    await expect(poster).toBeVisible();
    await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(section.locator("h2")).toBeVisible();
    await expect(section.locator("video")).toBeHidden();
    await expect(section.getByRole("button")).toBeHidden();
  }
  await expect(page.locator(".mission-frame picture img")).toBeVisible();
  await expect(page.locator("#video-playback")).toBeHidden();
  // The mission keeps its heading and copy over its poster; there is no clip or button without a script.
  await expect(page.locator("#top h1")).toBeVisible();
  await expect(page.locator("#top video")).toBeHidden();
  await expect(page.locator("#video-playback")).toBeHidden();
  expect(videos).toEqual([]);
  await page.goto("/#components");
  await expect(page.locator("#servomotor h2")).toBeInViewport();
  await page.goto("/#batteries");
  await expect(page.locator("#batteries h2")).toBeInViewport();
  await page.goto("/");
  await page.getByRole("link", { name: "Join the trade group" }).click();
  await expect(page).toHaveURL(/#join$/);
  const email = page.getByLabel("Email address", { exact: true });
  await expect(email).toBeInViewport();
  // The form cannot send without its script: Join us is disabled, a hint says why, and neither Enter
  // nor a click submits, so no typed detail ever reaches a URL, the history or the server.
  const apiRequests: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/")) apiRequests.push(request.url()); });
  const join = page.getByRole("button", { name: "Join us" });
  await expect(join).toBeDisabled();
  await expect(page.getByText("Turn on JavaScript to send this form.")).toBeVisible();
  expect(await page.locator("#join-form").evaluate((form: HTMLFormElement) => form.method)).toBe("post");
  // The layout needs no script: the building box still fills the phone and the email box and button are in reach.
  await showJoin(page);
  expect((await page.getByRole("textbox", { name: BUILDING }).boundingBox())!.height).toBeGreaterThanOrEqual(844 * 0.3);
  await expectReachable(page, [email, join]);
  await page.getByLabel("What are you building?").fill("Private building detail\nsecond line");
  await page.getByLabel("What are you building?").press("Enter");
  await page.getByRole("radio", { name: "Builder" }).check();
  await email.fill("nojs-person@example.com");
  await email.press("Enter");
  await join.click({ force: true });
  await page.waitForTimeout(500);
  expect(new URL(page.url()).search).toBe("");
  expect(page.url()).not.toMatch(/nojs-person|Private|building=|email=/);
  expect(apiRequests).toEqual([]);
  await expect(email).toHaveValue("nojs-person@example.com");
  // The legacy #signup anchor lands on the same form.
  await page.goto("/#signup");
  await expect(page.getByLabel("Email address", { exact: true })).toBeInViewport();
  // Old /components/ links offer every section.
  await page.goto("/components/");
  expect(await page.getByRole("link").evaluateAll(links => links.map(link => new URL((link as HTMLAnchorElement).href).hash)))
    .toEqual(["#components", ...SLIDES.map(id => `#${id}`)]);
  await page.getByRole("link", { name: "Industrial camera" }).click();
  await expect(page).toHaveURL(/\/#industrial-camera$/);
  await expect(page.locator("#industrial-camera h2")).toBeInViewport();
  await context.close();
});

test("the join form sends a join request with only the visitor's answers, keeps them on failure, and confirms on retry", async ({ page }) => {
  const videoRequests: string[] = [];
  page.on("request", request => {
    if (/\.mp4(\?|$)/.test(request.url())) videoRequests.push(new URL(request.url()).pathname);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  expect(await page.locator(".mission-frame img").evaluate((image: HTMLImageElement) => image.currentSrc)).toMatch(/mission-components-4x-portrait\.jpg$/);
  let attempts = 0;
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/signup", async route => {
    bodies.push(route.request().postDataJSON());
    if (++attempts === 1) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Please try again." }) });
    } else await route.continue();
  });
  const email = `landing-${Date.now()}@example.com`;
  const building = "Servo drives for welding cells\nand the reducers beside them";
  // With the script running, Join us is enabled and the no-JavaScript hint stays hidden.
  await expect(page.getByRole("button", { name: "Join us" })).toBeEnabled();
  await expect(page.getByText("Turn on JavaScript to send this form.")).toBeHidden();
  await page.getByLabel("What are you building?").fill(building);
  await page.getByLabel("Email address", { exact: true }).fill(email);
  // The role is required, so Join us does not submit until one is chosen.
  await page.getByRole("button", { name: "Join us" }).click();
  expect(attempts).toBe(0);
  expect(await page.locator("input[name=roles]").first().evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  // The radios are keyboard operable: focus one, then arrow keys move the choice.
  await page.getByRole("radio", { name: "Investor" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("radio", { name: "Investor" })).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Builder" })).toBeChecked();
  await page.getByRole("button", { name: "Join us" }).click();
  await expect(page.locator("#join-status")).toHaveText("Please try again.");
  await expect(page.getByLabel("Email address", { exact: true })).toHaveValue(email);
  await expect(page.getByLabel("What are you building?")).toHaveValue(building);
  await expect(page.getByRole("radio", { name: "Builder" })).toBeChecked();
  await page.getByRole("button", { name: "Join us" }).click();
  // A received request is confirmed plainly; nothing about lists, newsletters or future updates.
  const success = page.locator("#join-success");
  await expect(success).toBeVisible();
  await expect(success).toHaveText("Thanks. We received your request to join.");
  await expect(success).toBeFocused();
  await expect(page.locator("#join-form")).toBeHidden();
  // Each request carries exactly what the visitor typed and chose, plus the empty spam trap: no consent flag.
  for (const body of bodies) expect(body).toEqual({ email, building, roles: ["builder"], website: "" });
  expect(attempts).toBe(2);
  // Sending never puts the visitor's details in the address.
  expect(new URL(page.url()).search).toBe("");
  expect(page.url()).not.toContain(email.split("@")[0]);
  // This suite runs with reduced motion, so the whole visit, from hero to form, stays on stills: no video is fetched.
  expect(videoRequests).toEqual([]);
});

test("reduced motion starts with a still image and old tour bookmarks still reach the tour", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Play background video" })).toBeVisible();
  expect(await page.locator("#welding-video").evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  await page.goto("/#china");
  await expect(page).toHaveURL(/\/tour\/#china$/);
  await expect(page.locator("#comparison-panel")).toBeVisible();
});

test("old /components/, /signup/ and /join links open the right homepage section", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, hash] of [["/components/", "#components"], ["/components", "#components"], ["/components/#reducer", "#reducer"], ["/components/#h-frame", "#h-frame"], ["/signup/", "#join"], ["/join", "#join"]] as const) {
    await page.goto(path);
    await expect(page).toHaveURL(new RegExp(`/${hash}$`));
    await expect(page.locator(hash)).toBeInViewport();
  }
  // A forwarded deep link plays that component's clip.
  await page.goto("/components/#reducer");
  await expect.poll(() => page.locator("#reducer video").evaluate((video: HTMLVideoElement) => !video.paused)).toBe(true);
  // Forwarding replaces the old page in history.
  await page.goto("/plan/");
  await page.goto("/components/#batteries");
  await expect(page).toHaveURL(/\/#batteries$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/plan\/$/);
  // The plan page and the tour send visitors to the homepage form.
  for (const link of await page.getByRole("link", { name: /Join the/ }).all()) await expect(link).toHaveAttribute("href", "/#join");
  await page.goto("/tour/");
  await expect(page.locator("#join-trade-group")).toHaveAttribute("href", "/#join");
});

// WCAG contrast of black text against what is actually behind it: hide the section's text (keeping every
// background, scrim and frame), screenshot the text's box and use its 10th-percentile (darkest) luminance.
async function darkTextContrast(page: Page, copy: Locator) {
  const box = (await copy.boundingBox())!;
  const id = await copy.evaluate(element => element.closest("section")!.id);
  const style = await page.addStyleTag({ content: `#${id} :is(h1, h2, h3, p, li, a, label, legend, span, small, button, input, textarea) { color: transparent !important; text-shadow: none !important; caret-color: transparent !important; } #${id} ::placeholder { color: transparent !important; }` });
  const shot = await page.screenshot({ clip: box });
  await style.evaluate(element => (element as Element).remove());
  return page.evaluate(async png => {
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

const MISSION_QA = ".render/light-mission-480/browser";
const MISSION = "Build Robots";
const LIGHT_VIEWPORTS = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];

for (const viewport of LIGHT_VIEWPORTS)
  test(`the combined opening and every later section are black text on white at ${viewport.width}x${viewport.height} (#480)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    // The hero keeps its light text; the page around and after it is white.
    expect(await page.locator("#site-title").evaluate(node => getComputedStyle(node).color)).toBe("rgb(0, 0, 0)");
    expect(await page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.documentElement).backgroundColor])).toEqual(["rgb(255, 255, 255)", "rgb(255, 255, 255)"]);
    // The mission follows the hero, with a labelled heading, its copy and a play button.
    const mission = page.getByRole("region", { name: MISSION, exact: true });
    await expect(mission).toHaveAttribute("id", "top");
    expect(await page.$$eval(".landing-main > section", sections => sections.slice(0, 2).map(section => section.id))).toEqual(["top", "servomotor"]);
    await mission.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
    expect(Math.abs((await mission.boundingBox())!.y)).toBeLessThanOrEqual(1);
    const heading = mission.getByRole("heading", { level: 1, name: MISSION });
    const toggle = mission.getByRole("button", { name: "Play background video" });
    // The heading is on the first screen; on short screens the copy and button continue just below it.
    await expect(heading).toBeInViewport({ ratio: 1 });
    for (const element of [mission.locator(".opening-copy"), toggle]) {
      // Centred, not scrollIntoViewIfNeeded(): see expectReachable() on fractional edge alignment.
      await element.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
      await expect(element).toBeInViewport({ ratio: 1 });
    }
    const toggleBox = (await toggle.boundingBox())!;
    expect(Math.min(toggleBox.width, toggleBox.height)).toBeGreaterThanOrEqual(44);
    expect(await overlaps(toggle, mission.locator(".opening-copy"))).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Every visible piece of copy (outside the high-contrast Join button) is black, near-black or dark teal, with no text shadow.
    const looks = await page.$$eval(".landing-main > section :is(h1, h2, h3, p, li, a:not(.join-cta), label, legend, small, span)", nodes =>
      [...new Set(nodes.filter(node => node.getClientRects().length && (node as HTMLElement).innerText.trim()).map(node => `${getComputedStyle(node).color}|${getComputedStyle(node).textShadow}`))]);
    expect(looks).toContain("rgb(0, 0, 0)|none");
    for (const look of looks) expect(["rgb(0, 0, 0)|none", "rgb(0, 89, 79)|none", "rgb(51, 51, 51)|none", "rgb(68, 68, 68)|none"]).toContain(look);
    // Measured contrast over what is really behind the copy: the mission's canvas, the index, a
    // component's HUD or panel, the plan and the form's labels.
    for (const selector of ["#top h1", "#top .landing-statement", "#servomotor h2", "#servomotor .panel-summary", "#h-frame .panel-summary", "#plan h2", "#plan .plan-phases p", "#membership h2", "#membership .plan-phases p", "#join label[for=join-building]", "#join legend"]) {
      const copy = page.locator(selector).first();
      await copy.scrollIntoViewIfNeeded();
      // Lazy posters load once scrolled to; sections without images (plan, join) have nothing to wait for.
      const images = page.locator(selector.split(" ")[0]).locator("img");
      if (await images.count()) await images.evaluateAll(nodes => Promise.all(nodes.map(image => (image as HTMLImageElement).decode())));
      expect(await darkTextContrast(page, copy), `${viewport.width}x${viewport.height} ${selector}`).toBeGreaterThanOrEqual(4.5);
    }
    await mission.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
  });

/**
 * The mission's backdrop: the clip box, the contained frame drawn in it, the products band of that frame
 * (the encodes are blank white from y=520 of 800 landscape and y=992 of 1280 portrait, #487), the title and lead
 * over it, and whatever is painted over the clip (nothing since #482).
 */
const missionGeometry = (page: Page) =>
  page.locator("#top").evaluate(section => {
    const media = section.querySelector<HTMLElement>(".mission-media")!;
    const image = media.querySelector("img")!;
    const box = media.getBoundingClientRect();
    const drawn = image.getBoundingClientRect();
    const scale = Math.min(drawn.width / image.naturalWidth, drawn.height / image.naturalHeight);
    const frame = { left: drawn.left + (drawn.width - image.naturalWidth * scale) / 2, top: drawn.top, width: image.naturalWidth * scale, height: image.naturalHeight * scale };
    const portrait = image.naturalHeight > image.naturalWidth;
    const rect = (selector: string) => { const r = (selector ? section.querySelector(selector)! : section).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; };
    const fit = (element: Element) => [getComputedStyle(element).objectFit, getComputedStyle(element).objectPosition];
    return {
      src: new URL(image.currentSrc).pathname, natural: [image.naturalWidth, image.naturalHeight], portrait,
      section: rect(""), media: { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height, width: box.width }, frame,
      watched: rect("[data-slide-media]"),
      band: frame.height * (portrait ? 992 / 1280 : 520 / 800),
      heading: rect("h1"), lead: rect(".opening-copy"), toggle: rect("#video-playback"),
      fit: [fit(image), fit(media.querySelector("video")!)],
      wash: getComputedStyle(media, "::after").backgroundImage,
    };
  });

for (const viewport of LIGHT_VIEWPORTS)
  test(`the mission's title and lead frame its contained, moving component stage at ${viewport.width}x${viewport.height} (#480, #482)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const mission = page.locator("#top");
    await mission.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
    await mission.locator("img").evaluate((image: HTMLImageElement) => image.decode());
    const geometry = await missionGeometry(page);
    // The orientation's own poster: the 720x1280 portrait encode on portrait screens, 1280x800 otherwise.
    const portrait = viewport.height >= viewport.width;
    expect(geometry.src).toMatch(portrait ? /mission-components-4x-portrait\.jpg$/ : /mission-components-4x\.jpg$/);
    expect(geometry.natural).toEqual(portrait ? [720, 1280] : [1280, 800]);
    // Contained and top-aligned: never cropped at the sides, never wider than the page or taller than the screen.
    expect(geometry.fit).toEqual([["contain", "50% 0%"], ["contain", "50% 0%"]]);
    expect(geometry.frame.left).toBeGreaterThanOrEqual(-0.5);
    expect(geometry.frame.left + geometry.frame.width).toBeLessThanOrEqual(viewport.width + 0.5);
    // The clip is the section's backdrop (#482): it covers the whole section, edge to edge. The box the media
    // controller watches is exactly the frame's products band (the blank canvas below it is clipped), on screen.
    expect(Math.abs(geometry.media.top - geometry.section.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.media.height - geometry.section.height)).toBeLessThanOrEqual(1);
    expect(geometry.media.width).toBeGreaterThanOrEqual(viewport.width - 1);
    expect(Math.abs(geometry.watched.top - geometry.frame.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.watched.height - geometry.band)).toBeLessThanOrEqual(1.5);
    expect(geometry.watched.width).toBeGreaterThanOrEqual(viewport.width - 1);
    expect(geometry.watched.height).toBeLessThanOrEqual(viewport.height + 1);
    // Corners (#482): the heading in the top left and the lead in the bottom left, both lying over the
    // backdrop: the heading above the products, the lead on the frame's own blank white below them. Neither
    // covers a product, so nothing needs a wash.
    const edge = viewport.width > 760 ? viewport.width * 0.05 : 20;
    expect(Math.abs(geometry.heading.left - edge)).toBeLessThanOrEqual(1);
    expect(geometry.heading.top - geometry.section.top).toBeLessThanOrEqual(50);
    expect(geometry.heading.top).toBeGreaterThanOrEqual(geometry.media.top);
    expect(geometry.heading.bottom).toBeLessThanOrEqual(geometry.frame.top + 1);
    expect(Math.abs(geometry.lead.left - edge)).toBeLessThanOrEqual(1);
    expect(geometry.lead.top).toBeGreaterThanOrEqual(geometry.frame.top + geometry.band - 1);
    expect(geometry.lead.top).toBeLessThan(geometry.media.bottom);
    expect(geometry.section.bottom - geometry.lead.bottom).toBeLessThanOrEqual(24);
    // No wash of any kind over or around the clip.
    expect(geometry.wash).toBe("none");
    // The button sits in the bottom right, in a separate column from the copy.
    expect(Math.abs(geometry.toggle.right - (viewport.width - edge))).toBeLessThanOrEqual(1);
    expect(geometry.section.bottom - geometry.toggle.bottom).toBeCloseTo(20, 0);
    expect(await overlaps(page.locator("#video-playback"), mission.locator(".opening-copy"))).toBe(false);
    expect(await overlaps(page.locator("#video-playback"), mission.locator("h1"))).toBe(false);
    await expect(mission.locator("h1")).toBeInViewport({ ratio: 1 });
    for (const part of [geometry.heading, geometry.lead, geometry.toggle]) {
      expect(part.left).toBeGreaterThanOrEqual(0);
      expect(part.right).toBeLessThanOrEqual(viewport.width);
      expect(part.bottom).toBeLessThanOrEqual(geometry.section.bottom + 1);
    }
    // The mission is at least one viewport tall.
    expect(geometry.section.height).toBeGreaterThanOrEqual(viewport.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

test("the mission grows with large text and stays reachable at a short, keyboard height (#480)", async ({ page }) => {
  for (const viewport of [{ width: 390, height: 300 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const mission = page.locator("#top");
    await mission.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
    await mission.locator("img").evaluate((image: HTMLImageElement) => image.decode());
    const before = await missionGeometry(page);
    await page.addStyleTag({ content: "#top h1 { font-size: 64px !important; } #top .opening-copy { font-size: 36px !important; }" });
    const after = await missionGeometry(page);
    // Enlarged copy never resizes or crops the clip; the section grows instead, the products move below the
    // enlarged heading's real height, and the backdrop still covers the whole section.
    expect(after.frame.width).toBeCloseTo(before.frame.width, 0);
    expect(after.frame.height).toBeCloseTo(before.frame.height, 0);
    expect(after.watched.height).toBeCloseTo(before.watched.height, 0);
    expect(after.section.height).toBeGreaterThanOrEqual(before.section.height);
    expect(after.heading.top).toBeGreaterThanOrEqual(after.section.top);
    expect(after.heading.bottom).toBeLessThanOrEqual(after.frame.top + 1);
    expect(after.lead.top).toBeGreaterThanOrEqual(after.frame.top + after.band - 1);
    expect(Math.abs(after.media.height - after.section.height)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Nothing is clipped: the section is as tall as its copy and button, which never overlap.
    expect(await mission.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
    expect(after.lead.bottom).toBeLessThanOrEqual(after.section.bottom + 1);
    expect(await overlaps(page.locator("#video-playback"), page.locator("#top .opening-copy"))).toBe(false);
    expect(await overlaps(page.locator("#video-playback"), page.locator("#top h1"))).toBe(false);
    for (const selector of ["#top h1", "#top .opening-copy", "#video-playback"]) {
      const node = page.locator(selector);
      await node.evaluate(element => element.scrollIntoView({ block: "nearest", behavior: "instant" }));
      await expect(node).toBeInViewport();
    }
    // Enlarged copy stays readable on flat white backing and on the section's white ground.
    for (const selector of ["#top h1", "#top .landing-statement"]) {
      await page.locator(selector).evaluate(element => element.scrollIntoView({ block: "nearest", behavior: "instant" }));
      const visible = await page.locator(selector).evaluate(element => { const box = element.getBoundingClientRect(); return box.height <= innerHeight; });
      if (visible) expect(await darkTextContrast(page, page.locator(selector)), `${viewport.width}x${viewport.height} ${selector}`).toBeGreaterThanOrEqual(4.5);
    }
    await page.locator("#video-playback").focus();
    await expect(page.locator("#video-playback")).toBeFocused();
    expect(await page.locator("#video-playback").evaluate(node => getComputedStyle(node).outlineStyle)).toBe("solid");
  }
});

 test("the mission bookmark lands on the one gradient-free opening", async ({ page }) => {
 await page.goto("/#mission");
 await expect(page.locator("#top h1")).toBeInViewport();
 await expect(page.locator("#top [data-slide-media]")).toHaveCount(1);
 await expect(page.locator("#top video")).toHaveCount(1);
 await expect(page.locator("#top [data-media-toggle]")).toHaveCount(1);
 await expect(page.locator("section#mission")).toHaveCount(0);
 const washes = await page.locator("#top, #top *").evaluateAll(nodes => nodes.flatMap(n => [null, "::before", "::after"].map(p => getComputedStyle(n,p).backgroundImage)));
 expect(washes.some(s => s.includes("gradient("))).toBe(false);
 });

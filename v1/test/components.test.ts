import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { mediaFor, slides } from "../src/components-data.ts";
import { renderComponentScreens, renderHomepage } from "../src/components-markup.ts";
import { stops } from "../src/tour.ts";
import { NEAR_BUFFER, planMedia, setupSlideMedia, type MediaPolicy, type SlideMediaState } from "../src/slide-media.ts";
import { nextSlideIndex, resolveActiveSlideIndex } from "../src/slideshow.ts";

const publicFile = (path: string) => new URL(`../public/${path}`, import.meta.url);
const slide = (overrides: Partial<SlideMediaState> = {}): SlideMediaState => ({
  ratio: 0, near: false, distance: Infinity, loaded: false, lastActive: 0, choice: null, failed: false, ...overrides,
});
const policy = (overrides: Partial<MediaPolicy> = {}): MediaPolicy => ({ ...NEAR_BUFFER, autoplay: true, hidden: false, hint: -1, ...overrides });

test("all ten renders have slides: seven components, then three assemblies", () => {
  assert.deepEqual(slides.filter((entry) => entry.kind === "Component").map((entry) => entry.id), [
    "servomotor", "reducer", "ethercat-servo-drive", "industrial-camera", "industrial-fiber-laser", "ai-chips", "batteries",
  ]);
  assert.deepEqual(slides.filter((entry) => entry.kind === "Assembly").map((entry) => entry.id), ["rosie", "rosie-tasks", "h-frame"]);
  assert.equal(slides.at(-1)!.kind, "Assembly");
  for (const entry of slides) assert.ok(entry.summary.length < 300 && entry.parts.length >= 3, entry.id);
});

test("sources not on upstream main record their issues, the page links to no Blender files, and the new masters match their render record", () => {
  const upstream = Object.fromEntries(slides.filter((entry) => entry.branch !== "main").map((entry) => [entry.id, [entry.branch, entry.issue]]));
  assert.deepEqual(upstream, {
    "ethercat-servo-drive": ["codex/ethercat-servo-drive", "https://github.com/timcash/buildrobots/issues/8"],
    "ai-chips": ["uncommitted", "https://github.com/timcash/buildrobots/issues/9"],
    batteries: ["uncommitted", "https://github.com/timcash/buildrobots/issues/10"],
  });
  const html = renderComponentScreens();
  // The Blender sources stay provenance: no link, label or path to them reaches the page.
  assert.doesNotMatch(html, /Blender|github\.com|\.blend\b|\/blender\//i);
  assert.doesNotMatch(html, /panel-(parts|loop|source)|\b10\s*s loop/i);
  for (const entry of slides) {
    assert.ok(html.includes(entry.name) && html.includes(entry.headline) && html.includes(entry.story), entry.id);
  }
  assert.doesNotMatch(html, /class="details-link"|data-media-toggle/);
  // Hashes and sizes from the build-1 render record.
  assert.deepEqual([mediaFor("ai-chips").master.sha256, mediaFor("ai-chips").master.bytes], ["c6848999b3a94dce5dd38f4ac2f5817feab6512cc7ff1ac1a8a74b3fc0381fd9", 2186222]);
  assert.deepEqual([mediaFor("batteries").master.sha256, mediaFor("batteries").master.bytes], ["773c3edc7e0c301d042be601fefba235cd7e48978fc4ac25e1659e472475e487", 1209927]);
  for (const id of ["ai-chips", "batteries"] as const) {
    const { master } = mediaFor(id);
    assert.deepEqual([master.width, master.height, master.fps, master.duration], [1280, 1024, "24/1", 10]);
  }
});

test("the illustrative battery copy makes no rating, chemistry, safety or origin claims", () => {
  const battery = slides.find((entry) => entry.id === "batteries")!;
  const text = `${battery.name} ${battery.headline} ${battery.story} ${battery.summary} ${battery.parts.join(" ")}`;
  assert.match(text, /illustrative/i);
  assert.match(text, /not to scale/i);
  assert.doesNotMatch(text, /\d+\s*(V|Wh|kWh|Ah|mAh|A)\b|lithium|li-ion|lfp|nmc|certified|\bUL\b|safe|made in|american|u\.s\./i);
});

test("web renditions match the manifest and only the retained H-frame master is allowed in public/", () => {
  const expected = new Set<string>();
  for (const entry of slides) {
    const { master, renditions } = mediaFor(entry.id);
    assert.equal(master.codec, "h264");
    assert.equal(master.fps, "24/1");
    for (const [name, rendition] of Object.entries(renditions)) {
      const video = readFileSync(publicFile(rendition.video));
      const poster = readFileSync(publicFile(rendition.poster));
      // A Git LFS pointer instead of media would fail here before it could be deployed.
      assert.equal(video.subarray(4, 8).toString("latin1"), "ftyp", `${rendition.video} is not an MP4`);
      assert.deepEqual([...poster.subarray(0, 2)], [0xff, 0xd8], `${rendition.poster} is not a JPEG`);
      assert.equal(video.length, rendition.bytes);
      assert.equal(createHash("sha256").update(video).digest("hex"), rendition.sha256);
      // Fast start: the moov atom precedes the media data.
      assert.ok(video.indexOf("moov") < video.indexOf("mdat"), `${rendition.video} is not fast-start`);
      assert.equal(rendition.codec, "h264");
      assert.equal(rendition.fps, master.fps, "web encodes keep the source cadence");
      assert.ok(Math.abs(rendition.duration - master.duration) < 0.1);
      assert.ok(rendition.width <= (name === "small" ? 720 : 1280));
      if (name === "portrait") {
        assert.deepEqual([rendition.width, rendition.height], [720, 1280]);
        assert.ok(rendition.bytes < 2_500_000, `${rendition.video} stays within the mobile budget`);
      } else {
        assert.ok(Math.abs(rendition.width / rendition.height - master.width / master.height) < 0.02);
        assert.ok(rendition.bytes < master.bytes, `${rendition.video} is smaller than its master`);
      }
      assert.equal(poster.length, rendition.posterBytes);
      assert.equal(createHash("sha256").update(poster).digest("hex"), rendition.posterSha256, rendition.poster);
      expected.add(rendition.video.replace("media/", "")).add(rendition.poster.replace("media/", ""));
    }
  }
  const shipped = readdirSync(publicFile("media")).filter((name) => name.startsWith("component-"));
  assert.deepEqual(shipped.sort(), [...expected].sort());
  assert.ok(!readdirSync(publicFile("media")).some((name) => /-loop\.mp4$|\.gif$|\.blend$/.test(name) && name !== "h-frame-loop.mp4"));
});

test("the H-frame loop stays within its reviewed download budgets", () => {
  const { master, renditions } = mediaFor("h-frame");
  const shippedMaster = readFileSync(publicFile(master.path));
  assert.equal(shippedMaster.length, master.bytes);
  assert.equal(createHash("sha256").update(shippedMaster).digest("hex"), master.sha256);
  assert.ok(master.bytes <= 10 * 1024 * 1024, "master exceeds 10 MiB");
  assert.ok(renditions.small.bytes <= 2.5 * 1024 * 1024, "phone clip exceeds 2.5 MiB");
  assert.ok(renditions.large.bytes <= 4 * 1024 * 1024, "desktop clip exceeds 4 MiB");
});

test("the homepage is one story: opening, all ten component sections, plan, membership, then the join form with its H3 globe backdrop", () => {
  const html = renderHomepage(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  const sections = [...html.matchAll(/<section (?:class="[^"]*" )?id="([\w-]+)"/g)].map(([, id]) => id);
  assert.deepEqual(sections, ["top", ...slides.map((entry) => entry.id), "plan", "membership", "join"]);
  const join = html.slice(html.indexOf('<section id="join"'), html.indexOf("</section>", html.indexOf('<section id="join"')));
  assert.match(join, /class="join-globe-backdrop" data-h3-globe/);
  const membership = html.slice(html.indexOf('<section id="membership"'), html.indexOf("</section>", html.indexOf('<section id="membership"')));
  assert.match(membership, /\$1,000/);
  for (const db of ["Supply Chain", "Render", "Assembler", "Map", "Contracts", "Policy", "Workforce", "Mesh"]) {
    assert.ok(membership.includes(db), `membership missing ${db}`);
  }
  assert.doesNotMatch(membership, /south\s*bay|sbwib|el camino|cerro coso|techgrid|amr|gradient/i);
  assert.doesNotMatch(html, /<!-- component-/, "every marker is replaced");
  // The hero omits details and play/pause buttons; #components is anchored on the first component section.
  const hero = html.slice(html.indexOf('<section id="top"'), html.indexOf("</section>", html.indexOf('<section id="top"')));
  assert.doesNotMatch(hero, /class="details-link"|data-media-toggle|id="video-playback"/);
  assert.doesNotMatch(hero, /landing-components/);
  assert.doesNotMatch(html, /<section id="components"/);
  assert.match(html, /<span id="components" class="anchor-alias"><\/span>/);
  // Component anchors never collide with legacy tour bookmarks, which forward to /tour/.
  for (const id of [...sections, "components", "signup"]) assert.ok(!stops.some((stop) => stop.id === id), `${id} collides with a tour stop`);
});

test("all ten native mobile remakes use responsive posters and HTML HUDs", () => {
  const html = renderComponentScreens();
  for (const entry of slides) {
    const portrait = mediaFor(entry.id).renditions.portrait;
    assert.ok(portrait, `${entry.id} needs its native portrait`);
    assert.match(html, new RegExp(`data-portrait="/${portrait.video}"`));
    assert.match(html, new RegExp(`<source media="\\(max-aspect-ratio: 1/1\\)" srcset="/${portrait.poster}"`));
  }
});

test("every section owns its media in the page flow, with no fixed stage, and nothing loads eagerly", () => {
  const html = renderHomepage(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  // Nothing sits outside <main> but the join link and the script: no background stage of videos.
  const mainOpen = html.indexOf('<main class="landing-main"');
  const outside = html.slice(0, mainOpen) + html.slice(html.indexOf("</main>"));
  assert.doesNotMatch(outside, /<video|<img|data-slide-media/);
  assert.doesNotMatch(html, /stage-layer|landing-background|data-trigger/);
  const css = readFileSync(new URL("../src/home.css", import.meta.url), "utf8") + readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  for (const selector of [".render-media", ".render-frame", ".render-poster", ".hero-media", ".screen-render", ".mission-media", ".mission-frame", ".landing-opening"])
    for (const [, body] of css.matchAll(new RegExp(`(?:^|[},]\\s*)[^{}]*${selector.replace(".", "\\.")}[^{}]*\\{([^}]*)\\}`, "g")))
      assert.doesNotMatch(body, /position:\s*(fixed|sticky)/, `${selector} is fixed or sticky`);
  // The hero's clip is inside the hero section; each render is inside its own section, with no homepage play/pause buttons.
  const section = (id: string) => html.slice(html.indexOf(`id="${id}"`), html.indexOf("</section>", html.indexOf(`id="${id}"`)));
  assert.match(section("top"), /class="mission-frame" data-slide-media data-name="background" data-portrait="\/media\/mission-components-4x-portrait\.mp4" data-landscape="\/media\/mission-components-4x\.mp4"/);
  assert.doesNotMatch(section("top"), /data-media-toggle|id="video-playback"/);
  for (const entry of slides) {
    const own = section(entry.id);
    assert.equal(own.match(/data-slide-media/g)?.length, 1, entry.id);
    assert.equal(own.match(/<video /g)?.length, 1, entry.id);
    assert.equal(own.match(/data-media-toggle/g)?.length ?? 0, 0, entry.id);
    // The poster is a native lazy image, so it waits for its section and works without JavaScript.
    assert.match(own, new RegExp(`class="render-poster" src="/media/component-${entry.id}-small.jpg"[^>]*loading="lazy"`));
    assert.match(own, new RegExp(`data-name="${entry.name}" data-small="/media/component-${entry.id}-small.mp4" data-large="/media/component-${entry.id}-large.mp4"`));
  }
  assert.equal(section("top").match(/data-slide-media/g)?.length, 1);
  assert.match(section("top"), /<span id="mission" class="anchor-alias"><\/span>/);
  assert.doesNotMatch(html, /id="mission-playback"|data-name="mission"/);
  assert.equal(html.match(/<video /g)?.length, slides.length + 1);
  // No video anywhere has a source, autoplay or a preload other than none until the controller attaches one.
  assert.doesNotMatch(html, /<video[^>]*\s(src|autoplay)[=\s>]/);
  assert.doesNotMatch(html, /<source[^>]*type="video/);
  assert.equal(html.match(/<video [^>]*preload="none"/g)?.length, slides.length + 1);
  assert.doesNotMatch(html, /coming-next|Coming next|In progress|still being modeled/i);
});

test("the combined opening states an aim with one high-priority responsive poster", () => {
  const html = renderHomepage(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  const mission = html.slice(html.indexOf('<section id="top"'), html.indexOf("</section>", html.indexOf('<section id="top"')));
  assert.match(mission, /aria-labelledby="site-title"/);
  assert.match(mission, /<h1 id="site-title" class="corner-title"[^>]*>Build Robots<\/h1>/);
  const text = mission.replace(/<[^>]+>/g, " ");
  // An aspiration: nothing says the parts are already made here, and nothing is promised or signed up for.
  assert.doesNotMatch(text, /made in|already|are built|we build|guarantee|commit|pledge|newsletter|subscribe|consent|updates|blender/i);
  assert.match(text, /manufacturers, toolmakers, suppliers, and system integrators/i);
  assert.match(text, /modular robot components/i);
  assert.match(text, /national and state robotics policy/i);
  assert.doesNotMatch(mission, /github\.com|\.blend\b/);
  assert.doesNotMatch(mission, /class="details-link"|data-media-toggle/);
  // The poster is a native lazy image with no raised priority; only the hero's poster is high priority.
  assert.match(mission, /<source media="\(max-aspect-ratio: 1\/1\)" srcset="\/media\/mission-components-4x-portrait\.jpg"/);
  assert.match(mission, /<img src="\/media\/mission-components-4x\.jpg" alt="" decoding="async" fetchpriority="high" \/>/);
  assert.doesNotMatch(mission, /loading="lazy"/);
  assert.equal(html.match(/fetchpriority="high"/g)?.length, 1);
  // The clip is encoded at 4x; nothing speeds it up again in the browser.
  for (const file of ["../src/slide-media.ts", "../src/home-page.ts", "../index.html"]) assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /playbackRate|defaultPlaybackRate/, file);
});

// Reads the pixel size from a baseline or progressive JPEG's start-of-frame marker.
function jpegSize(bytes: Buffer) {
  for (let offset = 2; offset < bytes.length; ) {
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xc2) return [bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5)];
    offset += 2 + length;
  }
  return [0, 0];
}

test("the mission clips and posters are real fast-start MP4s and JPEGs within the media budgets (#487)", () => {
  const manifest = JSON.parse(readFileSync(new URL("../src/data/mission-media.json", import.meta.url), "utf8"));
  assert.deepEqual([manifest.fps, manifest.frames, manifest.duration, manifest.sourceSpeed, manifest.posterFrame], [24, 414, 17.25, 4, 30]);
  assert.deepEqual(Object.keys(manifest.variants).sort(), ["landscape", "portrait"]);
  // The decoded-pixel QA record for exactly these bytes (framing-487/validate.py).
  const qa = JSON.parse(readFileSync(new URL("../../blender/framing-487/provenance/validation.json", import.meta.url), "utf8"));
  // Budgets stay explicit here; the manifest must not loosen them. Portrait/landscape 4/5.5 MiB.
  const budgets: Record<string, number> = { portrait: 4, landscape: 5.5 };
  for (const [layout, variant] of Object.entries(manifest.variants) as [string, { video: {path: string; bytes: number; sha256: string}; poster: {path: string; bytes: number; sha256: string}; width: number; height: number; productsBandEnd: number; budgetMiB: number }][]) {
    const clip = readFileSync(publicFile(variant.video.path));
    const still = readFileSync(publicFile(variant.poster.path));
    // A Git LFS pointer instead of media would fail here before it could be deployed.
    assert.equal(clip.subarray(4, 8).toString("latin1"), "ftyp", `${variant.video.path} is not an MP4`);
    assert.ok(clip.indexOf("moov") < clip.indexOf("mdat"), `${variant.video.path} is not fast-start`);
    assert.equal(variant.budgetMiB, budgets[layout], `${layout} budget`);
    assert.ok(clip.length <= budgets[layout] * 1024 * 1024, `${variant.video.path} exceeds ${budgets[layout]} MiB`);
    assert.deepEqual([...still.subarray(0, 2)], [0xff, 0xd8], `${variant.poster.path} is not a JPEG`);
    for (const item of [variant.video, variant.poster]) {
      const bytes = readFileSync(publicFile(item.path));
      assert.equal(bytes.length, item.bytes, item.path);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), item.sha256, item.path);
    }
    // The installed bytes are the ones that passed full-decode QA, with no held pose clipped.
    assert.equal(qa[layout].status, "PASS");
    assert.equal(qa[layout].videoSha256, variant.video.sha256, `${layout} QA describes other video bytes`);
    assert.equal(qa[layout].posterSha256, variant.poster.sha256, `${layout} QA describes another poster`);
    assert.deepEqual([qa[layout].decodedFrames, qa[layout].heldPixelClipping, qa[layout].productsBandEnd], [414, 0, variant.productsBandEnd]);
    assert.deepEqual(qa[layout].dimensions, [variant.width, variant.height]);
  }
  assert.deepEqual([manifest.variants.portrait.productsBandEnd, manifest.variants.landscape.productsBandEnd], [992, 520]);
  assert.deepEqual(jpegSize(readFileSync(publicFile("media/mission-components-4x-portrait.jpg"))), [720, 1280]);
  assert.deepEqual(jpegSize(readFileSync(publicFile("media/mission-components-4x.jpg"))), [1280, 800]);
});

test("the watched media is the mission's products band, the mobile component canvas or the desktop component picture", () => {
  const css = readFileSync(new URL("../src/home.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const rule = (selector: string) => css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
  // The backdrop covers the whole section behind both corners, on white. It is a subgrid of the section, so
  // the picture is placed in the row after the title's real height, never from an estimate of it.
  assert.match(rule(".mission-media,\n.render-media"), /grid-row: 1 \/ -1;\s*grid-column: 1 \/ -1;\s*z-index: -1;\s*display: grid;\s*grid-template-rows: subgrid;\s*grid-template-columns: subgrid;[\s\S]*background: #fff;/);
  assert.match(rule(".mission-frame"), /grid-row: 2;/);
  // Desktop landscape: the watched box is the picture at its own aspect ratio.
  assert.match(css, /\.render-frame \{\s*grid-row: 2;[\s\S]*height: min\(var\(--frame-h\), 100cqw \/ var\(--ar\)\);\s*aspect-ratio: var\(--ar\);/);
  // The mission's watched box is the products band (77.5% portrait, 65% landscape, matching the encodes'
  // productsBandEnd 992/1280 and 520/800); the blank canvas is clipped.
  assert.match(rule(".mission-frame"), /height: calc\(var\(--frame-h\) \* var\(--safe\)\);/);
  assert.match(rule(".landing-opening"), /--safe: 0\.775;/);
  assert.match(css, /\.landing-opening \{ --safe: 0\.65;/);
  // #487: the band, not the whole canvas, fits between the title and copy, with a 42svh minimum band in
  // portrait; large desktops never enlarge the 1280x800 encode past max(1.25x, the #482 whole-frame fit).
  assert.match(rule(".landing-opening"), /--frame-h: min\(177\.7778vw, max\(calc\(42svh \/ var\(--safe\)\), calc\(\(100svh - var\(--title-room\) - var\(--copy-room\)\) \/ var\(--safe\)\)\)\);/);
  assert.match(css, /\.landing-opening \{ --safe: 0\.65;[^}]*--frame-h: min\(62\.5vw, max\(1000px, calc\(100svh - var\(--title-room\)\)\), max\(70svh, /);
  assert.match(rule(".mission-frame"), /align-self: center;\s*justify-self: center;/);
  assert.match(rule(".mission-frame img,\n.mission-frame video"), /height: var\(--frame-h\);\s*object-fit: contain;\s*object-position: center top;/);
  assert.match(rule(".render-poster,\n.render-frame video"), /inset: 0;\s*width: 100%;\s*height: 100%;\s*object-fit: contain;/);
  // Every viewport keeps component renders centered in flow with object-fit: contain (never cover-cropped).
  assert.doesNotMatch(css, /object-fit:\s*cover/);
  assert.match(css, /\.screen-render \.render-frame \{[^}]*align-self: center;\s*justify-self: center;/);
  // At least one viewport tall (with a 100vh fallback), on white.
  assert.match(rule(".backdrop-section"), /min-height: 100vh;\s*min-height: 100svh;[\s\S]*background: #fff;/);
  assert.doesNotMatch(css, /--ground|#ebebeb/i);
});

test("every section puts its title top left and its other text bottom left, with no gradient on a light section (#485)", () => {
  const html = renderHomepage(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  const section = (id: string) => html.slice(html.indexOf(`id="${id}"`), html.indexOf("</section>", html.indexOf(`id="${id}"`)));
  assert.doesNotMatch(html, /<a\b[^>]*>[^<]*skip/i);
  assert.match(html, /href="#join">Join the trade group<\/a>/);
  // A real, visible heading in every section, marked as its corner title; none is visually hidden.
  for (const id of ["top", ...slides.map((entry) => entry.id), "plan", "membership", "join"]) {
    assert.match(section(id), /<(h1|h2) id="[\w-]+-title" class="corner-title"(?: data-content-key="[^"]+")?>/, id);
    assert.doesNotMatch(section(id), /<h[12][^>]*class="[^"]*sr-only/, id);
  }
  // Components: the title first, then the render, then bottom-left copy in reading order (no details or play/pause buttons).
  for (const entry of slides) {
    const own = section(entry.id);
    const order = ["<h2 ", "data-slide-media", 'class="panel corner-copy"'].map((marker) => own.indexOf(marker));
    assert.deepEqual([...order].sort((a, b) => a - b), order, entry.id);
    assert.ok(order.every((at) => at >= 0), entry.id);
    assert.doesNotMatch(own, /class="details-link"|data-media-toggle/, entry.id);
    assert.doesNotMatch(own.slice(own.indexOf('class="panel corner-copy"')), /<h2/, entry.id);
  }
  // The mission and every component have their clip as a backdrop section.
  for (const id of ["top", ...slides.map((entry) => entry.id)]) assert.match(html, new RegExp(`<section (id="${id}" class="[^"]*\\bbackdrop-section\\b|class="[^"]*\\bbackdrop-section\\b[^"]*" id="${id}")`), id);
  // The hero's button is in the hero (not inside the clip box), so it can sit in the bottom-right corner.
  assert.doesNotMatch(html.slice(html.indexOf('class="mission-frame"'), html.indexOf("</div>", html.indexOf('class="mission-frame"'))), /data-media-toggle/);
  // No gradient anywhere in the homepage stylesheet; in the shared stylesheet, the homepage's only
  // gradients are the dark hero's shading.
  const home = readFileSync(new URL("../src/home.css", import.meta.url), "utf8");
  assert.doesNotMatch(home, /gradient\(|mask(-image)?\s*:|backdrop-filter\s*:|blur\(/);
  const shared = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const landing = shared.slice(shared.indexOf(".landing-page {"));
  const rules = [...landing.matchAll(/([^{}]+)\{([^{}]*gradient\([^{}]*)\}/g)].map(([, selector]) => selector.trim());
  assert.deepEqual(rules, []);
  assert.doesNotMatch(landing, /mask(-image)?\s*:|backdrop-filter\s*:|blur\(/);
});

test("the rendered homepage and /components/ page say nothing about Blender, in text, labels or metadata (#473)", () => {
  for (const page of ["../index.html", "../components/index.html"]) {
    const html = renderHomepage(readFileSync(new URL(page, import.meta.url), "utf8"));
    assert.doesNotMatch(html, /blender/i, page);
    assert.doesNotMatch(html, /cutaways of the components|the parts the Build Robots group wants to build/i, page);
  }
});

test("the old /components/ page forwards to the homepage and links every section without JavaScript", () => {
  const html = renderHomepage(readFileSync(new URL("../components/index.html", import.meta.url), "utf8"));
  assert.match(html, /<html lang="en" data-forward="components">/);
  assert.deepEqual([...html.matchAll(/href="\.\.\/#([\w-]+)"/g)].map(([, id]) => id), ["components", ...slides.map((entry) => entry.id)]);
  const signup = readFileSync(new URL("../signup/index.html", import.meta.url), "utf8");
  assert.match(signup, /<html lang="en" data-forward="join">/);
  assert.match(signup, /href="\.\.\/#join"/);
  assert.doesNotMatch(signup, /newsletter|updates|agree|consent/i);
});

test("the media plan loads the active slide, prefetches near ones into free slots and plays one", () => {
  const states = [slide({ ratio: 1, near: true, distance: 0 }), slide({ near: true, distance: 800 }), slide({ distance: 1600 }), slide({ distance: 2400 })];
  assert.deepEqual(planMedia(states, policy()), { active: 0, load: [0, 1], unload: [], play: 0 });
  // Not playing yet until the source is attached in the same pass.
  assert.equal(planMedia(states, policy({ hidden: true })).play, -1);
  assert.deepEqual(planMedia(states, policy({ hidden: true })).load, []);
  // Nothing loads or plays below the activation threshold.
  assert.deepEqual(planMedia([slide({ ratio: 0.3, near: true, distance: 300 })], policy({ loadOn: "active" })), { active: -1, load: [], unload: [], play: -1 });
});

test("reduced motion, data saving and blocked autoplay wait for an explicit play", () => {
  const states = [slide({ ratio: 1, near: true, distance: 0 }), slide({ near: true, distance: 800 })];
  assert.deepEqual(planMedia(states, policy({ autoplay: false })), { active: 0, load: [], unload: [], play: -1 });
  states[0].choice = "play";
  assert.deepEqual(planMedia(states, policy({ autoplay: false })), { active: 0, load: [0], unload: [], play: 0 });
  // An explicit pause stays paused but keeps its source.
  const paused = [slide({ ratio: 1, near: true, distance: 0, loaded: true, choice: "pause", lastActive: 1 })];
  assert.deepEqual(planMedia(paused, policy()), { active: 0, load: [], unload: [], play: -1 });
});

test("the active slide displaces the least recently viewed source; prefetch never displaces a viewed one", () => {
  const states = [
    slide({ loaded: true, lastActive: 3 }),
    slide({ loaded: true, lastActive: 1 }),
    slide({ loaded: true, lastActive: 2 }),
    slide({ ratio: 1, near: true, distance: 0 }),
    slide({ near: true, distance: 800 }),
  ];
  assert.deepEqual(planMedia(states, policy()), { active: 3, load: [3], unload: [1], play: 3 });
  // A never-viewed prefetch far away is the first to go, and is replaced by a near one.
  const prefetched = [slide({ loaded: true, lastActive: 0, distance: 3000 }), slide({ ratio: 1, near: true, distance: 0, loaded: true, lastActive: 5 }), slide({ loaded: true, lastActive: 4, distance: 900 }), slide({ near: true, distance: 800 })];
  assert.deepEqual(planMedia(prefetched, policy()), { active: 1, load: [3], unload: [0], play: 1 });
});

test("active-only unloading detaches everything that is not active", () => {
  const states = [slide({ loaded: true, lastActive: 1 }), slide({ ratio: 0.9, near: true, distance: 10 })];
  assert.deepEqual(planMedia(states, policy({ maxLoaded: 1, loadOn: "active", unloadInactive: true })), { active: 1, load: [1], unload: [0], play: 1 });
});

test("of two partly visible renders the one more in view plays, and the playing one holds down to a quarter", () => {
  // Scrolling down: the servomotor render leaves the top while the reducer render enters at the bottom.
  const pair = (top: number, bottom: number) => [slide({ ratio: top, near: true, distance: 400, loaded: true, lastActive: 1 }), slide({ ratio: bottom, near: true, distance: 400, loaded: true })];
  assert.equal(planMedia(pair(0.7, 0.3), policy()).play, 0);
  // Neither is half in view: the playing one keeps playing above a quarter, so the clip does not flicker.
  assert.equal(planMedia(pair(0.4, 0.45), policy({ current: 0 })).play, 0);
  // ...but a render that was not playing needs half its picture in view to start.
  assert.equal(planMedia(pair(0.4, 0.45), policy({ current: -1 })).play, -1);
  // The other render is more in view and over half: it takes over.
  assert.equal(planMedia(pair(0.3, 0.6), policy({ current: 0 })).play, 1);
  // Below a quarter the playing render stops even with nothing else in view: copy below an off-screen video plays nothing.
  assert.deepEqual(planMedia(pair(0.2, 0), policy({ current: 0 })), { active: -1, load: [], unload: [], play: -1 });
  assert.equal(planMedia(pair(0, 0), policy({ current: 0 })).play, -1);
  // Two short renders both whole on a tall screen: the one nearer the reading line, or the one already playing.
  const both = [slide({ ratio: 1, near: true, distance: 190, loaded: true }), slide({ ratio: 1, near: true, distance: 350, loaded: true })];
  assert.equal(planMedia(both, policy()).play, 0);
  assert.equal(planMedia(both, policy({ current: 1 })).play, 1);
  // A clip the visitor paused does not hold the tie: the other whole render plays.
  both[1].choice = "pause";
  assert.equal(planMedia(both, policy({ current: 1 })).play, 0);
});

test("opt-in unloadFar releases inactive sources outside the preload margin; the default keeps them", () => {
  const states = [slide({ loaded: true, lastActive: 2 }), slide({ loaded: true, near: true, distance: 900, lastActive: 1 }), slide({ ratio: 1, near: true, distance: 0, loaded: true, lastActive: 3 })];
  assert.deepEqual(planMedia(states, policy()), { active: 2, load: [], unload: [], play: 2 });
  assert.deepEqual(planMedia(states, policy({ unloadFar: true })), { active: 2, load: [], unload: [0], play: 2 });
  // The active slide is never released, even if it is not marked near.
  assert.deepEqual(planMedia([slide({ ratio: 1, loaded: true })], policy({ unloadFar: true })).unload, []);
});

test("failed media is unloaded and a pressed slide wins while visible", () => {
  const failed = [slide({ ratio: 1, near: true, distance: 0, loaded: true, failed: true })];
  assert.deepEqual(planMedia(failed, policy()), { active: 0, load: [], unload: [0], play: -1 });
  const two = [slide({ ratio: 0.9, near: true, distance: 50 }), slide({ ratio: 0.3, near: true, distance: 400, choice: "play" })];
  assert.equal(planMedia(two, policy({ hint: 1 })).play, 1);
  assert.equal(planMedia(two, policy()).play, 0);
});

// Minimal DOM stand-ins for setupSlideMedia: real EventTargets, recorded source and attribute writes.
class Attributes extends EventTarget {
  attributes = new Map<string, string>();
  writes = 0;
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.writes++; this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
}
class FakeVideo extends Attributes {
  paused = true; muted = false; preload = "none"; sources = 0; plays = 0;
  nextPlay: () => Promise<void> = () => Promise.resolve();
  set src(value: string) { this.sources++; this.setAttribute("src", value); }
  load() {}
  play() { this.plays++; this.paused = false; return this.nextPlay(); }
  pause() { this.paused = true; }
}
// The figure is a render box in its section, like the homepage's; its button is in the section's copy,
// and its video is shown at `shown` CSS pixels (width x height).
function fakePage({ shown = [390, 312] } = {}) {
  const video = Object.assign(new FakeVideo(), { clientWidth: shown[0], clientHeight: shown[1] });
  const button = new Attributes();
  const section = { querySelector: () => button };
  let top = 100;
  const figure = Object.assign(new Attributes(), {
    dataset: { name: "Servomotor", small: "/s.mp4", large: "/l.mp4", ar: "1.25" } as Record<string, string>,
    clientWidth: shown[0],
    getBoundingClientRect: () => ({ top, height: shown[1] }),
    closest: () => section,
    querySelector: (selector: string) => (selector === "video" ? video : null),
  });
  const observers: { callback: (entries: object[]) => void; disconnected: boolean }[] = [];
  const queries: EventTarget[] = [];
  const page = new EventTarget();
  const globals = {
    document: Object.assign(new EventTarget(), { hidden: false }),
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
    innerHeight: 800,
    getComputedStyle: () => ({ objectFit: "contain" }),
    matchMedia: () => { const query = Object.assign(new EventTarget(), { matches: false }); queries.push(query); return query; },
    IntersectionObserver: class {
      record: (typeof observers)[number];
      constructor(callback: (entries: object[]) => void) { observers.push((this.record = { callback, disconnected: false })); }
      observe() {}
      disconnect() { this.record.disconnected = true; }
    },
  };
  Object.assign(globalThis, globals);
  // Every observer reports the render box fully on screen or gone, as a scroll would, and the box moves with it.
  const report = (isIntersecting: boolean) => observers.forEach(({ callback }) => callback([{ target: figure, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 }]));
  const scrollIntoView = () => ((top = 100), report(true));
  const scrollAway = () => ((top = -2000), report(false));
  const restore = () => { for (const name of Object.keys(globals)) delete (globalThis as Record<string, unknown>)[name]; };
  return { video, button, figure, observers, queries, page, document: globals.document, scrollIntoView, scrollAway, restore, root: { querySelectorAll: () => [figure] } };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a render plays while its own box is in view, and its section's button pauses and resumes it", async () => {
  const page = fakePage();
  try {
    const teardown = setupSlideMedia(page.root as unknown as ParentNode, { settleMs: 0 });
    assert.equal(page.button.getAttribute("aria-label"), "Play Servomotor video");
    page.scrollIntoView();
    await settle();
    assert.deepEqual([page.video.sources, page.video.plays], [1, 1]);
    // A 390 px phone shows the render at 390 px: the small rendition.
    assert.equal(page.video.getAttribute("src"), "/s.mp4");
    assert.equal(page.button.getAttribute("aria-label"), "Pause Servomotor video");
    // The box leaving the screen pauses the clip in the same pass.
    page.scrollAway();
    await settle();
    assert.equal(page.video.paused, true);
    page.scrollIntoView();
    await settle();
    assert.equal(page.video.paused, false);
    page.button.dispatchEvent(new Event("click"));
    assert.equal(page.video.paused, true);
    assert.equal(page.button.getAttribute("aria-label"), "Play Servomotor video");
    // Leaving and coming back keeps the visitor's pause.
    page.scrollAway();
    await settle();
    page.scrollIntoView();
    await settle();
    assert.equal(page.video.paused, true);
    page.button.dispatchEvent(new Event("click"));
    assert.equal(page.video.paused, false);
    assert.equal(page.video.sources, 1, "the source was kept, not reloaded");
    teardown();
  } finally {
    page.restore();
  }
  // A desktop shows the same render at 822 px: the large rendition.
  const wide = fakePage({ shown: [822, 658] });
  try {
    const teardown = setupSlideMedia(wide.root as unknown as ParentNode, { settleMs: 0 });
    wide.scrollIntoView();
    await settle();
    assert.equal(wide.video.getAttribute("src"), "/l.mp4");
    teardown();
  } finally {
    wide.restore();
  }
});

test("portrait selection rotates back to a sized landscape source and preserves a visitor pause", async () => {
  const page = fakePage();
  try {
    page.figure.dataset.portrait = "/portrait.mp4";
    const controller = setupSlideMedia(page.root as unknown as ParentNode, { settleMs: 0 });
    const orientation = page.queries[2] as EventTarget & { matches: boolean };
    orientation.matches = true;
    page.scrollIntoView();
    await settle();
    assert.equal(page.video.getAttribute("src"), "/portrait.mp4");
    page.button.dispatchEvent(new Event("click"));
    assert.equal(page.video.paused, true);
    orientation.matches = false;
    orientation.dispatchEvent(new Event("change"));
    await settle();
    assert.equal(page.video.getAttribute("src"), "/s.mp4");
    assert.equal(page.video.paused, true);
    orientation.matches = true;
    orientation.dispatchEvent(new Event("change"));
    await settle();
    assert.equal(page.video.getAttribute("src"), "/portrait.mp4");
    assert.equal(page.video.paused, true);
    controller();
  } finally { page.restore(); }
});

test("a render that a fast scroll only passes through attaches nothing; one that stays attaches once settled", async () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const page = fakePage();
  try {
    const teardown = setupSlideMedia(page.root as unknown as ParentNode, { settleMs: 120 });
    // Through the centre line and gone again within the settle time: no download, no decoder.
    page.scrollIntoView();
    await wait(40);
    page.scrollAway();
    await wait(200);
    assert.deepEqual([page.video.sources, page.video.plays], [0, 0]);
    // Staying active attaches and plays after the settle time, once.
    page.scrollIntoView();
    await wait(40);
    assert.equal(page.video.sources, 0);
    await wait(150);
    assert.deepEqual([page.video.sources, page.video.plays], [1, 1]);
    // Coming back to a clip that is still attached resumes at once, without waiting.
    page.scrollAway();
    await settle();
    assert.equal(page.video.paused, true);
    page.scrollIntoView();
    await settle();
    assert.equal(page.video.paused, false);
    assert.equal(page.video.sources, 1);
    // A pending settle timer cannot attach anything after teardown.
    teardown();
  } finally {
    page.restore();
  }
  const pending = fakePage();
  try {
    const teardown = setupSlideMedia(pending.root as unknown as ParentNode, { settleMs: 60 });
    pending.scrollIntoView();
    await settle();
    teardown();
    await wait(120);
    assert.deepEqual([pending.video.sources, pending.video.plays], [0, 0]);
  } finally {
    pending.restore();
  }
});

test("a stale near-observer entry after an anchor jump cannot preload a distant clip", async () => {
  const page = fakePage();
  try {
    const controller = setupSlideMedia(page.root as unknown as ParentNode, { settleMs: 0 });
    page.scrollAway();
    // This entry describes the pre-jump layout; the current figure is far away.
    page.observers[0].callback([{ target: page.figure, isIntersecting: true, intersectionRatio: 1 }]);
    await settle();
    assert.equal(page.video.sources, 0);
    assert.equal(page.video.plays, 0);
    controller();
  } finally { page.restore(); }
});

test("autoplayAllowed gates automatic playback, and refresh re-reads it synchronously", async () => {
  const page = fakePage();
  try {
    let allowed = false;
    const controller = setupSlideMedia(page.root as unknown as ParentNode, { autoplayAllowed: () => allowed });
    page.scrollIntoView();
    await settle();
    // A page-wide pause: nothing loads or plays on its own.
    assert.deepEqual([page.video.sources, page.video.plays], [0, 0]);
    // Lifting it plays the clip in view within the same call, as a click handler needs.
    allowed = true;
    controller.refresh();
    assert.deepEqual([page.video.sources, page.video.plays, page.video.paused], [1, 1, false]);
    // Pausing the page again stops it at once and keeps the source.
    allowed = false;
    controller.refresh();
    assert.deepEqual([page.video.paused, page.video.sources], [true, 1]);
    controller();
  } finally {
    page.restore();
  }
});

test("refresh(false) keeps per-clip choices, refresh(true) clears them, and refresh after teardown does nothing", async () => {
  const page = fakePage();
  try {
    const controller = setupSlideMedia(page.root as unknown as ParentNode, { settleMs: 0 });
    page.scrollIntoView();
    await settle();
    assert.equal(page.video.paused, false);
    page.button.dispatchEvent(new Event("click"));
    assert.equal(page.video.paused, true);
    controller.refresh(false);
    assert.equal(page.video.paused, true, "the visitor's pause survives refresh(false)");
    controller.refresh(true);
    assert.equal(page.video.paused, false, "refresh(true) forgets the pause and autoplay resumes");
    controller();
    const plays = page.video.plays;
    controller.refresh(true);
    assert.equal(page.video.plays, plays);
    assert.equal(page.video.getAttribute("src"), null);
  } finally {
    page.restore();
  }
});

test("teardown cancels queued work and later button, media and page events", async () => {
  const page = fakePage();
  try {
    const teardown = setupSlideMedia(page.root as unknown as ParentNode);
    // Visibility queues a reconcile; teardown runs before that microtask.
    page.scrollIntoView();
    teardown();
    teardown();
    await settle();
    assert.equal(page.video.sources, 0, "queued work attached a source after teardown");
    assert.equal(page.video.plays, 0, "queued work played after teardown");
    assert.ok(page.observers.every((observer) => observer.disconnected));
    const writes = page.figure.writes + page.button.writes;
    page.button.dispatchEvent(new Event("click"));
    for (const type of ["error", "playing", "pause", "loadeddata"]) page.video.dispatchEvent(new Event(type));
    page.document.dispatchEvent(new Event("visibilitychange"));
    page.page.dispatchEvent(new Event("pageshow"));
    page.queries.forEach((query) => query.dispatchEvent(new Event("change")));
    page.scrollIntoView();
    await settle();
    assert.deepEqual([page.video.sources, page.video.plays], [0, 0]);
    assert.equal(page.figure.writes + page.button.writes, writes, "an old listener still rendered");
    assert.equal(page.figure.dataset.ready, undefined);
  } finally {
    page.restore();
  }
});

test("a play still pending at teardown cannot change the disposed slide", async () => {
  const page = fakePage();
  try {
    let reject!: (error: Error) => void;
    page.video.nextPlay = () => new Promise((_, fail) => (reject = fail));
    const teardown = setupSlideMedia(page.root as unknown as ParentNode, { settleMs: 0 });
    page.scrollIntoView();
    await settle();
    // The live controller loads and starts the visible slide.
    assert.deepEqual([page.video.sources, page.video.plays], [1, 1]);
    assert.equal(page.figure.getAttribute("data-media"), "playing");
    teardown();
    assert.equal(page.video.getAttribute("src"), null, "teardown releases the source");
    const writes = page.figure.writes + page.button.writes;
    reject(new DOMException("blocked", "NotAllowedError"));
    await settle();
    page.button.dispatchEvent(new Event("click"));
    await settle();
    assert.deepEqual([page.video.sources, page.video.plays], [1, 1]);
    assert.equal(page.figure.writes + page.button.writes, writes);
  } finally {
    page.restore();
  }
});

test("random scrolling never exceeds the buffer or plays more than the active slide", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const states = Array.from({ length: 8 }, () => slide());
  for (let step = 1; step < 2000; step++) {
    const position = random() * 8;
    states.forEach((state, index) => {
      const offset = Math.abs(index + 0.5 - position);
      state.ratio = offset < 0.5 ? 1 - offset : 0;
      state.near = offset < 1.5;
      state.distance = offset * 800;
      if (random() < 0.02) state.choice = random() < 0.5 ? "pause" : null;
    });
    const config = policy({ hidden: random() < 0.05, autoplay: random() > 0.1 });
    const plan = planMedia(states, config);
    for (const index of plan.unload) states[index].loaded = false;
    for (const index of plan.load) states[index].loaded = true;
    if (plan.active >= 0) states[plan.active].lastActive = step;
    assert.ok(states.filter((state) => state.loaded).length <= config.maxLoaded);
    assert.ok(plan.play === -1 || (plan.play === plan.active && states[plan.play].loaded));
    if (config.hidden) assert.equal(plan.play, -1);
  }
});

test("two videos in one section each keep their own play button", async () => {
  const page = fakePage();
  try {
    const own = (name: string) => {
      const video = Object.assign(new FakeVideo(), { clientWidth: 390, clientHeight: 312 });
      const button = new Attributes();
      const figure = Object.assign(new Attributes(), {
        dataset: { name, small: `/${name}-s.mp4`, large: `/${name}-l.mp4`, ar: "1.25" } as Record<string, string>,
        clientWidth: 390,
        getBoundingClientRect: () => ({ top: 100, height: 312 }),
        // The section's first button belongs to the other video.
        closest: () => ({ querySelector: () => page.button }),
        querySelector: (selector: string) => (selector === "video" ? video : selector === "[data-media-toggle]" ? button : null),
      });
      return { video, button, figure };
    };
    const first = own("First"), second = own("Second");
    const controller = setupSlideMedia({ querySelectorAll: () => [first.figure, second.figure] } as unknown as ParentNode, { settleMs: 0 });
    for (const { callback } of page.observers) callback([first.figure, second.figure].map((target) => ({ target, isIntersecting: true, intersectionRatio: 1 })));
    second.button.dispatchEvent(new Event("click"));
    await Promise.resolve();
    assert.equal(second.video.plays, 1, "the second button plays the second video");
    assert.equal(first.video.plays, 0);
    assert.match(second.button.getAttribute("aria-label")!, /Second/);
    assert.equal(page.button.writes, 0, "the section's first button is not wired to either");
    controller();
  } finally {
    page.restore();
  }
});

test("slideshow deck helpers clamp indices, pick the dominant slide, and the 14-slide story covers every core pillar", () => {
  assert.equal(nextSlideIndex(0, -1, 14), 0);
  assert.equal(nextSlideIndex(0, 1, 14), 1);
  assert.equal(nextSlideIndex(13, 1, 14), 13);
  assert.equal(nextSlideIndex(5, -2, 14), 3);

  assert.equal(
    resolveActiveSlideIndex(
      [
        { top: -700, height: 800 },
        { top: 100, height: 800 },
        { top: 900, height: 800 },
      ],
      800,
    ),
    1,
  );
  assert.equal(
    resolveActiveSlideIndex(
      [
        { top: 0, height: 800 },
        { top: 800, height: 800 },
      ],
      800,
    ),
    0,
  );

  const html = renderHomepage(readFileSync(new URL("../index.html", import.meta.url), "utf8"));
  const text = html.replace(/<[^>]+>/g, " ");
  for (const theme of [
    /modular/i,
    /national and state/i,
    /standards/i,
    /system integrat/i,
    /workforce/i,
    /tooling/i,
    /supply chain/i,
    /markets/i,
  ]) {
    assert.match(text, theme, `homepage slideshow story missing theme ${theme}`);
  }
  assert.equal(html.match(/data-slide-chapter="/g)?.length, 14, "all 14 slides declare a chapter");
  assert.equal(html.match(/class="slide-collab-link" href="#join"/g)?.length, 12, "slides 02-13 invite visitors to collaborate on the database");
  assert.match(html, /class="top-join-cta" href="#join" data-slide-join>Join Trade Group<\/a>/);
  const homeCss = readFileSync(new URL("../src/home.css", import.meta.url), "utf8");
  assert.match(homeCss, /\.top-join-cta \{[^}]*position: fixed;[^}]*top: var\(--edge-top, 20px\);[^}]*right: var\(--edge-right, 20px\);[^}]*background: #9e3f39;/);
});

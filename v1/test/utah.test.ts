import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { slides } from "../src/components-data.ts";
import robotics from "../src/data/robotics-summary.json" with { type: "json" };
import { INSTALLS, components, funding, metrics, partsOf, risks, roles, routeCounts, sources, stages, timeline } from "../src/utah-data.ts";
import { renderParts, renderTable, renderUtahPage, routeSentence } from "../src/utah-markup.ts";
import worker, { type Env } from "../worker/index.ts";

const file = (path: string) => new URL(`../${path}`, import.meta.url);
const template = readFileSync(file("utah/index.html"), "utf8");
const page = renderUtahPage(template);
const text = page.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code))).replace(/\s+/g, " ");

test("five components carry 100 parts: 39 made in Utah, 49 bought in the U.S., 12 added later", () => {
  assert.deepEqual(components.map((component) => component.key), ["servomotor", "reducer", "drive", "laser", "camera"]);
  for (const component of components) {
    assert.equal(partsOf(component).length, 20, component.key);
    assert.equal(component.groups.length, 2, component.key);
    assert.ok(slides.some((slide) => slide.id === component.slide), component.slide);
  }
  const all = components.flatMap(partsOf);
  assert.equal(new Set(all.map(([name]) => name)).size, 100);
  assert.deepEqual(routeCounts(all), { L: 39, U: 49, E: 12 });
  assert.deepEqual(components.map((component) => Object.values(routeCounts(partsOf(component)))), [[8, 11, 1], [9, 7, 4], [6, 14, 0], [7, 7, 6], [9, 10, 1]]);
  assert.equal(routeSentence(components[2]), "Of its 20 parts, 6 are made or integrated in Utah, 14 come from U.S. suppliers.");
  assert.equal(routeSentence(components[0]), "Of its 20 parts, 8 are made or integrated in Utah, 11 come from U.S. suppliers and 1 is added later.");
});

test("the installation figures are the IFR summary's", () => {
  const { china_installations, us_installations, world_installations } = robotics.statistics;
  assert.deepEqual(INSTALLS, { china: china_installations, us: us_installations, world: world_installations });
  assert.match(page, /<dd>295,045<\/dd>/);
  assert.match(page, /<dd>34,168<\/dd>/);
  assert.match(page, /<dd>54%<\/dd>/);
});

test("the page is whole before any script: every marker filled, one h1, every section titled", () => {
  assert.doesNotMatch(page, /<!-- utah:/);
  assert.equal(page.match(/<h1[ >]/g)?.length, 1);
  assert.match(page, /<h1 id="top-title" class="corner-title">Robotics in Utah<\/h1>/);
  const ids = [...page.matchAll(/<section[^>]* id="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["top", "moment", "dependence", "components", "servomotor", "reducer", "drive", "laser", "camera",
    "stages", "policy", "pipeline", "roles", "funding", "metrics", "timeline", "risks", "parts", "open", "sources"]);
  for (const id of ids) assert.ok(page.includes(`aria-labelledby="${id}-title"`) && page.includes(`id="${id}-title"`), id);
  // Every in-page link lands on something.
  for (const [, target] of page.matchAll(/href="#([^"]+)"/g)) assert.ok(page.includes(`id="${target}"`), target);
});

test("the policy is all there: stages and gates, roles, funding, measures, dates, risks and sources", () => {
  assert.equal(stages.length, 5);
  for (const stage of stages) assert.ok(text.includes(stage.name) && text.includes(stage.gate), stage.name);
  assert.equal(page.match(/<strong>Gate \d<\/strong>/g)?.length, 4);
  for (const row of [...roles, ...funding, ...metrics, ...timeline, ...risks]) for (const cell of row) assert.ok(text.includes(cell), cell);
  for (const [name] of components.flatMap(partsOf)) assert.ok(text.includes(name), name);
  for (const [label, href] of sources) {
    assert.ok(text.includes(label), label);
    assert.match(href, /^https:\/\//);
  }
  assert.match(text, /noon on January 29, 2027/);
  assert.match(text, /Proposed policy\. No funding, site, buyer or agency commitment exists yet\./);
});

test("the case for acting now is on the page", () => {
  for (const phrase of [
    "Utah has the opportunity to lead the nation", "As if aliens had landed", "Mathematics now comes from computers",
    "solve the leading problems in science", "Scientists do not fully understand it", "Data centers are where it is made",
    "the singularity", "civil supply chain", "What would happen if they decided not to sell?",
  ]) assert.ok(text.includes(phrase), phrase);
});

test("nothing on the page comes from or mentions a slide deck", () => {
  assert.doesNotMatch(page, /google|pptx|\/api\/utah|utah-media/i);
  assert.doesNotMatch(text, /slides?\b|\bdeck\b|presentation|rosie|blender/i);
  for (const name of ["src/utah-deck.ts", "src/utah-art.ts", "src/utah-motion.ts", "src/data/utah-deck.json", "worker/utah.ts", "scripts/utah-media"])
    assert.equal(existsSync(file(name)), false, name);
});

test("six video sections reuse the homepage renders, and every file they name is published", () => {
  const frames = [...page.matchAll(/<div class="render-frame" data-slide-media data-name="([^"]+)"([^>]*)>/g)];
  assert.deepEqual(frames.map((frame) => frame[1]), ["H-frame welding cell", "Servomotor", "Strain-wave reducer", "EtherCAT servo drive", "Industrial fiber laser", "Industrial camera"]);
  const media = new Set([...page.matchAll(/"\/(media\/[^" ]+\.(?:mp4|jpg))/g)].map((match) => match[1]));
  assert.ok(media.size >= 6 * 5);
  for (const path of media) assert.ok(existsSync(file(`public/${path}`)), path);
  assert.equal(page.match(/data-media-toggle/g)?.length, 6);
  for (const component of components) assert.ok(page.includes(`href="#parts-${component.key}" aria-label="Details: ${component.name} parts"`), component.key);
  // A base path (the tailnet preview) prefixes media and the home link.
  const based = renderUtahPage(template, "/buildrobots/v1/");
  assert.ok(based.includes(`data-large="/buildrobots/v1/media/component-h-frame-large.mp4"`));
  assert.ok(based.includes(`<a class="utah-home" href="/buildrobots/v1/">`));
});

test("tables label every cell for the stacked phone layout, and parts are numbered 1 to 100", () => {
  const table = renderTable("Example", ["Risk", "Guardrail"], [["A <b>", "B & C"]]);
  assert.ok(table.includes(`<th scope="row">A &#60;b&#62;</th><td data-label="Guardrail">B &#38; C</td>`));
  assert.equal(page.match(/<table class="utah-table"/g)?.length, 6);
  const parts = renderParts();
  assert.deepEqual([...parts.matchAll(/<ol start="(\d+)">/g)].map((match) => Number(match[1])), [1, 11, 21, 31, 41, 51, 61, 71, 81, 91]);
  assert.equal(parts.match(/<li>/g)?.length, 100);
  assert.equal(parts.match(/data-route="L"/g)?.length, 39);
});

test("the Worker no longer renders /utah/: it is a static page, and the old API is gone", async () => {
  const env = { ASSETS: { fetch: async (request: Request) => new Response(`asset ${new URL(request.url).pathname}`) } } as unknown as Env;
  assert.equal(await (await worker.fetch(new Request("https://buildrobots.us/utah/"), env)).text(), "asset /utah/");
  assert.equal((await worker.fetch(new Request("https://buildrobots.us/api/utah"), env)).status, 404);
  const wrangler = readFileSync(file("wrangler.toml"), "utf8");
  assert.match(wrangler, /run_worker_first = (true|\[[\s\S]*"\/api\/\*"[\s\S]*\])/);
  assert.doesNotMatch(wrangler, /utah/);
  assert.doesNotMatch(readFileSync(file("public/_headers"), "utf8"), /utah/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { componentNodes, reservedComponentSlugs } from "../src/component-details-data.ts";
import { mediaFor, slides } from "../src/components-data.ts";
import { renderDetailPage } from "../src/component-details-markup.ts";

test("every component reaches terminal material sources through an acyclic, fully connected catalog", () => {
  const visited = new Set<string>();
  const active = new Set<string>();
  function walk(slug: string) {
    assert.match(slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(!active.has(slug), `cycle at ${slug}`);
    if (visited.has(slug)) return;
    const node = componentNodes.get(slug);
    assert.ok(node, `missing ${slug}`);
    assert.equal(new Set(node.children).size, node.children.length, `duplicate child of ${slug}`);
    if (node.children.length === 0) assert.match(node.kind, /^(Ore|Mineral|Feedstock)$/);
    else assert.doesNotMatch(node.kind, /^(Ore|Mineral|Feedstock)$/);
    active.add(slug);
    for (const child of node.children) walk(child);
    active.delete(slug);
    visited.add(slug);
  }
  for (const slide of slides) {
    const node = componentNodes.get(slide.id);
    assert.ok(node);
    assert.deepEqual(node.children.map((slug) => componentNodes.get(slug)?.name), slide.parts);
    walk(slide.id);
  }
  assert.equal(visited.size, componentNodes.size);
  assert.equal(componentNodes.size, 85);
  assert.ok(componentNodes.get("copper")?.children.includes("chalcopyrite"));
  for (const invalid of ["missing", "constructor", "__proto__", "ServoMotor", "servomotor/extra", "%73ervomotor", ...reservedComponentSlugs])
    assert.equal(componentNodes.has(invalid), false, invalid);
});

test("material entries keep grades and compounds distinct (review #490)", () => {
  const node = (slug: string) => componentNodes.get(slug)!;
  // Electrical steel takes metallurgical-grade ferrosilicon smelted from quartz, never the semiconductor-grade entry.
  assert.deepEqual(node("electrical-steel").children, ["iron", "ferrosilicon"]);
  assert.equal(node("ferrosilicon").kind, "Alloy");
  assert.ok(node("ferrosilicon").children.includes("quartz"));
  assert.doesNotMatch(node("ferrosilicon").summary, /semiconductor-grade silicon is/i);
  assert.match(node("silicon").summary, /Semiconductor-grade/);
  const siliconParents = [...componentNodes].filter(([, entry]) => entry.children.includes("silicon")).map(([id]) => id);
  assert.deepEqual(siliconParents.sort(), ["accelerator", "bms", "control-board", "encoder", "global-shutter-cmos", "memory", "processing-board", "three-phase-inverter"]);
  // Air is mostly nitrogen, not pure N₂; lithium and ytterbium are used as compounds, not as metal.
  assert.equal(node("air").sourceLabel, "About 78% N₂");
  assert.match(node("lithium").summary, /compounds such as lithium carbonate or hydroxide, not as metal/);
  assert.match(node("ytterbium").summary, /ions in glass rather than as metal/);
});

test("only a detail page's hero poster loads eagerly at high priority", () => {
  const template = "<main><!-- detail:main --></main>";
  const posters = (slug: string) => renderDetailPage(template, slug).match(/<img class="render-poster"[^>]*>/g) ?? [];
  const [hero = ""] = posters("servomotor");
  assert.match(hero, /loading="eager" fetchpriority="high"/);
  assert.doesNotMatch(hero, /loading="lazy"/);
  // Elbow has no render of its own; its three related renders are below the fold and stay lazy.
  const related = posters("elbow");
  assert.equal(related.length, 3);
  for (const poster of related) {
    assert.match(poster, /loading="lazy"/);
    assert.doesNotMatch(poster, /fetchpriority/);
  }
});

test("static detail markup shows a hero, real child links and only the matching render", () => {
  const template = "<title><!-- detail:title --></title><main><!-- detail:main --></main>";
  const root = renderDetailPage(template, "servomotor", "/buildrobots/v1/");
  assert.match(root, /<h1[^>]*>Servomotor<\/h1>/);
  assert.ok(root.includes(`/buildrobots/v1/${mediaFor("servomotor").renditions.portrait!.video}`));
  assert.match(root, /class="details-link" href="\/buildrobots\/v1\/components\/stator\/"[^>]*><svg class="icon-details"/);
  assert.equal(root.match(/<video\b/g)?.length, 1);
  assert.match(root, /Illustrative/);
  const material = renderDetailPage(template, "copper");
  assert.match(material, /<h1[^>]*>Copper<\/h1>/);
  assert.match(material, /href="\/components\/chalcopyrite\/"/);
  assert.doesNotMatch(material, /<video\b|data-media-toggle|\.mp4/);
  const ore = renderDetailPage(template, "chalcopyrite");
  assert.match(ore, /<h1[^>]*>Chalcopyrite<\/h1>/);
  assert.doesNotMatch(ore, /class="details-link"|<h2\b|<video\b/);
  assert.match(renderDetailPage(template, "<invalid>"), /<h1[^>]*>Page not found<\/h1>/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { layers, stops, sites, defaultStopIndex, indexForHash, routeForHash } from "../src/tour.ts";
import { statSync } from "node:fs";
import components from "../src/models/data/component-drawings.json" with { type: "json" };

test("preserves every layer and all 22 Deploy Robotic tour stops", () => {
  assert.deepEqual(layers, [
    "Globe",
    "Country",
    "State",
    "City",
    "Site",
    "Container",
    "Component",
  ]);
  assert.deepEqual(
    stops.map((stop) => stop.id),
    [
      "welcome",
      "china",
      "power",
      "sites",
      "california-state",
      "site-selection",
      "factory-scale",
      "power-container",
      "supply-power-generator",
      "local-ai",
      "supply-ai-chip",
      "playback",
      "navigate",
      "servos",
      "supply-servo-motor",
      "gears",
      "links",
      "supply-servo-drive",
      "cameras",
      "supply-industrial-camera",
      "lasers",
      "supply-fiber-laser",
    ],
  );
  assert.deepEqual(
    [...new Set(stops.map((stop) => stop.layer))],
    [1, 2, 3, 4, 5, 6, 7],
  );
  for (const stop of stops)
    assert.ok(stop.title && stop.subtitle && stop.detail);
});
test("retains all seven source regions and exact component assets", () => {
  assert.equal(sites.length, 7);
  for (const entry of components.drawings) {
    assert.equal(
      statSync(new URL(`../public${entry.model.url}`, import.meta.url)).size,
      entry.model.bytes,
    );
    assert.ok(stops.some((stop) => stop.focus === entry.slug));
  }
});
test("deep links resolve deterministically, including unknown fragments", () => {
  stops.forEach((stop, index) =>
    assert.equal(indexForHash(`#${stop.id}`), index),
  );
  assert.equal(indexForHash("#unknown"), defaultStopIndex);
  assert.equal(indexForHash(""), defaultStopIndex);
  assert.equal(routeForHash("").stop.id, "navigate");
  assert.equal(routeForHash("").stop.focus, "controls");
});
test("site deep links use their own copy and resume from the matching layer", () => {
  for (const site of sites) {
    const route = routeForHash(`#site/${site.id}`);
    assert.equal(route.stop.title, site.label);
    assert.equal(route.site, site);
    assert.equal(route.stop.layer, "map" in site ? 4 : 3);
    assert.equal(stops[route.index].layer, route.stop.layer);
    assert.ok(!route.stop.detail.includes("47"));
    assert.equal(stops[route.index + 1].layer, route.stop.layer + 1);
  }
});

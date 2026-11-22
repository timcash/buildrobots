import { test } from "node:test";
import assert from "node:assert/strict";
import { cellToBoundary, latLngToCell } from "h3-js";
import { cellGeometry, clippingPlanes, surface, GLOBE_RADIUS, LAND_RADIUS } from "../src/globe-geometry.ts";
import { nodePulseState, pickWeightedCell } from "../src/h3-globe.ts";

test("draws cell perimeters without the internal triangle spokes", () => {
  const cell = latLngToCell(37, -100, 3);
  const boundary = cellToBoundary(cell);
  const geometry = cellGeometry([cell], LAND_RADIUS);
  const edges = geometry.outline.getAttribute("position");
  assert.equal(edges.count, boundary.length * 2);
  assert.equal(geometry.fill.getAttribute("position").count, boundary.length * 3);
  for (let i = 0; i < edges.count; i++) {
    const index = i % 2 === 0 ? i / 2 : (Math.floor(i / 2) + 1) % boundary.length;
    const [lat, lng] = boundary[index];
    const expected = surface(lat, lng, LAND_RADIUS);
    assert.ok(Math.hypot(edges.getX(i) - expected.x, edges.getY(i) - expected.y, edges.getZ(i) - expected.z) < 0.000001);
  }
  geometry.fill.dispose();
  geometry.outline.dispose();
});

test("keeps globe overlays separated in the depth buffer while allowing close-up views", () => {
  const { near, far } = clippingPlanes(9.4);
  const depth = (distance: number) => far / (far - near) - far * near / ((far - near) * distance);
  const depthSteps = (depth(9.4 - GLOBE_RADIUS) - depth(9.4 - LAND_RADIUS)) * (2 ** 24 - 1);
  assert.ok(depthSteps > 64, "land must not compete with the ocean for a depth value");
  assert.ok(clippingPlanes(0.018).near < 0.001, "city maps must not be clipped");
  assert.ok(clippingPlanes(0.18).near < 0.01, "small CAD components must remain visible");
});

test("H3 globe node pulse fades in, blinks across cycles, and fades away cleanly", () => {
  const start = nodePulseState(0, 3);
  const midPeak = nodePulseState(0.5, 3);
  const midTrough = nodePulseState(1 / 3, 3);
  const end = nodePulseState(1, 3);
  assert.equal(start.envelope, 0);
  assert.equal(start.dotOpacity, 0);
  assert.equal(start.cellOpacity, 0);
  assert.equal(end.envelope, 0);
  assert.equal(end.dotOpacity, 0);
  assert.equal(end.cellOpacity, 0);
  assert.equal(midPeak.envelope, 1);
  assert.ok(midPeak.dotOpacity > midTrough.dotOpacity, "blinking node should oscillate in brightness");
  assert.ok(midPeak.cellOpacity > midTrough.cellOpacity, "blinking H3 cell should oscillate in opacity");
  assert.ok(midPeak.ringScale > 0.7 && midPeak.ringOpacity >= 0);
});

test("H3 globe cell picker avoids currently active cells when alternatives exist", () => {
  const cells = ["cell-a", "cell-b", "cell-c"];
  const active = new Set(["cell-a", "cell-b"]);
  let step = 0;
  const seq = [0.9, 0.0, 0.35, 0.75];
  const picked = pickWeightedCell(cells, [], active, () => seq[step++ % seq.length]!);
  assert.equal(picked, "cell-c");
});

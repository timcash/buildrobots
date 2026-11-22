import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { createDrawingPart, setDrawingMode } from "../src/line-drawing.ts";
import { mountInsideCabinet } from "../src/component-placement.ts";

test("closed parts have silhouettes and crease edges without solid colored fills", () => {
  const part = createDrawingPart(new T.Mesh(new T.BoxGeometry()));
  setDrawingMode(part, "detail");
  assert.equal(part.edge.geometry.getAttribute("position").count, 24);
  assert.ok(part.outline?.visible);
  assert.equal(part.surface.colorWrite, false);
  assert.equal(part.surface.depthWrite, true);
  setDrawingMode(part, "context");
  assert.equal(part.surface.depthWrite, false, "context housings must not hide the internals");
  assert.equal(part.outline!.visible, false, "context must not become a solid silhouette shell");
  setDrawingMode(part, "hidden");
  assert.equal(part.mesh.visible, false);
});

test("open panels and enclosure cutaways never fill over internal parts", () => {
  const panel = createDrawingPart(new T.Mesh(new T.PlaneGeometry()));
  assert.equal(panel.outline, undefined);
  const housing = new T.Mesh(new T.BoxGeometry());
  housing.userData.cutawayHousing = true;
  const part = createDrawingPart(housing);
  setDrawingMode(part, "detail");
  assert.equal(part.surface.depthWrite, false);
  assert.equal(part.outline!.visible, false);
  assert.ok(part.edge.material.opacity > 0);
});

test("the EtherCAT drive stays inside the catalog cabinet through repeated mounting", () => {
  const module = new T.Group();
  module.position.x = 7.3;
  const cabinet = new T.Mesh(new T.BoxGeometry(0.305, 1.524, 0.914).translate(-2.35, 1.42, -0.216));
  module.add(cabinet);
  const drive = new T.Group();
  drive.add(new T.Mesh(new T.BoxGeometry(0.09, 0.28, 0.262)));
  assert.equal(mountInsideCabinet(drive, cabinet), true);
  assert.equal(drive.parent, cabinet);
  const before = new T.Box3().setFromObject(drive).getCenter(new T.Vector3());
  assert.equal(mountInsideCabinet(drive, cabinet), true);
  const after = new T.Box3().setFromObject(drive).getCenter(new T.Vector3());
  assert.ok(before.distanceTo(after) < 0.000001);
});

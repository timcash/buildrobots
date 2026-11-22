import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import * as T from "three";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("blender/web-model.json", root), "utf8"));
const bytes = readFileSync(new URL(`public/${manifest.file}`, root));
const jsonLength = bytes.readUInt32LE(12);
const gltf = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
const binaryStart = 20 + jsonLength + 8;
function floats(index: number): number[] {
  const a = gltf.accessors[index], view = gltf.bufferViews[a.bufferView];
  assert.equal(a.componentType, 5126);
  const components = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type as "SCALAR" | "VEC3" | "VEC4"];
  assert.ok(components);
  return Array.from({ length: a.count * components }, (_, i) => bytes.readFloatLE(binaryStart + view.byteOffset + (a.byteOffset || 0) + i * 4));
}

test("the browser model is the verified Blender export with its original MIG head", () => {
  assert.equal(bytes.readUInt32LE(0), 0x46546c67);
  assert.equal(bytes.length, manifest.bytes);
  assert.ok(bytes.length < 25 * 1024 * 1024, "model fits Cloudflare's asset size limit");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.sha256);
  const source = readFileSync(new URL(manifest.source, root));
  assert.equal(createHash("sha256").update(source).digest("hex"), manifest.source_sha256);
  assert.equal(gltf.animations.length, 1);
  assert.equal(gltf.scenes.length, 1);
  assert.ok(gltf.buffers.every((buffer: { uri?: string }) => !buffer.uri));
  const head = gltf.nodes.findIndex((node: { name?: string }) => node.name?.startsWith("MIG welding head"));
  const flange = gltf.nodes.find((node: { extras?: Record<string, string> }) => node.extras?.["Cycle channel"] === "W:flange");
  assert.ok(head >= 0 && flange.children.includes(head), "welding head remains attached to the animated flange");
});

test("every exported motion channel closes at the exact AMR full-loop duration", () => {
  const animation = gltf.animations[0];
  assert.ok(animation.channels.length >= 90, "arms, clamps, gripper, parts, beads and arc are animated");
  for (const sampler of animation.samplers) {
    const times = floats(sampler.input);
    assert.equal(times[0], 0);
    assert.ok(Math.abs(times.at(-1)! - manifest.loop_seconds) < 0.0001);
  }
  for (const channel of animation.channels) {
    const sampler = animation.samplers[channel.sampler];
    const output = floats(sampler.output);
    const count = channel.target.path === "rotation" ? 4 : 3;
    for (let i = 0; i < count; i++) {
      assert.ok(Math.abs(output[i] - output[output.length - count + i]) < 0.0001,
        `loop discontinuity: ${gltf.nodes[channel.target.node].name} ${channel.target.path}`);
    }
  }
});

test("Three.js matches AMR's production planner on both arms and loops to the first pose", () => {
  const nodes: T.Group[] = gltf.nodes.map((node: { name?: string; translation?: number[]; rotation?: number[]; scale?: number[] }) => {
    const object = new T.Group();
    object.name = node.name || "";
    if (node.translation) object.position.fromArray(node.translation);
    if (node.rotation) object.quaternion.fromArray(node.rotation);
    if (node.scale) object.scale.fromArray(node.scale);
    return object;
  });
  gltf.nodes.forEach((node: { children?: number[] }, i: number) => node.children?.forEach(child => nodes[i].add(nodes[child])));
  const model = new T.Group();
  gltf.scenes[0].nodes.forEach((i: number) => model.add(nodes[i]));
  const animation = gltf.animations[0];
  const tracks = animation.channels.map((channel: { sampler: number; target: { node: number; path: string } }) => {
    const sampler = animation.samplers[channel.sampler];
    const property = { translation: "position", rotation: "quaternion", scale: "scale" }[channel.target.path];
    const Track = channel.target.path === "rotation" ? T.QuaternionKeyframeTrack : T.VectorKeyframeTrack;
    return new Track(`${nodes[channel.target.node].uuid}.${property}`, floats(sampler.input), floats(sampler.output),
      sampler.interpolation === "STEP" ? T.InterpolateDiscrete : T.InterpolateLinear);
  });
  const duration = floats(animation.samplers[0].input).at(-1)!;
  const mixer = new T.AnimationMixer(model);
  mixer.clipAction(new T.AnimationClip("production", duration, tracks)).play();
  const pose = (time: number) => {
    mixer.setTime(time);
    model.updateMatrixWorld(true);
    return ["W:flange", "L:flange"].map(key => {
      const i = gltf.nodes.findIndex((node: { extras?: Record<string, string> }) => node.extras?.["Cycle channel"] === key);
      return new T.Vector3().setFromMatrixPosition(nodes[i].matrixWorld);
    });
  };
  const start = pose(0), moving = pose(12), loop = pose(duration);
  for (let i = 0; i < 2; i++) {
    assert.ok(start[i].distanceTo(moving[i]) > 0.01, "each arm must move");
    assert.ok(start[i].distanceTo(loop[i]) < 0.0001, "each arm must loop seamlessly");
  }
  const cycle = createRequire(import.meta.url)("../blender/reference/wm-cycle.cjs");
  const plan = cycle.plan(), at = cycle.makeState(plan);
  assert.ok(Math.abs(plan.T - duration) < 0.0001);
  for (const frame of [0, 144, 288, 576, 864, 1105, 1326, 1658, 1989, 2210]) {
    const seconds = frame * manifest.loop_seconds / 2211;
    const state = at(seconds), actual = pose(seconds);
    for (const [i, robot, joints] of [[0, cycle.WELDER, state.qW], [1, cycle.LOADER, state.qL]]) {
      const point = cycle.linkFrames(robot, joints).at(-1).t;
      // The planner and Blender use millimeters/Z-up; glTF uses meters/Y-up.
      const expected = new T.Vector3(point[0], point[2], -point[1]).multiplyScalar(0.001);
      assert.ok(actual[i].distanceTo(expected) < 0.0001,
        `arm ${i} differs from AMR at ${seconds.toFixed(3)}s: ${actual[i].distanceTo(expected)}m`);
    }
  }
});

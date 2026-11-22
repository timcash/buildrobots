import * as THREE from 'three';
import manifest from './data/component-drawings.json' with { type: 'json' };

// The component tour's CAD: cad/build.py tessellates each part coarsely and writes one
// binary per component, 16-bit positions quantized to the model's bounding box followed
// by 16-bit triangle indices, part by part. The manifest says where each part's slice
// starts, what the part does, and where its callout points.

export type ComponentEntry = (typeof manifest.drawings)[number];
export type ModelPart = ComponentEntry['model']['parts'][number];
export const componentEntries: ComponentEntry[] = manifest.drawings;

/** Decodes one component binary into a geometry per part, in CAD coordinates (Z up). */
export function decodeParts(buffer: ArrayBuffer, model: ComponentEntry['model']) {
  return decode(buffer, model, model.parts).map((geometry, i) => ({ part: model.parts[i], geometry }));
}

/** Geometry the tour draws without a callout (shafts, cabinets, lens glass). */
export function decodeExtras(buffer: ArrayBuffer, model: ComponentEntry['model']) {
  return decode(buffer, model, model.extras);
}

type Range = { vertices: number[]; indices: number[] };
function decode(buffer: ArrayBuffer, model: ComponentEntry['model'], slices: readonly Range[]) {
  const all: Range[] = [...model.parts, ...model.extras];
  const vertexTotal = all.reduce((sum, part) => sum + part.vertices[1], 0);
  const indexTotal = all.reduce((sum, part) => sum + part.indices[1], 0);
  if (buffer.byteLength !== vertexTotal * 6 + indexTotal * 2) throw new Error(`Model size ${buffer.byteLength} does not match its manifest`);
  const quantized = new Int16Array(buffer, 0, vertexTotal * 3);
  const indices = new Uint16Array(buffer, vertexTotal * 6, indexTotal);
  const span = model.max.map((max, axis) => (max - model.min[axis]) / 65535);
  return slices.map(part => {
    const [vStart, vCount] = part.vertices, [iStart, iCount] = part.indices;
    const positions = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount * 3; i++) {
      const axis = i % 3;
      positions[i] = model.min[axis] + (quantized[vStart * 3 + i] + 32768) * span[axis];
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices.slice(iStart, iStart + iCount), 1));
    geometry.computeBoundingSphere();
    return geometry;
  });
}

/**
 * The camera direction the drawings use (matplotlib elevation/azimuth in CAD Z-up
 * coordinates), converted to the tour's Y-up world.
 */
export function viewDirection(view: { elev: number; azim: number }) {
  const e = THREE.MathUtils.degToRad(view.elev), a = THREE.MathUtils.degToRad(view.azim);
  const x = Math.cos(e) * Math.cos(a), y = Math.cos(e) * Math.sin(a), z = Math.sin(e);
  return new THREE.Vector3(x, z, -y).normalize();
}

/** CAD Z-up to three.js Y-up: a quarter turn about X. */
export const zUpToYUp = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** Slide id in the URL hash: power_generator -> power-generator. */
export const slideId = (entry: { slug: string }) => entry.slug.replace(/_/g, '-');

export function indexFromHash(hash: string) {
  const at = componentEntries.findIndex(entry => `#${slideId(entry)}` === hash);
  return at < 0 ? 0 : at;
}

/** "1. Power generators" from the map heading id "1-power-generators". */
export function sectionName(entry: ComponentEntry) {
  const [number, ...words] = entry.heading.split('-');
  const text = words.join(' ').replace('ethercat', 'EtherCAT').replace(/^ai /, 'AI ');
  return `${number}. ${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

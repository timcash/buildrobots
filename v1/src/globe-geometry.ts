import * as T from "three";
import { cellToBoundary } from "h3-js";

export const GLOBE_RADIUS = 3;
export const LAND_RADIUS = GLOBE_RADIUS * 1.003;
export const surface = (lat: number, lng: number, radius = GLOBE_RADIUS) => {
  const phi = T.MathUtils.degToRad(lat);
  const theta = T.MathUtils.degToRad(-lng);
  return new T.Vector3(
    Math.cos(phi) * Math.cos(theta), Math.sin(phi), Math.cos(phi) * Math.sin(theta),
  ).multiplyScalar(radius);
};

/** Fill triangles stay inside each H3 cell; outlines contain only its perimeter. */
export function cellGeometry(ids: readonly string[], radius: number) {
  const faces: number[] = [];
  const edges: number[] = [];
  for (const id of ids) {
    const ring = cellToBoundary(id).map(([lat, lng]) => surface(lat, lng, radius));
    const center = ring.reduce((sum, point) => sum.add(point), new T.Vector3())
      .normalize().multiplyScalar(radius);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      faces.push(...center.toArray(), ...a.toArray(), ...b.toArray());
      edges.push(...a.toArray(), ...b.toArray());
    }
  }
  return {
    fill: new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(faces, 3)),
    outline: new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(edges, 3)),
  };
}

/** Preserve depth precision from the globe down to a close-up of a tiny servo. */
export function clippingPlanes(distance: number) {
  return { near: Math.max(0.00001, distance * 0.01), far: Math.max(200, distance * 4) };
}

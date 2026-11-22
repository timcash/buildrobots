import * as T from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

const RED = 0xc51920;
const edges = new WeakMap<T.BufferGeometry, T.BufferGeometry>();
const shells = new WeakMap<T.BufferGeometry, T.BufferGeometry | null>();
export const outlineResolution = new T.Vector2(1, 1);

class OutlineMaterial extends T.MeshBasicMaterial {
  constructor() {
    super({ color: RED, side: T.BackSide, toneMapped: false });
    this.onBeforeCompile = (shader) => {
      shader.uniforms.outlineResolution = { value: outlineResolution };
      shader.vertexShader = "uniform vec2 outlineResolution;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
         vec4 direction = projectionMatrix * vec4(normalize(normalMatrix * normal), 0.0);
         gl_Position.xy += direction.xy / max(length(direction.xy), 1e-6)
           * 2.4 / outlineResolution * gl_Position.w;`,
      );
    };
  }
  override customProgramCacheKey() { return "buildrobots-line-outline"; }
}

function silhouette(geometry: T.BufferGeometry) {
  if (shells.has(geometry)) return shells.get(geometry)!;
  const count = geometry.index?.count ?? geometry.getAttribute("position").count;
  let result: T.BufferGeometry | null = null;
  if (count <= 24000 * 3) {
    const source = new T.BufferGeometry().setAttribute("position", geometry.getAttribute("position"));
    if (geometry.index) source.setIndex(geometry.index);
    const welded = mergeVertices(source, 0.0001);
    const index = welded.index!;
    const uses = new Map<string, number>();
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      for (const [from, to] of [[a, b], [b, c], [c, a]]) {
        const key = `${Math.min(from, to)}:${Math.max(from, to)}`;
        uses.set(key, (uses.get(key) ?? 0) + 1);
      }
    }
    if ([...uses.values()].every((value) => value === 2)) {
      welded.computeVertexNormals();
      result = welded;
    } else welded.dispose();
  }
  shells.set(geometry, result);
  return result;
}

export interface DrawingPart {
  mesh: T.Mesh;
  surface: T.MeshBasicMaterial;
  edge: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial>;
  outline?: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  enclosure: boolean;
  initialVisible: boolean;
}

export function createDrawingPart(mesh: T.Mesh): DrawingPart {
  // Opaque depth only: surfaces hide rear edges without becoming solid red blocks.
  const surface = new T.MeshBasicMaterial({
    colorWrite: false, side: T.DoubleSide, forceSinglePass: true,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  mesh.material = surface;
  mesh.renderOrder = 0;
  mesh.userData.lineDrawing = true;
  let geometry = edges.get(mesh.geometry);
  if (!geometry) {
    geometry = new T.EdgesGeometry(mesh.geometry, 28);
    edges.set(mesh.geometry, geometry);
  }
  const edge = new T.LineSegments(geometry, new T.LineBasicMaterial({ color: 0x222222, toneMapped: false }));
  edge.name = "drawing-creases";
  edge.userData.drawingPart = true;
  edge.renderOrder = 2;
  edge.raycast = () => {};
  mesh.add(edge);
  const shape = silhouette(mesh.geometry);
  const outline = shape ? new T.Mesh(shape, new OutlineMaterial()) : undefined;
  if (outline) {
    outline.name = "drawing-silhouette";
    outline.userData.drawingPart = true;
    outline.renderOrder = 1;
    outline.raycast = () => {};
    mesh.add(outline);
  }
  return {
    mesh, surface, edge, outline,
    enclosure: Boolean(mesh.userData.containerShell || mesh.userData.cutawayHousing || mesh.userData.electricalCabinet || /housing|enclosure/i.test(mesh.name)),
    initialVisible: mesh.visible,
  };
}

export function setDrawingMode(part: DrawingPart, mode: "hidden" | "context" | "detail" | "overview", opacity = 0.2) {
  part.mesh.visible = part.initialVisible && mode !== "hidden";
  const solid = (mode === "detail" || mode === "overview") && !part.enclosure;
  part.surface.depthWrite = solid;
  const line = part.edge.material;
  const transparent = !solid;
  if (line.transparent !== transparent) { line.transparent = transparent; line.needsUpdate = true; }
  line.opacity = solid ? 1 : opacity;
  line.color.setHex(mode === "detail" && !part.enclosure ? RED : mode === "context" ? 0x777777 : 0x222222);
  if (part.outline) {
    part.outline.visible = solid;
    part.outline.material.color.copy(line.color);
  }
}

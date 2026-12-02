import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { cellToBoundary, cellToLatLng } from "h3-js";
import land from "./data/land.h3.json" with { type: "json" };
import { cellGeometry, GLOBE_RADIUS, LAND_RADIUS, surface } from "./globe-geometry.ts";

const R = GLOBE_RADIUS;
const NODE_SLOTS = 28;
const SPIN_RAD_PER_SEC = 0.16;
const RESUME_SPIN_MS = 1500;
const NODE_COLORS = [0x111111, 0x333333, 0x555555, 0x222222, 0x000000] as const;

export interface NodePulseState {
  envelope: number;
  dotOpacity: number;
  dotScale: number;
  cellOpacity: number;
  ringScale: number;
  ringOpacity: number;
}

function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

/**
 * Computes appear -> blink -> fade-out opacity and scale for an animated H3 cell node.
 * `progress` runs from 0 (spawn) to 1 (fully faded before relocating to a new H3 cell).
 */
export function nodePulseState(progress: number, blinkCycles: number): NodePulseState {
  const p = Math.max(0, Math.min(1, progress));
  const appear = p < 0.16 ? smoothstep(p / 0.16) : 1;
  const fadeOut = p > 0.74 ? smoothstep((1 - p) / 0.26) : 1;
  const envelope = appear * fadeOut;
  const cycles = Math.max(1, blinkCycles);
  const blinkWave = 0.5 + 0.5 * Math.sin(p * cycles * Math.PI * 2 - Math.PI / 2);
  const ringPhase = (p * cycles) % 1;
  return {
    envelope,
    dotOpacity: envelope * (0.28 + 0.72 * blinkWave),
    dotScale: (0.35 + 0.65 * appear) * (0.88 + 0.26 * blinkWave),
    cellOpacity: envelope * (0.14 + 0.44 * blinkWave),
    ringScale: 0.7 + ringPhase * 1.55,
    ringOpacity: envelope * (1 - ringPhase) * 0.75,
  };
}

/** Pick an H3 land cell not already active, weighting North America slightly so the U.S. hub stays lively. */
export function pickWeightedCell(
  allCells: readonly string[],
  usCells: readonly string[],
  active: ReadonlySet<string>,
  random: () => number = Math.random,
): string {
  const pool = usCells.length > 0 && random() < 0.45 ? usCells : allCells;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const candidate = pool[Math.floor(random() * pool.length)]!;
    if (!active.has(candidate)) return candidate;
  }
  return pool[Math.floor(random() * pool.length)]!;
}

function createGraticuleGeometry(radius: number): T.BufferGeometry {
  const points: number[] = [];
  for (let lat = -75; lat <= 75; lat += 15) {
    for (let lng = -180; lng < 180; lng += 5) {
      const a = surface(lat, lng, radius);
      const b = surface(lat, lng + 5, radius);
      points.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  for (let lng = -180; lng < 180; lng += 15) {
    for (let lat = -75; lat < 75; lat += 5) {
      const a = surface(lat, lng, radius);
      const b = surface(Math.min(75, lat + 5), lng, radius);
      points.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(points, 3));
  return geometry;
}

/** Crisp screen-space globe silhouette outline matching dialtone.earth. */
function createLimbMaterial(outlinePx = 1.5): T.ShaderMaterial {
  return new T.ShaderMaterial({
    side: T.BackSide,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new T.Color(0x888888) },
      uOutlinePx: { value: outlinePx },
      uOpacity: { value: 0.85 },
      uResolution: { value: new T.Vector2(1, 1) },
    },
    vertexShader: `
      uniform float uOutlinePx;
      uniform vec2 uResolution;
      void main() {
        vec4 clipPosition = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec3 viewNormal = normalize(normalMatrix * normal);
        vec2 clipNormal = normalize((projectionMatrix * vec4(viewNormal, 0.0)).xy);
        vec2 offset = (clipNormal * uOutlinePx * 2.0) / max(uResolution, vec2(1.0));
        clipPosition.xy += offset * clipPosition.w;
        gl_Position = clipPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity);
      }
    `,
  });
}

function createRingPoints(radius: number, segments = 36): T.Vector3[] {
  const pts: T.Vector3[] = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    pts.push(new T.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0));
  }
  return pts;
}

/** Write a single H3 cell's triangle fan into a pre-allocated Float32Array (up to 6 triangles = 54 floats). */
function writeCellTriangles(cellId: string, radius: number, buffer: Float32Array): number {
  const ring = cellToBoundary(cellId).map(([lat, lng]) => surface(lat, lng, radius));
  const center = ring.reduce((sum, pt) => sum.add(pt), new T.Vector3()).normalize().multiplyScalar(radius);
  const count = Math.min(ring.length, 6);
  let offset = 0;
  for (let i = 0; i < count; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    buffer[offset++] = center.x;
    buffer[offset++] = center.y;
    buffer[offset++] = center.z;
    buffer[offset++] = a.x;
    buffer[offset++] = a.y;
    buffer[offset++] = a.z;
    buffer[offset++] = b.x;
    buffer[offset++] = b.y;
    buffer[offset++] = b.z;
  }
  return count * 3;
}

interface AnimatedNodeSlot {
  cellId: string;
  age: number;
  duration: number;
  blinkCycles: number;
  dot: T.Mesh<T.CircleGeometry, T.MeshBasicMaterial>;
  ring: T.LineLoop<T.BufferGeometry, T.LineBasicMaterial>;
  cellMesh: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  cellPositions: Float32Array;
}

export interface H3GlobeHandle {
  dispose: () => void;
}

export function mountH3Globe(host: HTMLElement): H3GlobeHandle {
  let renderer: T.WebGLRenderer;
  try {
    renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  } catch {
    host.dataset.globe = "unavailable";
    return { dispose() {} };
  }

  renderer.setClearColor(0xffffff, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.domElement.setAttribute("aria-label", "Spinning H3 globe showing live nodes blinking across H3 cells. Drag to rotate.");
  host.append(renderer.domElement);

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.set(0, 0.55, 10.2);
  camera.lookAt(0, 0, 0);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.rotateSpeed = 0.45;
  controls.target.set(0, 0, 0);

  const tilt = new T.Group();
  tilt.rotation.z = -0.14;
  tilt.rotation.x = 0.24;
  scene.add(tilt);

  const globe = new T.Group();
  // Start facing North America cleanly.
  globe.rotation.y = T.MathUtils.degToRad(-24);
  tilt.add(globe);

  // Pure white depth occluder hides back-face cells cleanly on the white greyscale canvas.
  const sphereGeo = new T.SphereGeometry(R, 48, 36);
  const occluder = new T.Mesh(
    sphereGeo,
    new T.MeshBasicMaterial({
      color: 0xffffff,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  );
  occluder.renderOrder = 0;
  globe.add(occluder);

  // Crisp greyscale silhouette limb outline.
  const limbMaterial = createLimbMaterial(1.5);
  const limb = new T.Mesh(sphereGeo, limbMaterial);
  limb.scale.setScalar(1.002);
  limb.renderOrder = 1;
  globe.add(limb);

  // Subtle 15-degree greyscale graticule.
  const graticule = new T.LineSegments(
    createGraticuleGeometry(R * 1.0015),
    new T.LineBasicMaterial({ color: 0xd8d8d8, transparent: true, opacity: 0.6 }),
  );
  graticule.renderOrder = 1;
  globe.add(graticule);

  // Resolution-3 H3 land hexagons in monochrome greyscale.
  const allCells: readonly string[] = land.cells;
  const usCells = allCells.filter((id) => {
    const [lat, lng] = cellToLatLng(id);
    return lat >= 24 && lat <= 51 && lng >= -126 && lng <= -66;
  });
  const landGeo = cellGeometry(allCells, LAND_RADIUS);
  const landFill = new T.Mesh(
    landGeo.fill,
    new T.MeshBasicMaterial({
      color: 0xf1f1f1,
      transparent: true,
      opacity: 0.88,
      side: T.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  );
  landFill.renderOrder = 2;
  const landOutlines = new T.LineSegments(
    landGeo.outline,
    new T.LineBasicMaterial({ color: 0x949494, transparent: true, opacity: 0.65 }),
  );
  landOutlines.renderOrder = 3;
  globe.add(landFill, landOutlines);

  // Animated H3 node slots: lit H3 cell + blinking dot + expanding pulse ring.
  const dotGeo = new T.CircleGeometry(R * 0.0145, 20);
  const ringGeo = new T.BufferGeometry().setFromPoints(createRingPoints(R * 0.042, 36));
  const zAxis = new T.Vector3(0, 0, 1);
  const activeCells = new Set<string>();
  const slots: AnimatedNodeSlot[] = [];

  const placeSlot = (slot: AnimatedNodeSlot, staggeredProgress?: number) => {
    if (slot.cellId) activeCells.delete(slot.cellId);
    const nextCell = pickWeightedCell(allCells, usCells, activeCells);
    activeCells.add(nextCell);
    slot.cellId = nextCell;
    slot.duration = 3.8 + Math.random() * 3.0;
    slot.age = staggeredProgress !== undefined ? staggeredProgress * slot.duration : 0;
    slot.blinkCycles = 2 + Math.floor(Math.random() * 3);

    const colorHex = NODE_COLORS[Math.floor(Math.random() * NODE_COLORS.length)]!;
    slot.dot.material.color.setHex(colorHex);
    slot.ring.material.color.setHex(colorHex);
    slot.cellMesh.material.color.setHex(colorHex);

    const [lat, lng] = cellToLatLng(nextCell);
    const normal = surface(lat, lng, 1).normalize();
    slot.dot.position.copy(normal).multiplyScalar(R * 1.010);
    slot.dot.quaternion.setFromUnitVectors(zAxis, normal);
    slot.ring.position.copy(normal).multiplyScalar(R * 1.011);
    slot.ring.quaternion.setFromUnitVectors(zAxis, normal);

    const vertexCount = writeCellTriangles(nextCell, R * 1.006, slot.cellPositions);
    slot.cellMesh.geometry.attributes.position.needsUpdate = true;
    slot.cellMesh.geometry.setDrawRange(0, vertexCount);
  };

  for (let i = 0; i < NODE_SLOTS; i += 1) {
    const cellPositions = new Float32Array(6 * 3 * 3);
    const cellBuf = new T.BufferGeometry();
    cellBuf.setAttribute("position", new T.BufferAttribute(cellPositions, 3));
    const cellMesh = new T.Mesh(
      cellBuf,
      new T.MeshBasicMaterial({
        color: 0x00594f,
        transparent: true,
        opacity: 0,
        side: T.DoubleSide,
        depthWrite: false,
      }),
    );
    cellMesh.renderOrder = 4;

    const dot = new T.Mesh(
      dotGeo,
      new T.MeshBasicMaterial({ color: 0x00594f, transparent: true, opacity: 0, side: T.DoubleSide, depthWrite: false }),
    );
    dot.renderOrder = 5;

    const ring = new T.LineLoop(
      ringGeo,
      new T.LineBasicMaterial({ color: 0x00594f, transparent: true, opacity: 0, depthWrite: false }),
    );
    ring.renderOrder = 6;

    globe.add(cellMesh, dot, ring);
    const slot: AnimatedNodeSlot = {
      cellId: "",
      age: 0,
      duration: 5,
      blinkCycles: 3,
      dot,
      ring,
      cellMesh,
      cellPositions,
    };
    placeSlot(slot, i / NODE_SLOTS);
    slots.push(slot);
  }

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let dragging = false;
  let resumeSpinAt = 0;
  let inView = true;
  let disposed = false;
  let frameId = 0;
  let previous = 0;

  const onControlStart = () => {
    dragging = true;
  };
  const onControlEnd = () => {
    dragging = false;
    resumeSpinAt = performance.now() + RESUME_SPIN_MS;
  };
  controls.addEventListener("start", onControlStart);
  controls.addEventListener("end", onControlEnd);

  const resize = () => {
    const width = Math.max(host.clientWidth, 1);
    const height = Math.max(host.clientHeight, 1);
    camera.aspect = width / height;
    // Slightly pull camera back on narrow portrait screens so the full globe fits with breathing room.
    const dist = width < height ? 10.6 / Math.max(0.62, width / height) : 9.8;
    const dir = camera.position.lengthSq() > 0 ? camera.position.clone().normalize() : new T.Vector3(0, 0.05, 1);
    camera.position.copy(dir).multiplyScalar(Math.min(dist, 15.5));
    // On wide viewports, frame the spinning globe slightly right of the left-aligned join form.
    if (width >= 900) {
      camera.setViewOffset(width, height, -width * 0.16, 0, width, height);
    } else {
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    limbMaterial.uniforms.uResolution.value.set(width, height);
  };

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  resize();

  const updateNodes = (delta: number) => {
    for (const slot of slots) {
      if (!reduced.matches) {
        slot.age += delta;
        if (slot.age >= slot.duration) placeSlot(slot);
      }
      const progress = reduced.matches ? 0.45 : slot.age / slot.duration;
      const state = nodePulseState(progress, slot.blinkCycles);
      slot.dot.material.opacity = state.dotOpacity;
      slot.dot.scale.setScalar(state.dotScale);
      slot.cellMesh.material.opacity = state.cellOpacity;
      slot.ring.scale.setScalar(state.ringScale);
      slot.ring.material.opacity = state.ringOpacity;
    }
  };

  const animate = (now: number) => {
    if (disposed) return;
    frameId = requestAnimationFrame(animate);
    const delta = previous ? Math.min((now - previous) / 1000, 0.1) : 0.016;
    previous = now;
    if (!inView || document.hidden) return;
    if (!reduced.matches && !dragging && now >= resumeSpinAt) {
      globe.rotation.y += delta * SPIN_RAD_PER_SEC;
    }
    updateNodes(delta);
    controls.update();
    renderer.render(scene, camera);
  };

  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      inView = entries.some((entry) => entry.isIntersecting);
      if (inView) previous = 0;
    },
    { rootMargin: "120px 0px" },
  );
  intersectionObserver.observe(host);

  updateNodes(0);
  renderer.render(scene, camera);
  host.dataset.globe = "ready";
  host.dataset.h3Cells = String(allCells.length);
  host.dataset.nodeSlots = String(NODE_SLOTS);
  frameId = requestAnimationFrame(animate);

  return {
    dispose() {
      disposed = true;
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      controls.removeEventListener("start", onControlStart);
      controls.removeEventListener("end", onControlEnd);
      controls.dispose();
      scene.traverse((obj) => {
        if (obj instanceof T.Mesh || obj instanceof T.LineSegments || obj instanceof T.LineLoop) {
          obj.geometry.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => m.dispose());
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

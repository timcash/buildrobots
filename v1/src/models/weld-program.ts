import * as THREE from 'three';
import weldData from './data/weld-program.json' with { type: 'json' };

// The gradient-cli Unreal path-techniques weld program, retargeted onto this cell's
// two catalog-mounted arms by scripts/import-weld-program.ts. The left arm welds
// Table A; the right arm welds the same lessons reflected onto Table B. Rows are
// replayed at the program's recorded timing.

type WeldRow = typeof weldData.rows[number];
const rows = weldData.rows as WeldRow[];
const at = { time: 0, weld: 1, segment: 2, left: 3, right: 9, j9: 15, sway: 16, tip: 17 } as const;
export const WELD_PROGRAM_DURATION = rows.at(-1)![at.time];
export const WELD_PROGRAM_SEGMENTS = weldData.segments;
/** A representative still frame for reduced motion: both arms mid-weave with beads laid. */
export const WELD_PROGRAM_STILL_TIME = 26;

export type WeldSample = { left: number[]; right: number[]; j9: number; sway: number; weldOn: boolean; row: number; segment: string };

export function weldProgramSample(time: number): WeldSample {
  const t = ((time % WELD_PROGRAM_DURATION) + WELD_PROGRAM_DURATION) % WELD_PROGRAM_DURATION;
  let lo = 0, hi = rows.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (rows[mid][at.time] <= t) lo = mid; else hi = mid; }
  const a = rows[lo], b = rows[hi], span = b[at.time] - a[at.time];
  const alpha = span > 0 ? THREE.MathUtils.clamp((t - a[at.time]) / span, 0, 1) : 0;
  const lerp = (index: number) => a[index] + (b[index] - a[index]) * alpha;
  return {
    left: [0, 1, 2, 3, 4, 5].map(i => lerp(at.left + i)),
    right: [0, 1, 2, 3, 4, 5].map(i => lerp(at.right + i)),
    j9: lerp(at.j9), sway: lerp(at.sway),
    weldOn: a[at.weld] === 1 && b[at.weld] === 1,
    row: lo + alpha,
    segment: weldData.segments[a[at.segment]],
  };
}

/** The program angle for one URDF pivot named `${chain}:${joint}`, or undefined. */
export function weldJointAngle(pivotName: string, sample: WeldSample) {
  const [chain, joint] = pivotName.split(':');
  if (chain === 'fixture') return joint === 'J9' ? sample.j9 : joint === 'J7' || joint === 'J8' ? sample.sway : undefined;
  const index = Number(joint?.slice(1)) - 1;
  if (!(index >= 0 && index < 6)) return undefined;
  return chain === 'left' ? sample.left[index] : chain === 'right' ? sample.right[index] : undefined;
}

/** Table-local tip positions; Table B receives the reflected program at (-x, y, z). */
export function weldTip(row: WeldRow, table: 'a' | 'b') {
  const [x, y, z] = [row[at.tip], row[at.tip + 1], row[at.tip + 2]];
  return new THREE.Vector3(table === 'a' ? x : -x, y, z);
}

const BEAD_WIDTH = .009, BEAD_HEIGHT = .004;
const WORKPIECE_TOP = .196;
const VERTICES_PER_BEAD = 36;

/**
 * Bead geometry for every welded stretch, in program order, so a draw range can
 * reveal exactly the metal that has been laid so far. beadsBeforeRow[i] counts the
 * stretches that finish at or before row i.
 */
function beadGeometry(table: 'a' | 'b') {
  const positions: number[] = [], beadsBeforeRow = new Uint32Array(rows.length);
  const corner = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(0, 0, 1);
  let count = 0;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if (a[at.weld] === 1 && b[at.weld] === 1 && a[at.segment] === b[at.segment]) {
      const p = weldTip(a, table), q = weldTip(b, table);
      p.z -= BEAD_HEIGHT / 2; q.z -= BEAD_HEIGHT / 2;
      side.subVectors(q, p).setZ(0);
      if (side.lengthSq() < 1e-12) side.set(1, 0, 0);
      side.normalize().cross(up).multiplyScalar(BEAD_WIDTH / 2);
      const quad = (origin: THREE.Vector3) => [-1, 1].flatMap(s => [-1, 1].map(h => corner.copy(origin).addScaledVector(side, s).addScaledVector(up, h * BEAD_HEIGHT / 2).toArray()));
      const [p0, p1, p2, p3] = quad(p), [q0, q1, q2, q3] = quad(q);
      // Six faces: bottom, top, two sides, two caps.
      for (const [v0, v1, v2, v3] of [[p0, q0, q2, p2], [p1, p3, q3, q1], [p0, p1, q1, q0], [p2, q2, q3, p3], [p0, p2, p3, p1], [q0, q1, q3, q2]]) positions.push(...v0, ...v1, ...v2, ...v0, ...v2, ...v3);
      count++;
    }
    beadsBeforeRow[i] = count;
  }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return { geometry, beadsBeforeRow };
}

function pathPreview(table: 'a' | 'b') {
  const points: THREE.Vector3[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if (a[at.weld] === 1 && b[at.weld] === 1 && a[at.segment] === b[at.segment]) points.push(weldTip(a, table), weldTip(b, table));
  }
  return new THREE.BufferGeometry().setFromPoints(points);
}

function weldSpark() {
  // Visual only, after gradient-cli robot/v4/ui/src/weldSpark.ts: a white core, an
  // additive blue halo and a few short rays at the torch tip.
  const spark = new THREE.Group(); spark.name = 'weld-spark'; spark.visible = false; spark.userData.weldSpark = true;
  spark.add(new THREE.Mesh(new THREE.SphereGeometry(.012, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })));
  spark.add(new THREE.Mesh(new THREE.SphereGeometry(.03, 14, 10), new THREE.MeshBasicMaterial({ color: 0x4d8dff, transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })));
  const rays = [[1, .16, .08], [1, -.18, .11], [1, .08, -.2], [.82, -.3, -.08], [.75, .26, -.18], [.9, -.08, .25]].flatMap(([x, y, z], i) => [new THREE.Vector3(), new THREE.Vector3(x, y, z).normalize().multiplyScalar(.06 + (i % 3) * .016)]);
  spark.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(rays), new THREE.LineBasicMaterial({ color: 0x9cc2ff, transparent: true, opacity: .85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })));
  // The arc keeps its own glow in the ink drawing.
  spark.traverse(object => { object.userData.keepMaterial = true; });
  return spark;
}

/** The highlight blue, shared by the laid bead and the arc. */
export const WELD_HIGHLIGHT = 0x2f6fe8;

/** Adds workpieces, path previews, growing beads and torch sparks to a robot cell. */
export function addWeldVisuals(chains: { links: Map<string, THREE.Group> }[]) {
  const steel = new THREE.MeshStandardMaterial({ color: 0x8a8d90, metalness: .55, roughness: .45 });
  const bead = new THREE.MeshStandardMaterial({ color: WELD_HIGHLIGHT, emissive: WELD_HIGHLIGHT, emissiveIntensity: .8, metalness: .3, roughness: .5, side: THREE.DoubleSide });
  const preview = new THREE.LineBasicMaterial({ color: 0xd8d8d8, transparent: true, opacity: .45 });
  const fixture = chains.find(chain => chain.links.has('positioner_table_a'))!;
  for (const table of ['a', 'b'] as const) {
    const link = fixture.links.get(`positioner_table_${table}`)!;
    // A 0.1 m workpiece on each tabletop, the calibration box the program welds on.
    const workpiece = new THREE.Mesh(new THREE.BoxGeometry(.19, 1.17, WORKPIECE_TOP - .1), steel);
    workpiece.name = `weld-workpiece-${table}`; workpiece.position.set(0, -.622, (WORKPIECE_TOP + .1) / 2); link.add(workpiece);
    const lines = new THREE.LineSegments(pathPreview(table), preview); lines.name = `weld-path-${table}`; lines.visible = false; lines.userData.weldPath = true; link.add(lines);
    const { geometry, beadsBeforeRow } = beadGeometry(table);
    const mesh = new THREE.Mesh(geometry, bead); mesh.name = `weld-bead-${table}`; mesh.frustumCulled = false; mesh.visible = false;
    mesh.userData.weldBead = beadsBeforeRow; link.add(mesh);
  }
  for (const chain of chains) chain.links.get('tool0')?.add(weldSpark());
}

/** Binds weld visuals, including those in cloned container replicas. */
export function bindWeldVisuals(root: THREE.Object3D) {
  const sparks: THREE.Object3D[] = [], beads: THREE.Mesh[] = [], paths: THREE.Object3D[] = [], beams: THREE.Object3D[] = [];
  root.traverse(object => {
    if (object.userData.weldSpark) sparks.push(object);
    else if (object.userData.weldBeam) beams.push(object);
    else if (object.userData.weldPath) paths.push(object);
    else if (object instanceof THREE.Mesh && object.userData.weldBead) beads.push(object);
  });
  return (sample: WeldSample | undefined, weight: number, time: number) => {
    const shown = sample !== undefined && weight > .999;
    for (const path of paths) path.visible = weight > .02;
    for (const mesh of beads) {
      mesh.visible = shown;
      if (sample) mesh.geometry.setDrawRange(0, (mesh.userData.weldBead as Uint32Array)[Math.floor(sample.row)] * VERTICES_PER_BEAD);
    }
    const arc = shown && sample!.weldOn;
    // Laser heads draw their beam onto the seam while the arc is on.
    for (const beam of beams) beam.visible = arc;
    for (const spark of sparks) {
      spark.visible = arc;
      if (arc) spark.scale.setScalar((.78 + .22 * Math.sin(time * 21)) * (.88 + .12 * Math.sin(time * 47 + 1.7)));
    }
    return arc;
  };
}

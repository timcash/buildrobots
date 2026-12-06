import * as THREE from "three";
import { buildCadWorkplane } from "./cad-workplane.ts";

/**
 * Pure Three.js Mechanical-Drawing CAD Scenes with timcash/assembler Workplane & Scale Bar.
 *
 * Zero Blender, zero cloud GPUs:
 * - Rich greyscale MeshStandardMaterial shading + crisp #141414 EdgesGeometry CAD linework
 * - Authentic timcash/assembler dashed grid workplane, micro-dots, L-brackets,
 *   calibrated 1:1 graduated scale bar on the front apron, and Z-up origin triad
 * - Vivid emissive accents strictly for active processes (Weld arc, Laser Clean fan, Plasma Cut)
 */

export interface AssemblerSceneController {
  readonly id: string;
  readonly label: string;
  readonly group: THREE.Group;
  readonly cameraPos: readonly [number, number, number];
  readonly cameraTarget: readonly [number, number, number];
  readonly orthoHeight: number;
  update: (tNorm: number) => void;
}

const EDGE_MAT = new THREE.LineBasicMaterial({ color: 0x16181c, transparent: true, opacity: 0.92 });
const SUBTLE_EDGE_MAT = new THREE.LineBasicMaterial({ color: 0x2b3038, transparent: true, opacity: 0.55 });

function cadMat(hex: number, metalness = 0.28, roughness = 0.48): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: hex,
    metalness,
    roughness,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
}

function emissiveMat(hex: number, opacity = 0.95): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color: hex, transparent: opacity < 1, opacity, toneMapped: false });
}

function addPart(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: [number, number, number] = [0, 0, 0],
  rot: [number, number, number] = [0, 0, 0],
  edgeThreshold = 20,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.rotation.set(rot[0], rot[1], rot[2]);
  if (edgeThreshold > 0) {
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, edgeThreshold), EDGE_MAT);
    mesh.add(edges);
  }
  parent.add(mesh);
  return mesh;
}

function smooth(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/** Shared articulated 6-DOF industrial robot arm (Z-up local coordinates, base at z=0). */
function buildRobotArm(parent: THREE.Object3D) {
  const mDark = cadMat(0x4c525b, 0.35, 0.45);
  const mMid = cadMat(0x9aa2ad, 0.42, 0.38);
  const mLight = cadMat(0xdce1e8, 0.22, 0.42);
  const mInk = cadMat(0x2d323a, 0.35, 0.5);

  const root = new THREE.Group();
  parent.add(root);

  // Base anchor flange
  addPart(root, new THREE.CylinderGeometry(0.24, 0.26, 0.03, 28), mDark, [0, 0, 0.015], [Math.PI / 2, 0, 0], 24);
  addPart(root, new THREE.CylinderGeometry(0.16, 0.18, 0.14, 24), mMid, [0, 0, 0.10], [Math.PI / 2, 0, 0], 24);

  // J1 Waist turret (rotates around Z)
  const j1 = new THREE.Group();
  j1.position.set(0, 0, 0.18);
  root.add(j1);
  addPart(j1, new THREE.BoxGeometry(0.26, 0.22, 0.16), mLight, [0.02, 0, 0.08], [0, 0, 0]);
  addPart(j1, new THREE.CylinderGeometry(0.11, 0.11, 0.24, 20), mDark, [0.06, 0, 0.16], [0, 0, 0], 24);

  // J2 Shoulder (rotates around Y)
  const j2 = new THREE.Group();
  j2.position.set(0.06, 0, 0.16);
  j1.add(j2);
  // Lower arm skeletal beam (0.68 m)
  addPart(j2, new THREE.BoxGeometry(0.14, 0.16, 0.68), mLight, [0, 0, 0.34], [0, 0, 0]);
  // Pocket recess detail on lower arm
  addPart(j2, new THREE.BoxGeometry(0.07, 0.17, 0.44), mDark, [0, 0, 0.34], [0, 0, 0], 25);

  // J3 Elbow (rotates around Y)
  const j3 = new THREE.Group();
  j3.position.set(0, 0, 0.68);
  j2.add(j3);
  addPart(j3, new THREE.CylinderGeometry(0.095, 0.095, 0.20, 20), mDark, [0, 0, 0], [0, 0, 0], 24);
  addPart(j3, new THREE.BoxGeometry(0.20, 0.15, 0.16), mMid, [0.05, 0, 0.06], [0, 0, 0]);

  // Forearm tube extending along +X (0.64 m)
  addPart(j3, new THREE.CylinderGeometry(0.068, 0.078, 0.56, 20), mLight, [0.36, 0, 0.07], [0, 0, Math.PI / 2], 24);

  // J5 Wrist pitch (rotates around Y)
  const j5 = new THREE.Group();
  j5.position.set(0.66, 0, 0.07);
  j3.add(j5);
  addPart(j5, new THREE.BoxGeometry(0.14, 0.12, 0.11), mDark, [0.04, 0, 0], [0, 0, 0]);
  const toolMount = new THREE.Group();
  toolMount.position.set(0.11, 0, 0);
  j5.add(toolMount);
  addPart(toolMount, new THREE.CylinderGeometry(0.048, 0.052, 0.035, 20), mInk, [0.015, 0, 0], [0, 0, Math.PI / 2], 24);

  return { root, j1, j2, j3, j5, toolMount };
}

/** Shared 1-Arm + Mobile Robot Workcell scene (supports 'weld' | 'clean' | 'cut'). */
function buildWorkcellScene(kind: "weld" | "clean" | "cut"): AssemblerSceneController {
  const group = new THREE.Group();
  // Z-up CAD space rotated into Three.js Y-up
  const cad = new THREE.Group();
  cad.rotation.x = -Math.PI / 2;
  group.add(cad);

  const label =
    kind === "weld"
      ? "AMR WORKCELL // WELD"
      : kind === "clean"
        ? "AMR WORKCELL // LASER CLEAN"
        : "AMR WORKCELL // PLASMA CUT";

  // Signature timcash/assembler calibrated CAD workplane with 1:1 scale bar on front apron
  const workplane = buildCadWorkplane({
    orientation: "xy",
    planeOffset: 0,
    center: [0.38, 0.0],
    halfW: 1.45,
    halfH: 1.15,
    step: 0.25,
    barLengthUnits: 1.0,
    barDivisions: 4,
    tickLabels: ["0", "250", "500", "750", "1000 mm"],
    subtitle: `${label}  |  GRID 250 mm  |  SCALE 1:1`,
    planeOpacity: 0.24,
  });
  cad.add(workplane);

  const mDark = cadMat(0x454b54, 0.35, 0.46);
  const mMid = cadMat(0x9ca4af, 0.4, 0.36);
  const mLight = cadMat(0xe6eaef, 0.18, 0.44);
  const mSteel = cadMat(0xbcc3cc, 0.5, 0.32);
  const mOxide = cadMat(0x464b52, 0.25, 0.68);
  const mClean = cadMat(0xf5f8fc, 0.55, 0.18);
  const mRubber = cadMat(0x26292e, 0.1, 0.8);

  const dockX = 0.86;
  const benchZ = 0.42;

  // Floor guide rails along Y lane
  for (const sx of [dockX - 0.34, dockX + 0.34]) {
    addPart(cad, new THREE.BoxGeometry(0.022, 2.0, 0.008), mMid, [sx, 0, 0.004], [0, 0, 0], 30);
  }

  // Robot arm anchored on left of workplane
  const arm = buildRobotArm(cad);
  arm.root.position.set(-0.22, 0.0, 0.0);

  // Process-specific end-of-arm tooling
  if (kind === "weld") {
    addPart(arm.toolMount, new THREE.CylinderGeometry(0.022, 0.036, 0.14, 16), mDark, [0.09, 0, 0], [0, 0, Math.PI / 2], 24);
    addPart(arm.toolMount, new THREE.CylinderGeometry(0.015, 0.018, 0.06, 16), cadMat(0xb07c58, 0.5, 0.35), [0.18, 0, 0], [0, 0, Math.PI / 2], 24);
  } else if (kind === "clean") {
    addPart(arm.toolMount, new THREE.BoxGeometry(0.11, 0.09, 0.085), mDark, [0.07, 0, 0], [0, 0, 0]);
    addPart(arm.toolMount, new THREE.CylinderGeometry(0.024, 0.032, 0.07, 16), mMid, [0.15, 0, 0], [0, 0, Math.PI / 2], 24);
    addPart(arm.toolMount, new THREE.CylinderGeometry(0.014, 0.016, 0.07, 12), mDark, [0.10, 0.055, 0], [0, 0, 0.5], 24);
  } else {
    addPart(arm.toolMount, new THREE.CylinderGeometry(0.028, 0.04, 0.12, 16), mDark, [0.08, 0, 0], [0, 0, Math.PI / 2], 24);
    addPart(arm.toolMount, new THREE.CylinderGeometry(0.012, 0.024, 0.06, 16), mLight, [0.16, 0, 0], [0, 0, Math.PI / 2], 24);
  }

  // Autonomous Mobile Robot (AMR) + workpiece
  const amr = new THREE.Group();
  amr.position.set(dockX, 0, 0);
  cad.add(amr);

  const statusColor = kind === "clean" ? 0x26b5f5 : 0xe8942c;
  const wheelY = kind === "cut" ? [-0.34, 0, 0.34] : [-0.28, 0.28];
  const wheels: THREE.Mesh[] = [];
  for (const wy of wheelY) {
    for (const sx of [-0.33, 0.33]) {
      const w = addPart(amr, new THREE.CylinderGeometry(0.09, 0.09, 0.065, 20), mRubber, [sx, wy, 0.09], [0, 0, Math.PI / 2], 24);
      wheels.push(w);
    }
  }

  if (kind === "weld") {
    addPart(amr, new THREE.BoxGeometry(0.60, 0.88, 0.16), mDark, [0, 0, 0.16]);
    addPart(amr, new THREE.BoxGeometry(0.64, 0.92, 0.05), mMid, [0, 0, 0.265]);
    addPart(amr, new THREE.BoxGeometry(0.52, 0.78, 0.11), mDark, [0, 0, 0.345]);
    addPart(amr, new THREE.BoxGeometry(0.46, 0.72, 0.024), mSteel, [0, 0, benchZ + 0.012]);
    addPart(amr, new THREE.BoxGeometry(0.045, 0.68, 0.12), mSteel, [-0.07, 0, benchZ + 0.084]);
  } else if (kind === "clean") {
    addPart(amr, new THREE.BoxGeometry(0.68, 0.88, 0.13), mLight, [0, 0, 0.14]);
    addPart(amr, new THREE.BoxGeometry(0.58, 0.76, 0.05), mMid, [0, 0, 0.23]);
    for (const sx of [-0.18, 0.18]) {
      for (const sy of [-0.28, 0.28]) {
        addPart(amr, new THREE.CylinderGeometry(0.022, 0.022, 0.16, 12), mDark, [sx, sy, 0.33], [Math.PI / 2, 0, 0], 24);
      }
    }
    addPart(amr, new THREE.BoxGeometry(0.50, 0.78, 0.022), mDark, [0, 0, benchZ - 0.008]);
    // Oxidized dark steel panel being laser-cleaned
    addPart(amr, new THREE.BoxGeometry(0.46, 0.74, 0.024), mOxide, [0, 0, benchZ + 0.014]);
  } else {
    addPart(amr, new THREE.BoxGeometry(0.58, 0.96, 0.14), mDark, [0, 0, 0.16]);
    addPart(amr, new THREE.BoxGeometry(0.56, 0.86, 0.12), mMid, [0, 0, 0.29]);
    for (let i = 0; i < 9; i++) {
      addPart(amr, new THREE.BoxGeometry(0.52, 0.018, 0.03), mDark, [0, -0.36 + i * 0.09, benchZ - 0.01], [0, 0, 0], 30);
    }
    addPart(amr, new THREE.BoxGeometry(0.42, 0.72, 0.016), mSteel, [0, 0, benchZ + 0.012]);
  }
  // Status lightbar
  addPart(amr, new THREE.BoxGeometry(0.42, 0.02, 0.022), emissiveMat(statusColor), [0, -0.45, 0.155], [0, 0, 0], 0);

  // Process deposit mark on the workpiece (grows as arm sweeps!)
  const markGroup = new THREE.Group();
  amr.add(markGroup);
  let cleanSwath: THREE.Mesh | null = null;
  let weldBead: THREE.Mesh | null = null;
  let cutKerf: THREE.Mesh | null = null;

  if (kind === "clean") {
    cleanSwath = addPart(markGroup, new THREE.BoxGeometry(0.32, 0.62, 0.005), mClean, [0, 0, benchZ + 0.028], [0, 0, 0], 30);
  } else if (kind === "weld") {
    weldBead = addPart(markGroup, new THREE.BoxGeometry(0.024, 0.60, 0.018), cadMat(0x525a66, 0.5, 0.35), [-0.04, 0, benchZ + 0.03], [0, 0, 0], 30);
  } else {
    cutKerf = addPart(markGroup, new THREE.TorusGeometry(0.16, 0.008, 8, 36), cadMat(0x20242a, 0.2, 0.6), [0.02, 0, benchZ + 0.022], [0, 0, 0], 0);
  }

  // Active energy beam / sparks (visible strictly during work window)
  const effectGroup = new THREE.Group();
  cad.add(effectGroup);
  const beamColor = kind === "clean" ? 0x38c4ff : kind === "weld" ? 0xffb347 : 0xff7b29;
  const beamMat = emissiveMat(beamColor, 0.88);
  const coreMat = emissiveMat(kind === "clean" ? 0xc2f2ff : 0xfff0c2, 0.98);
  const beamCore = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.16, 10), coreMat);
  beamCore.rotation.x = Math.PI / 2;
  effectGroup.add(beamCore);

  const fanRays: THREE.Mesh[] = [];
  for (let i = 0; i < 10; i++) {
    const ray = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.004, 0.16, 6), beamMat);
    ray.rotation.x = Math.PI / 2;
    effectGroup.add(ray);
    fanRays.push(ray);
  }

  return {
    id: `workcell-${kind}`,
    label,
    group,
    cameraPos: [2.25, 1.85, 2.35],
    cameraTarget: [0.34, 0.26, 0.02],
    orthoHeight: 2.25,
    update(tNorm: number) {
      // 0.00..0.20 drive in, 0.20..0.80 active process, 0.80..1.00 drive out
      let amrY = 0;
      let progress = 0;
      let active = false;
      if (tNorm < 0.2) {
        const u = smooth(tNorm / 0.2);
        amrY = -1.15 * (1 - u);
      } else if (tNorm < 0.8) {
        amrY = 0;
        progress = smooth((tNorm - 0.2) / 0.6);
        active = true;
      } else {
        const u = smooth((tNorm - 0.8) / 0.2);
        amrY = 1.15 * u;
        progress = 1;
      }
      amr.position.y = amrY;
      for (const w of wheels) w.rotation.x = -amrY / 0.09;

      // Smooth arm tracking across workpiece
      const sweepY = -0.30 + 0.60 * progress;
      const engage = tNorm < 0.2 ? smooth(tNorm / 0.2) : tNorm > 0.8 ? 1 - smooth((tNorm - 0.8) / 0.2) : 1;
      arm.j1.rotation.z = Math.atan2(sweepY, dockX + 0.22) * engage;
      arm.j2.rotation.y = 0.28 + 0.34 * engage;
      arm.j3.rotation.y = -0.15 + 0.36 * engage;
      arm.j5.rotation.y = 1.45 - 0.62 * engage;

      if (cleanSwath) {
        cleanSwath.visible = progress > 0.01;
        cleanSwath.scale.y = Math.max(0.01, progress);
        cleanSwath.position.y = -0.31 + 0.31 * progress;
      }
      if (weldBead) {
        weldBead.visible = progress > 0.01;
        weldBead.scale.y = Math.max(0.01, progress);
        weldBead.position.y = -0.30 + 0.30 * progress;
      }
      if (cutKerf) {
        cutKerf.visible = progress > 0.05;
        cutKerf.scale.setScalar(0.2 + 0.8 * progress);
      }

      effectGroup.visible = active;
      if (active) {
        const cx = kind === "cut" ? dockX + 0.02 + 0.16 * Math.cos(progress * Math.PI * 2) : dockX;
        const cy = kind === "cut" ? 0.16 * Math.sin(progress * Math.PI * 2) : sweepY;
        effectGroup.position.set(cx, cy, benchZ + 0.10);
        for (let i = 0; i < fanRays.length; i++) {
          const frac = i / (fanRays.length - 1) - 0.5;
          const jitter = Math.sin(tNorm * 90 + i * 2.1) * 0.08;
          fanRays[i].rotation.z = frac * (kind === "clean" ? 0.72 : 1.15) + jitter;
          fanRays[i].position.x = frac * (kind === "clean" ? 0.11 : 0.06);
          fanRays[i].position.z = kind === "clean" ? 0 : Math.abs(Math.sin(tNorm * 65 + i)) * 0.06;
        }
      }
    },
  };
}

/** Standalone Rosie 1400 6-DOF Arm over calibrated Assembler workplane. */
function buildRosieArmScene(): AssemblerSceneController {
  const group = new THREE.Group();
  const cad = new THREE.Group();
  cad.rotation.x = -Math.PI / 2;
  group.add(cad);

  const workplane = buildCadWorkplane({
    orientation: "xy",
    planeOffset: 0,
    center: [0.15, 0.0],
    halfW: 0.95,
    halfH: 0.85,
    step: 0.25,
    barLengthUnits: 0.5,
    barDivisions: 4,
    tickLabels: ["0", "125", "250", "375", "500 mm"],
    subtitle: "6-DOF INDUSTRIAL ARM  |  GRID 250 mm  |  SCALE 1:1",
    planeOpacity: 0.24,
  });
  cad.add(workplane);

  // Base degree ring on floor
  const ringPts: number[] = [];
  for (let i = 0; i < 48; i++) {
    const a0 = (i / 48) * Math.PI * 2;
    const a1 = ((i + 0.65) / 48) * Math.PI * 2;
    ringPts.push(Math.cos(a0) * 0.34, Math.sin(a0) * 0.34, 0.002, Math.cos(a1) * 0.34, Math.sin(a1) * 0.34, 0.002);
  }
  const ringGeo = new THREE.BufferGeometry();
  ringGeo.setAttribute("position", new THREE.Float32BufferAttribute(ringPts, 3));
  cad.add(new THREE.LineSegments(ringGeo, SUBTLE_EDGE_MAT));

  const arm = buildRobotArm(cad);

  return {
    id: "rosie-arm",
    label: "6-DOF INDUSTRIAL ARM",
    group,
    cameraPos: [1.65, 1.25, 1.75],
    cameraTarget: [0.16, 0.44, 0.0],
    orthoHeight: 1.65,
    update(tNorm: number) {
      const a = tNorm * Math.PI * 2;
      arm.j1.rotation.z = Math.sin(a) * 0.72;
      arm.j2.rotation.y = 0.22 + Math.sin(a * 2) * 0.22;
      arm.j3.rotation.y = 0.12 + Math.cos(a * 2) * 0.26;
      arm.j5.rotation.y = 0.95 + Math.sin(a) * 0.35;
    },
  };
}

/** True millimeter-scale precision Servomotor over Assembler 25 mm workplane. */
function buildServomotorScene(): AssemblerSceneController {
  const group = new THREE.Group();
  const cad = new THREE.Group();
  cad.rotation.x = -Math.PI / 2;
  group.add(cad);

  const workplane = buildCadWorkplane({
    orientation: "xy",
    planeOffset: 0,
    center: [0, 0],
    halfW: 0.18,
    halfH: 0.16,
    step: 0.025,
    barLengthUnits: 0.1,
    barDivisions: 4,
    tickLabels: ["0", "25", "50", "75", "100 mm"],
    subtitle: "AC SERVOMOTOR 130 mm  |  GRID 25 mm  |  SCALE 1:1",
    planeOpacity: 0.24,
  });
  cad.add(workplane);

  const mDark = cadMat(0x585f69, 0.38, 0.44);
  const mLight = cadMat(0xe2e6ec, 0.32, 0.36);
  const mSteel = cadMat(0xc5ccd5, 0.58, 0.28);

  const motor = new THREE.Group();
  motor.position.set(0, 0, 0.072);
  cad.add(motor);

  // Main stator housing (120 mm x 110 mm x 110 mm)
  addPart(motor, new THREE.BoxGeometry(0.12, 0.105, 0.105), mDark, [-0.01, 0, 0]);
  // Cooling fins around stator
  for (let i = -3; i <= 3; i++) {
    const off = i * 0.015;
    addPart(motor, new THREE.BoxGeometry(0.112, 0.118, 0.006), mDark, [-0.01, 0, off], [0, 0, 0], 30);
    addPart(motor, new THREE.BoxGeometry(0.112, 0.006, 0.118), mDark, [-0.01, off, 0], [0, 0, 0], 30);
  }
  // Rear encoder housing + dual M23 connectors
  addPart(motor, new THREE.BoxGeometry(0.042, 0.102, 0.102), mLight, [-0.091, 0, 0]);
  for (const cy of [-0.024, 0.024]) {
    addPart(motor, new THREE.CylinderGeometry(0.012, 0.013, 0.026, 16), mLight, [-0.092, cy, 0.062], [Math.PI / 2, 0, 0], 24);
  }
  // Front machined mounting flange (130 mm square) + pilot boss
  addPart(motor, new THREE.BoxGeometry(0.016, 0.13, 0.13), mLight, [0.058, 0, 0]);
  addPart(motor, new THREE.CylinderGeometry(0.042, 0.042, 0.012, 24), mLight, [0.072, 0, 0], [0, 0, Math.PI / 2], 24);

  // Rotating output shaft + keyway
  const shaft = new THREE.Group();
  shaft.position.set(0.078, 0, 0);
  motor.add(shaft);
  addPart(shaft, new THREE.CylinderGeometry(0.014, 0.014, 0.052, 20), mSteel, [0.026, 0, 0], [0, 0, Math.PI / 2], 24);
  addPart(shaft, new THREE.BoxGeometry(0.036, 0.006, 0.006), mDark, [0.028, 0, 0.014]);

  return {
    id: "servomotor",
    label: "AC SERVOMOTOR 130 MM",
    group,
    cameraPos: [0.30, 0.24, 0.30],
    cameraTarget: [0.0, 0.065, 0.0],
    orthoHeight: 0.29,
    update(tNorm: number) {
      const a = tNorm * Math.PI * 2;
      motor.rotation.z = -0.35 + Math.sin(a) * 0.45;
      shaft.rotation.x = a * 3.0;
    },
  };
}

export function createAssemblerScenes(): readonly AssemblerSceneController[] {
  return [
    buildWorkcellScene("weld"),
    buildWorkcellScene("clean"),
    buildWorkcellScene("cut"),
    buildRosieArmScene(),
    buildServomotorScene(),
  ];
}

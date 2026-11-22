import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// The four component stops, built in metres and mounted where they work inside the
// two-arm cell. Servo and reducer sizes follow the Rosie 1400 J2 drive train recorded
// in gradient-cli (A6M80 1 kW servo, 80 mm frame; HSS-40 strain-wave reducer, 100:1).
// The laser head (an IPG D30-class welding head with 300 mm focus) and the roof camera
// (a 2/3-inch GigE machine-vision camera with a 6 mm lens) are illustrative: Rosie welds
// with a MIG torch today and no overhead camera is recorded for the cell.

export const componentIds = ['links', 'servos', 'gears', 'lasers', 'cameras'] as const;
export type ComponentId = typeof componentIds[number];
export const isComponent = (name: string): name is ComponentId => componentIds.includes(name as ComponentId);

/** Rosie 1400 J2 drive: harmonic reducer 100:1, flexspline 200 teeth, circular spline 202. */
export const J2_DRIVE = { ratio: 100, flexsplineTeeth: 200, circularSplineTeeth: 202 } as const;
/** Roof camera optics: a 2/3-inch sensor (8.8 × 6.6 mm) behind a 6 mm lens. */
export const ROOF_CAMERA = { sensorWidth: .0088, sensorHeight: .0066, focalLength: .006 } as const;
/** Laser head optics: fiber collimated at 100 mm and focused at 300 mm (3× magnification). */
export const LASER_HEAD = { focalLength: .3, nozzleStandoff: .012, spot: .0003 } as const;

type Callout = { anchor: THREE.Object3D; title: string; detail: string };

const metal = () => new THREE.MeshStandardMaterial({ color: 0x9a9a9a, metalness: .6, roughness: .35 });
function part(name: string, geometry: THREE.BufferGeometry, parent: THREE.Object3D, at: [number, number, number] = [0, 0, 0], material: THREE.Material = metal()) {
  const mesh = new THREE.Mesh(geometry, material); mesh.name = name; mesh.position.fromArray(at); parent.add(mesh); return mesh;
}
/** A cylinder along local +Y from y0 to y1. */
const cylinderY = (radius: number, y0: number, y1: number, segments = 40, top = radius) => new THREE.CylinderGeometry(top, radius, y1 - y0, segments).translate(0, (y0 + y1) / 2, 0);
/** An annulus along +Y from y0 to y1. */
function ringY(outer: number, inner: number, y0: number, y1: number, segments = 48) {
  const shape = new THREE.Shape(); shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, 0, inner, 0, Math.PI * 2, true); shape.holes.push(hole);
  return new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, curveSegments: segments }).rotateX(-Math.PI / 2).translate(0, y0, 0);
}
/** A toothed annulus along +Y: external teeth on a thin wall, or internal teeth in a ring. */
function teethY(teeth: number, pitchRadius: number, depth: number, wall: number, y0: number, y1: number, internal: boolean) {
  const steps = teeth * 4;
  const toothed = (path: THREE.Path | THREE.Shape, reverse: boolean) => {
    for (let i = 0; i <= steps; i++) {
      const a = (reverse ? -i : i) / steps * Math.PI * 2, r = pitchRadius + (i % 4 === 1 || i % 4 === 2 ? depth / 2 : -depth / 2);
      if (i === 0) path.moveTo(Math.cos(a) * r, Math.sin(a) * r); else path.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
  };
  const shape = new THREE.Shape(), hole = new THREE.Path();
  if (internal) { shape.absarc(0, 0, pitchRadius + wall, 0, Math.PI * 2, false); toothed(hole, true); }
  else { toothed(shape, false); hole.absarc(0, 0, pitchRadius - wall, 0, Math.PI * 2, true); }
  shape.holes.push(hole);
  return new THREE.ExtrudeGeometry(shape, { depth: y1 - y0, bevelEnabled: false, curveSegments: 24 }).rotateX(-Math.PI / 2).translate(0, y0, 0);
}
const marker = (name: string, parent: THREE.Object3D, at: [number, number, number]) => { const anchor = new THREE.Object3D(); anchor.name = name; anchor.position.fromArray(at); parent.add(anchor); return anchor; };

/** A6M80-class AC servo, 80 mm flange, built along +Y with its shaft at the origin. */
export function createJointServo() {
  const group = new THREE.Group(); group.name = 'j2-servo-a6m80';
  const flange = part('servo-flange', new RoundedBoxGeometry(.08, .009, .08, 2, .006).translate(0, .0045, 0), group);
  part('servo-pilot', cylinderY(.035, -.003, 0), group);
  const shaft = new THREE.Group(); shaft.name = 'servo-shaft'; group.add(shaft);
  part('servo-shaft-19', cylinderY(.0095, -.04, -.003, 24), shaft);
  part('shaft-key', new THREE.BoxGeometry(.006, .03, .004).translate(0, -.022, .0105), shaft);
  part('servo-body', new RoundedBoxGeometry(.076, .118, .076, 2, .008).translate(0, .009 + .059, 0), group);
  part('encoder-cap', new RoundedBoxGeometry(.068, .04, .068, 3, .014).translate(0, .127 + .02, 0), group);
  for (const [x, label] of [[-.018, 'power-connector'], [.018, 'encoder-connector']] as const) part(label, new THREE.BoxGeometry(.015, .019, .038).translate(x, .145, .038 + .008), group);
  for (const x of [-.032, .032]) for (const z of [-.032, .032]) part('flange-bolt', cylinderY(.0035, .009, .013, 12), group, [x, 0, z]);
  const callouts: Callout[] = [
    { anchor: marker('callout-servo-body', group, [0, .07, .038]), title: 'J2 servo', detail: 'A6M80 · 80 mm frame · 1 kW' },
    { anchor: marker('callout-servo-encoder', group, [0, .16, 0]), title: 'Encoder end', detail: 'Measures every motor turn' },
    { anchor: marker('callout-servo-connectors', group, [.018, .15, .055]), title: 'Power + feedback', detail: 'EtherCAT drive, CiA-402' },
    { anchor: marker('callout-servo-shaft', group, [0, -.03, .0095]), title: 'Ø19 shaft', detail: 'Drives the wave generator' },
  ];
  return { group, shaft, flange, callouts };
}

/** HSS-40-class strain-wave reducer along +Y, output face at y = 0. */
export function createHarmonicReducer() {
  const group = new THREE.Group(); group.name = 'j2-harmonic-reducer-hss40';
  // Output side: cross-roller bearing and output flange turn with link 2.
  const output = new THREE.Group(); output.name = 'reducer-output'; group.add(output);
  part('cross-roller-bearing', ringY(.063, .045, 0, .024), output);
  part('output-flange', cylinderY(.045, -.004, .006), output);
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; part('output-bolt', cylinderY(.004, -.006, -.004, 10), output, [Math.cos(a) * .034, 0, Math.sin(a) * .034]); }
  // Flexspline: a thin cup, external teeth at its open rim; it turns with the output.
  const flexspline = new THREE.Group(); flexspline.name = 'flexspline'; group.add(flexspline);
  part('flexspline-diaphragm', cylinderY(.026, .006, .009), flexspline);
  part('flexspline-wall', ringY(.0495, .0485, .009, .038), flexspline);
  part('flexspline-teeth', teethY(J2_DRIVE.flexsplineTeeth, .05, .0018, .002, .03, .044, false), flexspline);
  // Circular spline: rigid internal-toothed ring bolted to link 1; it does not turn.
  const circularSpline = new THREE.Group(); circularSpline.name = 'circular-spline'; group.add(circularSpline);
  part('circular-spline-ring', ringY(.08, .056, .024, .0488), circularSpline);
  part('circular-spline-teeth', teethY(J2_DRIVE.circularSplineTeeth, .0505, .0018, .006, .03, .044, true), circularSpline);
  for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6; part('housing-bolt', cylinderY(.003, .0488, .052, 10), circularSpline, [Math.cos(a) * .07, 0, Math.sin(a) * .07]); }
  // Wave generator: an elliptical plug and thin bearing, spun by the motor at 100× the output.
  const waveGenerator = new THREE.Group(); waveGenerator.name = 'wave-generator'; group.add(waveGenerator);
  const ellipse = part('wave-generator-plug', cylinderY(.0435, .026, .046, 48), waveGenerator);
  // The real major-minor difference is about a millimetre; it is exaggerated to be visible.
  ellipse.scale.set(1.06, 1, .94);
  part('wave-generator-hub', ringY(.016, .0095, .022, .05), waveGenerator);
  const callouts: Callout[] = [
    { anchor: marker('callout-circular-spline', circularSpline, [.08, .036, 0]), title: 'Circular spline', detail: `Ø160 · ${J2_DRIVE.circularSplineTeeth} internal teeth` },
    { anchor: marker('callout-flexspline', flexspline, [0, .037, .05]), title: 'Flexspline', detail: `Thin cup · ${J2_DRIVE.flexsplineTeeth} teeth` },
    { anchor: marker('callout-wave-generator', waveGenerator, [0, .036, -.044]), title: 'Wave generator', detail: 'Ø87 elliptical bearing' },
    { anchor: marker('callout-cross-roller', output, [-.063, .012, 0]), title: 'Cross-roller bearing', detail: `Ø126 output · ${J2_DRIVE.ratio}:1 in one stage` },
  ];
  return { group, output, flexspline, circularSpline, waveGenerator, callouts };
}

/** D30-class laser welding head along +Z from its focus (the weld point) at the origin. */
export function createLaserHead() {
  const group = new THREE.Group(); group.name = 'laser-welding-head';
  const z = (geometry: THREE.BufferGeometry) => geometry.rotateX(Math.PI / 2);
  const s = LASER_HEAD.nozzleStandoff;
  part('nozzle', z(new THREE.CylinderGeometry(.005, .015, .05, 32)).translate(0, 0, s + .025), group);
  part('crossjet', new THREE.BoxGeometry(.09, .02, .015).translate(.02, 0, s + .065), group);
  part('protective-window-drawer', new THREE.BoxGeometry(.07, .05, .012).translate(.015, 0, s + .1), group);
  part('focus-module', new RoundedBoxGeometry(.06, .06, .08, 2, .004).translate(0, 0, s + .145), group);
  part('wobble-block', new RoundedBoxGeometry(.075, .075, .09, 2, .005).translate(0, 0, s + .23), group);
  part('wobble-motor', new RoundedBoxGeometry(.03, .04, .04, 2, .004).translate(0, .055, s + .23), group);
  part('collimator', z(cylinderY(.0225, 0, .11)).translate(0, 0, s + .275), group);
  part('fiber-receiver', z(cylinderY(.02, 0, .025)).translate(0, 0, s + .385), group);
  part('fiber-plug', z(cylinderY(.015, 0, .06, 24)).translate(0, 0, s + .41), group);
  const fiber = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, s + .47), new THREE.Vector3(0, 0, s + .53), new THREE.Vector3(-.06, 0, s + .6), new THREE.Vector3(-.16, 0, s + .62)]);
  part('process-fiber', new THREE.TubeGeometry(fiber, 24, .007, 8, false), group);
  // The beam: a cone converging from the nozzle onto a 0.3 mm spot at the weld.
  const beam = new THREE.Mesh(z(new THREE.CylinderGeometry(LASER_HEAD.spot, .0035, s + .05, 16, 1, true)).translate(0, 0, (s + .05) / 2),
    new THREE.MeshBasicMaterial({ color: 0x2f6fe8, transparent: true, opacity: .75, depthWrite: false, toneMapped: false }));
  beam.name = 'laser-beam'; beam.visible = false; beam.userData.weldBeam = true; beam.userData.keepMaterial = true; group.add(beam);
  const callouts: Callout[] = [
    { anchor: marker('callout-fiber', group, [0, .015, s + .44]), title: 'Fiber input', detail: 'QBH connector' },
    { anchor: marker('callout-collimator', group, [0, .0225, s + .33]), title: 'Collimator', detail: '100 mm collimation' },
    { anchor: marker('callout-focus', group, [0, .03, s + .145]), title: 'Focus optics', detail: `${LASER_HEAD.focalLength * 1000} mm focal length` },
    { anchor: marker('callout-window', group, [.05, 0, s + .1]), title: 'Protective window', detail: 'Swappable cover glass' },
    { anchor: marker('callout-spot', group, [0, 0, 0]), title: 'Weld spot', detail: `${LASER_HEAD.spot * 1000} mm at the seam` },
  ];
  return { group, beam, callouts };
}

/** A roof-mounted machine-vision camera looking down local −Y, lens face at the origin. */
export function createRoofCamera(height: number, tableDrop: number) {
  const group = new THREE.Group(); group.name = 'roof-camera';
  part('lens', cylinderY(.0168, 0, .028), group);
  part('lens-grip', cylinderY(.0172, .006, .012), group);
  part('lens-mount', cylinderY(.0125, .028, .033), group);
  part('camera-body', new RoundedBoxGeometry(.029, .049, .029, 2, .002).translate(0, .033 + .0245, 0), group);
  part('ethernet-port', new THREE.BoxGeometry(.016, .008, .014).translate(-.004, .086, 0), group);
  part('io-port', cylinderY(.004, .082, .092, 12), group, [.008, 0, 0]);
  part('l-bracket', new THREE.BoxGeometry(.04, .05, .003).translate(0, .06, -.016), group);
  part('roof-strut', new THREE.BoxGeometry(.04, height - .085, .04).translate(0, .085 + (height - .085) / 2, -.037), group);
  // The container roof is cut away in the drawing, so the strut hangs from a beam across its top rails.
  part('roof-beam', new THREE.BoxGeometry(.04, .04, 2.2).translate(0, height + .02, -.037), group);
  // Field of view as ink lines from the lens to the footprint on the tables.
  const halfX = Math.atan(ROOF_CAMERA.sensorWidth / 2 / ROOF_CAMERA.focalLength), halfZ = Math.atan(ROOF_CAMERA.sensorHeight / 2 / ROOF_CAMERA.focalLength);
  const fx = Math.tan(halfX) * tableDrop, fz = Math.tan(halfZ) * tableDrop;
  const corners = [[-fx, -fz], [fx, -fz], [fx, fz], [-fx, fz]].map(([x, z]) => new THREE.Vector3(x, -tableDrop, z));
  const points = corners.flatMap((corner, i) => [new THREE.Vector3(), corner, corner, corners[(i + 1) % 4]]);
  const field = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: 0x2f6fe8, transparent: true, opacity: .55 }));
  field.name = 'camera-field-of-view'; field.userData.keepMaterial = true; group.add(field);
  const footprint = { width: fx * 2, depth: fz * 2 };
  const callouts: Callout[] = [
    { anchor: marker('callout-camera-body', group, [.0145, .058, 0]), title: 'Overhead camera', detail: '2/3-inch GigE · 6 mm lens' },
    { anchor: marker('callout-camera-mount', group, [.02, .12, -.037]), title: 'Roof mount', detail: 'Strut above the turntable' },
    { anchor: marker('callout-camera-field', group, [fx, -tableDrop, 0]), title: 'Field of view', detail: `${footprint.width.toFixed(1)} × ${footprint.depth.toFixed(1)} m at the tables` },
    { anchor: marker('callout-camera-task', group, [0, -tableDrop, -fz]), title: 'Inspection', detail: 'Seam before, bead after' },
  ];
  return { group, field, footprint, callouts };
}

/**
 * Mounts the four parts in the primary two-arm cell: the servo and reducer coaxial on
 * the left arm's J2 axis inside link 1, a laser head on each arm's tool flange in place
 * of the torch, and the camera on the roof above the H-frame turntable.
 */
export function mountCellComponents(chains: { root?: THREE.Group; links: Map<string, THREE.Group>; joints?: Map<string, THREE.Group> }[], module: THREE.Group, groups: Record<ComponentId, THREE.Group>) {
  const [left, right, fixture] = chains;
  const j2 = left.links.get('link_2')!.parent!; // the J2 pivot: rotates link 2 about link 1's +Y
  const link1 = left.links.get('link_1')!;
  const j2Origin = j2.position.clone();
  for (const id of componentIds) { groups[id].clear(); groups[id].position.set(0, 0, 0); groups[id].quaternion.identity(); groups[id].scale.setScalar(1); }
  // The left arm's CNC-machined links, J1 to the tool flange, drawn in the blue highlight on their stop.
  link1.add(groups.links);
  const ARM_LINKS = [
    { link: 'link_1', joint: 'J1', title: 'Link 1 · shoulder housing', detail: 'Casting, CNC-bored for the J2 drive' },
    { link: 'link_2', joint: 'J2', title: 'Link 2 · upper arm', detail: '600 mm from J2 to J3, machined bores' },
    { link: 'link_3', joint: 'J3', title: 'Link 3 · elbow', detail: 'Carries the J4 drive at the elbow' },
    { link: 'link_4', joint: 'J4', title: 'Link 4 · forearm', detail: '488 mm to the wrist, machined from bar' },
    { link: 'link_5', joint: 'J5', title: 'Links 5–6 · wrist', detail: 'Compact pivots to the tool flange' },
  ] as const;
  const linkCallouts: Callout[] = ARM_LINKS.map(({ link, title, detail }) => {
    const group = left.links.get(link)!, bounds = new THREE.Box3();
    // The anchor sits at the centre of the link's own meshes, in the link's frame.
    for (const child of group.children) if (child instanceof THREE.Mesh) {
      child.geometry.computeBoundingBox();
      bounds.union(child.geometry.boundingBox!.clone().applyMatrix4(child.matrix));
    }
    const centre = bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3());
    return { anchor: marker(`callout-${link}`, group, centre.toArray() as [number, number, number]), title, detail };
  });
  // Servo and reducer share the J2 axis (link 1's +Y); the reducer's output face meets link 2.
  const servo = createJointServo(); groups.servos.add(servo.group); link1.add(groups.servos);
  groups.servos.position.copy(j2Origin).add(new THREE.Vector3(0, .0488, 0));
  const reducer = createHarmonicReducer(); groups.gears.add(reducer.group); link1.add(groups.gears);
  groups.gears.position.copy(j2Origin);
  // Laser heads replace each arm's torch; the head's +Z points back along the beam.
  const heads = [left, right].map((chain, i) => {
    chain.links.get('link_6')!.traverse(object => { if (object instanceof THREE.Mesh && object.name.endsWith('link_6-visual')) object.visible = false; });
    const head = createLaserHead();
    const tool = chain.links.get('tool0')!;
    const mount = i === 0 ? groups.lasers : new THREE.Group();
    mount.add(head.group); tool.add(mount);
    // Tool +X is the beam direction; turn the head so its +Z runs back along −X.
    mount.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
    const flange = new THREE.Mesh(new RoundedBoxGeometry(.1016, .1016, .0254, 2, .004), metal()); flange.name = 'wrist-flange-plate';
    flange.position.set(0, 0, -.0127); chain.links.get('link_6')!.add(flange);
    const wrist = chain.links.get('link_6')!;
    const start = new THREE.Vector3(0, 0, -.0254);
    const end = wrist.worldToLocal(head.group.localToWorld(new THREE.Vector3(0, .05, LASER_HEAD.nozzleStandoff + .23)));
    const direction = end.clone().sub(start);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(.03, .05, direction.length()), metal()); arm.name = 'laser-mount-arm';
    arm.position.copy(start).add(end).multiplyScalar(.5);
    arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction.normalize());
    wrist.add(arm);
    return head;
  });
  // The camera hangs from the roof above J9, looking down at both positioner tables.
  module.updateMatrixWorld(true);
  const toModule = (object: THREE.Object3D, at = new THREE.Vector3()) => module.worldToLocal(object.localToWorld(at.clone()));
  const turntable = toModule(fixture.links.get('h_frame')!);
  const tableTop = toModule(fixture.links.get('positioner_table_a')!, new THREE.Vector3(0, 0, .196)).y;
  let roof = 1.12;
  module.traverse(object => {
    if (object instanceof THREE.Mesh && /20_Foot_Container/.test(object.name) && !/door/i.test(object.name)) {
      object.geometry.computeBoundingBox();
      const box = object.geometry.boundingBox!.clone().applyMatrix4(object.matrixWorld.clone().premultiply(new THREE.Matrix4().copy(module.matrixWorld).invert()));
      roof = Math.min(roof, box.max.y - .09);
    }
  });
  const lensHeight = roof - .12;
  const camera = createRoofCamera(roof - lensHeight, lensHeight - tableTop);
  groups.cameras.add(camera.group); module.add(groups.cameras);
  groups.cameras.position.set(turntable.x, lensHeight, turntable.z);
  const turntableAnchor = marker('callout-turntable', module, [turntable.x, turntable.y + .45, turntable.z + .3]);
  const tableAnchor = marker('callout-tables', fixture.links.get('positioner_table_a')!, [0, -.62, .19]);
  const callouts: Record<ComponentId | 'cell', Callout[]> = {
    links: linkCallouts, servos: servo.callouts, gears: reducer.callouts, lasers: heads[0].callouts, cameras: camera.callouts,
    cell: [
      { anchor: linkCallouts[1].anchor, title: 'CNC-machined links', detail: 'Six links from J1 to the tool flange' },
      { anchor: servo.callouts[0].anchor, title: 'J2 drive', detail: 'Servo + 100:1 harmonic reducer' },
      { anchor: heads[0].callouts[2].anchor, title: 'Laser head', detail: `${LASER_HEAD.focalLength * 1000} mm focus on the tool flange` },
      { anchor: camera.callouts[0].anchor, title: 'Overhead camera', detail: 'Inspects both tables' },
      { anchor: turntableAnchor, title: 'H-frame turntable', detail: 'J9 swaps the tables' },
      { anchor: tableAnchor, title: 'Positioner tables', detail: 'J7 and J8 tilt the work' },
    ],
  };
  const jointAngle = () => (j2.userData.angle as number | undefined) ?? 0;
  return {
    servo, reducer, heads, camera, callouts, footprint: camera.footprint,
    /** The left arm from link 1 to the tool flange: the subject of the links stop. */
    arm: left.links.get('link_1')!,
    /** The links that hide the J2 drive; drawn see-through when it is highlighted. */
    housing: [link1, left.links.get('link_2')!],
    update() {
      const output = jointAngle(), motor = output * J2_DRIVE.ratio;
      // Output parts follow link 2; the motor and wave generator turn 100× faster.
      reducer.output.rotation.y = reducer.flexspline.rotation.y = output;
      reducer.waveGenerator.rotation.y = servo.shaft.rotation.y = motor;
    },
  };
}
export type CellComponents = ReturnType<typeof mountCellComponents>;

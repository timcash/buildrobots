import * as THREE from 'three';
import jointData from './data/rosie-kinematics.json' with { type: 'json' };
import { addWeldVisuals, weldJointAngle, type WeldSample } from './weld-program.ts';

export const ROSIE_JOINTS = jointData;
export type RosieJoint = typeof jointData[number];
export const ROBOT_MOUNTS = [
  { id: 'left', position: [-1.6929034, .7900372, -.0346183], yaw: 0, phase: 0 },
  { id: 'right', position: [1.7754784, .7900372, -.0250972], yaw: Math.PI, phase: Math.PI },
] as const;
/** Where the shared J9/J7/J8 positioner's J9 pivot sits in the robot-cell frame. */
export const FIXTURE_MOUNT = [.0332, .3536, .1778] as const;

/** Slow, periodic presentation motion, bounded below the URDF's 0.2 rad/s limits. */
export function robotJointAngle(name: string, time: number, phase = 0) {
  const t = time * Math.PI * 2 / 16 + phase;
  switch (name) {
    case 'J1': return .12 * Math.sin(t);
    case 'J2': return .2 + .12 * Math.sin(t + .4);
    case 'J3': return -.35 + .15 * Math.sin(t + 1.1);
    case 'J4': return .22 * Math.sin(t + .7);
    case 'J5': return .12 + .18 * Math.sin(t + 1.7);
    case 'J6': return .28 * Math.sin(t + 2.1);
    case 'J7': return .24 * Math.sin(t);
    case 'J8': return -.24 * Math.sin(t + .6);
    case 'J9': return .3 * Math.sin(time * Math.PI * 2 / 24);
    default: return 0;
  }
}

export function createRobotCell(parent: THREE.Group, meshes: THREE.Object3D) {
  const group = new THREE.Group(); group.name = 'urdf-robot-cell'; parent.add(group);
  const templates = new Map<string, THREE.Mesh>();
  meshes.traverse(object => { if (object instanceof THREE.Mesh) templates.set(object.userData.urdfLink ?? object.name, object); });
  const chains: { root: THREE.Group; links: Map<string, THREE.Group>; joints: Map<string, THREE.Group> }[] = [];
  function chain(id: string, specs: RosieJoint[], mountJoint: string, position: readonly number[], yaw: number, phase: number) {
    const root = new THREE.Group(); root.name = `rosie-${id}`;
    root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
    const origin = new THREE.Vector3().fromArray(ROSIE_JOINTS.find(j => j.name === mountJoint)!.origin);
    root.position.fromArray(position).sub(new THREE.Vector3(0, 1.3, 0)).sub(origin.applyQuaternion(root.quaternion));
    group.add(root);
    const world = new THREE.Group(); world.name = `${id}:world`; root.add(world);
    const links = new Map<string, THREE.Group>([['world', world]]), joints = new Map<string, THREE.Group>();
    for (const spec of specs) {
      const owner = links.get(spec.parent);
      if (!owner) throw new Error(`URDF parent missing for ${spec.name}`);
      const pivot = new THREE.Group(); pivot.name = `${id}:${spec.name}`;
      pivot.position.fromArray(spec.origin);
      pivot.quaternion.setFromEuler(new THREE.Euler(spec.rpy[0], spec.rpy[1], spec.rpy[2], 'ZYX'));
      if (spec.type === 'revolute') pivot.userData.rosieJoint = { name: spec.name, phase, axis: spec.axis, rest: pivot.quaternion.toArray() };
      owner.add(pivot); joints.set(spec.name, pivot);
      const link = new THREE.Group(); link.name = `${id}:${spec.child}`; pivot.add(link); links.set(spec.child, link);
      const template = templates.get(spec.child);
      if (template) {
        const mesh = template.clone(); mesh.name = `${id}:${spec.child}-visual`;
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(m => m.clone()) : mesh.material.clone();
        link.add(mesh);
      } else if (spec.child !== 'floor' && spec.child !== 'tool0') throw new Error(`URDF visual missing: ${spec.child}`);
    }
    chains.push({ root, links, joints });
  }
  const arm = ROSIE_JOINTS.filter(j => !['J7', 'J8', 'J9'].includes(j.name));
  for (const mount of ROBOT_MOUNTS) chain(mount.id, arm, 'J1', mount.position, mount.yaw, mount.phase);
  chain('fixture', ROSIE_JOINTS.filter(j => ['world_to_floor', 'J9', 'J7', 'J8'].includes(j.name)), 'J9', FIXTURE_MOUNT, 0, 0);
  addWeldVisuals(chains);
  return { group, chains };
}

/** Also binds cloned peer groups, preserving one joint hierarchy per container. */
export function createRobotAnimator(root: THREE.Object3D) {
  const joints: { pivot: THREE.Object3D; name: string; phase: number; axis: THREE.Vector3; rest: THREE.Quaternion }[] = [];
  root.traverse(pivot => {
    const spec = pivot.userData.rosieJoint;
    if (spec) joints.push({ pivot, name: spec.name, phase: spec.phase, axis: new THREE.Vector3().fromArray(spec.axis).normalize(), rest: new THREE.Quaternion().fromArray(spec.rest) });
  });
  const rotation = new THREE.Quaternion();
  /** With a weld sample, blends each joint from the idle motion (weight 0) to the weld program (weight 1). */
  return (time: number, reducedMotion = false, weld?: { sample: WeldSample; weight: number }) => {
    const angles = joints.map(joint => {
      const idle = robotJointAngle(joint.name, reducedMotion ? 0 : time, joint.phase);
      const program = weld && weld.weight > 0 ? weldJointAngle(joint.pivot.name, weld.sample) : undefined;
      const angle = program === undefined ? idle : THREE.MathUtils.lerp(idle, program, weld!.weight);
      joint.pivot.quaternion.copy(joint.rest).multiply(rotation.setFromAxisAngle(joint.axis, angle));
      joint.pivot.userData.angle = angle;
      return angle;
    });
    return angles;
  };
}

import * as THREE from 'three';
import { ROBOT_MOUNTS } from './robot-kinematics.ts';

export const AI_RACK_POSITIONS = [-1.6, 0, 1.6] as const;

/** Illustrative wired commands, routed out of the open AI front and into the robot cell. */
export function createAiControlLinks(parent: THREE.Group, ai: THREE.Group, controls: THREE.Group) {
  const group = new THREE.Group(); group.name = 'ai-robot-control-cables'; parent.add(group);
  ai.updateMatrix(); controls.updateMatrix();
  const jacket = new THREE.MeshStandardMaterial({ color: 0x808080, metalness: .55, roughness: .38 });
  const signal = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 3, toneMapped: false });
  const pulseGeometry = new THREE.CapsuleGeometry(.055, .22, 4, 8);
  const portGeometry = new THREE.SphereGeometry(.075, 10, 6);
  const up = new THREE.Vector3(0, 1, 0);
  const routes = AI_RACK_POSITIONS.map((x, i) => {
    const start = new THREE.Vector3(x, -.9, .62).applyMatrix4(ai.matrix);
    const end = new THREE.Vector3(i < 2 ? ROBOT_MOUNTS[i].position[0] : .0332, -.75, .15).applyMatrix4(controls.matrix);
    // The row faces +Z: cables leave the AI racks, run along a lane in front of the
    // raw-materials container, and climb into the two-arm cell beside its robots.
    const lane = Math.max(start.z, end.z) + .95 + i * .12;
    const curve = new THREE.CatmullRomCurve3([
      start, new THREE.Vector3(start.x, .3, start.z + .3),
      new THREE.Vector3(start.x + .35, .14, lane), new THREE.Vector3(end.x - .35, .14, lane),
      new THREE.Vector3(end.x, .16, end.z + .55), end,
    ], false, 'centripetal');
    const cable = new THREE.Mesh(new THREE.TubeGeometry(curve, 96, .032, 6, false), jacket);
    cable.name = `compute-control-cable-${i + 1}`; group.add(cable);
    for (const point of [start, end]) {
      const port = new THREE.Mesh(portGeometry, signal); port.position.copy(point); group.add(port);
    }
    const pulses = Array.from({ length: 3 }, (_, j) => {
      const pulse = new THREE.Mesh(pulseGeometry, signal); pulse.name = `control-pulse-${i}-${j}`; group.add(pulse); return pulse;
    });
    return { curve, cable, pulses, start, end };
  });
  function update(time: number, reducedMotion = false) {
    for (const [i, route] of routes.entries()) for (const [j, pulse] of route.pulses.entries()) {
      const progress = ((reducedMotion ? 0 : time * .22) + j / 3 + i * .09) % 1;
      pulse.position.copy(route.curve.getPointAt(progress));
      pulse.quaternion.setFromUnitVectors(up, route.curve.getTangentAt(progress));
    }
  }
  update(0);
  return { group, routes, update };
}

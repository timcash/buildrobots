import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Stocked material bays, in container-local metres. Static parts use four draw calls. */
export function createRawMetalRacks() {
  const group = new THREE.Group(); group.name = 'raw-metal-racks';
  group.userData = { rackCount: 3, stockForms: ['plate', 'bar', 'rod', 'tube'] };
  const materials = [
    new THREE.MeshStandardMaterial({ color: 0x343434, metalness: .65, roughness: .45 }),
    new THREE.MeshStandardMaterial({ color: 0xa8a8a8, metalness: .8, roughness: .32 }),
    new THREE.MeshStandardMaterial({ color: 0x707070, metalness: .7, roughness: .4 }),
    new THREE.MeshStandardMaterial({ color: 0xc8c8c8, metalness: .8, roughness: .28 }),
  ];
  const batches = materials.map(() => [] as THREE.BufferGeometry[]);
  function add(geometry: THREE.BufferGeometry, material: number, x: number, y: number, z: number, rotateZ = 0) {
    geometry.rotateZ(rotateZ); geometry.translate(x, y, z);
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    if (flat !== geometry) geometry.dispose();
    batches[material].push(flat);
  }
  const box = (size: [number, number, number], material: number, x: number, y: number, z: number) => add(new THREE.BoxGeometry(...size), material, x, y, z);
  const pipe = new THREE.Shape(); pipe.absarc(0, 0, .07, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, 0, .047, 0, Math.PI * 2, true); pipe.holes.push(hole);
  for (const [bay, x] of [-1.85, 0, 1.85].entries()) {
    for (const dx of [-.79, .79]) for (const z of [-.82, .3]) box([.055, 2.05, .055], 0, x + dx, -.045, z);
    for (const y of [-.92, -.4, .12, .64]) {
      box([1.7, .055, 1.18], 0, x, y, -.26);
      box([1.68, .095, .035], 0, x, y, .34);
      if (bay === 0) {
        for (let layer = 0; layer < 7; layer++) box([1.48 - layer * .018, .019, .9], 1, x, y + .048 + layer * .023, -.25);
      } else if (bay === 1) {
        for (let row = 0; row < 2; row++) for (let i = 0; i < 6; i++) {
          if (y < 0) box([1.44, .075, .075], 2, x, y + .075 + row * .085, -.7 + i * .17);
          else add(new THREE.CylinderGeometry(.045, .045, 1.44, 12), 1, x, y + .078 + row * .085, -.7 + i * .17, Math.PI / 2);
        }
      } else {
        for (let row = 0; row < 2; row++) for (let i = 0; i < 5; i++) {
          const geometry = new THREE.ExtrudeGeometry(pipe, { depth: 1.44, bevelEnabled: false, curveSegments: 10 });
          geometry.rotateY(Math.PI / 2); geometry.translate(-.72, 0, 0);
          add(geometry, 3, x, y + .105 + row * .135, -.72 + i * .21);
        }
      }
    }
  }
  batches.forEach((pieces, index) => {
    const mesh = new THREE.Mesh(mergeGeometries(pieces)!, materials[index]);
    mesh.name = ['metal-storage-frames', 'plate-and-rod-stock', 'square-bar-stock', 'hollow-tube-stock'][index];
    group.add(mesh); pieces.forEach(piece => piece.dispose());
  });
  return group;
}

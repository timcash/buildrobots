// Adapted from the owner's LoopClimber geometry, without its product pricing. See docs/assets.md.
import * as THREE from "three";
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';


export const AI_RACK_SPEC = {
  id: "loopclimber-ai-rack",
  externalM: {
    width: 0.82,
    height: 2.08,
    depth: 1.12,
  },
  serverUnits: 10,
} as const;

type RackMaterials = {
  frame: THREE.MeshStandardMaterial;
  enclosure: THREE.MeshStandardMaterial;
  server: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  light: THREE.MeshStandardMaterial;
  warning: THREE.MeshStandardMaterial;
};

function addRackBox(
  parent: THREE.Object3D,
  name: string,
  size: readonly [number, number, number],
  position: readonly [number, number, number],
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.name = name;
  mesh.position.set(...position);
  mesh.userData.aiSystemPart = name;
  parent.add(mesh);
  return mesh;
}

function createRackMaterials(): RackMaterials {
  return {
    frame: new THREE.MeshStandardMaterial({ color: 0x141b24, metalness: 0.86, roughness: 0.28 }),
    enclosure: new THREE.MeshStandardMaterial({ color: 0x233342, metalness: 0.7, roughness: 0.34 }),
    server: new THREE.MeshStandardMaterial({ color: 0x080c12, metalness: 0.72, roughness: 0.31 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x91a6b8, metalness: 0.82, roughness: 0.24 }),
    light: new THREE.MeshStandardMaterial({ color: 0xe6e6e6, emissive: 0x8c8c8c, emissiveIntensity: 3.8, metalness: 0.18, roughness: 0.3 }),
    warning: new THREE.MeshStandardMaterial({ color: 0x3b7bff, emissive: 0x1f4fb8, emissiveIntensity: 2.4, metalness: 0.16, roughness: 0.34 }),
  };
}

export function createAiRackModel(): THREE.Group {
  const { width, height, depth } = AI_RACK_SPEC.externalM;
  const materials = createRackMaterials();
  const rack = new THREE.Group();
  rack.name = "loopclimber-ai-rack";
  rack.userData = {
    assetType: "parametric-product",
    dimensionsM: { ...AI_RACK_SPEC.externalM },
  };

  const post = 0.045;
  for (const xSign of [-1, 1]) {
    for (const zSign of [-1, 1]) {
      addRackBox(rack, "rack-post", [post, height, post], [xSign * (width - post) / 2, 0, zSign * (depth - post) / 2], materials.frame);
    }
  }
  for (const ySign of [-1, 1]) {
    addRackBox(rack, "rack-cap", [width, 0.065, depth], [0, ySign * (height - 0.065) / 2, 0], materials.enclosure);
  }
  for (const xSign of [-1, 1]) {
    addRackBox(rack, "rack-side", [0.025, height - 0.14, depth - 0.08], [xSign * (width - 0.025) / 2, 0, 0], materials.enclosure);
  }

  const bayHeight = height - 0.28;
  const unitPitch = bayHeight / AI_RACK_SPEC.serverUnits;
  for (let index = 0; index < AI_RACK_SPEC.serverUnits; index += 1) {
    const y = -bayHeight / 2 + unitPitch * (index + 0.5);
    const unit = addRackBox(
      rack,
      "server-unit",
      [width - 0.105, unitPitch * 0.82, depth - 0.13],
      [0, y, 0],
      materials.server,
    );
    unit.userData.serverUnit = index + 1;
    addRackBox(rack, "server-face", [width - 0.135, unitPitch * 0.58, 0.018], [0, y, depth / 2 - 0.052], index % 4 === 3 ? materials.trim : materials.frame);
    for (let vent = -2; vent <= 2; vent += 1) {
      addRackBox(rack, "server-vent", [0.048, unitPitch * 0.28, 0.012], [vent * 0.066 - 0.08, y, depth / 2 - 0.039], materials.trim);
    }
    const led = materials.light.clone(); led.color.setHex(0xffffff); led.emissive.setHex(0xffffff);
    addRackBox(rack, "status-led", [0.045, 0.03, 0.02], [width * 0.31, y, depth / 2 - 0.035], led);
  }

  addRackBox(rack, "power-distribution", [0.08, height - 0.35, 0.07], [width * 0.34, 0, -depth / 2 + 0.075], materials.warning);
  addRackBox(rack, "network-fabric", [width - 0.16, 0.11, 0.08], [0, height / 2 - 0.19, depth / 2 - 0.04], materials.light);
  addRackBox(rack, "rack-plinth", [width + 0.12, 0.12, depth + 0.14], [0, -height / 2 - 0.06, 0], materials.frame);

  for (const x of [-0.18, 0.18]) {
    const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.025, 20), materials.trim);
    fan.name = "cooling-fan";
    fan.rotation.x = Math.PI / 2;
    fan.position.set(x, height / 2 - 0.18, -depth / 2 - 0.008);
    fan.userData.aiSystemPart = fan.name;
    rack.add(fan);
  }

  // Static parts sharing a material can be drawn together. Keep status LEDs
  // separate so their independent emissive animation remains unchanged.
  const batches = new Map<THREE.Material, THREE.Mesh[]>();
  for (const child of rack.children) {
    if (!(child instanceof THREE.Mesh) || child.name === 'status-led' || Array.isArray(child.material)) continue;
    const batch = batches.get(child.material) ?? []; batch.push(child); batches.set(child.material, batch);
  }
  for (const [material, meshes] of batches) {
    const pieces = meshes.map(mesh => { mesh.updateMatrix(); return mesh.geometry.clone().applyMatrix4(mesh.matrix); });
    const geometry = mergeGeometries(pieces)!;
    pieces.forEach(piece => piece.dispose());
    const batch = new THREE.Mesh(geometry, material); batch.name = 'rack-static-parts';
    rack.add(batch);
    meshes.forEach(mesh => { mesh.removeFromParent(); mesh.geometry.dispose(); });
  }
  return rack;
}

/** Bind once after loading/cloning; small staggered LEDs represent compute activity. */
export function createRackActivity(root: THREE.Object3D) {
  const lights: THREE.MeshStandardMaterial[] = [];
  root.traverse(object => {
    if (object instanceof THREE.Mesh && object.name === 'status-led' && object.material instanceof THREE.MeshStandardMaterial) lights.push(object.material);
  });
  return (time: number, reducedMotion = false) => {
    lights.forEach((material, i) => {
      const wave = .5 + .5 * Math.sin((reducedMotion ? 0 : time) * (2.6 + i % 3 * .35) + i * 1.73);
      material.emissiveIntensity = .2 + 3.6 * Math.pow(wave, 4);
    });
    return lights;
  };
}

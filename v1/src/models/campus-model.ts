import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { createAiRackModel } from './ai-system.ts';
import { AI_RACK_POSITIONS, createAiControlLinks } from './ai-control-links.ts';
import { createRobotCell } from './robot-kinematics.ts';
import { createRawMetalRacks } from './raw-metal-racks.ts';
import { asset } from '../paths.ts';

/**
 * The tour row, left to right: power, local AI, raw materials, then the two-arm cell, all open
 * to +Z. sourceX preserves the Blender import coordinates of the three catalog containers; the
 * power container is not in the catalog, so it is drawn with a copy of the local AI container's
 * shell (`shellFrom`), with the generator standing inside as its equipment (src/scene.ts).
 */
export const CAMPUS_MODULES = [
  { id: 'controls', sourceX: 0, x: 7.3, z: 0, yaw: 0 },
  { id: 'ai', sourceX: 8, x: -7.3, z: 0, yaw: 0 },
  { id: 'workshop', sourceX: -8, x: 0, z: 0, yaw: 0 },
  { id: 'power', shellFrom: 'ai', x: -14.6, z: 0, yaw: 0 },
] as const;
export type CampusModule = typeof CAMPUS_MODULES[number]['id'];
export type CampusFocus = 'campus' | CampusModule;

/** Mesh names of the shipping container shell in the catalog: drawn faint around the equipment. */
export const CONTAINER_SHELL = /^(20_Foot_Container|\w+-door-rib|\w+-open-door|AMR container \d|solid side wall|Wall Ribs)/;

export function createCampusModel(parent: THREE.Group, onLoaded?: (arms: number) => void, onError?: (error: unknown) => void) {
  let disposed = false;
  const group = new THREE.Group(); group.name = 'catalog-deployable-factory'; parent.add(group);
  const modules = new Map<string, THREE.Group>();
  for (const spec of CAMPUS_MODULES) {
    const module = new THREE.Group(); module.name = `campus-${spec.id}`;
    module.userData.campusModule = spec.id; module.position.set(spec.x, 1.3, spec.z);
    module.rotation.y = spec.yaw;
    group.add(module); modules.set(spec.id, module);
  }
  const ai = modules.get('ai')!;
  const rawMetals = createRawMetalRacks(); modules.get('workshop')!.add(rawMetals);
  const racks = AI_RACK_POSITIONS.map(x => {
    const rack = createAiRackModel(); rack.position.set(x, .07, 0); ai.add(rack); return rack;
  });
  const controlLinks = createAiControlLinks(group, ai, modules.get('controls')!);
  let robotCell: ReturnType<typeof createRobotCell> | undefined;
  let decoder: DRACOLoader | undefined;
  if (typeof document !== 'undefined') {
    decoder = new DRACOLoader().setDecoderPath(asset('models/catalog/draco/'));
    const loader = new GLTFLoader().setDRACOLoader(decoder);
    Promise.all([loader.loadAsync(asset('models/catalog/open-containers.glb')), loader.loadAsync(asset('models/rosie/links.glb'))]).then(([gltf, rosie]) => {
      if (disposed) { release(gltf.scene); release(rosie.scene); return; }
      const factory = gltf.scene; factory.name = 'catalog-factory-v1'; group.add(factory);
      const arms = new Set<string>(); const signs = new Set<string>(); const meshes: THREE.Mesh[] = [];
      let openContainers = 0;
      factory.traverse(object => {
        if (object.userData.openContainer) openContainers++;
        if (object.userData.catalogArm) arms.add(object.userData.catalogArm);
        if (object.userData.containerSign) signs.add(object.userData.containerSign);
        if (object instanceof THREE.Mesh) {
          object.material = Array.isArray(object.material) ? object.material.map(material => material.clone()) : object.material.clone();
          let owner: THREE.Object3D | null = object;
          while (owner && !owner.userData.campusModule) owner = owner.parent;
          object.userData.campusModule = owner?.userData.campusModule;
          // A multi-material glTF cabinet becomes a group of generically named meshes.
          // Preserve its identity before the meshes are moved into the campus module.
          let cabinet: THREE.Object3D | null = object;
          while (cabinet && !/cabinet/i.test(cabinet.name)) cabinet = cabinet.parent;
          if (cabinet) object.userData.electricalCabinet = true;
          // The container itself (body, doors, ribs, walls, logos), as opposed to the equipment inside.
          if (CONTAINER_SHELL.test(object.name)) object.userData.containerShell = true;
          meshes.push(object);
        }
      });
      // Import in the original row, then move each complete module into the courtyard.
      for (const spec of CAMPUS_MODULES) {
        if (!('sourceX' in spec)) continue;
        const module = modules.get(spec.id)!;
        module.position.set(spec.sourceX, 1.3, 0); module.rotation.y = 0;
      }
      group.updateWorldMatrix(true, true);
      for (const mesh of meshes) {
        const oldWorkshopEquipment = mesh.userData.campusModule === 'workshop' && /^(bench-leg|fabrication-bench|enclosed-mill|mill-|material-stock|tool-board|hanging-tool)/.test(mesh.name);
        if (mesh.userData.catalogArm || mesh.name.startsWith('hframe_mesh') || oldWorkshopEquipment) { mesh.removeFromParent(); release(mesh); }
        else modules.get(mesh.userData.campusModule)!.attach(mesh);
      }
      for (const spec of CAMPUS_MODULES) {
        const module = modules.get(spec.id)!;
        module.position.set(spec.x, 1.3, spec.z); module.rotation.y = spec.yaw;
        if (!('shellFrom' in spec)) continue;
        // The same container as its source, in the same place within it; its AMR sign is left
        // off, so no container number appears twice.
        for (const child of [...modules.get(spec.shellFrom)!.children]) {
          if (!(child instanceof THREE.Mesh) || !child.userData.containerShell || child.userData.amrLogo) continue;
          const copy = child.clone(); copy.userData = { ...child.userData, campusModule: spec.id };
          copy.material = Array.isArray(child.material) ? child.material.map(material => material.clone()) : child.material.clone();
          module.add(copy);
          if (copy.userData.openContainer) openContainers++;
        }
      }
      group.userData.catalogMeshes = gltf.parser.json.meshes.length; group.userData.containerSigns = signs.size;
      group.userData.openContainers = openContainers;
      robotCell = createRobotCell(modules.get('controls')!, rosie.scene);
      // Link geometry is shared with the mounted cell; only template materials are unused.
      rosie.scene.traverse(object => { if (object instanceof THREE.Mesh) for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose(); });
      onLoaded?.(arms.size);
    }).catch(onError);
  }
  return {
    group, modules, racks, rawMetals, controlLinks, get robotCell() { return robotCell; },
    present(_name: CampusFocus) {
      for (const child of group.children) child.visible = true;
    },
    focus(name: CampusFocus) {
      if (name !== 'campus') {
        const module = modules.get(name)!;
        return { target: module.position.clone(), radius: 3.5, direction: new THREE.Vector3(0, 0, 1).applyQuaternion(module.quaternion) };
      }
      return { target: new THREE.Vector3(0, 1.3, 1), radius: 11, direction: new THREE.Vector3(6, 8, 18) };
    },
    dispose() { disposed = true; decoder?.dispose(); release(group); group.removeFromParent(); },
  };
}

function release(group: THREE.Object3D) {
  const resources = new Set<{ dispose(): void }>();
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    resources.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      resources.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) resources.add(value);
    }
  });
  for (const resource of resources) resource.dispose();
}

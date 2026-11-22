import * as T from "three";

/** Place the drive within the existing catalog cabinet, not on the container wall. */
export function mountInsideCabinet(drive: T.Group, cabinet: T.Mesh) {
  cabinet.updateWorldMatrix(true, false);
  cabinet.geometry.computeBoundingBox();
  const bounds = cabinet.geometry.boundingBox!.clone().applyMatrix4(cabinet.matrixWorld);
  cabinet.add(drive);
  drive.rotation.set(0, Math.PI / 2, 0);
  drive.position.set(0, 0, 0);
  drive.updateWorldMatrix(true, true);
  const size = new T.Box3().setFromObject(drive).getSize(new T.Vector3());
  const room = bounds.getSize(new T.Vector3()).addScalar(-0.02);
  drive.scale.multiplyScalar(Math.min(1, room.x / size.x, room.y / size.y, room.z / size.z));
  drive.updateWorldMatrix(true, true);
  const current = new T.Box3().setFromObject(drive).getCenter(new T.Vector3());
  const target = bounds.getCenter(new T.Vector3());
  target.y += room.y * 0.1;
  drive.position.add(cabinet.worldToLocal(target).sub(cabinet.worldToLocal(current)));
  drive.updateWorldMatrix(true, true);
  return bounds.containsBox(new T.Box3().setFromObject(drive));
}

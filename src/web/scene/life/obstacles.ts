// What stands on a floor, read from the meshes the furniture is drawn with: nothing is copied from
// interiors.ts, so a piece that moves there moves here too.
import * as THREE from 'three';
import type { Seat } from './places';
import type { Rect } from './grid';

/** Chair seats and their backs, by size: the ordinary chair, and the visitor's armchair by intensive care beds. */
const SEATS: { seat: [number, number, number]; back: [number, number, number] }[] = [
  { seat: [0.55, 0.14, 0.55], back: [0.55, 0.48, 0.09] },
  { seat: [0.6, 0.16, 0.6], back: [0.1, 0.5, 0.6] },
];

/** `floorTop` is the height of the floor's surface. Call before beds and other things are added to `group`. */
export function readFloor(group: THREE.Object3D, floorTop: number): { obstacles: Rect[]; seats: Seat[] } {
  const obstacles: Rect[] = [];
  const boxes: { c: THREE.Vector3; s: THREE.Vector3 }[] = [];
  const matrix = new THREE.Matrix4();
  const box = new THREE.Box3();
  group.updateMatrixWorld(true);
  group.traverse((object) => {
    if (!(object instanceof THREE.InstancedMesh)) return;
    object.geometry.computeBoundingBox();
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, matrix);
      box.copy(object.geometry.boundingBox!).applyMatrix4(matrix.premultiply(object.matrixWorld));
      // Floor markings and whatever hangs above head height are walked over or under.
      if (box.max.y < floorTop + 0.12 || box.min.y > floorTop + 1.15) continue;
      const s = box.getSize(new THREE.Vector3());
      boxes.push({ c: box.getCenter(new THREE.Vector3()), s });
      obstacles.push({ x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z });
    }
  });
  const sized = (s: THREE.Vector3, [x, y, z]: [number, number, number]) =>
    Math.abs(s.y - y) < 0.01 && ((Math.abs(s.x - x) < 0.01 && Math.abs(s.z - z) < 0.01) || (Math.abs(s.x - z) < 0.01 && Math.abs(s.z - x) < 0.01));
  const seats: Seat[] = [];
  for (const kind of SEATS) {
    for (const seat of boxes.filter((b) => sized(b.s, kind.seat))) {
      const back = boxes.find((b) => sized(b.s, kind.back) && Math.hypot(b.c.x - seat.c.x, b.c.z - seat.c.z) < 0.35);
      // One looks away from the back.
      if (back) seats.push({ x: seat.c.x, z: seat.c.z, face: Math.atan2(seat.c.x - back.c.x, seat.c.z - back.c.z) });
    }
  }
  return { obstacles, seats };
}

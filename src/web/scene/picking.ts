// What is under the pointer. Rooms and beds are tested as plain boxes worked out from the model,
// so no extra meshes are needed.
import * as THREE from 'three';
import { BED_SIZE } from '../../core/building';
import type { HospitalModel, TransitionZone } from '../../shared/types';
import { FLOOR_H, bedPosition, floorY, roomRect, slotOfDept } from './geometry';
import type { Rect } from './geometry';
import type { Trash } from './kit';

export interface Pick {
  roomId: number;
  bedId: number | null;
  /** Set in the Zones view when a passage between two zones is chosen. */
  transition?: string;
}

const ray = new THREE.Raycaster();
const box = new THREE.Box3();
const hit = new THREE.Vector3();

/** The passage between zones under the pointer on an open floor, if any. */
export function pickTransition(
  model: HospitalModel, transitions: TransitionZone[], camera: THREE.Camera, ndc: THREE.Vector2, floor: number,
): TransitionZone | null {
  ray.setFromCamera(ndc, camera);
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(floorY(floor) + 0.15));
  const at = ray.ray.intersectPlane(plane, hit);
  if (!at) return null;
  return transitions.find((t) => {
    const slot = slotOfDept(model, t.dept);
    const x = at.x - slot.x - t.x;
    const z = at.z - slot.z - t.z;
    return slot.floor === floor && x >= 0 && x <= t.w && z >= 0 && z <= t.d;
  }) ?? null;
}

/** With a floor cut open only its rooms and beds count; otherwise every room, at full height. */
export function pickAt(model: HospitalModel, camera: THREE.Camera, ndc: THREE.Vector2, floor: number | null): Pick | null {
  ray.setFromCamera(ndc, camera);
  let best: Pick | null = null;
  let distance = Infinity;
  const test = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, found: Pick) => {
    box.min.set(x0, y0, z0);
    box.max.set(x1, y1, z1);
    if (!ray.ray.intersectBox(box, hit)) return;
    const d = hit.distanceTo(ray.ray.origin);
    if (d < distance) {
      distance = d;
      best = found;
    }
  };
  if (floor !== null) {
    for (const bed of model.beds) {
      const p = bedPosition(model, bed);
      if (p.floor !== floor) continue;
      test(
        p.x - BED_SIZE.w / 2 - 0.15, p.y, p.z - BED_SIZE.d / 2 - 0.1,
        p.x + BED_SIZE.w / 2 + 0.15, p.y + 1.1, p.z + BED_SIZE.d / 2 + 0.1,
        { roomId: bed.roomId, bedId: bed.id },
      );
    }
    if (best) return best;
  }
  for (const room of model.rooms) {
    const r = roomRect(model, room);
    if (floor !== null && r.floor !== floor) continue;
    test(r.x, r.y, r.z, r.x + r.w, r.y + (floor === null ? FLOOR_H : 0.3), r.z + r.d, { roomId: room.id, bedId: null });
  }
  return best;
}

/**
 * Marks a room without tinting what is in it: a bright outline round its walls and a little light on
 * its floor. From outside (a tall mark) it is a thin box outline on the facade.
 */
export class Highlight {
  private group = new THREE.Group();
  private floor: THREE.Mesh;
  private bars: THREE.Mesh[];
  private box: THREE.LineSegments;

  constructor(scene: THREE.Scene, trash: Trash, colour: string, strength: number) {
    const geometry = trash.keep(new THREE.BoxGeometry(1, 1, 1));
    this.floor = new THREE.Mesh(geometry, trash.keep(new THREE.MeshBasicMaterial({
      color: '#fff1d2', transparent: true, opacity: strength, blending: THREE.AdditiveBlending, depthWrite: false,
    })));
    const bright = trash.keep(new THREE.MeshBasicMaterial({ color: colour, toneMapped: false }));
    this.bars = [0, 1, 2, 3].map(() => new THREE.Mesh(geometry, bright));
    this.box = new THREE.LineSegments(
      trash.keep(new THREE.EdgesGeometry(geometry)),
      trash.keep(new THREE.LineBasicMaterial({ color: colour, toneMapped: false })),
    );
    this.group.add(this.floor, ...this.bars, this.box);
    this.group.visible = false;
    scene.add(this.group);
  }

  show(r: Rect, height: number) {
    const tall = height > 2;
    this.group.position.set(r.x + r.w / 2, r.y, r.z + r.d / 2);
    this.floor.visible = !tall;
    this.floor.scale.set(r.w - 0.2, 0.01, r.d - 0.2);
    this.floor.position.y = 0.17;
    this.bars.forEach((bar, i) => {
      bar.visible = !tall;
      const alongX = i < 2;
      const side = i % 2 ? 1 : -1;
      bar.position.set(alongX ? 0 : (side * (r.w - 0.14)) / 2, height + 0.06, alongX ? (side * (r.d - 0.14)) / 2 : 0);
      bar.scale.set(alongX ? r.w : 0.14, 0.08, alongX ? 0.14 : r.d);
    });
    // Seen from outside, the outline has to sit just proud of the facade.
    this.box.visible = tall;
    this.box.scale.set(r.w - 0.1, height, r.d + 0.9);
    this.box.position.y = 0.15 + height / 2;
    this.group.visible = true;
  }

  hide() {
    this.group.visible = false;
  }
}

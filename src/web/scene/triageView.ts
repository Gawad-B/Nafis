// Triage in the 3D hospital: what the colours of the Urgency view mean, and the lamp at the triage desk that
// shows how much the AI may do just now.
import * as THREE from 'three';
import type { HospitalModel, LiveState } from '../../shared/types';
import { aiLamp } from './colours';
import { roomRect } from './geometry';
import { PLATE } from './interiors';
import type { Trash } from './kit';

/** Beside the desk: from the middle of the room, and from the outer wall. */
const BESIDE = { across: 0.35, in: 3 };

export class TriageLamp {
  readonly floor: number;
  readonly group = new THREE.Group();
  private light: THREE.MeshBasicMaterial;

  private constructor(model: HospitalModel, room: HospitalModel['rooms'][number], trash: Trash) {
    const rect = roomRect(model, room);
    this.floor = rect.floor;
    this.light = trash.keep(new THREE.MeshBasicMaterial({ toneMapped: false }));
    const post = new THREE.Mesh(
      trash.keep(new THREE.CylinderGeometry(0.035, 0.05, 1.5, 10).translate(0, 0.75, 0)),
      trash.keep(new THREE.MeshStandardMaterial({ color: '#59626b', roughness: 0.5 })),
    );
    const lamp = new THREE.Mesh(trash.keep(new THREE.SphereGeometry(0.16, 20, 14).translate(0, 1.62, 0)), this.light);
    this.group.add(post, lamp);
    const z = room.side === 'N' ? rect.z + BESIDE.in : rect.z + rect.d - BESIDE.in;
    this.group.position.set(rect.x + rect.w / 2 + BESIDE.across, rect.y + PLATE, z);
  }

  /** null where the hospital has no triage room. */
  static in(model: HospitalModel, trash: Trash): TriageLamp | null {
    const room = model.rooms.find((r) => r.type === 'triage');
    return room ? new TriageLamp(model, room, trash) : null;
  }

  setLive(live: LiveState) {
    this.group.visible = live.triage !== undefined;
    if (live.triage) this.light.color.set(aiLamp(live.triage).colour);
  }
}

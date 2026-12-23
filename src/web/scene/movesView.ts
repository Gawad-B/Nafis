// What a move looks like in the scene: rings on the beds that can take the patient, the others
// dimmed, the bed that is dragged, and the bed that rolls to its new room. The rules are in moves.ts.
import * as THREE from 'three';
import type { HospitalModel } from '../../shared/types';
import { BED_PARTS, makeBedKit } from './bedParts';
import type { BedKit } from './bedParts';
import type { BedsView } from './beds';
import { floorY } from './geometry';
import { PLATE } from './interiors';
import { placeAt } from './kit';
import type { Trash } from './kit';
import { alongPath, lengthOf, movePath, piecesOf } from './moves';
import type { Leg, Piece } from './moves';
import type { TextureOf } from './textures';

/** Which beds to mark while a patient is being moved. */
export interface Targets {
  allowed: number[];
  blocked: number[];
  suggested: number | null;
  /** The bed the patient holds. */
  source: number | null;
}

const ROLL_MS = 2500;
const LIFT_HEIGHT = 0.35;
/** Share of a leg spent fading at the lift. */
const FADE = 0.25;

/** A rounded rectangle outline round a bed, flat on the floor. */
function ringGeometry(trash: Trash, width: number): THREE.BufferGeometry {
  const outline = (path: THREE.Shape | THREE.Path, w: number, d: number, r: number) => {
    path.moveTo(-w + r, -d);
    path.lineTo(w - r, -d);
    path.quadraticCurveTo(w, -d, w, -d + r);
    path.lineTo(w, d - r);
    path.quadraticCurveTo(w, d, w - r, d);
    path.lineTo(-w + r, d);
    path.quadraticCurveTo(-w, d, -w, d - r);
    path.lineTo(-w, -d + r);
    path.quadraticCurveTo(-w, -d, -w + r, -d);
  };
  const shape = new THREE.Shape();
  outline(shape, 0.72 + width, 1.28 + width, 0.3 + width);
  const hole = new THREE.Path();
  outline(hole, 0.72, 1.28, 0.3);
  shape.holes.push(hole);
  return trash.keep(new THREE.ShapeGeometry(shape, 4).rotateX(-Math.PI / 2));
}

interface Roll {
  from: number;
  to: number;
  legs: (Leg & { pieces: Piece[] })[];
  shares: number[];
  leg: number;
  t: number;
  copy: { group: THREE.Group; dispose(): void };
  done(): void;
}

export class MovesView {
  private model: HospitalModel;
  private beds: BedsView;
  private scene: THREE.Scene;
  private trash: Trash;
  private tex: TextureOf;
  private allowed: THREE.InstancedMesh[] = [];
  private suggested: THREE.Mesh;
  private source: THREE.Mesh;
  private dragged: { id: number; copy: { group: THREE.Group; dispose(): void } } | null = null;
  private rolls: Roll | null = null;
  /** A see-through set of bed materials, for fading at the lift. */
  private ghost: BedKit | null = null;
  private at = { x: 0, z: 0, turn: 0 };

  constructor(
    model: HospitalModel, beds: BedsView, floors: THREE.Group[], scene: THREE.Scene, trash: Trash, tex: TextureOf,
  ) {
    this.model = model;
    this.beds = beds;
    this.scene = scene;
    this.trash = trash;
    this.tex = tex;
    const paint = (colour: string) => trash.keep(new THREE.MeshBasicMaterial({ color: colour, toneMapped: false }));
    const thin = ringGeometry(trash, 0.09);
    const green = paint('#00b894');
    const perFloor = new Array<number>(floors.length).fill(0);
    for (const place of beds.places.values()) perFloor[place.floor] += 1;
    floors.forEach((group, floor) => {
      const mesh = new THREE.InstancedMesh(thin, green, Math.max(1, perFloor[floor]));
      mesh.count = 0;
      mesh.frustumCulled = false;
      group.add(mesh);
      this.allowed.push(mesh);
    });
    this.suggested = new THREE.Mesh(ringGeometry(trash, 0.22), paint('#0e7478'));
    this.source = new THREE.Mesh(thin, paint('#1b2733'));
    this.suggested.visible = this.source.visible = false;
  }

  /** Puts a single ring round one bed, on that bed's floor. */
  private ringOn(mesh: THREE.Mesh, id: number | null, floors: THREE.Object3D[]) {
    const place = id === null ? undefined : this.beds.places.get(id);
    mesh.visible = place !== undefined;
    if (!place) return;
    mesh.position.set(place.x, place.y + 0.035, place.z);
    mesh.rotation.y = place.turn;
    floors[place.floor].add(mesh);
  }

  setTargets(targets: Targets | null) {
    const floors = this.allowed.map((mesh) => mesh.parent!);
    for (const mesh of this.allowed) mesh.count = 0;
    for (const id of targets?.allowed ?? []) {
      const place = this.beds.places.get(id);
      if (!place || id === targets?.suggested) continue;
      const mesh = this.allowed[place.floor];
      placeAt(mesh, mesh.count++, place.x, place.y + 0.03, place.z, 1, place.turn);
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.ringOn(this.suggested, targets?.suggested ?? null, floors);
    this.ringOn(this.source, targets?.source ?? null, floors);
    this.beds.setDimmed(targets ? new Set(targets.blocked) : null);
  }

  // ---------- Dragging ----------

  lift(id: number) {
    this.drop();
    const place = this.beds.places.get(id);
    if (!place) return;
    const copy = this.beds.copy(id);
    copy.group.position.set(place.x, place.y + LIFT_HEIGHT, place.z);
    copy.group.rotation.y = place.turn;
    this.scene.add(copy.group);
    this.beds.hide(id, true);
    this.dragged = { id, copy };
  }

  dragTo(x: number, z: number) {
    const group = this.dragged?.copy.group;
    if (group) group.position.set(x, group.position.y, z);
  }

  /** Puts the dragged bed back where it came from. */
  drop() {
    if (!this.dragged) return;
    this.dragged.copy.dispose();
    this.beds.hide(this.dragged.id, false);
    this.dragged = null;
  }

  // ---------- Rolling ----------

  private ghostKit(): BedKit {
    if (!this.ghost) {
      this.ghost = makeBedKit(this.trash, this.tex);
      for (const part of BED_PARTS) this.ghost.material[part].transparent = true;
    }
    return this.ghost;
  }

  /** A hidden see-through bed, so that its shaders can be compiled before one is needed. */
  warmUp(): () => void {
    const first = this.beds.places.keys().next().value;
    if (first === undefined) return () => {};
    const copy = this.beds.copy(first, this.ghostKit());
    copy.group.position.y = -50;
    this.scene.add(copy.group);
    return () => copy.dispose();
  }

  private fade(opacity: number) {
    const kit = this.ghostKit();
    for (const part of BED_PARTS) kit.material[part].opacity = opacity;
  }

  /**
   * Rolls a copy of the bed `from` to the place of `to`, which stays empty until it arrives. Call this
   * before the new state is shown, so that the copy still has the patient in it.
   */
  roll(from: number, to: number, done: () => void) {
    this.finish();
    const start = this.beds.places.get(from);
    const end = this.beds.places.get(to);
    if (!start || !end) return;
    const legs = movePath(this.model, from, to).map((leg) => ({ ...leg, pieces: piecesOf(leg) }));
    const total = legs.reduce((sum, leg) => sum + lengthOf(leg.pieces), 0) || 1;
    const copy = this.beds.copy(from, this.ghostKit());
    copy.group.position.set(start.x, start.y, start.z);
    copy.group.rotation.y = start.turn;
    this.scene.add(copy.group);
    this.fade(1);
    this.beds.hide(to, true);
    this.rolls = {
      from, to, legs, shares: legs.map((leg) => lengthOf(leg.pieces) / total), leg: 0, t: 0,
      copy, done,
    };
  }

  /** Ends a roll at once: the bed is simply in its new place. */
  finish() {
    const roll = this.rolls;
    if (!roll) return;
    this.rolls = null;
    roll.copy.dispose();
    this.beds.hide(roll.to, false);
    roll.done();
  }

  /** Returns true while a bed is moving. A leg waits, unseen, until its floor is the one shown. */
  step(dtMs: number, floor: number | null): boolean {
    const roll = this.rolls;
    if (!roll) return false;
    const leg = roll.legs[roll.leg];
    const group = roll.copy.group;
    if (floor !== leg.floor) {
      // Seen from outside nothing is visible, so there is nothing to wait for.
      if (floor === null) {
        this.finish();
        return true;
      }
      // The first leg left behind is not replayed.
      if (leg.intoLift) {
        roll.leg += 1;
        roll.t = 0;
        return true;
      }
      group.visible = false;
      return false;
    }
    group.visible = true;
    roll.t = Math.min(1, roll.t + dtMs / Math.max(500, ROLL_MS * roll.shares[roll.leg]));
    const t = roll.t;
    alongPath(leg.pieces, t, this.at);
    group.position.set(this.at.x, floorY(leg.floor) + PLATE, this.at.z);
    group.rotation.y = this.at.turn;
    let opacity = 1;
    if (leg.intoLift && t > 1 - FADE) opacity = (1 - t) / FADE;
    if (leg.outOfLift && t < FADE) opacity = t / FADE;
    this.fade(opacity);
    if (t >= 1) {
      if (roll.leg + 1 < roll.legs.length) {
        roll.leg += 1;
        roll.t = 0;
        group.visible = false;
      } else this.finish();
    }
    return true;
  }

  /** The copies are not part of the trash, so they are freed here. */
  dispose() {
    this.drop();
    this.rolls?.copy.dispose();
    this.rolls = null;
    for (const mesh of this.allowed) mesh.dispose();
  }
}

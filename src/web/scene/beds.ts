// Every bed and patient, live. Each floor draws its beds with one instanced mesh per part; colours
// ease towards their new state. A bed can also be taken out of its place to be moved.
import * as THREE from 'three';
import type { BedLive, HospitalModel } from '../../shared/types';
import { BED_PARTS } from './bedParts';
import type { BedKit, BedPart } from './bedParts';
import { BED_COLOURS, LEVEL_COLOURS, NO_LEVEL, RAISED, bedLook, hash01, mix } from './colours';
import { bedPosition, bedTurn, floorCount } from './geometry';
import { PLATE } from './interiors';
import { placeAt, setColour } from './kit';

const EASE_MS = 400;
const DIM = 0.3;
const SKIN = ['#e2b394', '#bd8663', '#94644a', '#e8c4a8', '#6f4836'];
const HAIR = ['#2b211b', '#4a362a', '#7a5a3a', '#b9b4ac', '#191614'];
/** Parts that are tinted with the bed's status colour. */
const STATUS_PARTS: BedPart[] = ['blanket', 'cover', 'marker'];
/** Parts that are only there with a patient in the bed. */
const PERSON_PARTS = new Set<BedPart>(['blanket', 'skin', 'hair', 'gown']);

export interface BedPlace {
  id: number;
  floor: number;
  /** Index among the beds of its floor. */
  i: number;
  x: number; y: number; z: number;
  /** A quarter turn one way or the other: head to the west wall or to the east. */
  turn: number;
}

interface BedAnim {
  colour: THREE.Color; from: THREE.Color; to: THREE.Color;
  occupied: boolean;
  t: number;
}

type Meshes = Record<BedPart, THREE.InstancedMesh>;

const skinOf = (id: number) => SKIN[Math.floor(hash01(id) * SKIN.length)];
const hairOf = (id: number) => HAIR[Math.floor(hash01(id + 13) * HAIR.length)];

/** A set of the bed parts with room for `count` beds. */
function makeMeshes(kit: BedKit, count: number): Meshes {
  return Object.fromEntries(BED_PARTS.map((part) => {
    const mesh = new THREE.InstancedMesh(kit.geometry[part], kit.material[part], count);
    mesh.receiveShadow = part !== 'halo' && part !== 'marker';
    mesh.castShadow = part === 'frame' || part === 'blanket';
    return [part, mesh];
  })) as Meshes;
}

export class BedsView {
  readonly places = new Map<number, BedPlace>();
  private kit: BedKit;
  private anims = new Map<number, BedAnim>();
  private floors: (Meshes | null)[] = [];
  private moving = new Set<number>();
  private live = new Map<number, BedLive>();
  private hidden = new Set<number>();
  /** Beds greyed because they cannot take the patient being moved. */
  private dimmed = new Set<number>();
  /** In the Zones view the beds step back, so that the floor colours carry the picture. */
  private grey = false;
  private shade = new THREE.Color();
  /** Set in equipment mode: beds whose patient is on a ventilator or a monitor. */
  private flagged: Set<number> | null = null;
  /** Set in the Urgency view: patients whom triage made more urgent. The beds then carry the triage levels. */
  private raised: Set<number> | null = null;

  constructor(model: HospitalModel, parents: THREE.Group[], kit: BedKit) {
    this.kit = kit;
    for (let floor = 0; floor < floorCount(model); floor++) {
      const own = model.beds.filter((bed) => bedPosition(model, bed).floor === floor);
      if (own.length === 0) {
        this.floors.push(null);
        continue;
      }
      const meshes = makeMeshes(kit, own.length);
      this.floors.push(meshes);
      own.forEach((bed, i) => {
        const p = bedPosition(model, bed);
        const turn = bedTurn(model, bed);
        this.places.set(bed.id, { id: bed.id, floor, i, x: p.x, y: p.y + PLATE, z: p.z, turn });
        this.anims.set(bed.id, {
          colour: new THREE.Color(BED_COLOURS.available), from: new THREE.Color(), to: new THREE.Color(BED_COLOURS.available),
          occupied: false, t: 1,
        });
        for (const part of BED_PARTS) setColour(meshes[part], i, part === 'skin' ? skinOf(bed.id) : part === 'hair' ? hairOf(bed.id) : '#ffffff');
        this.apply(bed.id);
      });
      for (const part of BED_PARTS) {
        meshes[part].computeBoundingSphere();
        parents[floor].add(meshes[part]);
      }
      meshes.halo.visible = false;
    }
  }

  /** `instant` skips the easing, for the first state shown and for reduced motion. */
  setLive(beds: BedLive[], instant: boolean) {
    for (const bed of beds) this.live.set(bed.bedId, bed);
    this.retarget(instant);
  }

  /** Beds in the colour of equipment (`flagged`) or of the triage levels, with rings; null for the ordinary look. */
  setRings(flagged: Set<number> | null, raised: Set<number> | null) {
    this.flagged = flagged;
    this.raised = raised;
    (this.kit.material.halo as THREE.MeshBasicMaterial).color.set(raised ? RAISED : '#2f9e8f');
    for (const meshes of this.floors) if (meshes) meshes.halo.visible = flagged !== null || raised !== null;
    this.retarget(false);
    for (const id of this.places.keys()) this.apply(id);
  }

  setGrey(grey: boolean) {
    if (grey === this.grey) return;
    this.grey = grey;
    this.retarget(false);
  }

  /** The equipment view looks through every floor at once, so the patients are left out of it. */
  setDetail(full: boolean) {
    for (const meshes of this.floors) {
      if (meshes) meshes.skin.visible = meshes.hair.visible = meshes.gown.visible = full;
    }
  }

  private retarget(instant: boolean) {
    for (const [id, anim] of this.anims) {
      const bed = this.live.get(id);
      let colour: string = BED_COLOURS[bedLook(bed)];
      if (this.grey) colour = mix(colour, '#aeb2b7', 0.85);
      if (this.raised) colour = bed?.status === 'occupied' && bed.acuity !== null ? LEVEL_COLOURS[bed.acuity] : NO_LEVEL;
      if (this.flagged) colour = this.flagged.has(id) ? '#1f9e8c' : mix(colour, '#c4c6c8', 0.85);
      const occupied = bed?.status === 'occupied';
      const to = new THREE.Color(colour);
      if (to.equals(anim.to) && occupied === anim.occupied && !instant) continue;
      anim.from.copy(anim.colour);
      anim.to.copy(to);
      anim.occupied = occupied;
      anim.t = instant ? 1 : 0;
      if (instant) anim.colour.copy(to);
      else this.moving.add(id);
      this.apply(id);
    }
  }

  /** Returns true while something is still easing. */
  step(dtMs: number): boolean {
    for (const id of this.moving) {
      const a = this.anims.get(id)!;
      a.t = Math.min(1, a.t + dtMs / EASE_MS);
      a.colour.lerpColors(a.from, a.to, a.t);
      this.apply(id);
      if (a.t >= 1) this.moving.delete(id);
    }
    return this.moving.size > 0;
  }

  /** Greys out some beds, or none. */
  setDimmed(ids: Set<number> | null) {
    const before = this.dimmed;
    this.dimmed = ids ?? new Set();
    for (const id of this.places.keys()) {
      if (before.has(id) === this.dimmed.has(id)) continue;
      const p = this.places.get(id)!;
      const meshes = this.floors[p.floor]!;
      for (const part of BED_PARTS) {
        if (STATUS_PARTS.includes(part)) continue;
        this.shade.set(part === 'skin' ? skinOf(id) : part === 'hair' ? hairOf(id) : '#ffffff');
        setColour(meshes[part], p.i, this.shade.multiplyScalar(this.dimmed.has(id) ? DIM : 1));
      }
      this.apply(id);
    }
  }

  private ringed(id: number): boolean {
    const caseId = this.live.get(id)?.caseId;
    return this.flagged?.has(id) === true || (caseId != null && this.raised?.has(caseId) === true);
  }

  private apply(id: number) {
    const p = this.places.get(id)!;
    this.write(this.floors[p.floor]!, p.i, id, p.x, p.y, p.z, p.turn, !this.hidden.has(id));
  }

  /** Puts every part of one bed into a set of meshes. */
  private write(meshes: Meshes, i: number, id: number, x: number, y: number, z: number, turn: number, shown: boolean) {
    const a = this.anims.get(id)!;
    for (const part of BED_PARTS) {
      let there = shown;
      if (PERSON_PARTS.has(part)) there &&= a.occupied;
      else if (part === 'cover') there &&= !a.occupied;
      else if (part === 'halo') there &&= this.ringed(id);
      const mesh = meshes[part];
      placeAt(mesh, i, x, y, z, there ? 1 : 0, turn);
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.shade.copy(a.colour);
    // A copy that is being dragged is never dimmed.
    if (this.dimmed.has(id)) this.shade.multiplyScalar(DIM);
    for (const part of STATUS_PARTS) setColour(meshes[part], i, this.shade);
  }

  /** Hides a bed in its place, or shows it again. */
  hide(id: number, hidden: boolean) {
    if (hidden) this.hidden.add(id);
    else this.hidden.delete(id);
    if (this.places.has(id)) this.apply(id);
  }

  /**
   * A copy of one bed as its own object, to be dragged or rolled: it stands at the group's origin with
   * its head to the north. `dispose` frees it (the shapes and materials are shared and stay).
   */
  copy(id: number, kit: BedKit = this.kit): { group: THREE.Group; dispose(): void } {
    const group = new THREE.Group();
    const meshes = makeMeshes(kit, 1);
    for (const part of BED_PARTS) {
      setColour(meshes[part], 0, part === 'skin' ? skinOf(id) : part === 'hair' ? hairOf(id) : '#ffffff');
      // Its bounds change as it travels; skip the test.
      meshes[part].frustumCulled = false;
      meshes[part].castShadow = false;
      group.add(meshes[part]);
    }
    this.write(meshes, 0, id, 0, 0, 0, 0, true);
    meshes.halo.visible = false;
    return {
      group,
      dispose: () => {
        group.removeFromParent();
        for (const part of BED_PARTS) meshes[part].dispose();
      },
    };
  }
}

// The inside of one floor: plates, walls cut at 1.2 m with a light edge, and furniture by room type,
// all made of boxes, cylinders and rings.
import { TRANSITION_COLOUR } from './zoneFacts';
import { bedHead } from '../../core/building';
import * as THREE from 'three';
import type { DeptCode, HospitalModel, Room, Slot, TransitionZone } from '../../shared/types';
import { DEPT_TINTS, MAT, mix } from './colours';
import type { Foliage } from './foliage';
import { CORRIDOR, CUT_H, buildingBounds, coreGaps, floorCount, floorY, slotOfDept } from './geometry';
import { Batch, setColour, shadeMaterial } from './kit';
import type { Shapes, Trash } from './kit';
import { surface } from './materials';
import type { SurfaceMaterial, SurfaceOptions } from './materials';
import { bakeLightMap } from './lightmap';
import type { Lamp } from './lightmap';
import type { Photos } from './photo';
import type { TextureOf } from './textures';

/** Top of the floor plate above the floor's base level. */
export const PLATE = 0.12;

const C = {
  white: '#ecebe7', soft: '#d9d6cf', wood: '#b89674', dark: '#4a5058', steel: '#b4bac0', seat: '#647987',
  sofa: '#8f7d72', screen: '#8fbcd8', warm: '#f3e2c0', machine: '#eceef0',
  accent: '#5b8a92', box1: '#b5705c', box2: '#6c8fac', box3: '#c4ad74', linen: '#f2f0ea',
};

export interface Interior {
  group: THREE.Group;
  /** Room floor tiles, so a colour mode can repaint them by department. */
  floors: { mesh: THREE.InstancedMesh; dept: DeptCode[]; base: string[] } | null;
  /** Walls, furniture and floor, dimmed in equipment mode. */
  plain: SurfaceMaterial[];
  /** Scanners, operating tables, analysers and the like, lit up in equipment mode. */
  equipment: SurfaceMaterial;
  /** Meshes that throw a shadow when the floor is cut open. */
  casters: THREE.Mesh[];
}

interface Draw {
  floor: Batch; walls: Batch; solid: Batch; wood: Batch; equip: Batch; equipCyl: Batch; equipRing: Batch;
  glow: Batch; cyl: Batch; plants: Batch; shade: Batch; deck: Batch; pane: Batch;
}

/** Room coordinates: u runs west to east, v from the outer wall towards the corridor door. */
function roomFrame(slot: Slot, room: Room, y: number) {
  const x0 = slot.x + room.x;
  const z = (v: number) => slot.z + room.z + (room.side === 'N' ? v : room.d - v);
  const face = room.side === 'N' ? 1 : -1;
  /** Wooden pieces go to their own batch, and anything near the floor gets a soft shadow under it. */
  const box = (d: Draw, batch: Batch, u: number, v: number, h0: number, su: number, sh: number, sv: number, colour: string, ry = 0) => {
    if (h0 < 0.3 && sh > 0.08 && su < 9) d.shade.box(x0 + u, y + 0.006, z(v), su + 0.45, 0, sv + 0.45, '#ffffff', ry * face);
    return (batch === d.solid && colour === C.wood ? d.wood : batch).box(x0 + u, y + h0, z(v), su, sh, sv, colour, ry * face);
  };
  const post = (batch: Batch, u: number, v: number, h0: number, dia: number, h: number, colour: string) =>
    batch.box(x0 + u, y + h0, z(v), dia, h, dia, colour);
  return { x0, y, z, face, box, post, w: room.w, d: room.d };
}
type Frame = ReturnType<typeof roomFrame>;

function chair(f: Frame, d: Draw, u: number, v: number, back: -1 | 1, colour = C.seat) {
  f.box(d, d.solid, u, v, 0.25, 0.55, 0.14, 0.55, colour);
  f.box(d, d.solid, u, v + back * 0.24, 0.39, 0.55, 0.48, 0.09, colour);
  f.box(d, d.solid, u, v, 0, 0.12, 0.25, 0.12, C.dark);
}

/** A desk facing the corridor with a screen and a chair behind it. */
function desk(f: Frame, d: Draw, u: number, v: number, width = 1.6) {
  f.box(d, d.solid, u, v, 0.68, width, 0.07, 0.75, C.wood);
  for (const du of [-width / 2 + 0.06, width / 2 - 0.06]) f.box(d, d.solid, u + du, v, 0, 0.07, 0.68, 0.65, C.soft);
  f.box(d, d.solid, u, v + 0.1, 0.75, 0.62, 0.42, 0.05, C.dark);
  f.box(d, d.glow, u, v + 0.065, 0.8, 0.54, 0.32, 0.02, C.screen);
  chair(f, d, u, v - 0.7, -1, C.dark);
}

function plant(f: Frame, d: Draw, u: number, v: number) {
  d.plants.add({ x: f.x0 + u, y: f.y, z: f.z(v), sx: 1.15, sy: 1.15, sz: 1.15, colour: '#ffffff', ry: u + v });
}

function shelves(f: Frame, d: Draw, u: number, v: number, length: number, stock: boolean) {
  f.box(d, d.solid, u, v, 0, length, 0.08, 0.55, C.steel);
  f.box(d, d.solid, u, v, 0.55, length, 0.05, 0.55, C.steel);
  f.box(d, d.solid, u, v, 1.1, length, 0.05, 0.55, C.steel);
  for (const du of [-length / 2, length / 2]) f.box(d, d.solid, u + du, v, 0, 0.06, 1.2, 0.55, C.dark);
  const colours = stock ? [C.box1, C.box2, C.white, C.box3] : [C.soft, C.white, C.soft, C.box2];
  const n = Math.floor(length / 0.42);
  for (let level = 0; level < 2; level++) {
    for (let i = 0; i < n; i++) {
      f.box(d, d.solid, u - length / 2 + 0.25 + i * 0.42, v, 0.08 + level * 0.52, 0.32, 0.3, 0.4, colours[(i * 3 + level) % 4]);
    }
  }
}

/** A couch across the room with its head against the east wall. */
function couchAcross(f: Frame, d: Draw, u: number, v: number) {
  f.box(d, d.solid, u, v, 0, 1.6, 0.5, 0.55, C.steel);
  f.box(d, d.solid, u, v, 0.5, 1.95, 0.16, 0.75, C.accent);
  f.box(d, d.solid, u + 0.75, v, 0.66, 0.35, 0.12, 0.55, C.linen);
}

function couch(f: Frame, d: Draw, u: number, v: number) {
  f.box(d, d.solid, u, v, 0, 0.55, 0.5, 1.6, C.steel);
  f.box(d, d.solid, u, v, 0.5, 0.75, 0.16, 1.95, C.accent);
  f.box(d, d.solid, u, v - 0.75, 0.66, 0.55, 0.12, 0.35, C.linen);
}

/** A screen on a floor stand, part of the equipment. */
function monitor(f: Frame, d: Draw, u: number, v: number) {
  f.post(d.equip, u, v, 0, 0.1, 1.25, C.steel);
  f.box(d, d.equip, u, v, 0, 0.45, 0.07, 0.45, C.steel);
  f.box(d, d.equip, u, v, 1.2, 0.55, 0.38, 0.1, C.machine);
  f.box(d, d.glow, u, v + 0.06, 1.25, 0.46, 0.28, 0.02, '#8ff0c0');
}

/** The ring of a CT or MRI scanner with its patient table running through it. */
function scanner(f: Frame, d: Draw, depth: number) {
  const u = f.w / 2;
  d.equipRing.add({ x: f.x0 + u, y: f.y + 1.3, z: f.z(3.4), sx: 2.7, sy: 2.7, sz: depth, colour: C.machine });
  f.box(d, d.equip, u, 3.4, 0, 2.5, 0.42, depth * 0.28, C.machine);
  f.box(d, d.equip, u, 5.1, 0, 0.55, 0.72, 1.7, C.steel);
  f.box(d, d.equip, u, 4.7, 0.72, 0.7, 0.14, 2.9, C.accent);
  f.box(d, d.glow, u + 1.05, 3.4 + depth * 0.15, 1.1, 0.25, 0.2, 0.05, C.screen);
}

/** A bed as its room sees it: which wall its head is on and how far from the outer wall it stands. */
interface BedAt { west: boolean; v: number }

/** Distance from a side wall towards the middle of the room, from the west or from the east. */
const fromWall = (f: Frame, west: boolean, out: number) => (west ? out : f.w - out);

/**
 * What belongs to each bed: the panel on the wall behind its head with sockets and a lamp, the cabinet
 * beside it, and a curtain between it and its neighbour on the same wall. The bed's own monitor stands
 * on the other side of the headboard from the cabinet.
 */
function bedsides(beds: BedAt[], f: Frame, d: Draw) {
  for (const bed of beds) {
    const u = (out: number) => fromWall(f, bed.west, out);
    const beside = (bed.west ? 0.78 : -0.78) * f.face;
    f.box(d, d.equip, u(0.14), bed.v, 0.62, 0.07, 0.55, 1.4, C.machine);
    ['#4ee08a', '#ffd34d', '#5ab0ff'].forEach((colour, i) => f.box(d, d.glow, u(0.19), bed.v - 0.3 + i * 0.3, 0.8, 0.02, 0.1, 0.1, colour));
    f.box(d, d.glow, u(0.2), bed.v, 1.2, 0.09, 0.06, 0.7, C.warm);
    f.box(d, d.solid, u(0.38), bed.v + beside, 0, 0.45, 0.65, 0.45, C.wood);
  }
  for (const west of [true, false]) {
    const row = beds.filter((b) => b.west === west).map((b) => b.v).sort((a, b) => a - b);
    for (let i = 1; i < row.length; i++) {
      const v = (row[i - 1] + row[i]) / 2;
      f.box(d, d.solid, fromWall(f, west, 1.15), v, 1.22, 2.1, 0.04, 0.04, C.steel);
      for (let k = 0; k < 9; k++) f.box(d, d.solid, fromWall(f, west, 0.2 + k * 0.12), v + (k % 2) * 0.07, 0.25, 0.14, 0.97, 0.06, '#7f9ea6');
    }
  }
}

/** The infusion pumps stand beside the bed's own monitor: so far from the wall, and so far from the middle of the bed. */
const PUMPS = { out: 0.67, along: 1 };

/** Ventilator and its hoses, a pole of infusion pumps and an examination lamp round an intensive care bed. */
function intensiveCare(f: Frame, d: Draw, bed: BedAt, ventilator: boolean) {
  const u = (out: number) => fromWall(f, bed.west, out);
  const toCabinet = (bed.west ? 1 : -1) * f.face;
  const near = bed.v + toCabinet * 0.82;
  const far = bed.v - toCabinet * PUMPS.along;
  if (ventilator) {
    f.box(d, d.equip, u(1.05), near, 0, 0.55, 1, 0.5, C.machine);
    f.box(d, d.glow, u(1.05), near + toCabinet * 0.27, 0.7, 0.36, 0.24, 0.02, '#8ff0c0');
    f.box(d, d.equip, u(0.75), (near + bed.v) / 2, 0.92, 0.05, 0.05, 0.75, '#7fb6d8');
  }
  // Near the wall, out of the way of a bed that is turned to roll out.
  f.post(d.equip, u(PUMPS.out), far, 0, 0.07, 1.8, C.steel);
  for (let i = 0; i < 3; i++) {
    f.box(d, d.equip, u(PUMPS.out), far, 0.72 + i * 0.27, 0.3, 0.2, 0.3, C.machine);
    f.box(d, d.glow, u(PUMPS.out), far - toCabinet * 0.16, 0.79 + i * 0.27, 0.14, 0.07, 0.02, '#8fd8ff');
  }
  if (!ventilator) return;
  // Far enough past the foot end that the camera does not see it over the patient.
  const reach = bed.v + 2.4;
  f.post(d.equip, u(f.w - 0.35), reach, 0, 0.09, 2.1, C.steel);
  f.box(d, d.equip, u((f.w - 0.35 + 1.9) / 2), reach, 2.04, f.w - 2.25, 0.07, 0.07, C.steel);
  d.equipCyl.add({ x: f.x0 + u(1.9), y: f.y + 2.0, z: f.z(reach), sx: 0.55, sy: 0.12, sz: 0.55, colour: C.machine });
}

function furnish(room: Room, f: Frame, d: Draw, beds: BedAt[]) {
  const { w } = f;
  const mid = w / 2;
  // A plant by the door of the rooms that have none of their own.
  if (!PLANTED.has(room.type)) plant(f, d, room.type === 'ward' || room.type === 'bay' ? w - 0.45 : 0.45, f.d - 0.55);
  switch (room.type) {
    case 'ct':
    case 'mri':
      scanner(f, d, room.type === 'ct' ? 2.6 : 8);
      f.box(d, d.solid, 0.7, 7.6, 0, 0.8, 1.1, 1.6, C.soft);
      break;
    case 'xray':
      f.box(d, d.equip, mid, 3.6, 0.55, 0.9, 0.16, 2.3, C.machine);
      f.box(d, d.equip, mid, 3.6, 0, 0.5, 0.55, 1.2, C.steel);
      f.post(d.equip, mid - 1.7, 3.1, 0, 0.24, 2.2, C.steel);
      f.box(d, d.equip, mid - 0.85, 3.1, 2.05, 1.8, 0.14, 0.2, C.steel);
      f.box(d, d.equip, mid, 3.1, 1.55, 0.6, 0.5, 0.6, C.machine);
      f.box(d, d.equip, mid, 0.6, 0.3, 1.4, 1.5, 0.15, C.machine);
      desk(f, d, w - 1.5, 7);
      break;
    case 'ultrasound':
      couch(f, d, mid - 0.9, 2.8);
      f.box(d, d.equip, mid + 0.6, 2.6, 0, 0.75, 0.9, 0.65, C.machine);
      f.box(d, d.equip, mid + 0.6, 2.4, 0.95, 0.65, 0.45, 0.1, C.machine);
      f.box(d, d.glow, mid + 0.6, 2.46, 1.0, 0.55, 0.35, 0.02, C.screen);
      chair(f, d, mid + 0.6, 3.6, 1);
      break;
    case 'control':
      desk(f, d, mid, 3, w - 1.4);
      for (const du of [-1.1, 1.1]) {
        f.box(d, d.solid, mid + du, 3.1, 0.75, 0.7, 0.45, 0.05, C.dark);
        f.box(d, d.glow, mid + du, 3.065, 0.8, 0.6, 0.34, 0.02, C.screen);
      }
      break;
    case 'theatre':
      f.box(d, d.equip, mid, 4.2, 0, 0.55, 0.8, 0.9, C.steel);
      f.box(d, d.equip, mid, 4.2, 0.8, 0.75, 0.16, 2.2, C.accent);
      f.post(d.equip, mid - 2.2, 3.6, 0, 0.16, 2.3, C.steel);
      f.box(d, d.equip, mid - 1.1, 3.6, 2.22, 2.2, 0.1, 0.12, C.steel);
      d.equipCyl.add({ x: f.x0 + mid, y: f.y + 2.15, z: f.z(3.9), sx: 1.25, sy: 0.18, sz: 1.25, colour: C.machine });
      d.equipCyl.add({ x: f.x0 + mid, y: f.y + 2.05, z: f.z(3.9), sx: 0.8, sy: 0.03, sz: 0.8, colour: '#fff3cf' });
      // Anaesthetic machine and instrument trolleys.
      f.box(d, d.equip, mid + 0.1, 2.2, 0, 0.8, 1.2, 0.7, C.machine);
      f.box(d, d.glow, mid + 0.1, 2.57, 0.85, 0.45, 0.28, 0.02, '#8ff0c0');
      for (const [du, v] of [[2.2, 4], [2.2, 5.6]]) {
        f.box(d, d.solid, mid + du, v, 0.82, 1.1, 0.06, 0.6, C.steel);
        for (const s of [-0.45, 0.45]) f.box(d, d.solid, mid + du + s, v, 0, 0.06, 0.82, 0.5, C.steel);
      }
      f.box(d, d.solid, mid, 0.55, 0, w - 2, 0.9, 0.5, C.soft);
      // Instruments laid out, a second smaller lamp and the screen the surgeon reads.
      for (const [du, v] of [[2.2, 4], [2.2, 5.6]]) {
        for (let i = 0; i < 4; i++) f.box(d, d.equip, mid + du - 0.36 + i * 0.24, v, 0.89, 0.07, 0.04, 0.36, C.steel);
      }
      f.box(d, d.equip, mid + 0.7, 3.9, 2.3, 1.4, 0.07, 0.07, C.steel);
      d.equipCyl.add({ x: f.x0 + mid + 1.35, y: f.y + 2.2, z: f.z(3.9), sx: 0.7, sy: 0.14, sz: 0.7, colour: C.machine });
      f.post(d.equip, mid - 1.9, 1.5, 0, 0.07, 0.75, C.steel);
      f.box(d, d.equip, mid - 1.9, 1.5, 0.72, 0.8, 0.46, 0.06, C.dark);
      f.box(d, d.glow, mid - 1.9, 1.54, 0.75, 0.72, 0.4, 0.02, C.screen);
      f.post(d.equip, mid - 0.9, 5.6, 0, 0.06, 1.8, C.steel);
      f.box(d, d.equip, mid - 0.9, 5.6, 1.6, 0.26, 0.28, 0.1, C.machine);
      break;
    case 'prep':
      f.box(d, d.solid, mid, 0.6, 0, w - 1, 0.95, 0.6, C.steel);
      for (let i = 0; i < 4; i++) f.box(d, d.solid, 0.55, 2.4 + i * 0.72, 0, 0.6, 1.2, 0.66, i % 2 ? C.accent : C.seat);
      couch(f, d, mid + 0.9, 4.4);
      break;
    case 'recovery':
      for (let i = 0; i < 3; i++) {
        couch(f, d, 1.1 + i * ((w - 2.2) / 2), 2.2);
        monitor(f, d, 1.1 + i * ((w - 2.2) / 2) + 0.65, 1);
      }
      desk(f, d, mid, 6.4, 2.4);
      break;
    case 'reception':
      f.box(d, d.solid, mid, 3.6, 0, w * 0.5, 1.05, 0.55, C.wood);
      f.box(d, d.solid, mid, 3.6, 1.05, w * 0.5 + 0.2, 0.07, 0.72, C.linen);
      for (const s of [-1, 1]) f.box(d, d.solid, mid + s * (w * 0.25), 3, 0, 0.55, 1.05, 1.75, C.wood);
      for (let i = 0; i < 3; i++) {
        const u = mid - w * 0.14 + i * w * 0.14;
        f.box(d, d.glow, u, 3.3, 1.12, 0.55, 0.32, 0.05, C.screen);
        chair(f, d, u, 2.4, -1, C.dark);
      }
      for (let i = 0; i < Math.floor(w / 1.4) - 2; i++) chair(f, d, 1.6 + i * 1.4, 6.6, 1);
      plant(f, d, 0.7, 0.8);
      plant(f, d, w - 0.7, 0.8);
      break;
    case 'waiting': {
      const n = Math.floor((w - 1.4) / 0.72);
      for (const [v, back] of [[2, -1], [4.1, 1], [5.2, -1], [7.3, 1]] as const) {
        for (let i = 0; i < n; i++) chair(f, d, 0.9 + i * 0.72, v, back);
      }
      plant(f, d, w - 0.55, 0.7);
      f.box(d, d.solid, mid, 0.35, 0.5, Math.min(2, w - 2), 0.7, 0.08, C.dark);
      f.box(d, d.glow, mid, 0.41, 0.55, Math.min(1.8, w - 2.2), 0.55, 0.02, C.screen);
      break;
    }
    case 'clinic':
      desk(f, d, mid, 2, Math.min(1.5, w - 1));
      couch(f, d, 0.75, 5.4);
      chair(f, d, mid + 0.5, 3.4, 1);
      break;
    case 'office':
      desk(f, d, mid, 2.6, Math.min(2.2, w - 1.4));
      chair(f, d, mid - 0.5, 4, 1);
      chair(f, d, mid + 0.5, 4, 1);
      shelves(f, d, mid, 0.45, w - 1.4, false);
      plant(f, d, w - 0.6, 7.6);
      break;
    case 'station':
      // A nurse station: a U-shaped counter with screens.
      f.box(d, d.solid, mid, 6, 0, w - 1.2, 1.05, 0.55, C.wood);
      f.box(d, d.solid, mid, 6, 1.05, w - 1, 0.06, 0.7, C.linen);
      f.box(d, d.solid, 0.85, 4.6, 0, 0.55, 1.05, 2.3, C.wood);
      for (let i = 0; i < Math.max(2, Math.floor(w / 2)); i++) {
        const u = 1.6 + i * ((w - 3) / Math.max(1, Math.floor(w / 2) - 1));
        f.box(d, d.solid, u, 5.75, 1.1, 0.55, 0.36, 0.05, C.dark);
        f.box(d, d.glow, u, 5.72, 1.13, 0.48, 0.3, 0.02, C.screen);
        chair(f, d, u, 4.9, -1, C.dark);
      }
      shelves(f, d, mid, 0.5, w - 1.4, false);
      break;
    case 'store':
      for (let v = 1; v < 8; v += 2.1) shelves(f, d, mid, v, w - 1.4, false);
      break;
    case 'lab':
      for (let v = 1.1; v < 8; v += 2.6) {
        f.box(d, d.solid, mid, v, 0, w - 2, 0.86, 0.85, C.soft);
        f.box(d, d.solid, mid, v, 0.86, w - 1.9, 0.06, 0.95, C.dark);
        for (let u = 1.8; u < w - 1.5; u += 1.7) {
          f.box(d, d.equip, u, v, 0.92, 0.75, (Math.round(u + v) % 3) * 0.14 + 0.28, 0.55, C.machine);
          f.box(d, d.glow, u, v + 0.29, 1.0, 0.3, 0.12, 0.02, C.screen);
          d.cyl.add({ x: f.x0 + u, y: f.y + 0.28, z: f.z(v + 0.95), sx: 0.4, sy: 0.56, sz: 0.4, colour: C.seat });
        }
      }
      break;
    case 'coldstore':
      for (const v of [0.8, 4]) {
        for (let u = 1; u < w - 0.6; u += 1.15) {
          f.box(d, d.equip, u, v, 0, 1, 1.6, 0.85, C.machine);
          f.box(d, d.glow, u + 0.28, v + 0.44, 1.2, 0.18, 0.1, 0.02, C.screen);
        }
      }
      break;
    case 'pharmacy':
      for (let v = 0.7; v < 5.5; v += 1.55) shelves(f, d, mid, v, w - 1.8, true);
      f.box(d, d.solid, mid, 7.3, 0, w - 3, 1.05, 0.55, C.wood);
      for (const s of [-2.5, 2.5]) f.box(d, d.glow, mid + s, 7.15, 1.08, 0.5, 0.3, 0.05, C.screen);
      break;
    case 'meeting': {
      f.box(d, d.solid, mid, 4.3, 0.68, w - 3.6, 0.08, 1.8, C.wood);
      for (const s of [-1, 1]) f.box(d, d.solid, mid + s * (w / 2 - 2.6), 4.3, 0, 0.3, 0.68, 1.2, C.dark);
      for (let u = 2.3; u < w - 2; u += 0.95) {
        chair(f, d, u, 2.9, -1, C.dark);
        chair(f, d, u, 5.7, 1, C.dark);
      }
      f.box(d, d.solid, mid, 0.35, 0.55, 2.6, 0.85, 0.08, C.dark);
      f.box(d, d.glow, mid, 0.41, 0.62, 2.4, 0.7, 0.02, C.screen);
      break;
    }
    case 'server':
      for (const v of [1.6, 5]) {
        for (let u = 1.2; u < w - 1; u += 1) {
          f.box(d, d.equip, u, v, 0, 0.8, 1.7, 1.1, C.dark);
          for (let k = 0; k < 3; k++) f.box(d, d.glow, u - 0.15 + k * 0.15, v + 0.57, 1.2 + (k % 2) * 0.2, 0.08, 0.05, 0.02, '#7dffa8');
        }
      }
      break;
    case 'therapy':
      d.cyl.add({ x: f.x0 + mid, y: f.y + 0.02, z: f.z(4.4), sx: 6, sy: 0.04, sz: 6, colour: '#b99c7c' });
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        d.cyl.add({
          x: f.x0 + mid + Math.cos(a) * 2.5, y: f.y + 0.25, z: f.z(4.4) + Math.sin(a) * 2.5,
          sx: 0.75, sy: 0.5, sz: 0.75, colour: i % 2 ? C.sofa : C.seat,
        });
      }
      d.cyl.add({ x: f.x0 + mid, y: f.y + 0.22, z: f.z(4.4), sx: 1, sy: 0.44, sz: 1, colour: C.wood });
      plant(f, d, 0.8, 0.8);
      plant(f, d, w - 0.8, 0.8);
      break;
    case 'dayroom':
      for (const [u, v, turn] of [[3.2, 2.4, 0], [3.2, 6, 0], [w - 4, 2.4, 0]] as const) {
        f.box(d, d.solid, u, v, 0, 2.6, 0.45, 0.95, C.sofa, turn);
        f.box(d, d.solid, u, v - 0.4, 0.45, 2.6, 0.42, 0.18, C.sofa, turn);
        f.box(d, d.solid, u, v + 1.2, 0, 1.2, 0.35, 0.7, C.wood, turn);
      }
      f.box(d, d.solid, w - 3, 6.4, 0.68, 2, 0.07, 1.2, C.wood);
      for (const s of [-0.7, 0.7]) {
        chair(f, d, w - 3 + s, 5.4, -1);
        chair(f, d, w - 3 + s, 7.4, 1);
      }
      plant(f, d, w - 0.7, 0.8);
      break;
    case 'resus':
      f.box(d, d.equip, w - 0.6, 5.9, 0, 0.8, 1, 0.55, C.box1);
      for (const u of [mid - 2.3, mid + 2.3]) monitor(f, d, u, 0.7);
      desk(f, d, w - 1.3, 7, 1.3);
      break;
    case 'triage':
      desk(f, d, mid - 1, 3);
      chair(f, d, mid - 1, 4.4, 1);
      couchAcross(f, d, w - 1.2, 2.4);
      monitor(f, d, w - 2.3, 1);
      break;
    case 'bay':
    case 'ward':
      f.box(d, d.solid, 1, 8.2, 0, 1.2, 0.85, 0.45, C.soft);
      break;
    case 'icu':
    case 'aiir':
    case 'single':
      // Ventilator and pumps, and a chair for a visitor beyond the foot of the bed.
      for (const bed of beds) intensiveCare(f, d, bed, room.type !== 'single');
      // Everything stands along the walls: the bed is rolled out between them.
      f.box(d, d.solid, w - 0.48, 3.6, 0, 0.45, 0.27, 0.45, C.dark);
      f.box(d, d.solid, w - 0.48, 3.6, 0.27, 0.6, 0.16, 0.6, C.seat);
      f.box(d, d.solid, w - 0.23, 3.6, 0.43, 0.1, 0.5, 0.6, C.seat);
      f.box(d, d.solid, 0.37, 6.2, 0, 0.5, 0.85, 1.1, C.soft);
      break;
  }
  bedsides(beds, f, d);
}

/** What every room has besides its own furniture: a door, a bin, things on the walls, somewhere to sit. */
function dress(room: Room, f: Frame, d: Draw, anteroom: boolean) {
  const { w } = f;
  const depth = f.d;
  const bedded = room.type === 'ward' || room.type === 'bay';
  if (!OPEN_ROOMS.has(room.type)) {
    // The door leaf, standing open against the corridor wall, with its handle.
    const door = doorWidth(w);
    f.box(d, d.solid, (w - door) / 2 + 0.02, depth - 0.62, 0, 0.07, CUT_H - 0.05, door * 0.62, C.wood);
    f.box(d, d.solid, (w - door) / 2 + 0.07, depth - 0.9, 0.95, 0.04, 0.05, 0.14, C.steel);
  }
  // A bin by the door, and a hand wash basin with its dispenser.
  d.cyl.add({ x: f.x0 + w - 0.4, y: f.y, z: f.z(depth - 1.2), sx: 0.3, sy: 0.45, sz: 0.3, colour: C.dark });
  // In an anteroom the basin is on the door's side of the glass partition.
  const basin = depth - (anteroom ? 1.64 : 2.1);
  f.box(d, d.solid, w - 0.3, basin, 0.75, 0.3, 0.14, 0.5, C.white);
  f.box(d, d.solid, w - 0.18, basin, 1.0, 0.08, 0.18, 0.16, C.accent);
  // Panels on the side walls, where no bed's head is.
  if (!bedded) for (const [u, v, long, colour] of [[0.13, depth * 0.45, 1.5, C.accent], [w - 0.13, depth * 0.33, 1.0, C.sofa]] as const) {
    f.box(d, d.solid, u, v, 0.55, 0.05, 0.55, long, colour);
    f.box(d, d.solid, u, v, 0.66, 0.065, 0.3, long * 0.6, C.linen);
  }
  if (bedded) {
    // Two visitor chairs, either side of the door's way.
    chair(f, d, w * 0.3, depth - 1.4, 1);
    chair(f, d, Math.max(w * 0.7, 4.05), depth - 1.4, 1);
  } else if (w > 3) {
    chair(f, d, 0.75, depth - 1.7, 1);
    // A low cupboard with a screen on it.
    // In a resuscitation room it stands nearer the door, past the second bed.
    const v = room.type === 'resus' ? 6.25 : depth * 0.55;
    f.box(d, d.solid, 0.45, v, 0, 0.55, 0.75, 1.1, C.soft);
    f.box(d, d.solid, 0.42, v, 0.75, 0.06, 0.34, 0.5, C.dark);
    f.box(d, d.glow, 0.46, v, 0.79, 0.02, 0.26, 0.42, C.screen);
  }
}

const PLANTED = new Set<Room['type']>(['reception', 'waiting', 'office', 'therapy', 'dayroom', 'ct', 'mri', 'theatre', 'aiir', 'server', 'coldstore']);

const doorWidth = (roomWidth: number) => Math.min(1.7, roomWidth * 0.4);

const OPEN_ROOMS = new Set<Room['type']>(['waiting', 'reception', 'station', 'dayroom']);

/** A stretch of wall with its light cut edge. */
function wall(d: Draw, x: number, y: number, z: number, sx: number, sz: number, high = CUT_H) {
  d.walls.box(x, y, z, sx, high, sz, MAT.wall);
  if (high >= CUT_H) d.walls.box(x, y + high, z, sx + 0.03, 0.09, sz + 0.03, '#ffffff');
  d.shade.box(x, y + 0.004, z, sx + 0.7, 0, sz + 0.7, '#ffffff');
}

/**
 * An anteroom: a glass partition 2 m inside the corridor door, open in the middle, with hand rub and a
 * gown shelf. A screening point: a band on the corridor floor, a hand rub and a sign. `rooms` are those of its department.
 */
function passage(slot: Slot, t: TransitionZone, room: Room | undefined, rooms: Room[], y: number, d: Draw) {
  const x0 = slot.x + t.x;
  if (!room) {
    const edge = t.x === 0 ? x0 + t.w : x0;
    d.deck.box(edge, y + 0.014, slot.z + t.z + t.d / 2, 0.22, 0.012, t.d - 0.2, TRANSITION_COLOUR);
    /** Beside the band, but never in front of a door, where beds come out. */
    const beside = (side: Room['side']) => {
      const at = rooms.filter((r) => r.side === side && !OPEN_ROOMS.has(r.type)).map((r) => ({ middle: slot.x + r.x + r.w / 2, half: doorWidth(r.w) / 2 + 0.15 }))
        .find((door) => Math.abs(edge - door.middle) < door.half);
      return at ? at.middle + (edge < at.middle ? -at.half : at.half) : edge;
    };
    d.solid.box(beside('N'), y, slot.z + t.z + 0.3, 0.1, 1.25, 0.1, C.steel);
    d.solid.box(beside('N'), y + 1.25, slot.z + t.z + 0.3, 0.08, 0.3, 0.6, TRANSITION_COLOUR);
    d.equip.box(beside('S'), y + 0.85, slot.z + t.z + t.d - 0.3, 0.18, 0.32, 0.18, C.white);
    return;
  }
  const z = slot.z + (room.side === 'N' ? t.z : t.z + t.d);
  const inward = room.side === 'N' ? 1 : -1;
  const gap = Math.min(1.8, t.w * 0.42);
  const side = (t.w - gap) / 2;
  for (const x of [x0 + side / 2, x0 + t.w - side / 2]) {
    d.pane.box(x, y + 0.1, z, side - 0.1, CUT_H - 0.12, 0.04, '#bfe4ee');
    for (const h of [0.06, CUT_H - 0.04]) d.solid.box(x, y + h, z, side - 0.06, 0.07, 0.08, C.steel);
  }
  for (const x of [x0 + side, x0 + t.w - side]) d.solid.box(x, y, z, 0.09, CUT_H + 0.05, 0.11, C.steel);
  // Hand rub beside the door, gowns and gloves on a shelf against the side wall.
  d.equip.box(x0 + side - 0.2, y + 0.8, z + inward * 0.12, 0.16, 0.3, 0.14, C.white);
  d.solid.box(x0 + 0.3, y + 0.7, z + inward * 0.9, 0.34, 0.06, 0.9, C.steel);
  ['#8fb7d8', '#d9e6ef', '#7fc4b0'].forEach((colour, i) => d.solid.box(x0 + 0.3, y + 0.76, z + inward * (0.62 + i * 0.28), 0.28, 0.16, 0.22, colour));
}

function walls(slot: Slot, room: Room, y: number, d: Draw) {
  const x0 = slot.x + room.x;
  const z0 = slot.z + room.z;
  const north = room.side === 'N';
  const outer = north ? z0 + 0.17 : z0 + room.d - 0.17;
  const inner = north ? z0 + room.d : z0;
  // The outer wall has its windows: piers to the full cut height, a sill and a pane between them.
  const bays = Math.max(1, Math.round(room.w / 4));
  for (let i = 0; i < bays; i++) {
    const at = x0 + (room.w * i) / bays;
    const span = room.w / bays;
    for (const u of [0.35, span - 0.35]) wall(d, at + u, y, outer, 0.7, 0.34);
    wall(d, at + span / 2, y, outer, span - 1.4, 0.34, 0.5);
    d.glow.box(at + span / 2, y + 0.55, outer, span - 1.4, 0.5, 0.05, '#26406b');
    d.walls.box(at + span / 2, y + 1.05, outer, span - 1.4, 0.07, 0.1, '#ffffff');
  }
  wall(d, x0, y, z0 + room.d / 2, 0.2, room.d);
  if (room.x + room.w >= slot.w - 0.01) wall(d, x0 + room.w - 0.1, y, z0 + room.d / 2, 0.2, room.d);
  // The corridor wall, with a gap for the door.
  if (OPEN_ROOMS.has(room.type)) return;
  const door = doorWidth(room.w);
  const side = (room.w - door) / 2;
  wall(d, x0 + side / 2, y, inner, side, 0.2);
  wall(d, x0 + room.w - side / 2, y, inner, side, 0.2);
}

export function buildInterior(
  model: HospitalModel, floor: number, shapes: Shapes, trash: Trash, tex: TextureOf, foliage: Foliage, shadow: THREE.Texture,
  photos: Photos, transitions: TransitionZone[],
): Interior {
  const y = floorY(floor) + PLATE;
  const group = new THREE.Group();
  const d: Draw = {
    floor: new Batch(), walls: new Batch(), solid: new Batch(), wood: new Batch(), equip: new Batch(), equipCyl: new Batch(),
    equipRing: new Batch(), glow: new Batch(), cyl: new Batch(), plants: new Batch(), shade: new Batch(), deck: new Batch(),
    pane: new Batch(),
  };
  const tileDept: DeptCode[] = [];
  const tileBase: string[] = [];
  // Room floors come first in the floor batch, so a colour mode can repaint them by index.
  for (const dept of model.departments) {
    const slot = model.slots[dept.slotId];
    if (slot.floor !== floor) continue;
    for (const room of model.rooms.filter((r) => r.dept === dept.code)) {
      const base = mix(DEPT_TINTS[dept.code], '#fff1da', room.type === 'aiir' ? 0.45 : 0.82);
      d.floor.box(slot.x + room.x + room.w / 2, y - 0.02, slot.z + room.z + room.d / 2, room.w - 0.06, 0.035, room.d - 0.04, base);
      tileDept.push(dept.code);
      tileBase.push(base);
    }
  }

  for (const dept of model.departments) {
    const slot = model.slots[dept.slotId];
    if (slot.floor !== floor) continue;
    const cx = slot.x + slot.w / 2;
    d.walls.box(cx, floorY(floor) - 0.25, slot.z + slot.d / 2, slot.w + 0.2, 0.25 + PLATE - 0.02, slot.d + 0.2, MAT.concreteShade);
    d.deck.box(cx, y - 0.02, slot.z + (CORRIDOR.from + CORRIDOR.to) / 2, slot.w, 0.03, CORRIDOR.to - CORRIDOR.from, '#e4e2dc');
    // A line along the corridor in the department's colour, for finding the way.
    d.deck.box(cx, y + 0.011, slot.z + 11, slot.w - 1, 0.012, 0.18, mix(DEPT_TINTS[dept.code], '#000000', 0.15));
    for (const z of [slot.z + CORRIDOR.from, slot.z + CORRIDOR.to]) {
      // Corridor edge under the open rooms, so the corridor still reads there.
      d.deck.box(cx, y, z, slot.w, 0.025, 0.08, MAT.cap);
    }
    // End walls of the wing, open where the corridor leaves.
    for (const x of [slot.x + 0.08, slot.x + slot.w - 0.08]) {
      wall(d, x, y, slot.z + CORRIDOR.from / 2, 0.16, CORRIDOR.from);
      wall(d, x, y, slot.z + (CORRIDOR.to + slot.d) / 2, 0.16, slot.d - CORRIDOR.to);
    }
    for (const room of model.rooms.filter((r) => r.dept === dept.code)) {
      walls(slot, room, y, d);
      const frame = roomFrame(slot, room, y + 0.015);
      const beds = model.beds.filter((b) => b.roomId === room.id).map((bed) => ({
        west: bedHead(bed, room) === 'W', v: room.side === 'N' ? bed.z - room.z : room.z + room.d - bed.z,
      }));
      furnish(room, frame, d, beds);
      dress(room, frame, d, transitions.some((t) => t.roomId === room.id));
    }
  }

  // Stair and lift cores, cut like the rest, and the link corridor through them.
  for (const g of coreGaps(model)) {
    const cx = g.x + g.w / 2;
    d.walls.box(cx, floorY(floor) - 0.25, g.z + g.d / 2, g.w, 0.25 + PLATE - 0.02, g.d - 2, MAT.concreteShade);
    d.deck.box(cx, y - 0.02, g.z + 11, g.w, 0.03, 4, '#d2d0ca');
    for (const z of [g.z + 1.2, g.z + g.d - 1.2]) wall(d, cx, y, z, g.w - 0.4, 0.2);
    // Lift car.
    d.walls.box(cx, y, g.z + 4.6, g.w - 2.6, 0.04, 3, MAT.zinc);
    for (const x of [g.x + 1.3, g.x + g.w - 1.3]) wall(d, x, y, g.z + 4.6, 0.14, 3);
    wall(d, cx, y, g.z + 3.1, g.w - 2.6, 0.14);
    // Stair flight going down from this floor.
    for (let k = 0; k < 9; k++) {
      d.solid.box(g.x + 1.2 + k * 0.4, y, g.z + 18, 0.38, 0.06 + k * 0.09, 2.6, k % 2 ? MAT.concrete : MAT.concreteShade);
    }
    if (floor === floorCount(model) - 1) continue;
    d.glow.box(cx, y + 0.02, g.z + 7.4, 1.6, 0.02, 0.2, C.warm);
  }

  // Warm lamps: in every room, and one every few metres along the corridor.
  const lamps: Lamp[] = [];
  for (const dept of model.departments) {
    const slot = model.slots[dept.slotId];
    if (slot.floor !== floor) continue;
    for (const room of model.rooms.filter((r) => r.dept === dept.code)) {
      const x0 = slot.x + room.x;
      const z0 = slot.z + room.z;
      const count = Math.max(1, Math.round(room.w / 5));
      for (let i = 0; i < count; i++) {
        lamps.push({ x0, z0, w: room.w, d: room.d, x: x0 + (room.w * (i + 0.5)) / count, z: z0 + room.d * (room.side === 'N' ? 0.42 : 0.58), reach: 5 });
      }
    }
    // Spaced out, and none close to the ends, so the corridor has light and shade.
    for (let x = 5; x < slot.w - 2; x += 7.5) {
      lamps.push({ x0: slot.x + x - 2.5, z0: slot.z + CORRIDOR.from, w: 5, d: CORRIDOR.to - CORRIDOR.from, x: slot.x + x, z: slot.z + 11, reach: 3.2 });
    }
  }
  const beds = model.beds
    .filter((bed) => slotOfDept(model, bed.dept).floor === floor)
    .map((bed) => {
      const slot = slotOfDept(model, bed.dept);
      return { x: slot.x + bed.x, y: y + 0.4, z: slot.z + bed.z, sx: 2.15, sy: 0.6, sz: 1.05, colour: '#000000' };
    });
  const light = bakeLightMap(trash, buildingBounds(model), y, [
    ...d.walls.items, ...d.solid.items, ...d.wood.items, ...d.cyl.items, ...d.equip.items, ...d.equipCyl.items, ...beds,
  ], lamps);

  const paintOf = (more: Partial<SurfaceOptions> = {}) => surface(trash, { map: tex('paint'), name: 'paint', indoor: light, ...more });
  for (const t of transitions) {
    const slot = slotOfDept(model, t.dept);
    if (slot.floor === floor) passage(slot, t, model.rooms.find((r) => r.id === t.roomId), model.rooms.filter((r) => r.dept === t.dept), y, d);
  }
  // Ward floors are boards, the public ground floor is stone.
  const tiles = paintOf({ photo: photos.get('laminate'), photoColour: 0.8, gain: 1.8 });
  const deck = paintOf();
  const wallPaint = paintOf();
  const solid = paintOf({ bevel: 0.045 });
  const wood = surface(trash, { map: tex('wood'), name: 'wood', indoor: light, bevel: 0.03 });
  const equipment = paintOf({ bevel: 0.05 });
  const glow = trash.keep(new THREE.MeshBasicMaterial({}));
  d.deck.build(shapes.box, deck, group);

  const floorMesh = d.floor.build(shapes.box, tiles, group);
  const casters = [
    d.walls.build(shapes.box, wallPaint, group),
    d.solid.build(shapes.bevel, solid, group),
    d.wood.build(shapes.bevel, wood, group),
    d.cyl.build(shapes.cyl, wallPaint, group),
    d.equip.build(shapes.bevel, equipment, group),
    d.equipCyl.build(shapes.cyl, equipment, group),
    d.equipRing.build(shapes.ring, equipment, group),
    d.plants.build(foliage.plant.geometry, foliage.plant.material, group),
  ].flatMap((mesh) => (mesh ? [mesh] : []));
  d.glow.build(shapes.box, glow, group);
  d.pane.build(shapes.box, trash.keep(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.38, depthWrite: false, vertexColors: false })), group);
  const shade = d.shade.build(shapes.flat, shadeMaterial(trash, shadow, 0.14), group);
  if (shade) shade.renderOrder = 1;
  group.visible = false;
  return {
    group,
    floors: floorMesh && { mesh: floorMesh, dept: tileDept, base: tileBase },
    plain: [tiles, deck, wallPaint, solid, wood],
    equipment,
    casters,
  };
}

export function paintFloors(interior: Interior, tint: (dept: DeptCode) => string | null) {
  if (!interior.floors) return;
  const { mesh, dept, base } = interior.floors;
  // A data colour must read over the boards, so they keep only their grain then.
  const boards = interior.plain[0].userData as { first?: number; photoColour?: { value: number } };
  boards.first ??= boards.photoColour!.value;
  boards.photoColour!.value = dept.some((code) => tint(code)) ? 0 : boards.first;
  dept.forEach((code, i) => {
    const colour = tint(code);
    setColour(mesh, i, colour ? mix(colour, '#ffffff', 0.25) : base[i]);
  });
}

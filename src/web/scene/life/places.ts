// The places of a floor where somebody can be: beside every bed, on every chair, at basins, benches,
// theatre tables, the reception queue, the lifts and along the corridor. No three.js.
import type { DeptCode, HospitalModel, Room, RoomType, TransitionZone } from '../../../shared/types';
import { BED_SIZE, bedHead } from '../../../core/building';
import { CORRIDOR, coreGaps, slotOfDept } from '../geometry';
import type { Action } from './gait';
import type { Grid, Spot } from './grid';

/** A chair as the floor's furniture has it: its middle and the way one looks when sitting on it. */
export interface Seat { x: number; z: number; face: number }

export type Kind =
  | 'bed' | 'seat' | 'desk' | 'stand' | 'corridor' | 'basin' | 'rub' | 'queue' | 'theatre' | 'table' | 'bench' | 'lift' | 'door';

/** A place to be. `at` is walked to; a seat is then sat down on. */
export interface Place {
  kind: Kind;
  at: Spot;
  /** Heading once there: 0 looks south (+z), a quarter turn looks east. */
  face: number;
  seat?: Spot;
  roomId: number;
  roomType: RoomType | null;
  dept: DeptCode;
  /** Visitors and walking patients keep out. */
  staffOnly: boolean;
  bedId?: number;
  /** Position in the queue, 0 at the counter. */
  turn?: number;
  /** A room whose furniture shuts it off from the corridor: who works there stays inside. */
  island?: number;
  taken: boolean;
}

/** Space between two places where people stand or sit. */
const APART = 0.55;
const QUIET = new Set<RoomType>(['aiir', 'icu', 'theatre', 'lab', 'store', 'server', 'coldstore']);
const NORTH = Math.PI;

/** Stops after every room, so that the work can be spread over several pictures. */
export function* makePlaces(
  model: HospitalModel, floor: number, grid: Grid, seats: Seat[], redRooms: Set<number>,
  transitions: TransitionZone[], random: () => number,
): Generator<void, Place[]> {
  const places: Place[] = [];
  // Only what can be walked to from the corridor counts.
  const reach = new Map<DeptCode, Spot>();
  const depts = model.departments.filter((d) => slotOfDept(model, d.code).floor === floor);
  for (const d of depts) {
    const slot = slotOfDept(model, d.code);
    reach.set(d.code, grid.nearest(slot.x + slot.w / 2, slot.z + 11, 2)!);
  }
  const add = (p: Omit<Place, 'taken'>): boolean => {
    const here = p.seat ?? p.at;
    if (places.some((o) => Math.hypot((o.seat ?? o.at).x - here.x, (o.seat ?? o.at).z - here.z) < APART)) return false;
    let island: number | undefined;
    if (!grid.joined(reach.get(p.dept)!, p.at)) {
      // A laboratory's benches stand right behind its anteroom partition: its staff keep to the room.
      const first = places.find((o) => o.island === p.roomId);
      if (p.roomType !== 'lab' || p.kind === 'rub' || (first && !grid.joined(first.at, p.at))) return false;
      island = p.roomId;
    }
    places.push({ ...p, island, taken: false });
    return true;
  };

  for (const dept of depts) {
    const slot = slotOfDept(model, dept.code);
    const rooms = model.rooms.filter((r) => r.dept === dept.code);
    for (const room of rooms) {
      const x0 = slot.x + room.x;
      const z0 = slot.z + room.z;
      const north = room.side === 'N';
      /** z of a distance from the outer wall towards the door. */
      const zv = (v: number) => (north ? z0 + v : z0 + room.d - v);
      /** Looking towards the outer wall. */
      const outward = north ? NORTH : 0;
      const staffOnly = redRooms.has(room.id) || QUIET.has(room.type);
      const base = { roomId: room.id, roomType: room.type, dept: dept.code, staffOnly };
      const spot = (kind: Kind, x: number, z: number, face: number, more: Partial<Place> = {}, within = 0.25) => {
        const at = grid.nearest(x, z, within);
        return at !== null && add({ ...base, kind, at, face, ...more });
      };
      // The hand rub of an anteroom, before the partition on the corridor side.
      for (const t of transitions.filter((t) => t.kind === 'anteroom' && t.roomId === room.id)) {
        const gap = Math.min(1.8, t.w * 0.42);
        const line = slot.z + (north ? t.z : t.z + t.d);
        spot('rub', slot.x + t.x + (t.w - gap) / 2 - 0.2, line + (north ? 0.45 : -0.45), outward, { staffOnly: true }, 0.4);
      }
      if (room.type === 'reception') {
        for (let turn = 0; turn < 4; turn++) spot('queue', x0 + room.w / 2, zv(4.5 + turn * 0.75), outward, { turn, staffOnly: false }, 0.3);
      }
      if (room.type === 'triage') {
        // The nurse, beside the desk and turned to the patient on the chair in front of it.
        spot('stand', x0 + room.w / 2 - 2.15, zv(3.3), Math.atan2(1.15, north ? 1.1 : -1.1), { staffOnly: true }, 0.4);
      }
      if (room.type === 'theatre') {
        const mid = x0 + room.w / 2;
        // The patient on the table, the team on both sides of it, and whoever watches the anaesthetic.
        places.push({ ...base, kind: 'table', at: { x: mid, z: zv(4.2) }, face: north ? 0 : NORTH, taken: false });
        for (const [dx, v] of [[-0.75, 3.9], [0.75, 3.8], [-0.75, 4.75], [0.8, 4.8]]) {
          spot('theatre', mid + dx, zv(v), dx < 0 ? Math.PI / 2 : -Math.PI / 2);
        }
        spot('theatre', mid + 0.85, zv(2.2), -Math.PI / 2, {}, 0.4);
      }
      if (room.type === 'lab') {
        // The stools stand at the benches every 1.7 m: some sit on them, others stand in between. (The row
        // nearest the door runs into the anteroom, so nobody works there.)
        for (const v of [1.1, 3.7]) {
          for (let x = 1.8; x < room.w - 1.5; x += 3.4) {
            const at = grid.nearest(x0 + x, zv(v + 1.6), 0.2);
            if (at) add({ ...base, kind: 'bench', at, seat: { x: x0 + x, z: zv(v + 0.95) }, face: outward });
            spot('bench', x0 + x + 2.55, zv(v + 0.75), outward);
          }
        }
      }
      for (const bed of model.beds.filter((b) => b.roomId === room.id)) {
        const towardsHead = bedHead(bed, room) === 'W' ? -1 : 1;
        const bx = slot.x + bed.x;
        const bz = slot.z + bed.z;
        let found = false;
        // Both long sides, near the head where the monitor is, or further down where apparatus stands there.
        for (const side of [1, -1]) {
          const z = bz + side * (BED_SIZE.d / 2 + 0.3);
          found = [0.45, 0, -0.55].some((d) => spot('bed', bx + towardsHead * d, z, side > 0 ? NORTH : 0, { bedId: bed.id })) || found;
        }
        // Otherwise the foot end.
        if (!found) spot('bed', bx - towardsHead * (BED_SIZE.w / 2 + 0.35), bz, (towardsHead * Math.PI) / 2, { bedId: bed.id }, 0.6);
      }
      // The hand wash basin every room has by its door.
      if (room.type !== 'waiting' && room.type !== 'reception') spot('basin', x0 + room.w - 0.75, zv(room.d - 2.1), Math.PI / 2);
      for (const seat of seats.filter((s) => s.x >= x0 && s.x < x0 + room.w && s.z >= z0 && s.z < z0 + room.d)) {
        const front = [0.55, 0.7].map((d) => grid.nearest(seat.x + Math.sin(seat.face) * d, seat.z + Math.cos(seat.face) * d, 0.2))
          .find((p) => p !== null);
        if (!front) continue;
        // Chairs behind a counter or a desk are the staff's.
        const v = north ? seat.z - z0 : z0 + room.d - seat.z;
        const desk = room.type === 'station' || room.type === 'office' || room.type === 'control' || (room.type === 'reception' && v < 3.6);
        add({ ...base, kind: desk ? 'desk' : 'seat', at: front, seat: { x: seat.x, z: seat.z }, face: seat.face, staffOnly: staffOnly || desk });
      }
      for (let tries = 0, found = 0; tries < 30 && found < 3; tries++) {
        const x = x0 + 0.5 + random() * (room.w - 1);
        const z = z0 + 0.8 + random() * (room.d - 1.6);
        // Nobody stands over the patient at the triage desk.
        if (room.type === 'triage' && places.some((p) => p.roomId === room.id && p.seat && Math.hypot(p.seat.x - x, p.seat.z - z) < 1.3)) continue;
        if (grid.free(x, z) && add({ ...base, kind: 'stand', at: { x, z }, face: random() * Math.PI * 2 })) found++;
      }
      // A room so full that nothing was found can still be entered.
      if (!places.some((p) => p.roomId === room.id)) spot('stand', x0 + room.w / 2, zv(room.d - 0.7), outward, {}, 0.6);
      yield;
    }
    // Along the corridor, by the walls, where one can stop without blocking it.
    const corridor = { roomId: -1, roomType: null, dept: dept.code, staffOnly: false };
    for (let x = 2; x < slot.w - 1; x += 2.2) {
      for (const [z, face] of [[CORRIDOR.from + 0.6, 0], [CORRIDOR.to - 0.6, NORTH]]) {
        const at = grid.nearest(slot.x + x, slot.z + z, 0.4);
        // Not in front of a door: whoever stands there shuts it.
        const wall = face === NORTH ? 0.9 : -0.9;
        if (at && ![-0.6, -0.3, 0, 0.3, 0.6].some((dx) => grid.free(at.x + dx, at.z + wall))) add({ ...corridor, kind: 'corridor', at, face });
      }
    }
    // Lifts stand in the cores between the wings; each belongs to the wings beside it.
    for (const gap of coreGaps(model)) {
      if (Math.abs(gap.x - (slot.x + slot.w)) > 0.5 && Math.abs(gap.x + gap.w - slot.x) > 0.5) continue;
      for (const dx of [-0.8, 0, 0.8]) {
        const at = grid.nearest(gap.x + gap.w / 2 + dx, gap.z + CORRIDOR.from + 0.45, 0.4);
        if (at) add({ ...corridor, kind: 'lift', at, face: NORTH });
      }
    }
  }
  return places;
}

/** What a room is for, as far as the people in it care. */
export const isPublic = (room: Room) => !QUIET.has(room.type);

/** What one does on arriving at a place, unless a scene says otherwise. */
export const USUAL: Record<Kind, Action> = {
  bed: 'bend', seat: 'sit', desk: 'type', stand: 'stand', corridor: 'stand', basin: 'rub', rub: 'rub', queue: 'stand',
  theatre: 'bend', table: 'lie', bench: 'bend', lift: 'stand', door: 'stand',
};

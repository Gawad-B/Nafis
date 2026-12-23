// The virtual hospital of design section 3: 4 floors, 3 wings, one department per slot.
import type { Bed, Department, DeptCode, HospitalModel, Room, RoomType, Slot } from '../shared/types';

export const HOSPITAL_NAME = 'Meridian Teaching Hospital';

const WING_PITCH = 36;
const WING_W = 30;
const WING_D = 22;
const ROOM_D = 9;
const SOUTH_Z = 13; // the corridor is z 9..13
const BED_W = 1.0;
const BED_L = 2.1;
// Beds lie across the room, along the building, with the headboard against a side wall.
const HEAD_GAP = 0.2; // side wall to headboard
const FIRST_ROW = 1.6; // outer wall to the middle of the first bed
const ROW_STEP = 3.0; // from one row of beds to the next

// [code, name, kind, nurse ratio, north rooms, south rooms], in slot order.
// Rooms are "type:width[xbeds]", west to east; each side adds up to 30 m.
type Plan = [DeptCode, string, Department['kind'], number | null, string, string];

const PLAN: Plan[] = [
  ['ER', 'Emergency', 'emergency', 4,
    'resus:6x2 resus:6x2 triage:6 bay:6x4 bay:6x4', 'bay:6x4 bay:6x4 bay:6x4 bay:6x4 waiting:6'],
  ['RAD', 'Radiology', 'support', null,
    'ct:8 mri:10 control:6 office:6', 'xray:8 ultrasound:6 ultrasound:6 waiting:10'],
  ['OPD', 'Reception and outpatients', 'support', null,
    'reception:14 clinic:4 clinic:4 clinic:4 clinic:4', 'clinic:4 clinic:4 clinic:4 clinic:4 clinic:4 waiting:10'],
  ['OR', 'Operating theatres', 'support', null,
    'theatre:8 theatre:8 theatre:8 prep:6', 'theatre:8 theatre:8 theatre:8 recovery:6'],
  ['ICU', 'Intensive care', 'inpatient', 2,
    'icu:4x1 icu:4x1 icu:4x1 icu:4x1 icu:4x1 icu:4x1 station:6', 'icu:4x1 icu:4x1 aiir:4x1 aiir:4x1 store:6 office:8'],
  ['LAB', 'Laboratory', 'support', null,
    'lab:14 lab:8 lab:8', 'lab:12 coldstore:8 reception:10'],
  ['MED', 'Medical ward', 'inpatient', 6,
    'ward:6x4 ward:6x4 ward:6x4 ward:6x4 ward:6x4', 'ward:6x4 ward:6x4 ward:6x4 ward:6x4 single:3x1 station:3'],
  ['SDU', 'Step-down and cardiac', 'inpatient', 4,
    'ward:5x2 ward:5x2 ward:5x2 ward:5x2 ward:5x2 station:5', 'ward:5x2 ward:5x2 ward:5x2 single:4x1 single:4x1 store:7'],
  ['ISO', 'Isolation unit', 'inpatient', 4,
    'aiir:5x1 aiir:5x1 aiir:5x1 aiir:5x1 aiir:5x1 station:5', 'aiir:5x1 single:5x1 single:5x1 store:5 office:10'],
  ['SUR', 'Surgical ward', 'inpatient', 6,
    'ward:6x4 ward:6x4 ward:6x4 ward:6x4 station:6', 'ward:6x4 ward:6x4 ward:6x4 single:3.5x1 single:3.5x1 store:5'],
  ['PSY', 'Mental health', 'inpatient', 6,
    'ward:5x2 ward:5x2 station:6 therapy:14', 'single:4x1 single:4x1 single:4x1 single:4x1 dayroom:14'],
  ['PHA', 'Pharmacy and administration', 'support', null,
    'pharmacy:14 coldstore:6 office:10', 'meeting:10 office:6 office:6 server:8'],
];

const pressureOf = (type: RoomType): Room['pressure'] =>
  type === 'aiir' ? 'negative' : type === 'theatre' ? 'positive' : 'neutral';

/**
 * Bed centres: one or two beds have their heads on the west wall, one behind the other; four face each
 * other from both side walls. Beds fill rows from the outer wall, so they stay away from the door.
 */
function bedSpots(room: Room, count: number): { x: number; z: number }[] {
  const walls = count > 2 ? 2 : 1;
  return Array.from({ length: count }, (_, i) => {
    const reach = HEAD_GAP + BED_L / 2;
    const x = i % walls === 1 ? room.x + room.w - reach : room.x + reach;
    const depth = FIRST_ROW + Math.floor(i / walls) * ROW_STEP;
    // North rooms have their door at the south edge, south rooms at the north edge.
    const z = room.side === 'N' ? room.z + depth : room.z + room.d - depth;
    return { x, z };
  });
}

/** Which side wall a bed's head is against. Worked out from where it stands, so it is never stored. */
export const bedHead = (bed: Pick<Bed, 'x'>, room: Pick<Room, 'x' | 'w'>): 'W' | 'E' =>
  bed.x < room.x + room.w / 2 ? 'W' : 'E';

export function buildHospital(): HospitalModel {
  const slots: Slot[] = PLAN.map((_, id) => {
    const floor = Math.floor(id / 3);
    const wing = id % 3;
    return { id, floor, wing, x: wing * WING_PITCH, z: 0, w: WING_W, d: WING_D };
  });
  const departments: Department[] = [];
  const rooms: Room[] = [];
  const beds: Bed[] = [];

  PLAN.forEach(([dept, name, kind, nurseRatio, north, south], slotId) => {
    departments.push({ code: dept, name, kind, slotId, nurseRatio });
    for (const [side, spec] of [['N', north], ['S', south]] as const) {
      let x = 0;
      spec.split(' ').forEach((item, i) => {
        const [type, size] = item.split(':') as [RoomType, string];
        const [w, bedCount = 0] = size.split('x').map(Number);
        const room: Room = {
          id: rooms.length + 1, dept, code: `${dept}-${side}${i + 1}`, type, side,
          x, z: side === 'N' ? 0 : SOUTH_Z, w, d: ROOM_D, pressure: pressureOf(type),
        };
        rooms.push(room);
        bedSpots(room, bedCount).forEach((spot, b) => {
          beds.push({ id: beds.length + 1, code: `${room.code}-${b + 1}`, roomId: room.id, dept, ...spot });
        });
        x += w;
      });
    }
  });

  return { slots, departments, rooms, beds };
}

/** The space a bed takes: `w` along x (its length), `d` along z (its width). */
export const BED_SIZE = { w: BED_L, d: BED_W };

/** Walking metres: along the floor, or to a lift, up or down and along again. */
export function slotDistance(a: Slot, b: Slot): number {
  if (a.id === b.id) return 0;
  const wings = Math.abs(a.wing - b.wing);
  const floors = Math.abs(a.floor - b.floor);
  if (floors === 0) return WING_PITCH * wings;
  return WING_PITCH * Math.max(1, wings) + 20 + 4.2 * floors;
}

export function deptDistance(model: HospitalModel, a: DeptCode, b: DeptCode): number {
  const slotOf = (code: DeptCode): Slot => model.slots[model.departments.find((d) => d.code === code)!.slotId];
  return slotDistance(slotOf(a), slotOf(b));
}

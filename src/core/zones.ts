// Course risk zoning: R = sum(weight * score), Green < 2.5 <= Yellow < 4.0 <= Red (design section 8).
import type {
  DeptCode, HospitalModel, Isolation, RiskFactor, Room, RoomType, RoomZone, TransitionZone, Zone, ZoneReport, ZoneRow,
} from '../shared/types';

export const ZONE_WEIGHTS: Record<RiskFactor, number> = {
  infection: 0.3, air: 0.2, access: 0.25, equipment: 0.15, training: 0.1,
};

const FACTORS = Object.keys(ZONE_WEIGHTS) as RiskFactor[];

const s = (infection: number, air: number, access: number, equipment: number, training: number): Record<RiskFactor, number> =>
  ({ infection, air, access, equipment, training });

// Scores 1 (low) to 5 (high). Generated for this project: no data source has them.
export const DEPT_RISK: Record<DeptCode, Record<RiskFactor, number>> = {
  //        infection, air, access, equipment, training
  ER: s(5, 4, 2, 4, 4), // 3.80: infectious walk-ins, but open to the public
  RAD: s(3, 3, 4, 5, 4), // 3.65: radiation and heavy equipment
  OPD: s(3, 3, 2, 2, 3), // 2.60
  OR: s(5, 5, 5, 4, 5), // 4.85
  ICU: s(5, 4, 5, 5, 5), // 4.80
  LAB: s(5, 4, 3, 3, 5), // 4.00: specimens and chemicals
  MED: s(4, 3, 2, 2, 3), // 2.90
  SDU: s(3, 3, 4, 4, 4), // 3.50
  ISO: s(5, 5, 4, 3, 4), // 4.35
  SUR: s(4, 3, 3, 2, 3), // 3.15
  PSY: s(2, 1, 5, 1, 5), // 2.70: controlled access and trained staff
  PHA: s(2, 3, 5, 2, 4), // 3.15: controlled drugs
};

// Rounding to two decimals removes floating-point noise, so 2.5 and 4.0 land exactly.
export const riskTotal = (scores: Record<RiskFactor, number>): number =>
  Math.round(FACTORS.reduce((sum, f) => sum + ZONE_WEIGHTS[f] * scores[f], 0) * 100) / 100;

export const classifyZone = (total: number): Zone => (total < 2.5 ? 'green' : total < 4 ? 'yellow' : 'red');

// Fewest score steps that change the zone; ties go to the smaller change of the total.
function flipOf(scores: Record<RiskFactor, number>): ZoneRow['flip'] {
  const zone = classifyZone(riskTotal(scores));
  const options = FACTORS.flatMap((factor) =>
    [1, 2, 3, 4, 5].map((to) => ({
      factor, from: scores[factor], to, zone: classifyZone(riskTotal({ ...scores, [factor]: to })),
    })),
  ).filter((o) => o.zone !== zone);
  const steps = (o: (typeof options)[number]): number => Math.abs(o.to - o.from);
  options.sort((a, b) => steps(a) - steps(b) || steps(a) * ZONE_WEIGHTS[a.factor] - steps(b) * ZONE_WEIGHTS[b.factor]);
  return options[0] ?? null;
}

// Public and administrative rooms are green whatever their department scores.
const GREEN_ROOMS: RoomType[] = ['reception', 'office', 'meeting', 'waiting', 'dayroom'];

/** One room's zone: a public room is green; any other takes its department's zone. */
export const roomZone = (type: RoomType, deptZone: Zone): Zone => (GREEN_ROOMS.includes(type) ? 'green' : deptZone);

// "Zones are dynamic" (lecture): these rooms of a yellow department take in patients who need isolation.
const DYNAMIC_ROOMS: RoomType[] = ['bay', 'resus', 'single'];

/** The zone a room is in now: a dynamic room turns red while one of its patients needs isolation. */
export const zoneNow = (room: RoomZone, isolations: (Isolation | null)[]): Zone =>
  room.dynamic && isolations.some((i) => i === 'airborne' || i === 'contact') ? 'red' : room.zone;

// Transitions (green to yellow to red). No bed, bed rule or result depends on them.
const SCREENING_W = 2.5;
const ANTEROOM_D = 2;
const CORRIDOR_Z = 9;
const CORRIDOR_D = 4;
/** Rooms of a red department that are entered through an anteroom. */
const ANTEROOM_ROOMS: RoomType[] = ['theatre', 'lab', 'icu', 'aiir', 'single'];

/** A screening point where a department meets a lift lobby, and anterooms inside high-risk rooms. */
function transitionZones(model: HospitalModel, zoneOf: Map<DeptCode, Zone>): TransitionZone[] {
  const wings = model.slots.map((slot) => slot.wing);
  const [first, last] = [Math.min(...wings), Math.max(...wings)];
  const screening = model.departments.flatMap((dept) => {
    const slot = model.slots[dept.slotId];
    // West to east: the ends of this wing that have another wing next to them.
    const ends = [...(slot.wing > first ? [0] : []), ...(slot.wing < last ? [slot.w - SCREENING_W] : [])];
    return ends.map((x, i): TransitionZone => ({
      code: `${dept.code}-E${i + 1}`, kind: 'screening', dept: dept.code, roomId: null, from: 'green', to: 'yellow',
      x, z: CORRIDOR_Z, w: SCREENING_W, d: CORRIDOR_D,
    }));
  });
  const anterooms = model.rooms
    .filter((room) => ANTEROOM_ROOMS.includes(room.type) && zoneOf.get(room.dept) === 'red')
    .map((room): TransitionZone => ({
      code: `${room.code}-A`, kind: 'anteroom', dept: room.dept, roomId: room.id, from: 'yellow', to: 'red',
      // On the corridor side: the south end of a north room, the north end of a south room.
      x: room.x, z: room.side === 'N' ? room.z + room.d - ANTEROOM_D : room.z, w: room.w, d: ANTEROOM_D,
    }));
  return [...screening, ...anterooms];
}

const areaOf = (r: Pick<Room, 'w' | 'd'>): number => r.w * r.d;

export function zoneReport(model: HospitalModel, scores: Record<DeptCode, Record<RiskFactor, number>>): ZoneReport {
  const rows: ZoneRow[] = model.departments.map((dept) => {
    const own = scores[dept.code];
    const total = riskTotal(own);
    const zone = classifyZone(total);
    let areaM2 = 0;
    for (const room of model.rooms) {
      if (room.dept !== dept.code) continue;
      areaM2 += areaOf(room);
    }
    const top = FACTORS.reduce((a, b) => (ZONE_WEIGHTS[b] * own[b] > ZONE_WEIGHTS[a] * own[a] + 1e-9 ? b : a));
    return { dept: dept.code, name: dept.name, scores: own, total, zone, top, areaM2, flip: flipOf(own) };
  });

  const zoneOf = new Map(rows.map((row) => [row.dept, row.zone]));
  const rooms: RoomZone[] = model.rooms.map((room) => {
    const zone = roomZone(room.type, zoneOf.get(room.dept)!);
    return { roomId: room.id, zone, dynamic: zone === 'yellow' && DYNAMIC_ROOMS.includes(room.type) };
  });
  const transitions = transitionZones(model, zoneOf);

  // Floor area: dynamic rooms count as Dynamic, anterooms are taken out of red and screening points out
  // of the corridors. Corridors and lift cores are whatever is left: every floor spans all wings.
  const area = { green: 0, yellow: 0, red: 0, dynamic: 0 };
  model.rooms.forEach((room, i) => { area[rooms[i].dynamic ? 'dynamic' : rooms[i].zone] += areaOf(room); });
  const roomArea = area.green + area.yellow + area.red + area.dynamic;
  let transition = 0;
  for (const t of transitions) {
    transition += areaOf(t);
    if (t.kind === 'anteroom') area.red -= areaOf(t);
  }
  const floors = new Set(model.slots.map((slot) => slot.floor)).size;
  const length = Math.max(...model.slots.map((slot) => slot.x + slot.w));
  const floorArea = floors * length * model.slots[0].d;
  const screening = transitions.filter((t) => t.kind === 'screening').reduce((sum, t) => sum + areaOf(t), 0);
  const circulation = floorArea - roomArea - screening;

  return {
    rooms,
    transitions,
    weights: ZONE_WEIGHTS,
    rows,
    area: ([
      ['Green', area.green], ['Yellow', area.yellow], ['Red', area.red], ['Dynamic', area.dynamic],
      ['Transition', transition], ['Corridors and lifts', circulation],
    ] as const).map(([label, m2]) => ({ label, m2, share: m2 / floorArea })),
  };
}

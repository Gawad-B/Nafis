// Everything about the virtual hospital that no data source has: staff, equipment, targets, risk and flows.
// Pure and seeded: the same model and roster always give the same rows. Keys are database column names.
import { DEPT_FLOWS } from '../core/layout';
import { VENTILATOR_COUNT } from '../core/resources';
import { deriveSeed, makeRng } from '../core/rng';
import { minToIso } from '../core/time';
import { nursesOn } from '../core/roster';
import { DEPT_RISK } from '../core/zones';
import type { DeptCode, HospitalModel, NurseRoster, RoomType, ShiftName } from '../shared/types';

export const SEED = 412;
/** Days of arrivals generated. */
export const TIMELINE_DAYS = 120;
/** The live hospital starts after 35 days of history, at 08:00. */
export const LIVE_START_MIN = 35 * 1440 + 8 * 60;

// ---------- Staff ----------

export interface StaffRow { id: number; code: string; role: 'nurse' | 'doctor'; dept: DeptCode }
export interface ShiftRow { staff_id: number; day: string; shift: ShiftName; present: boolean }

const SHIFTS: ShiftName[] = ['morning', 'evening', 'night'];
type PerShift = [number, number, number];

// Departments without beds: a small fixed team, never absent.
const SUPPORT_NURSES: Partial<Record<DeptCode, PerShift>> = {
  RAD: [1, 1, 1], OPD: [2, 1, 0], OR: [3, 2, 1],
};
const DOCTORS: Partial<Record<DeptCode, PerShift>> = {
  ER: [4, 4, 3], ICU: [2, 2, 1], MED: [3, 2, 1], SDU: [2, 1, 1], ISO: [1, 1, 1], SUR: [3, 2, 1], PSY: [1, 1, 1],
  RAD: [1, 1, 1], OPD: [3, 1, 0], OR: [3, 2, 1], LAB: [1, 1, 1], PHA: [1, 1, 0],
};

interface Duty { day: number; shift: number; rostered: number; present: number }
interface Worker { days: Set<number>; nights: Set<number>; total: number; duties: { duty: Duty; present: boolean }[] }

// Days worked in the 7 days ending with `day`.
const recent = (w: Worker, day: number): number => {
  let n = 0;
  for (let d = day - 6; d <= day; d++) if (w.days.has(d)) n++;
  return n;
};

/**
 * Fills each shift with the least-worked nurses (or doctors) who may take it: one shift a day, at most
 * 5 days in any 7, no morning after a night. The team grows whenever nobody is allowed.
 */
function schedule(duties: Duty[]): Worker[] {
  const team: Worker[] = [];
  const hire = (): Worker => {
    const w: Worker = { days: new Set(), nights: new Set(), total: 0, duties: [] };
    team.push(w);
    return w;
  };
  // Start near the size the 5-day rule needs, so the work is shared from the first day.
  const perDay = Math.max(...[0, 1, 2].map((s) => duties.find((d) => d.shift === s)?.rostered ?? 0)) * 3;
  for (let i = 0; i < Math.ceil((perDay * 7) / 5); i++) hire();

  for (const duty of duties) {
    const { day, shift } = duty;
    const free = team
      .filter((w) => !w.days.has(day) && recent(w, day) < 5 && !(shift === 0 && w.nights.has(day - 1)))
      .sort((a, b) => recent(a, day) - recent(b, day) || a.total - b.total);
    while (free.length < duty.rostered) free.push(hire());
    // Absences rotate with the duty number, so the same person is not always the one missing.
    const firstAbsent = duty.rostered === 0 ? 0 : (day * 3 + shift + 3) % duty.rostered;
    for (let i = 0; i < duty.rostered; i++) {
      const w = free[i];
      w.days.add(day);
      if (shift === 2) w.nights.add(day);
      w.total++;
      const offset = (i - firstAbsent + duty.rostered) % duty.rostered;
      w.duties.push({ duty, present: offset >= duty.rostered - duty.present });
    }
  }
  return team.filter((w) => w.total > 0);
}

/**
 * Staff and their shifts from the night already running at minute 0 to the end of the timeline.
 * In departments with beds the nurses present on every shift are exactly nursesOn(roster).
 */
export function generateStaff(
  model: HospitalModel, roster: NurseRoster, days: number = TIMELINE_DAYS,
): { staff: StaffRow[]; shifts: ShiftRow[] } {
  const staff: StaffRow[] = [];
  const shifts: ShiftRow[] = [];
  const count = { nurse: 0, doctor: 0 };

  const add = (role: 'nurse' | 'doctor', dept: DeptCode, duties: Duty[]): void => {
    for (const w of schedule(duties)) {
      const id = staff.length + 1;
      const number = String(++count[role]).padStart(3, '0');
      staff.push({ id, code: `${role === 'nurse' ? 'N' : 'D'}-${number}`, role, dept });
      for (const { duty, present } of w.duties) {
        // A night belongs to the day it starts; shift -1 is on day -1.
        const day = minToIso(duty.day * 1440).slice(0, 10);
        shifts.push({ staff_id: id, day, shift: SHIFTS[duty.shift], present });
      }
    }
  };

  // Shift -1 (night of the day before the epoch) to the night of the last day.
  const duties = (rostered: (shift: number) => number, present: (index: number, shift: number) => number): Duty[] =>
    Array.from({ length: days * 3 + 1 }, (_, i) => {
      const index = i - 1;
      const shift = (index + 3) % 3;
      return { day: Math.floor(index / 3), shift, rostered: rostered(shift), present: present(index, shift) };
    });

  for (const role of ['nurse', 'doctor'] as const) {
    for (const { code } of model.departments) {
      const beds = roster.base[code];
      if (role === 'nurse' && beds) {
        // The middle of shift `index` picks that shift in the roster.
        add(role, code, duties((s) => beds[s], (index) => nursesOn(roster, code, 360 + index * 480 + 240)));
        continue;
      }
      const fixed = (role === 'nurse' ? SUPPORT_NURSES : DOCTORS)[code];
      if (fixed) add(role, code, duties((s) => fixed[s], (_, s) => fixed[s]));
    }
  }
  return { staff, shifts };
}

// ---------- Equipment ----------

export interface EquipmentInsert {
  id: number; tag: string; type: string; risk_class: 'I' | 'IIa' | 'IIb' | 'III'; dept: DeptCode;
  room_id: number | null; bed_id: number | null; in_maintenance: boolean; next_service_on: string;
}

// [tag prefix, name, EU MDR style risk class]
const KINDS = {
  ventilator: ['VENT', 'ventilator', 'IIb'],
  monitor: ['MON', 'patient monitor', 'IIb'],
  pump: ['PUMP', 'infusion pump', 'IIb'],
  defibrillator: ['DEFIB', 'defibrillator', 'III'],
  ct: ['CT', 'CT scanner', 'IIb'],
  mri: ['MRI', 'MRI scanner', 'IIa'],
  xray: ['XRAY', 'X-ray', 'IIb'],
  ultrasound: ['US', 'ultrasound', 'IIa'],
  anaesthesia: ['ANAES', 'anaesthesia machine', 'IIb'],
  analyser: ['LABA', 'laboratory analyser', 'I'],
  wheelchair: ['CHAIR', 'wheelchair', 'I'],
} as const;

const CLINICAL: DeptCode[] = ['ER', 'RAD', 'OPD', 'OR', 'ICU', 'MED', 'SDU', 'ISO', 'SUR', 'PSY'];
const WHEELCHAIRS: DeptCode[] = ['ER', 'ER', 'ER', 'ER', 'RAD', 'RAD', 'OPD', 'OPD', 'MED', 'SUR'];
const MAINTENANCE_SHARE = 0.03;

export function generateEquipment(model: HospitalModel): EquipmentInsert[] {
  const rng = makeRng(deriveSeed(SEED, 'equipment'));
  const items: EquipmentInsert[] = [];
  const made: Record<string, number> = {};
  const roomsOf = (type: RoomType) => model.rooms.filter((r) => r.type === type);

  const add = (kind: keyof typeof KINDS, dept: DeptCode, roomId: number | null, bedId: number | null = null): void => {
    const [prefix, type, riskClass] = KINDS[kind];
    made[prefix] = (made[prefix] ?? 0) + 1;
    items.push({
      id: items.length + 1, tag: `${prefix}-${String(made[prefix]).padStart(2, '0')}`, type, risk_class: riskClass,
      dept, room_id: roomId, bed_id: bedId, in_maintenance: false,
      next_service_on: minToIso((1 + rng.int(365)) * 1440).slice(0, 10),
    });
  };
  const storeOf = (dept: DeptCode): number | null =>
    model.rooms.find((r) => r.dept === dept && (r.type === 'store' || r.type === 'station'))?.id ?? null;

  // Three quarters stay in intensive care, the rest in step-down. They move with patients, so no bed.
  for (let i = 0; i < VENTILATOR_COUNT; i++) {
    const dept: DeptCode = i < Math.round(VENTILATOR_COUNT * 0.75) ? 'ICU' : 'SDU';
    add('ventilator', dept, storeOf(dept));
  }
  for (const bed of model.beds) {
    const resus = model.rooms.find((r) => r.id === bed.roomId)?.type === 'resus';
    if (bed.dept === 'ICU' || bed.dept === 'SDU' || resus) add('monitor', bed.dept, bed.roomId, bed.id);
  }
  for (const bed of model.beds) {
    if (['ICU', 'SDU', 'MED', 'SUR', 'ISO'].includes(bed.dept)) add('pump', bed.dept, bed.roomId, bed.id);
  }
  for (const dept of CLINICAL) add('defibrillator', dept, storeOf(dept));
  add('ct', 'RAD', roomsOf('ct')[0].id);
  add('mri', 'RAD', roomsOf('mri')[0].id);
  for (let i = 0; i < 2; i++) {
    const rooms = roomsOf('xray');
    add('xray', 'RAD', rooms[i % rooms.length].id);
  }
  for (const room of roomsOf('ultrasound')) add('ultrasound', 'RAD', room.id);
  for (const room of roomsOf('theatre')) add('anaesthesia', room.dept, room.id);
  const labs = roomsOf('lab');
  for (let i = 0; i < 3; i++) add('analyser', 'LAB', labs[i % labs.length].id);
  for (const dept of WHEELCHAIRS) add('wheelchair', dept, null);

  // A few devices are being serviced; ventilators are kept all in use.
  const others = items.filter((e) => e.type !== KINDS.ventilator[1]);
  for (let n = Math.round(others.length * MAINTENANCE_SHARE); n > 0;) {
    const item = rng.pick(others);
    if (item.in_maintenance) continue;
    item.in_maintenance = true;
    n--;
  }
  return items;
}

// ---------- Course data ----------

export const KPI_TARGETS = [
  { indicator: 'provider_wait_mean', target: 20, unit: 'min', lower_is_better: true },
  { indicator: 'bed_wait_mean', target: 120, unit: 'min', lower_is_better: true },
  { indicator: 'bed_wait_over_4h', target: 5, unit: '%', lower_is_better: true },
  { indicator: 'occupancy', target: 85, unit: '%', lower_is_better: true },
  { indicator: 'urgent_within_target', target: 90, unit: '%', lower_is_better: false },
  { indicator: 'off_unit_share', target: 10, unit: '%', lower_is_better: true },
];

export const riskRows = (): { dept: string; factor: string; score: number }[] =>
  Object.entries(DEPT_RISK).flatMap(([dept, scores]) =>
    Object.entries(scores).map(([factor, score]) => ({ dept, factor, score })));

export const flowRows = (): { a: string; b: string; trips: number }[] => DEPT_FLOWS.map((f) => ({ ...f }));

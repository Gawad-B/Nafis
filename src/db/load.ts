// Reads back from PostgreSQL what the engine needs, in the shapes the core uses.
import type { PoolClient } from 'pg';
import { prepareVisits, type PreparedVisit } from '../core/cases';
import { isoToMin } from '../core/time';
import { toSourceVisit, type RawVisit } from '../core/visits';
import { SEED } from '../etl/generate';
import type {
  Bed, CareCase, CasePhase, Department, DeptCode, HospitalModel, NurseRoster, Room, ShiftName, Slot,
} from '../shared/types';

export async function loadHospital(c: PoolClient): Promise<HospitalModel> {
  const slots = await c.query<Slot>('SELECT id, floor, wing, x, z, w, d FROM ops.slot ORDER BY id');
  const departments = await c.query<Department>(
    'SELECT code, name, kind, slot_id AS "slotId", nurse_ratio AS "nurseRatio" FROM ops.department ORDER BY slot_id',
  );
  const rooms = await c.query<Room>('SELECT id, dept, code, type, side, x, z, w, d, pressure FROM ops.room ORDER BY id');
  const beds = await c.query<Bed>('SELECT id, code, room_id AS "roomId", dept, x, z FROM ops.bed ORDER BY id');
  return { slots: slots.rows, departments: departments.rows, rooms: rooms.rows, beds: beds.rows };
}

interface VisitRow {
  id: number; arrival_at: string; planned_room_at: string; planned_end_at: string;
  acuity: CareCase['acuity']; isolation: CareCase['isolation']; needs_ventilator: boolean;
  sex: CareCase['sex']; age: number;
}

/** The whole generated timeline, in case id order. */
export async function loadCases(c: PoolClient): Promise<CareCase[]> {
  const visits = await c.query<VisitRow>(
    `SELECT v.id, v.arrival_at, v.planned_room_at, v.planned_end_at, v.acuity, v.isolation, v.needs_ventilator,
            p.sex, p.age
     FROM ops.ed_visit v JOIN ops.patient p ON p.id = v.patient_id ORDER BY v.id`,
  );
  const phases = await c.query<CasePhase & { visit_id: number }>(
    'SELECT visit_id, unit, minutes FROM ops.care_phase ORDER BY visit_id, seq',
  );
  const byVisit = new Map<number, CasePhase[]>();
  for (const { visit_id, unit, minutes } of phases.rows) {
    const list = byVisit.get(visit_id) ?? [];
    list.push({ unit, minutes });
    byVisit.set(visit_id, list);
  }
  return visits.rows.map((v) => ({
    id: v.id,
    arrivalMin: isoToMin(v.arrival_at),
    roomedMin: isoToMin(v.planned_room_at),
    edEndMin: isoToMin(v.planned_end_at),
    acuity: v.acuity, sex: v.sex, age: v.age, isolation: v.isolation, needsVentilator: v.needs_ventilator,
    phases: byVisit.get(v.id) ?? [],
  }));
}

const SHIFT_NUMBER: Record<ShiftName, number> = { morning: 0, evening: 1, night: 2 };

/** Nurses of the departments with beds: rostered gives the base, present gives the exceptions. */
export async function loadRoster(c: PoolClient): Promise<NurseRoster> {
  const { rows } = await c.query<{ dept: DeptCode; day: string; shift: ShiftName; rostered: number; present: number }>(
    `SELECT s.dept, a.day, a.shift, count(*)::int AS rostered, (count(*) FILTER (WHERE a.present))::int AS present
     FROM ops.shift_assignment a
     JOIN ops.staff s ON s.id = a.staff_id
     JOIN ops.department d ON d.code = s.dept
     WHERE s.role = 'nurse' AND d.nurse_ratio IS NOT NULL
     GROUP BY s.dept, a.day, a.shift`,
  );
  const base: NurseRoster['base'] = {};
  for (const r of rows) {
    const perShift = (base[r.dept] ??= [0, 0, 0]);
    const n = SHIFT_NUMBER[r.shift];
    perShift[n] = Math.max(perShift[n], r.rostered);
  }
  const overrides: NurseRoster['overrides'] = {};
  for (const r of rows) {
    const n = SHIFT_NUMBER[r.shift];
    // Shift index 0 is the morning of day 0, as in time.shiftIndex.
    const index = (isoToMin(r.day) / 1440) * 3 + n;
    if (r.present !== base[r.dept]![n]) overrides[`${r.dept}:${index}`] = r.present;
  }
  return { base, overrides };
}

/** The same prepared visits the seed used, so experiments start from the same data. */
export async function loadPreparedVisits(c: PoolClient): Promise<PreparedVisit[]> {
  const { rows } = await c.query<RawVisit>('SELECT * FROM raw.nhamcs_ed ORDER BY id');
  return prepareVisits(rows.map(toSourceVisit), SEED);
}

/** Median share of a hospital stay spent in intensive care (MIMIC-IV demo). */
export async function loadIcuShare(c: PoolClient): Promise<number> {
  const { rows } = await c.query<{ median: number | null }>(
    'SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY share) AS median FROM raw.mimic_icu_stay',
  );
  if (rows[0].median === null) throw new Error('raw.mimic_icu_stay is empty: run npm run db:seed');
  return rows[0].median;
}

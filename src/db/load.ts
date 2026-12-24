// Reads back from PostgreSQL what the engine needs, in the shapes the core uses.
import type { PoolClient } from 'pg';
import { prepareVisits, type PreparedVisit } from '../core/cases';
import { isoToMin } from '../core/time';
import { toSourceVisit, type RawVisit } from '../core/visits';
import { SEED } from '../etl/generate';
import type { PracticeVisit } from '../core/triage/practice';
import { factsOf, isCritical, type Outcome, type TriageRow } from '../etl/nhamcs-triage';
import type {
  Bed, CareCase, CasePhase, Department, DeptCode, Acuity, HospitalModel, NurseRoster, Room, ShiftName, Slot, TriageCase,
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
  nurse_acuity: CareCase['acuity']; acuity_imputed: boolean; isolation: CareCase['isolation']; needs_ventilator: boolean;
  sex: CareCase['sex']; age: number;
  by_ambulance: boolean | null; temp_f: number | null; pulse: number | null; resp: number | null; sbp: number | null; spo2: number | null;
  /** null: only in a hospital without the triage columns of the source, as in tests. */
  fold: number | null; pain: number | null; conditions: number; reasons: number[]; outcome: Outcome;
}

/** The whole generated timeline, in case id order. */
export async function loadCases(c: PoolClient): Promise<CareCase[]> {
  const visits = await c.query<VisitRow>(
    `SELECT v.id, v.arrival_at, v.planned_room_at, v.planned_end_at, v.nurse_acuity, v.acuity_imputed, v.isolation,
            v.needs_ventilator, p.sex, p.age, r.by_ambulance, r.temp_f, r.pulse, r.resp, r.sbp, r.spo2,
            t.fold, t.pain, t.conditions, t.reasons, t.outcome
     FROM ops.ed_visit v JOIN ops.patient p ON p.id = v.patient_id
     LEFT JOIN raw.nhamcs_ed r ON r.id = p.source_visit_id LEFT JOIN raw.nhamcs_triage t ON t.visit_id = r.id
     ORDER BY v.id`,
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
    acuity: v.nurse_acuity, sex: v.sex, age: v.age, isolation: v.isolation, needsVentilator: v.needs_ventilator,
    phases: byVisit.get(v.id) ?? [],
    ...(v.fold === null ? {} : {
      triage: { facts: factsOf(v, v), fold: v.fold, nurseKnown: !v.acuity_imputed, critical: isCritical(v.outcome), outcome: v.outcome },
    }),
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

/** What triage needs to know about each source visit, for studies that draw their own patients. */
export async function loadTriageCases(c: PoolClient): Promise<Map<number, TriageCase>> {
  const { rows } = await c.query<RawVisit & TriageRow>(
    'SELECT r.*, t.* FROM raw.nhamcs_ed r JOIN raw.nhamcs_triage t ON t.visit_id = r.id',
  );
  return new Map(rows.map((r) => [r.visit_id, {
    facts: factsOf(r, r), fold: r.fold, critical: isCritical(r.outcome), outcome: r.outcome,
    nurseKnown: r.triage !== null && r.triage >= 1 && r.triage <= 5,
  }]));
}

/** Adults with a real nurse level, from whom the practice cases are chosen. */
export async function loadPracticeVisits(c: Pick<PoolClient, 'query'>): Promise<PracticeVisit[]> {
  const { rows } = await c.query<RawVisit & TriageRow>(
    `SELECT r.*, t.* FROM raw.nhamcs_ed r JOIN raw.nhamcs_triage t ON t.visit_id = r.id
     WHERE r.age >= 16 AND r.triage BETWEEN 1 AND 5 AND NOT t.dead_on_arrival`,
  );
  return rows.map((r) => ({
    id: r.visit_id, sex: r.sex, nurse: r.triage as Acuity,
    triage: { facts: factsOf(r, r), fold: r.fold, nurseKnown: true, critical: isCritical(r.outcome), outcome: r.outcome },
  }));
}

/** Everything the study of triage in the whole hospital needs. */
export const loadStudyInput = async (c: PoolClient) =>
  ({ visits: await loadPreparedVisits(c), icuShare: await loadIcuShare(c), triage: await loadTriageCases(c) });

/** Median share of a hospital stay spent in intensive care (MIMIC-IV demo). */
export async function loadIcuShare(c: PoolClient): Promise<number> {
  const { rows } = await c.query<{ median: number | null }>(
    'SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY share) AS median FROM raw.mimic_icu_stay',
  );
  if (rows[0].median === null) throw new Error('raw.mimic_icu_stay is empty: run npm run db:seed');
  return rows[0].median;
}

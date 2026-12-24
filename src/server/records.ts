// Routes that read the hospital's records: patients, beds, staff, equipment, audit log and data sources.
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { minToIso, shiftName } from '../core/time';
import type {
  AuditRow, BedDetail, DataSourceInfo, DeptCode, EquipmentRow, Paged, PatientDetail, PatientSummary, StaffingGap,
  StaffRow, ShiftName,
} from '../shared/types';
import { DEPT_CODES, HttpError, idParams, integer, object, STORABLE } from './http';
import type { LiveHospital } from './live-hospital';
import { triageOf } from './triage';

type Db = Pick<Pool, 'query'>;

const STATUSES = ['waiting', 'in_ed', 'boarding', 'inpatient', 'discharged', 'left_ed'];

/**
 * One row per visit that has arrived by $1. A visit's status follows from what has happened to it so far. For patients
 * still `atDesk` the level of the real nurse and the diagnosis are held back: the person at the desk must not see them.
 */
const patients = (atDesk: number[]): string => `
  WITH seen AS (
    SELECT v.id, p.code, p.age, p.sex, CASE WHEN h.id IS NULL THEN v.acuity END AS acuity,
           h.id IS NULL AND v.acuity_imputed AS "acuityImputed", CASE WHEN h.id IS NULL THEN v.diagnosis END AS diagnosis, v.isolation,
           v.arrival_at AS "arrivedAt", v.left_ed_at, v.bay_bed_id,
           CASE WHEN a.discharged_at IS NOT NULL THEN 'discharged'
                WHEN a.id IS NOT NULL THEN 'inpatient'
                WHEN v.left_ed_at IS NOT NULL THEN 'left_ed'
                WHEN q.id IS NOT NULL THEN 'boarding'
                WHEN v.roomed_at IS NOT NULL THEN 'in_ed'
                ELSE 'waiting' END AS status,
           s.bed_id
    FROM ops.ed_visit v
    JOIN ops.patient p ON p.id = v.patient_id
    LEFT JOIN ops.admission a ON a.visit_id = v.id
    LEFT JOIN ops.bed_request q ON q.visit_id = v.id AND q.status = 'pending'
    LEFT JOIN ops.bed_assignment s ON s.visit_id = v.id AND s.ended_at IS NULL
    LEFT JOIN unnest(ARRAY[${atDesk.map(Number).join()}]::int[]) h(id) ON h.id = v.id
    WHERE v.arrival_at <= $1
  ), patients AS (
    SELECT seen.id, seen.code, seen.age, seen.sex, seen.acuity, "acuityImputed", diagnosis, isolation, "arrivedAt", seen.status,
           coalesce(b.dept, CASE WHEN seen.status IN ('waiting', 'in_ed', 'boarding') THEN 'ER' END) AS dept,
           b.code AS "bedCode"
    FROM seen
    LEFT JOIN ops.bed b ON b.id = coalesce(seen.bed_id,
      CASE WHEN seen.status IN ('in_ed', 'boarding') THEN seen.bay_bed_id END)
  )`;

async function patientById(db: Db, atDesk: number[], now: string, id: number): Promise<PatientSummary | null> {
  const { rows } = await db.query<PatientSummary>(`${patients(atDesk)} SELECT * FROM patients WHERE id = $2`, [now, id]);
  return rows[0] ?? null;
}

async function patientList(
  db: Db, atDesk: number[], now: string, o: { status?: string; acuity?: number; dept?: string; q?: string; limit: number; offset: number },
): Promise<Paged<PatientSummary>> {
  // The search is a prefix: % and _ typed by the user are ordinary characters.
  const prefix = o.q ? `${o.q.replace(/[\\%_]/g, '\\$&')}%` : null;
  // `dept` is where the patient is now: someone who has left or been discharged has none.
  const where = `WHERE ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR code ILIKE $3 OR diagnosis ILIKE $3)
    AND ($4::int IS NULL OR acuity = $4) AND ($5::text IS NULL OR dept = $5)`;
  const args = [now, o.status ?? null, prefix, o.acuity ?? null, o.dept ?? null];
  const count = await db.query<{ n: number }>(`${patients(atDesk)} SELECT count(*) AS n FROM patients ${where}`, args);
  const page = await db.query<PatientSummary>(
    `${patients(atDesk)} SELECT * FROM patients ${where} ORDER BY "arrivedAt" DESC, id DESC LIMIT $6 OFFSET $7`,
    [...args, o.limit, o.offset],
  );
  return { rows: page.rows, total: count.rows[0].n };
}

async function patientDetail(db: Db, atDesk: number[], now: string, id: number): Promise<PatientDetail> {
  const summary = await patientById(db, atDesk, now, id);
  if (!summary) throw new HttpError(404, 'There is no such patient.');
  const { rows: [r] } = await db.query<{
    temp_c: number | null; pulse: number | null; resp: number | null; sbp: number | null; dbp: number | null;
    spo2: number | null; wait: number | null; boarded_min: number | null; los_days: number | null; los_imputed: boolean;
    wait_imputed: boolean;
  }>(
    `SELECT round((r.temp_f - 32) * 5 / 9, 1) AS temp_c, r.pulse, r.resp, r.sbp, r.dbp, r.spo2,
            floor(extract(epoch FROM v.roomed_at - v.arrival_at) / 60)::int AS wait,
            r.boarded_min, v.los_days, v.los_imputed, v.wait_imputed
     FROM ops.ed_visit v
     JOIN ops.patient p ON p.id = v.patient_id
     JOIN raw.nhamcs_ed r ON r.id = p.source_visit_id
     WHERE v.id = $1`,
    [id],
  );
  // The emergency bay is the first stay, the bed assignments follow in the order they were made: with the clock
  // paused, several can start in the same minute.
  const { rows: stays } = await db.query<PatientDetail['stays'][number]>(
    `SELECT "bedCode", dept, "from", "to", method, "waitMin", override, transfer, reason FROM (
       SELECT 0 AS id, b.code AS "bedCode", b.dept, v.roomed_at AS "from", v.left_ed_at AS "to",
              'arrival' AS method, NULL::int AS "waitMin", false AS override,
              false AS transfer, NULL AS reason
       FROM ops.ed_visit v JOIN ops.bed b ON b.id = v.bay_bed_id WHERE v.id = $1
       UNION ALL
       SELECT a.id, b.code, b.dept, a.assigned_at, a.ended_at, a.method, a.wait_min, a.is_override,
              a.is_transfer, a.reason
       FROM ops.bed_assignment a JOIN ops.bed b ON b.id = a.bed_id WHERE a.visit_id = $1
     ) s ORDER BY id`,
    [id],
  );
  return {
    ...summary,
    vitals: { tempC: r.temp_c, pulse: r.pulse, resp: r.resp, sbp: r.sbp, dbp: r.dbp, spo2: r.spo2 },
    providerWaitMin: r.wait, waitImputed: r.wait_imputed, realBoardedMin: r.boarded_min, losDays: r.los_days, losImputed: r.los_imputed,
    stays,
  };
}

interface EquipmentFound extends EquipmentRow { bedId: number | null }

/** All equipment with its state now. Ventilators move with patients, so they are handed out here. */
export async function equipment(db: Db): Promise<EquipmentFound[]> {
  const { rows } = await db.query<EquipmentFound & { in_maintenance: boolean; occupied: boolean }>(
    `SELECT e.id, e.tag, e.type, e.risk_class AS "riskClass", e.dept, e.bed_id AS "bedId", r.code AS "roomCode",
            e.next_service_on AS "nextServiceOn", e.in_maintenance, b.status IS NOT DISTINCT FROM 'occupied' AS occupied,
            p.code AS "patientCode"
     FROM ops.equipment e
     LEFT JOIN ops.room r ON r.id = e.room_id
     LEFT JOIN ops.bed b ON b.id = e.bed_id
     LEFT JOIN ops.ed_visit v ON v.id = b.visit_id
     LEFT JOIN ops.patient p ON p.id = v.patient_id
     ORDER BY e.id`,
  );
  // Ventilated patients: one answered bed request so far and not discharged, longest on the ventilator first.
  // A transfer changes neither, because the ventilator goes with the patient.
  const { rows: ventilated } = await db.query<{ code: string }>(
    `SELECT p.code FROM ops.bed_assignment a
     JOIN ops.ed_visit v ON v.id = a.visit_id
     JOIN ops.patient p ON p.id = v.patient_id
     WHERE NOT a.is_transfer AND v.needs_ventilator
       AND EXISTS (SELECT 1 FROM ops.bed_assignment o WHERE o.visit_id = a.visit_id AND o.ended_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM ops.bed_assignment f WHERE f.visit_id = a.visit_id AND f.id <> a.id AND NOT f.is_transfer)
     ORDER BY a.assigned_at, a.visit_id`,
  );
  let next = 0;
  return rows.map(({ in_maintenance, occupied, ...e }) => {
    if (in_maintenance) return { ...e, status: 'maintenance', patientCode: null };
    if (e.type === 'ventilator') {
      const code = ventilated[next++]?.code ?? null;
      return { ...e, status: code ? 'in_use' : 'available', patientCode: code };
    }
    return { ...e, status: occupied ? 'in_use' : 'available' };
  });
}

const publicRow = ({ bedId: _, ...row }: EquipmentFound): EquipmentRow => row;

async function bedDetail(db: Db, hospital: LiveHospital, id: number): Promise<BedDetail> {
  const bed = hospital.model.beds.find((b) => b.id === id);
  if (!bed) throw new HttpError(404, 'There is no such bed.');
  const live = hospital.state();
  const state = live.beds.find((b) => b.bedId === id)!;
  const patient = state.caseId === null ? null : await patientById(db, [], live.nowIso, state.caseId);
  const items = (await equipment(db))
    .filter((e) => e.bedId === id || (patient !== null && e.patientCode === patient.code));
  const nurses = (await staff(db, live.nowMin, bed.dept)).filter((s) => s.role === 'nurse' && s.onShift);
  // Stays of a ward bed are assignments; stays of an emergency bay are the visits that used it.
  const { rows: recent } = await db.query<BedDetail['recent'][number]>(
    `SELECT "patientCode", "from", "to" FROM (
       SELECT a.id, p.code AS "patientCode", a.assigned_at AS "from", a.ended_at AS "to"
       FROM ops.bed_assignment a
       JOIN ops.ed_visit v ON v.id = a.visit_id JOIN ops.patient p ON p.id = v.patient_id
       WHERE a.bed_id = $1
       UNION ALL
       SELECT v.id, p.code, v.roomed_at, v.left_ed_at
       FROM ops.ed_visit v JOIN ops.patient p ON p.id = v.patient_id
       WHERE v.bay_bed_id = $1
     ) s ORDER BY "from" DESC, id DESC LIMIT 5`,
    [id],
  );
  return {
    bed, room: hospital.model.rooms.find((r) => r.id === bed.roomId)!, state, patient,
    equipment: items.map(publicRow), nurses: nurses.map((s) => s.code), recent,
  };
}

/** A night shift belongs to the day it starts, so the duty day changes at 06:00, not at midnight. */
const dutyDay = (nowMin: number): string => minToIso(nowMin - 360).slice(0, 10);

async function staff(db: Db, nowMin: number, dept: string | null): Promise<StaffRow[]> {
  const current = shiftName(nowMin);
  const { rows } = await db.query<{ id: number; code: string; role: StaffRow['role']; dept: DeptCode; shift: ShiftName | null; present: boolean | null }>(
    `SELECT DISTINCT ON (s.id) s.id, s.code, s.role, s.dept, a.shift, a.present
     FROM ops.staff s
     LEFT JOIN ops.shift_assignment a ON a.staff_id = s.id AND a.day = $1
     WHERE $3::text IS NULL OR s.dept = $3
     ORDER BY s.id, a.shift = $2 DESC`,
    [dutyDay(nowMin), current, dept],
  );
  return rows.map(({ present, shift, ...s }) => ({
    ...s,
    onShift: shift === current && present === true,
    shift: shift === null ? 'off' : present ? shift : 'absent',
  }));
}

async function staffing(db: Db, hospital: LiveHospital): Promise<StaffingGap[]> {
  const { rows } = await db.query<{ dept: DeptCode; shift: ShiftName; rostered: number; present: number }>(
    `SELECT s.dept, a.shift, count(*) AS rostered, count(*) FILTER (WHERE a.present) AS present
     FROM ops.shift_assignment a JOIN ops.staff s ON s.id = a.staff_id
     WHERE s.role = 'nurse' AND a.day = $1
     GROUP BY s.dept, a.shift`,
    [dutyDay(hospital.state().nowMin)],
  );
  const shifts: ShiftName[] = ['morning', 'evening', 'night'];
  return hospital.model.departments.flatMap((d) => {
    const beds = hospital.model.beds.filter((b) => b.dept === d.code).length;
    if (beds === 0 || !d.nurseRatio) return [];
    const required = Math.ceil(beds / d.nurseRatio);
    return shifts.map((shift) => {
      const found = rows.find((r) => r.dept === d.code && r.shift === shift);
      const present = found?.present ?? 0;
      return {
        dept: d.code, shift, required, rostered: found?.rostered ?? 0, present,
        gapPct: (Math.max(0, required - present) / required) * 100,
      };
    });
  });
}

export function recordRoutes(app: FastifyInstance, hospital: LiveHospital, db: Db): void {
  const now = (): string => hospital.state().nowIso;
  const atDesk = async (): Promise<number[]> => (await hospital.triageQueue()).map((p) => p.caseId);
  const deptQuery = object({ dept: { type: 'string', enum: DEPT_CODES } });

  app.get<{ Querystring: { status?: string; acuity?: number; dept?: string; q?: string; limit: number; offset: number } }>(
    '/api/patients',
    {
      schema: {
        querystring: object({
          status: { type: 'string', enum: STATUSES },
          acuity: integer(1, 5),
          dept: { type: 'string', enum: DEPT_CODES },
          q: { type: 'string', maxLength: 60, pattern: STORABLE },
          limit: integer(1, 200, 50),
          offset: integer(0, 2147483647, 0),
        }),
      },
    },
    async (request) => patientList(db, await atDesk(), now(), request.query),
  );

  app.get<{ Params: { id: number } }>('/api/patients/:id', { schema: { params: idParams } },
    async (request) => {
      const detail = await patientDetail(db, await atDesk(), now(), request.params.id);
      const triage = await triageOf(db, hospital, request.params.id);
      return triage === null ? detail : { ...detail, triage };
    });

  app.get<{ Params: { id: number } }>('/api/beds/:id', { schema: { params: idParams } },
    (request) => bedDetail(db, hospital, request.params.id));

  app.get<{ Querystring: { dept?: string } }>('/api/staff', { schema: { querystring: deptQuery } },
    (request) => staff(db, hospital.state().nowMin, request.query.dept ?? null));

  app.get('/api/staffing', () => staffing(db, hospital));

  app.get<{ Querystring: { dept?: string } }>('/api/equipment', { schema: { querystring: deptQuery } },
    async (request) => (await equipment(db))
      .filter((e) => !request.query.dept || e.dept === request.query.dept)
      .map(publicRow));

  app.get<{ Querystring: { limit: number } }>(
    '/api/audit',
    { schema: { querystring: object({ limit: integer(1, 200, 50) }) } },
    async (request) => (await db.query<AuditRow>(
      'SELECT id, at, actor, action, entity, detail FROM ops.audit_log ORDER BY id DESC LIMIT $1',
      [request.query.limit],
    )).rows,
  );

  app.get('/api/sources', async () => (await db.query<DataSourceInfo>(
    'SELECT name, kind, row_count AS rows, note, url FROM ops.data_source ORDER BY kind DESC, name',
  )).rows);
}

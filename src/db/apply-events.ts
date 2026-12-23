// Writes what the engine did to the tables. Events are first folded in memory into the final state of
// each row, then written with one statement per kind of change.
import type { PoolClient } from 'pg';
import { minToIso } from '../core/time';
import type { EngineEvent, EngineSnapshot, Isolation, UnitCode, DeptCode } from '../shared/types';
import { insertRows } from './insert';

interface VisitChange { id: number; roomed_at: string | null; left_ed_at: string | null; bay_bed_id: number | null }

interface RequestRow {
  id: number; visit_id: number; unit: UnitCode; isolation: Isolation; requested_at: string;
  from_bed_id: number | null; from_dept: DeptCode; status: 'pending' | 'assigned' | 'cancelled'; closed_at: string | null;
}

interface StayRow {
  /** A transfer answers no request, so it has no request and no wait. */
  request_id: number | null; visit_id: number; bed_id: number; assigned_at: string; ended_at: string | null;
  wait_min: number | null; off_unit: boolean; method: string; decided_by: string; is_override: boolean;
  is_transfer: boolean; reason: string | null;
}

interface BedRow { id: number; status: string; visit_id: number | null; since: string; cleaning_until: string | null }

// The log text is "<patient code><before><bed code><after>", or "<patient code><before><old bed code> to <bed code><after>"
// for a transfer; the codes are joined in by the database.
interface LogRow {
  seq: number; at: string; actor: string; action: string; entity: string; entity_id: number;
  visit_id: number; from_bed_id?: number; bed_id: number; before: string; after: string;
}

interface Changes {
  visits: Map<number, VisitChange>;
  /** Requests created by these events, by id, and the one still pending per visit. */
  newRequests: Map<number, RequestRow>;
  openRequest: Map<number, RequestRow>;
  /** Changes to rows that were already in the database. */
  newBay: Map<number, number>;
  assigned: { id: number; closed_at: string }[];
  cancelled: Map<number, string>;
  endedStays: Map<number, string>;
  stays: StayRow[];
  openStay: Map<number, StayRow>;
  admissions: Map<number, string>;
  discharges: Map<number, string>;
  beds: Map<number, BedRow>;
  log: LogRow[];
}

function fold(events: EngineEvent[]): Changes {
  const ch: Changes = {
    visits: new Map(), newRequests: new Map(), openRequest: new Map(), newBay: new Map(), assigned: [],
    cancelled: new Map(), endedStays: new Map(), stays: [], openStay: new Map(), admissions: new Map(),
    discharges: new Map(), beds: new Map(), log: [],
  };
  const visit = (id: number): VisitChange => {
    let v = ch.visits.get(id);
    if (!v) ch.visits.set(id, (v = { id, roomed_at: null, left_ed_at: null, bay_bed_id: null }));
    return v;
  };
  const bed = (id: number, status: string, visitId: number | null, since: string, until: string | null = null): void => {
    ch.beds.set(id, { id, status, visit_id: visitId, since, cleaning_until: until });
  };
  // Ends the visit's open stay, whether these events opened it or it is already in the database.
  const endStay = (visitId: number, at: string): void => {
    const open = ch.openStay.get(visitId);
    if (open) open.ended_at = at;
    else if (!ch.endedStays.has(visitId)) ch.endedStays.set(visitId, at);
    ch.openStay.delete(visitId);
  };
  const startStay = (stay: StayRow): void => {
    endStay(stay.visit_id, stay.assigned_at);
    ch.stays.push(stay);
    ch.openStay.set(stay.visit_id, stay);
  };

  for (const e of events) {
    const at = minToIso(e.t);
    switch (e.kind) {
      case 'ed_arrive':
        break; // the visit row was written in advance with its arrival time
      case 'ed_roomed': {
        const v = visit(e.caseId);
        v.roomed_at ??= at;
        if (e.bedId === null) break;
        v.bay_bed_id = e.bedId;
        bed(e.bedId, 'occupied', e.caseId, at);
        // A patient from the hallway may already be waiting for a ward bed.
        const waiting = ch.openRequest.get(e.caseId);
        if (waiting) waiting.from_bed_id = e.bedId;
        else ch.newBay.set(e.caseId, e.bedId);
        break;
      }
      case 'ed_leave':
        visit(e.caseId).left_ed_at ??= at;
        if (e.bedId !== null) bed(e.bedId, 'available', null, at);
        break;
      case 'request': {
        const r = e.request;
        const row: RequestRow = {
          id: r.id, visit_id: r.caseId, unit: r.unit, isolation: r.isolation, requested_at: minToIso(r.requestedMin),
          from_bed_id: r.fromBedId, from_dept: r.fromDept, status: 'pending', closed_at: null,
        };
        ch.newRequests.set(r.id, row);
        ch.openRequest.set(r.caseId, row);
        break;
      }
      case 'assign': {
        const request = ch.newRequests.get(e.requestId);
        if (request) Object.assign(request, { status: 'assigned', closed_at: at });
        else ch.assigned.push({ id: e.requestId, closed_at: at });
        ch.openRequest.delete(e.caseId);
        visit(e.caseId).left_ed_at ??= at;
        startStay({
          request_id: e.requestId, visit_id: e.caseId, bed_id: e.bedId, assigned_at: at, ended_at: null,
          wait_min: e.waitMin, off_unit: e.offUnit, method: e.method, decided_by: e.decidedBy,
          is_override: e.override, is_transfer: false, reason: e.reason,
        });
        if (!ch.admissions.has(e.caseId)) ch.admissions.set(e.caseId, at);
        bed(e.bedId, 'occupied', e.caseId, at);
        // The old bed is free. An inpatient bed gets a "cleaning" event right after, a bay does not.
        if (e.fromBedId !== null) bed(e.fromBedId, 'available', null, at);
        ch.log.push({
          seq: ch.log.length, at, actor: e.decidedBy, action: e.override ? 'override' : 'assign',
          entity: 'bed_request', entity_id: e.requestId, visit_id: e.caseId, bed_id: e.bedId,
          before: ' placed in ',
          after: ` after waiting ${e.waitMin} min (${e.method}${e.offUnit ? ', off unit' : ''})` +
            (e.reason ? `. Reason: ${e.reason}` : ''),
        });
        break;
      }
      case 'transfer':
        startStay({
          request_id: null, visit_id: e.caseId, bed_id: e.bedId, assigned_at: at, ended_at: null, wait_min: null,
          off_unit: e.offUnit, method: 'manual', decided_by: e.decidedBy, is_override: false, is_transfer: true,
          reason: e.reason,
        });
        bed(e.bedId, 'occupied', e.caseId, at); // the "cleaning" event of the old bed follows
        ch.log.push({
          seq: ch.log.length, at, actor: e.decidedBy, action: 'transfer', entity: 'visit', entity_id: e.caseId,
          visit_id: e.caseId, from_bed_id: e.fromBedId, bed_id: e.bedId,
          before: ' moved from ', after: `${e.offUnit ? ' (off unit)' : ''}. Reason: ${e.reason}`,
        });
        break;
      case 'cleaning':
        bed(e.bedId, 'cleaning', null, at, minToIso(e.untilMin));
        break;
      case 'bed_ready':
        bed(e.bedId, 'available', null, at);
        break;
      case 'discharge': {
        // Someone who goes home while waiting for the next bed no longer needs it.
        const waiting = ch.openRequest.get(e.caseId);
        if (waiting) Object.assign(waiting, { status: 'cancelled', closed_at: at });
        else ch.cancelled.set(e.caseId, at);
        ch.openRequest.delete(e.caseId);
        endStay(e.caseId, at);
        ch.discharges.set(e.caseId, at);
        ch.log.push({
          seq: ch.log.length, at, actor: 'system', action: 'discharge', entity: 'visit', entity_id: e.caseId,
          visit_id: e.caseId, bed_id: e.bedId, before: ' discharged from ', after: '',
        });
        break;
      }
    }
  }
  return ch;
}

const pairs = (map: Map<number, string | number>): [number, string | number][] => [...map];

export async function applyEvents(c: PoolClient, events: EngineEvent[]): Promise<void> {
  const ch = fold(events);
  // Skips the statement when nothing changed: the live server calls this every tick.
  const run = async (sql: string, rows: object[]): Promise<void> => {
    if (rows.length > 0) await c.query(sql, [JSON.stringify(rows)]);
  };

  await run(
    `UPDATE ops.ed_visit v SET roomed_at = coalesce(v.roomed_at, u.roomed_at),
       left_ed_at = coalesce(v.left_ed_at, u.left_ed_at), bay_bed_id = coalesce(u.bay_bed_id, v.bay_bed_id)
     FROM json_to_recordset($1::json) AS u(id int, roomed_at timestamp, left_ed_at timestamp, bay_bed_id int)
     WHERE v.id = u.id`,
    [...ch.visits.values()],
  );

  // Old requests first: a visit may have only one pending request at any moment.
  await run(
    `UPDATE ops.bed_request q SET from_bed_id = u.bed
     FROM json_to_recordset($1::json) AS u(visit int, bed int)
     WHERE q.visit_id = u.visit AND q.status = 'pending'`,
    pairs(ch.newBay).map(([visit, bed]) => ({ visit, bed })),
  );
  await run(
    `UPDATE ops.bed_request q SET status = 'assigned', closed_at = u.closed_at
     FROM json_to_recordset($1::json) AS u(id int, closed_at timestamp)
     WHERE q.id = u.id`,
    ch.assigned,
  );
  await run(
    `UPDATE ops.bed_request q SET status = 'cancelled', closed_at = u.at
     FROM json_to_recordset($1::json) AS u(visit int, at timestamp)
     WHERE q.visit_id = u.visit AND q.status = 'pending'`,
    pairs(ch.cancelled).map(([visit, at]) => ({ visit, at })),
  );
  await insertRows(c, 'ops.bed_request', [...ch.newRequests.values()]);

  await run(
    `UPDATE ops.bed_assignment a SET ended_at = u.at
     FROM json_to_recordset($1::json) AS u(visit int, at timestamp)
     WHERE a.visit_id = u.visit AND a.ended_at IS NULL`,
    pairs(ch.endedStays).map(([visit, at]) => ({ visit, at })),
  );
  await insertRows(c, 'ops.bed_assignment', ch.stays);

  // A second stay of the same visit is not a second admission.
  await insertRows(
    c, 'ops.admission',
    [...ch.admissions].map(([visit_id, admitted_at]) => ({ visit_id, admitted_at })),
    'ON CONFLICT (visit_id) DO NOTHING',
  );
  await run(
    `UPDATE ops.admission a SET discharged_at = u.at
     FROM json_to_recordset($1::json) AS u(visit int, at timestamp)
     WHERE a.visit_id = u.visit`,
    pairs(ch.discharges).map(([visit, at]) => ({ visit, at })),
  );

  await run(
    `UPDATE ops.bed b SET status = u.status, visit_id = u.visit_id, since = u.since, cleaning_until = u.cleaning_until
     FROM json_to_recordset($1::json) AS u(id int, status text, visit_id int, since timestamp, cleaning_until timestamp)
     WHERE b.id = u.id`,
    [...ch.beds.values()],
  );

  await run(
    `INSERT INTO ops.audit_log (at, actor, action, entity, entity_id, detail)
     SELECT u.at, u.actor, u.action, u.entity, u.entity_id,
            p.code || u.before || coalesce(f.code || ' to ', '') || b.code || u.after
     FROM json_to_recordset($1::json) AS u(seq int, at timestamp, actor text, action text, entity text,
            entity_id int, visit_id int, from_bed_id int, bed_id int, before text, after text)
     JOIN ops.ed_visit v ON v.id = u.visit_id
     JOIN ops.patient p ON p.id = v.patient_id
     JOIN ops.bed b ON b.id = u.bed_id
     LEFT JOIN ops.bed f ON f.id = u.from_bed_id
     ORDER BY u.seq`,
    ch.log,
  );
}

/** Another program (a reseed, a second server) has saved the hospital since this one loaded it. */
export class RevisionError extends Error {}

/**
 * Call this before writing anything: it locks the saved state until the transaction ends, or refuses when `revision`
 * is no longer the saved one.
 */
export async function claimRevision(c: PoolClient, revision: string): Promise<void> {
  const { rowCount } = await c.query('SELECT 1 FROM ops.engine_state WHERE id = 1 AND revision = $1 FOR UPDATE', [revision]);
  if (rowCount === 0) throw new RevisionError('the saved hospital was changed by another program');
}

/** Returns the new revision. */
export async function saveSnapshot(c: PoolClient, s: EngineSnapshot): Promise<string> {
  const { rows } = await c.query<{ revision: string }>(
    `INSERT INTO ops.engine_state (id, now_min, snapshot) VALUES (1, $1, $2::jsonb)
     ON CONFLICT (id) DO UPDATE SET now_min = excluded.now_min, snapshot = excluded.snapshot, saved_at = now()
     RETURNING revision`,
    [s.nowMin, JSON.stringify(s)],
  );
  return rows[0].revision;
}

export async function loadSnapshot(c: PoolClient): Promise<{ snapshot: EngineSnapshot; revision: string } | null> {
  const { rows } = await c.query<{ snapshot: EngineSnapshot; revision: string }>(
    'SELECT snapshot, revision FROM ops.engine_state WHERE id = 1',
  );
  return rows[0] ?? null;
}

// The triage figures of the analysis pages, on a handful of visits whose numbers are worked out by hand.
// Everything happens in private schemas inside one transaction that is rolled back.
import { readdirSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sigmaLevel } from '../src/core/quality';
import { minToIso } from '../src/core/time';
import { insertRows } from '../src/db/insert';
import { pool } from '../src/db/pool';
import { readNhamcs } from '../src/etl/nhamcs';
import { readTriage } from '../src/etl/nhamcs-triage';
import { buildApp } from '../src/server/app';
import type { Refresh } from '../src/server/analytics';
import type { Experiments } from '../src/server/experiments';
import type { LiveHospital } from '../src/server/live-hospital';
import type { TriagePaths, TriageQuality } from '../src/shared/types';
import { tinyModel } from './helpers';

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);
const ready = await pool.query('SELECT 1').then(() => true, () => false);
if (!ready) console.warn('triage analysis tests skipped: no database (npm run db:start)');

const raw = readNhamcs().slice(0, 3);
const extra = readTriage().slice(0, 3);
/** Three sources with a chosen outcome: critical, not critical, dead on arrival. */
const [CRIT, WELL, DEAD] = [0, 1, 2];
const OUTCOMES = [['died', false], ['home', false], ['died', true]] as const;

const model = tinyModel([{ dept: 'ER', type: 'bay', beds: 2 }, { dept: 'MED', type: 'ward', beds: 4 }, { dept: 'ICU', type: 'icu', beds: 2 }]);
const bedOf = (dept: string) => model.beds.find((b) => b.dept === dept)!.id;

const at = (day: number, minute = 600): string => minToIso(day * 1440 + minute);
/** Day 40 at noon: the window starts with day 12. */
const NOW = 40 * 1440 + 720;

interface Visit {
  source: number; when: string; nurse: number; final?: number; admitted?: boolean;
  ai?: 'quiet' | 'warning' | 'unsure' | 'unreadable'; shown?: boolean; answer?: 'accepted' | 'rejected' | 'unanswered'; imputed?: boolean;
  /** When they left the emergency department. */
  left?: string;
}
const warned = { ai: 'warning', shown: true } as const;
/** Visit ids are the places in this list, from 1. */
const VISITS: Visit[] = [
  { source: CRIT, when: at(38), nurse: 3, final: 2, ...warned, answer: 'accepted', admitted: true },
  { source: CRIT, when: at(38), nurse: 3, ...warned, answer: 'rejected', admitted: true },
  { source: WELL, when: at(38), nurse: 2, ai: 'quiet', shown: true, admitted: true },
  { source: WELL, when: at(38), nurse: 4, left: at(38, 900) },
  { source: CRIT, when: at(39), nurse: 4, ai: 'quiet', shown: true, admitted: true, left: at(41) },
  { source: CRIT, when: at(39), nurse: 3, ai: 'warning', shown: false, left: at(39, 900) },
  { source: WELL, when: at(39), nurse: 3, admitted: true },
  { source: CRIT, when: at(40), nurse: 5 },
  { source: DEAD, when: at(39), nurse: 4, final: 2, ...warned, answer: 'accepted', left: at(39, 900) },
  // The source says admitted, but they left without a bed.
  { source: CRIT, when: at(39), nurse: 3, imputed: true, admitted: true, left: at(40) },
  { source: CRIT, when: at(11, 1439), nurse: 3 },
  { source: CRIT, when: at(40, 800), nurse: 3 },
  { source: WELL, when: at(12, 0), nurse: 3, left: at(12, 900) },
];
/** visit, department, minute of the assignment, transfer */
const BEDS: [number, string, string, boolean][] = [
  [1, 'MED', at(38, 700), false], [1, 'ICU', at(38, 800), true], [2, 'ICU', at(38, 700), false],
  // Given a bed only after now, so still in the emergency department.
  [5, 'MED', at(41), false], [7, 'MED', at(39, 700), false],
];

describe.skipIf(!ready)('triage figures for the analysis pages', () => {
  let client: PoolClient;
  let db: PoolClient;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const own = (sql: string) => sql.replace(/\b(raw|ops|dw)(?=\.[a-z_])/g, 'analysis_$1');
    db = { query: (sql: string, args?: unknown[]) => client.query(own(sql), args) } as unknown as PoolClient;
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
      await db.query(readFileSync(new URL(name, MIGRATIONS), 'utf8').replace(/CREATE SCHEMA (raw|ops|dw);/, 'CREATE SCHEMA analysis_$1;'));
    }
    app = await buildApp({
      db: db as unknown as Pool, hospital: { state: () => ({ nowMin: NOW }) } as unknown as LiveHospital,
      refresh: (async () => {}) as Refresh, experiments: { stop: async () => {} } as unknown as Experiments, webDir: '/nonexistent',
    });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await client?.query('ROLLBACK');
    client?.release();
    await pool.end();
  });

  const get = async <T>(url: string): Promise<T> => {
    const res = await app.inject({ url, headers: { 'x-role': 'viewer' } });
    expect(res.statusCode, `${url} ${res.body}`).toBe(200);
    return res.json();
  };
  /** Writes visits with their triage; their ids go on from `after`. */
  const add = async (visits: Visit[], after = 0) => {
    await insertRows(db, 'ops.patient', visits.map((v, n) => ({
      id: after + n + 1, code: `P-${after + n + 1}`, age: 40, sex: 'F', source_visit_id: raw[v.source].id,
    })));
    await insertRows(db, 'ops.ed_visit', visits.map((v, n) => ({
      id: after + n + 1, patient_id: after + n + 1, arrival_at: at(1), planned_room_at: at(1), planned_end_at: at(1), left_ed_at: v.left ?? null,
      acuity: v.final ?? v.nurse, acuity_imputed: v.imputed ?? false, wait_imputed: false, los_imputed: false,
      isolation: 'none', needs_ventilator: false, admitted: v.admitted ?? false,
    })));
    await insertRows(db, 'ops.triage', visits.map((v, n) => ({
      visit_id: after + n + 1, nurse_level: v.nurse, nurse_by: 'triage_nurse', nurse_at: v.when, ai_state: v.ai ?? null,
      ai_level: v.ai === 'warning' ? 2 : null, ai_reasons: [], ai_problems: [], ai_shown: v.shown ?? false,
      answer: v.answer ?? null, reason: v.answer === 'rejected' ? 'known condition' : null, senior: false,
      final_level: v.final ?? v.nurse, final_by: 'triage_nurse', final_at: v.when,
    })));
  };
  const paths = () => get<TriagePaths>('/api/analytics/triage-paths');
  const figures = () => get<TriageQuality>('/api/analytics/triage-quality');

  it('gives zeros and empty lists for a hospital without triages', async () => {
    expect(await paths()).toEqual({ patients: 0, notAdmitted: { patients: 0, urgent: 0, raised: 0 }, inEd: 0, rows: [] });
    const none = { missed: 0, overcalled: 0, missedDpmo: 0, missedSigma: 6, overcalledDpmo: 0, overcalledSigma: 6 };
    expect(await figures()).toEqual({
      patients: 0, critical: 0, nurse: none, final: none, chart: [], centre: 0, ucl: 0, lcl: 0, pareto: [],
    });
  });

  it('follows each triaged patient to the first inpatient bed', async () => {
    await insertRows(db, 'raw.nhamcs_ed', raw);
    await insertRows(db, 'raw.nhamcs_triage', extra.map((e, i) => {
      const { hospital: _, ...row } = e;
      return { ...row, outcome: OUTCOMES[i][0], dead_on_arrival: OUTCOMES[i][1] };
    }));
    await insertRows(db, 'ops.slot', model.slots);
    await insertRows(db, 'ops.department', model.departments.map((d) => ({
      code: d.code, name: d.name, kind: d.kind, slot_id: d.slotId, nurse_ratio: d.nurseRatio,
    })));
    await insertRows(db, 'ops.room', model.rooms);
    await insertRows(db, 'ops.bed', model.beds.map((b) => ({ id: b.id, code: b.code, room_id: b.roomId, dept: b.dept, x: b.x, z: b.z })));
    await add(VISITS);
    for (const [n, [visit, dept, when, transfer]] of BEDS.entries()) {
      // One bed each, so that no two stays share a bed.
      const bed = bedOf(dept) + (n % 2);
      if (!transfer) {
        await db.query(
          `INSERT INTO ops.bed_request (id, visit_id, unit, isolation, requested_at, from_dept, status, closed_at)
           VALUES ($1, $2, $3, 'none', $4, 'ER', 'assigned', $4)`, [n + 1, visit, dept, when]);
      }
      await db.query(
        `INSERT INTO ops.bed_assignment (request_id, visit_id, bed_id, assigned_at, ended_at, wait_min, off_unit, method,
           decided_by, reason, is_transfer)
         VALUES ($1, $2, $3, $4, $4::timestamp + interval '1 minute', $5, false, 'manual', 'bed_manager', 'test', $6)`,
        [transfer ? null : n + 1, visit, bed, when, transfer ? null : 0, transfer]);
    }

    const result = await paths();
    // Visits 1 to 10 and 13. Left without a bed: 4, 6, 9, 10 and 13. Still there: 3, 5 (bed only later) and 8, whatever
    // the source says about their admission. The transfer of visit 1 does not count.
    expect(result).toEqual({
      patients: 11, notAdmitted: { patients: 5, urgent: 1, raised: 1 }, inEd: 3,
      rows: [{ dept: 'MED', patients: 2, urgent: 1, raised: 1 }, { dept: 'ICU', patients: 1, urgent: 0, raised: 0 }],
    });
    expect(result.notAdmitted.patients + result.inEd + result.rows.reduce((n, r) => n + r.patients, 0)).toBe(result.patients);
  });

  it('counts missed and over-called for the nurse and for the final level', async () => {
    const q = await figures();
    // Visits 1 to 8 and 13. Critical: 1, 2, 5, 6, 8.
    expect(q).toMatchObject({ patients: 9, critical: 5 });
    // The nurse alone left all five critical patients at level 3 to 5 and over-called visit 3, one of four others.
    expect(q.nurse).toEqual({
      missed: 5, overcalled: 1, missedDpmo: 1_000_000, missedSigma: 0,
      overcalledDpmo: 250_000, overcalledSigma: sigmaLevel(250_000),
    });
    // The accepted warning of visit 1 saves one.
    expect(q.final).toEqual({
      missed: 4, overcalled: 1, missedDpmo: 800_000, missedSigma: sigmaLevel(800_000),
      overcalledDpmo: 250_000, overcalledSigma: sigmaLevel(250_000),
    });
  });

  it('charts the full days only, and says why critical patients were still overlooked', async () => {
    const q = await figures();
    // Day 12: visit 13, right. Day 38: visits 2 and 3 of four wrong. Day 39: visits 5 and 6 of three. Today: left out.
    expect(q.chart).toEqual([
      { label: at(12).slice(0, 10), value: 0, outOfControl: false },
      { label: at(38).slice(0, 10), value: 0.5, outOfControl: false },
      { label: at(39).slice(0, 10), value: 2 / 3, outOfControl: false },
    ]);
    expect(q.centre).toBeCloseTo(7 / 18);
    // The limits of a share stay within 0 and 1.
    expect([q.lcl, q.ucl]).toEqual([0, 1]);
    // Visit 6 was read silently and visit 8 not at all.
    expect(q.pareto).toEqual([
      { cause: 'ai_off', count: 2, cumulative: 0.5 },
      { cause: 'rejected', count: 1, cumulative: 0.75 },
      { cause: 'quiet', count: 1, cumulative: 1 },
    ]);
  });

  it('marks the days outside the limits, and knows every other cause', async () => {
    const calm = Array.from({ length: 25 }, (_, n) => 13 + n).filter((day) => day !== 30)
      .map((day): Visit => ({ source: WELL, when: at(day), nurse: 3 }));
    await add([
      ...calm,
      { source: CRIT, when: at(30), nurse: 3, ai: 'unsure', shown: true },
      { source: CRIT, when: at(30), nurse: 3, ai: 'unreadable', shown: true },
      { source: CRIT, when: at(30), nurse: 3, ...warned, answer: 'unanswered' },
    ], VISITS.length);
    const q = await figures();
    expect(q.chart).toHaveLength(28);
    expect(q.chart.filter((p) => p.outOfControl).map((p) => p.label)).toEqual([30, 38, 39].map((day) => at(day).slice(0, 10)));
    expect(Object.fromEntries(q.pareto.map((p) => [p.cause, p.count])))
      .toEqual({ ai_off: 2, rejected: 1, quiet: 1, unsure: 1, unreadable: 1, unanswered: 1 });
  });
});

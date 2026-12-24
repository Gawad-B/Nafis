// The routes and their queries against PostgreSQL, on hospitals made here. Each one lives in schemas with names of its
// own, inside one transaction that is rolled back at the end, so the state of the live hospital does not matter and
// nothing is left behind.
import { readdirSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildHospital } from '../src/core/building';
import { BASE_ARRIVALS_PER_DAY, generateCases, type PreparedVisit } from '../src/core/cases';
import { HospitalEngine } from '../src/core/engine';
import { makeRoster } from '../src/core/roster';
import { minToIso } from '../src/core/time';
import { applyEvents, loadSnapshot, saveSnapshot } from '../src/db/apply-events';
import { insertRows } from '../src/db/insert';
import { pool } from '../src/db/pool';
import { runStart } from '../src/db/start';
import {
  flowRows, generateEquipment, generateStaff, KPI_TARGETS, LIVE_START_MIN, riskRows, type EquipmentInsert,
} from '../src/etl/generate';
import { analyticsRoutes, makeRefresh } from '../src/server/analytics';
import { buildApp } from '../src/server/app';
import { Experiments, startWorker } from '../src/server/experiments';
import { writtenReason } from '../src/server/http';
import { LiveHospital, type LiveStore } from '../src/server/live-hospital';
import { loadLive, makeStore } from '../src/server/store';
import type {
  BedDetail, CareCase, GapRow, HospitalModel, LiveState, MoveOptions, NurseRoster, PatientDetail, QualityReport,
  RequestView, WaitStats,
} from '../src/shared/types';
import { flatRoster, tinyModel } from './helpers';

const ready = await pool.query('SELECT 1').then(() => true, () => false);
if (!ready) console.warn('server.test: no PostgreSQL (npm run db:start), route tests skipped');
afterAll(() => pool.end());

const DAY = 1440;
const manager = { 'x-role': 'bed_manager' };

// One made-up visit per hour of the day is enough to generate cases.
const visits: PreparedVisit[] = Array.from({ length: 24 }, (_, hour) => ({
  id: hour + 1, weekday: hour % 7, arrivalMinute: hour * 60, waitMin: 20, lovMin: 200, boardedMin: 60, losDays: 2,
  acuity: 3, age: 40, sex: 'F', admitted: hour % 4 === 0, admitUnit: null, diagnosis: null, ventilator: false, weight: 1,
  imputed: { wait: false, lov: false, boarded: false, los: false, acuity: false },
}));

// ---------- A private hospital ----------

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);
const migrations = readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort();

interface World { db: PoolClient; store: LiveStore; migrate: (names: string[]) => Promise<void>; close: () => Promise<void> }

async function openWorld(): Promise<World> {
  const client = await pool.connect();
  await client.query('BEGIN');
  const own = (sql: string): string => sql.replace(/\b(raw|ops|dw)(?=\.[a-z_])/g, 'test_$1');
  const db = { query: (sql: string, args?: unknown[]) => client.query(own(sql), args) } as unknown as PoolClient;
  // A transaction inside the one that is rolled back. Constraints that wait for a commit are checked at its end.
  const inTx = async <T>(fn: (c: PoolClient) => Promise<T>): Promise<T> => {
    await client.query('SAVEPOINT world');
    try {
      const result = await fn(db);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      await client.query('RELEASE world');
      return result;
    } catch (e) {
      await client.query('ROLLBACK TO world');
      throw e;
    }
  };
  return {
    db, store: makeStore(inTx),
    migrate: async (names) => {
      for (const name of names) {
        const sql = readFileSync(new URL(name, MIGRATIONS), 'utf8');
        await db.query(sql.replace(/CREATE SCHEMA (raw|ops|dw);/, 'CREATE SCHEMA test_$1;'));
      }
    },
    close: async () => {
      await client.query('ROLLBACK');
      client.release();
    },
  };
}

interface Seed {
  model: HospitalModel; cases: CareCase[]; roster: NurseRoster; equipment: EquipmentInsert[]; days: number;
  /** Case ids whose wait to a provider was filled in, not measured. */
  waitImputed?: number[];
}

/** Everything `npm run db:seed` writes before it runs the engine, with one made-up source visit. */
async function fill(c: PoolClient, { model, cases, roster, equipment, days, waitImputed = [] }: Seed): Promise<void> {
  await insertRows(c, 'raw.nhamcs_ed', [{
    id: 1, month: 1, weekday: 1, age: 40, sex: 'F', admitted: true, weight: 1, boarded_min: 90, temp_f: 98.6,
    ct: true, mri: false, xray: false, ultrasound: true,
  }]);
  await insertRows(c, 'ops.slot', model.slots);
  await insertRows(c, 'ops.department', model.departments.map((d) => ({
    code: d.code, name: d.name, kind: d.kind, slot_id: d.slotId, nurse_ratio: d.nurseRatio,
  })));
  await insertRows(c, 'ops.room', model.rooms);
  await insertRows(c, 'ops.bed', model.beds.map((b) => ({ id: b.id, code: b.code, room_id: b.roomId, dept: b.dept, x: b.x, z: b.z })));
  await insertRows(c, 'ops.patient', cases.map((k) => ({
    id: k.id, code: `P-${String(k.id).padStart(5, '0')}`, age: k.age, sex: k.sex, source_visit_id: 1,
  })));
  await insertRows(c, 'ops.ed_visit', cases.map((k) => ({
    id: k.id, patient_id: k.id, arrival_at: minToIso(k.arrivalMin), planned_room_at: minToIso(k.roomedMin),
    planned_end_at: minToIso(k.edEndMin), acuity: k.acuity, acuity_imputed: false,
    wait_imputed: waitImputed.includes(k.id), los_imputed: false, diagnosis: 'J18', isolation: k.isolation,
    needs_ventilator: k.needsVentilator, admitted: k.phases.length > 0, los_days: null,
  })));
  await insertRows(c, 'ops.care_phase', cases.flatMap((k) => k.phases.map((p, seq) => ({ visit_id: k.id, seq, ...p }))));
  const { staff, shifts } = generateStaff(model, roster, days);
  await insertRows(c, 'ops.staff', staff);
  await insertRows(c, 'ops.shift_assignment', shifts);
  await insertRows(c, 'ops.equipment', equipment);
  await insertRows(c, 'ops.kpi_target', KPI_TARGETS);
  if (model.departments.length === 12) {
    await insertRows(c, 'ops.department_risk', riskRows());
    await insertRows(c, 'ops.department_flow', flowRows());
  }
}

const serve = (world: World, hospital: LiveHospital): Promise<FastifyInstance> => buildApp({
  db: world.db as unknown as Pool, hospital, refresh: makeRefresh(world.db as unknown as Pool),
  // Input that never arrives: the job stays "running" and no worker or write happens.
  experiments: new Experiments({ input: () => new Promise(() => {}), save: async () => 0 }), webDir: '/nonexistent',
});

const getter = (app: () => FastifyInstance) => async (url: string) => {
  const res = await app().inject({ url });
  expect(res.statusCode, `${url} ${res.body}`).toBe(200);
  return res.json();
};
const poster = (app: () => FastifyInstance) => async (url: string, payload?: object, headers: Record<string, string> = manager) => {
  const res = await app().inject({ method: 'POST', url, payload, headers });
  return { status: res.statusCode, body: res.json() };
};

// ---------- Tests ----------

describe('experiment worker', () => {
  it('starts the real worker file and returns the three methods', async () => {
    const progress: number[] = [];
    const config = { replicates: 1, days: 7, warmupDays: 1, demand: 1, seed: 1 };
    const worker = startWorker(config, { visits, icuShare: 0.4 }, (done) => progress.push(done));
    const { results } = await worker.finished;
    expect(results.map((r) => r.policy)).toEqual(['fcfs', 'priority', 'optimiser']);
    expect(progress).toEqual([1, 2, 3]);
    await worker.stop();
  }, 60_000);
});

describe('the rebuild of the warehouse', () => {
  const T = 50_000;
  it('is skipped while it is recent, but never after the hospital has started again', async () => {
    const built: string[] = [];
    let finish = (): void => {};
    const db = { query: (_sql: string, [asOf]: string[]) => new Promise((resolve) => {
      built.push(asOf);
      finish = () => resolve({ rows: [] });
    }) } as unknown as Pool;
    const refresh = makeRefresh(db);
    const later = refresh(T + 500, 'later', 'one');
    const joined = refresh(T + 510, 'joined', 'one');
    // Asked for the start while the rebuild for the later time still runs, twice.
    const back = Promise.all([refresh(T, 'start', 'two'), refresh(T, 'start', 'two')]);
    finish();
    await Promise.all([later, joined]);
    await vi.waitFor(() => expect(built).toEqual(['later', 'start']));
    finish();
    await back;
    await refresh(T + 20, 'recent', 'two');
    await refresh(T + 400, 'within five seconds', 'two');
    expect(built).toEqual(['later', 'start']);
    // Started again and run on to the very same time: the time alone does not show it.
    const same = refresh(T, 'same time, next run', 'three');
    finish();
    await same;
    expect(built.at(-1)).toBe('same time, next run');
  });

  it('answers for the new hospital when it is started again meanwhile', async () => {
    const hospital = { run: 'one', state: () => ({ nowMin: hospital.run === 'one' ? T + 500 : T, nowIso: '' }) };
    const asked: unknown[] = [];
    const db = { query: async (_sql: string, args: unknown[]) => {
      asked.push(args[0]);
      return { rows: [] };
    } } as unknown as Pool;
    const app = Fastify();
    analyticsRoutes(app, hospital as unknown as LiveHospital, db, async () => {
      hospital.run = 'two';
    });
    expect((await app.inject({ url: '/api/analytics/occupancy' })).statusCode).toBe(200);
    expect(asked).toEqual([minToIso(T)]);
  });
});

describe('a written reason', () => {
  const accepted = (reason: string): boolean => {
    try {
      writtenReason(reason);
      return true;
    } catch {
      return false;
    }
  };

  it('needs three characters that can be seen', () => {
    for (const reason of [
      'abc', ' a b c ', '1.5', 'near the\ndoor\tnow', 'أقرب إلى الممرضات', 'می‌خواهد نزدیک باشد', 'crème brûlée', '安静な部屋',
      'mark \u200f here', 'أقرب\u200f إلى\u061c الباب\u200e', 'line\u000bbreak', '👩‍⚕️ asked', '👩‍⚕️👨‍👩‍👧🏴󠁧󠁢󠁥󠁮󠁧󠁿', '...', '€€€',
    ]) expect(accepted(reason), JSON.stringify(reason)).toBe(true);
    for (const reason of [
      '', 'ab', 'a b', ' \n\t ', '\u0085\u0085\u0085', '\u00a0\u2003\u3000', '\u200b\u200b\u200b\u200b', '\u200d\u200c\u2060\ufeff',
      '\u00ad\u00ad\u00ad', 'a\u200bb\u200b', '\u3164\u3164\u3164', '\u115f\u1160\uffa0', '\u2800\u2800\u2800', '\u0301\u0301\u0301',
      '\u200e\u200f\u061c\u000b', 'ab\u200f\u200f', 'bell \u0007 here', 'form \u000c feed', 'line\r\nbreak', 'escape \u001b[31m', 'next \u0085 line', 'nul \u0000 byte', 'delete \u007f',
      ...['\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069'].map((m) => `turned ${m} round`), 'half \ud800 pair', 'x'.repeat(301),
    ]) expect(accepted(reason), JSON.stringify(reason)).toBe(false);
  });

  it('is stored without the marks that Word adds, and measured without them', () => {
    expect(writtenReason(' \u200f أقرب\u200f إلى\u061c الباب\u200e\u000b ')).toBe('أقرب إلى الباب');
    expect(writtenReason(`\u200e${'x'.repeat(300)}\u200e `)).toHaveLength(300);
    expect(writtenReason('😀'.repeat(300))).toBe('😀'.repeat(300));
    for (const reason of ['ab', 'x'.repeat(301)]) {
      expect(() => writtenReason(reason)).toThrow('Write a reason with at least 3 visible characters and at most 300.');
    }
    expect(() => writtenReason('turned \u202e round')).toThrow('The reason holds control characters. Type it again without them.');
  });

  it.skipIf(!ready)('passes the check of the database, whichever character of Unicode it is made of', async () => {
    const reasons = Array.from({ length: 0x110000 }, (_, code) => String.fromCodePoint(code).repeat(3)).filter(accepted).map(writtenReason);
    expect(reasons.length).toBeGreaterThan(100_000);
    // The CHECK of ops.bed_assignment, for overrides and transfers.
    const { rows } = await pool.query(`SELECT r FROM unnest($1::text[]) AS r WHERE (r IS NOT NULL AND r ~ '\\S') IS NOT TRUE`, [reasons]);
    expect(rows).toEqual([]);
  }, 30_000);
});

describe.skipIf(!ready)('migration 004', () => {
  let world: World;
  beforeAll(async () => {
    world = await openWorld();
  });
  afterAll(() => world.close());

  it('keeps old rows and the statements of the old server valid', async () => {
    const { db } = world;
    const model = tinyModel([{ dept: 'ER', type: 'bay', beds: 1 }, { dept: 'MED', type: 'ward', beds: 2 }]);
    const at = (id: number): CareCase => ({
      id, arrivalMin: id, roomedMin: id, edEndMin: id, acuity: 3, sex: 'F', age: 40, isolation: 'none',
      needsVentilator: false, phases: [{ unit: 'MED', minutes: 60 }],
    });
    await world.migrate(migrations.filter((n) => n < '004'));
    await fill(db, { model, cases: [at(1), at(2)], roster: flatRoster(model, 1), equipment: [], days: 2 });
    // As the code before this migration writes them.
    const oldStay = (id: number, bed: number) => db.query(
      `INSERT INTO ops.bed_assignment (request_id, visit_id, bed_id, assigned_at, wait_min, off_unit, method, decided_by, is_override, reason)
       VALUES ($1, $1, $2, '2026-03-01 01:00', 5, false, 'manual', 'ann', true, 'near the door')`, [id, bed]);
    const oldSave = () => db.query(
      `INSERT INTO ops.engine_state (id, now_min, snapshot) VALUES (1, 60, '{}') ON CONFLICT (id) DO UPDATE SET now_min = 61, saved_at = now()`);
    await insertRows(db, 'ops.bed_request', [1, 2].map((id) => ({
      id, visit_id: id, unit: 'MED', isolation: 'none', requested_at: '2026-03-01T00:55', from_dept: 'ER',
      status: 'assigned', closed_at: '2026-03-01T01:00',
    })));
    await oldStay(1, 2);
    await oldSave();
    await db.query('SET CONSTRAINTS ALL IMMEDIATE');

    await world.migrate(migrations.filter((n) => n >= '004'));
    const revision = async () => (await db.query('SELECT revision FROM ops.engine_state')).rows[0].revision;
    const first = await revision();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    await oldStay(2, 3);
    await oldSave();
    expect(await revision()).not.toBe(first);
    expect((await db.query('SELECT is_transfer, wait_min FROM ops.bed_assignment')).rows)
      .toEqual([{ is_transfer: false, wait_min: 5 }, { is_transfer: false, wait_min: 5 }]);

    const change = async (set: string): Promise<string> => {
      await db.query('SAVEPOINT attempt');
      const result = await db.query(`UPDATE ops.bed_assignment SET ${set} WHERE visit_id = 2`).then(() => 'ok', (e) => e.constraint);
      await db.query('ROLLBACK TO attempt');
      return result;
    };
    expect(await change('request_id = NULL')).toBe('assignment_transfer_has_no_request');
    expect(await change('wait_min = NULL')).toBe('assignment_transfer_has_no_request');
    expect(await change('is_transfer = true')).toBe('assignment_transfer_has_no_request');
    expect(await change(`request_id = NULL, wait_min = NULL, is_transfer = true, is_override = false, reason = ' '`))
      .toBe('assignment_transfer_needs_reason');
    expect(await change('request_id = NULL, wait_min = NULL, is_transfer = true, is_override = false')).toBe('ok');
  });
});

describe.skipIf(!ready)('figures of a small hospital', () => {
  // Beds: 1-4 bays; 5-7 shared medical ward, 8 medical single; 9 surgical; 10-11 intensive care.
  const model = tinyModel([
    { dept: 'ER', type: 'bay', beds: 4 },
    { dept: 'MED', type: 'ward', beds: 3 },
    { dept: 'MED', type: 'single', beds: 1 },
    { dept: 'SUR', type: 'single', beds: 1 },
    { dept: 'ICU', type: 'icu', beds: 1 },
    { dept: 'ICU', type: 'icu', beds: 1 },
  ]);
  for (const s of model.slots) Object.assign(s, { floor: Math.floor(s.id / 3), wing: s.id % 3 });

  const patient = (id: number, arrivalMin: number, wait: number, edEndMin: number, patch: Partial<CareCase> = {}): CareCase => ({
    id, arrivalMin, roomedMin: arrivalMin + wait, edEndMin, acuity: 3, sex: 'F', age: 50, isolation: 'none',
    needsVentilator: false, phases: [{ unit: 'MED', minutes: 600 }], ...patch,
  });
  // Days 1 to 29: one patient at 10:00 who waits as many minutes for a provider as the day has number, and none for a bed.
  const cases = Array.from({ length: 29 }, (_, i) => patient(i + 1, (i + 1) * DAY + 600, i + 1, (i + 1) * DAY + 700));
  const d30 = 30 * DAY;
  const d31 = 31 * DAY;
  cases.push(
    patient(40, 3 * DAY + 1080, 33, 3 * DAY + 1140),
    // Nobody can place this one: there is no isolation room. Waiting since day 20, 04:00.
    patient(48, 20 * DAY + 60, 20, 20 * DAY + 240, { isolation: 'airborne' }),
    // Placed by hand on day 30: after 20 minutes, over midnight, and after 100. Both are moved on day 31, and at 07:00
    // the first one is done with intensive care and waits there for a medical bed.
    patient(41, d30 - 40, 5, d30 - 10, {
      acuity: 1, needsVentilator: true, phases: [{ unit: 'ICU', minutes: DAY + 410 }, { unit: 'MED', minutes: 9000 }],
    }),
    patient(42, d30 + 600, 30, d30 + 720, { phases: [{ unit: 'MED', minutes: 9000 }] }),
    // Day 31, noon: waiting for a bed 480 min (target 120) and 10 min (target 360).
    patient(43, d31 + 60, 10, d31 + 240, { acuity: 2 }),
    patient(44, d31 + 600, 10, d31 + 710, { acuity: 4 }),
    // Still in the waiting room after 90 and after 30 min (limit 60).
    patient(45, d31 + 630, 170, d31 + 900),
    patient(46, d31 + 690, 90, d31 + 900),
    patient(47, 33 * DAY, 5, 33 * DAY + 60),
  );
  const noon = d31 + 720;
  const device = (id: number, type: string, bed: number | null = null): EquipmentInsert => ({
    id, tag: `E-${id}`, type, risk_class: 'IIa', dept: 'ICU', room_id: null, bed_id: bed, in_maintenance: false, next_service_on: '2026-09-01',
  });

  let world: World;
  let app: FastifyInstance;
  let hospital: LiveHospital;
  const get = getter(() => app);
  const post = poster(() => app);
  const rows = async (sql: string) => (await world.db.query(sql)).rows;

  beforeAll(async () => {
    world = await openWorld();
    const { db } = world;
    await world.migrate(migrations);
    const roster = flatRoster(model, 1);
    await fill(db, {
      model, cases, roster, days: 36, waitImputed: [41],
      equipment: [device(1, 'ventilator'), device(2, 'ventilator'), device(3, 'ultrasound'), device(4, 'patient monitor', 11)],
    });
    const engine = new HospitalEngine(model, cases, roster, { policy: 'priority', mode: 'auto', cleaningMinutes: 60 });
    await applyEvents(db, engine.advanceTo(d30 - 40));
    engine.setConfig({ mode: 'manual' });
    const place = async (t: number, caseId: number, bedId: number): Promise<void> => {
      await applyEvents(db, engine.advanceTo(t));
      const { id } = engine.pending().find((r) => r.caseId === caseId)!;
      await applyEvents(db, engine.decide({ requestId: id, bedId, decidedBy: 'ann', override: false, reason: null }));
    };
    await place(d30 + 10, 41, 10);
    await place(d30 + 820, 42, 5);
    await applyEvents(db, engine.advanceTo(d31 + 360));
    await saveSnapshot(db, engine.snapshot());
    hospital = await loadLive(world.store);
    app = await serve(world, hospital);
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await world.close();
  });

  it('lists the moves of a settled patient and refuses the rest', async () => {
    const options: MoveOptions = await get('/api/patients/42/moves');
    expect(options).toMatchObject({ caseId: 42, patientCode: 'P-00042', kind: 'transfer', fromBedId: 5, unit: 'MED' });
    expect(options.beds.filter((b) => b.reasons.length === 0).map((b) => b.bedId).sort()).toEqual([6, 7, 8, 9]);
    expect(await get('/api/patients/43/moves')).toMatchObject({ kind: 'request', patientCode: 'P-00043' });
    for (const id of [1, 47, 999]) expect((await app.inject({ url: `/api/patients/${id}/moves` })).statusCode).toBe(404);

    const move = (id: number, payload: object, headers?: Record<string, string>) => post(`/api/patients/${id}/transfer`, payload, headers);
    const reason = 'needs a single room';
    expect((await move(42, { bedId: 8, reason }, {})).status).toBe(403);
    for (const payload of [{ bedId: 8 }, { reason }, { bedId: 8, reason: ' a  ' }, { bedId: 8, reason: 'x'.repeat(301) },
      { bedId: 8, reason, extra: 1 }, { bedId: 8, reason: 'nul \u0000 byte' }, { bedId: 8, reason: 'half \ud800 pair' },
      { bedId: 8, reason: '\u0085\u0085\u0085' }, { bedId: 8, reason: '\u200b\u200b\u200b' }, { bedId: 8, reason: 'turned \u202e round' },
      { bedId: '8', reason }, { bedId: [8], reason }, { bedId: true, reason }, { bedId: null, reason }, { bedId: 8, reason: [reason] },
      { bedId: 8, reason: 12345 }]) {
      expect((await move(42, payload)).status, JSON.stringify(payload)).toBe(400);
    }
    expect((await move(999, { bedId: 8, reason })).status).toBe(404);
    expect((await move(42, { bedId: 99, reason })).status).toBe(404);
    expect(await move(42, { bedId: 10, reason })).toMatchObject({ status: 409, body: { reasons: ['bed_unavailable', 'unit_not_allowed'] } });
    expect((await move(43, { bedId: 8, reason })).status).toBe(409);
    expect(await rows('SELECT 1 FROM ops.bed_assignment WHERE is_transfer')).toEqual([]);
    expect(hospital.state().running).toBe(true);
  });

  it('moves patients and writes every move down', async () => {
    // Twice in the same minute, the second time off the unit; the ventilated patient changes intensive-care beds.
    expect((await post('/api/patients/42/transfer', { bedId: 8, reason: '  needs a single room ' })).status).toBe(200);
    const { body }: { body: LiveState } = await post('/api/patients/42/transfer', { bedId: 9, reason: 'ward is noisy' });
    expect(body.beds.filter((b) => b.caseId === 42).map((b) => b.bedId)).toEqual([9]);
    expect(body.beds.filter((b) => b.status === 'cleaning').map((b) => b.bedId).sort()).toEqual([5, 8]);
    const lead = { 'x-role': 'clinical_lead' };
    expect((await post('/api/patients/41/transfer', { bedId: 11, reason: 'monitor is broken' }, lead)).status).toBe(200);

    expect((await get('/api/audit?limit=3')).reverse()).toMatchObject([
      { actor: 'bed_manager', action: 'transfer', entity: 'visit', detail: 'P-00042 moved from MED-2-1 to MED-3-1. Reason: needs a single room' },
      { action: 'transfer', detail: 'P-00042 moved from MED-3-1 to SUR-4-1 (off unit). Reason: ward is noisy' },
      { actor: 'clinical_lead', action: 'transfer', detail: 'P-00041 moved from ICU-5-1 to ICU-6-1. Reason: monitor is broken' },
    ]);
    const at = minToIso(d31 + 360);
    const detail: PatientDetail = await get('/api/patients/42');
    expect(detail.stays).toMatchObject([
      { bedCode: 'ER-1-2', transfer: false }, { bedCode: 'MED-2-1', transfer: false, waitMin: 100, to: at },
      { bedCode: 'MED-3-1', transfer: true, waitMin: null, override: false, from: at, to: at, reason: 'needs a single room' },
      { bedCode: 'SUR-4-1', transfer: true, from: at, to: null, method: 'manual' },
    ]);
    expect(detail).toMatchObject({ status: 'inpatient', bedCode: 'SUR-4-1', waitImputed: false });
    expect(await get('/api/patients/41')).toMatchObject({ waitImputed: true, providerWaitMin: 5 });
    const bed: BedDetail = await get('/api/beds/9');
    expect(bed.patient?.code).toBe('P-00042');
    expect(bed.recent).toEqual([{ patientCode: 'P-00042', from: at, to: null }]);
    expect((await get('/api/beds/8')).recent).toEqual([{ patientCode: 'P-00042', from: at, to: at }]);
    // The ventilator goes with the patient, and moving is not leaving the first ward bed.
    const ventilators = (await get('/api/equipment')).filter((e: { type: string }) => e.type === 'ventilator');
    expect(ventilators.map((e: { patientCode: string | null }) => e.patientCode)).toEqual(['P-00041', null]);
    expect(hospital.state().kpis.ventilatorsInUse).toBe(1);
  });

  it('counts no transfer as an admission or a wait, also after a restart', async () => {
    const { kpis } = hospital.state();
    expect(kpis).toMatchObject({ admissions24h: 1, meanWait24hMin: 100 });
    const again = await loadLive(world.store);
    expect(again.state().kpis).toEqual(kpis);
    expect(again.state().beds).toEqual(hospital.state().beds);
  });

  it('counts the patients who are still waiting', async () => {
    await hospital.clock({ speed: 60 });
    for (let i = 0; i < 6; i++) await hospital.tick();
    expect(hospital.state().nowMin).toBe(noon);
    expect(hospital.state().kpis.pending).toBe(4);

    // Placed since day 3, noon: 27 without a wait, one after 100 and one after 20 min.
    const waits: WaitStats = await get('/api/analytics/waits');
    // Waiting: 480, 10, 16320 (since day 20) and, for a next bed, 300 min.
    expect(waits.stillWaiting).toEqual({ n: 4, meanMin: 17110 / 4, longestMin: 16320, overTarget: 3 });
    // The same patients as on the queue page.
    const queue: RequestView[] = await get('/api/requests');
    expect(queue.filter((r) => r.waitMin > r.targetMin).map((r) => r.caseId).sort()).toEqual([41, 43, 48]);
    expect(waits.byAcuity.map(({ acuity, n, meanMin, targetMin, withinTarget }) => ({ acuity, n, meanMin, targetMin, withinTarget }))).toEqual([
      { acuity: 1, n: 2, meanMin: 160, targetMin: 60, withinTarget: 0.5 },
      { acuity: 2, n: 1, meanMin: 480, targetMin: 120, withinTarget: 0 },
      { acuity: 3, n: 29, meanMin: expect.closeTo(16420 / 29), targetMin: 240, withinTarget: expect.closeTo(28 / 29) },
      { acuity: 4, n: 1, meanMin: 10, targetMin: 360, withinTarget: null }, // still open
    ]);
    expect(waits.byDept).toMatchObject([
      { dept: 'ICU', n: 1, meanMin: 20 }, { dept: 'ISO', n: 1, meanMin: 16320 }, { dept: 'MED', n: 31, meanMin: expect.closeTo(890 / 31) },
    ]);
    // Per day of placement: nobody was placed on day 31.
    expect(waits.daily.at(-1)).toMatchObject({ day: '2026-03-31', n: 2, meanMin: 60 });
  });

  it('keeps patients who went home without a bed in every figure, but not among those who wait', async () => {
    const figures = async () => ({
      waits: await get('/api/analytics/waits') as WaitStats, gaps: await get('/api/analytics/gaps') as GapRow[],
      quality: await get('/api/analytics/quality?process=bed_wait') as QualityReport,
    });
    const goHome = (id: number) => world.db.query(
      `UPDATE ops.bed_request SET status = 'cancelled', closed_at = $2 WHERE visit_id = $1 AND status = 'pending'`, [id, minToIso(noon)]);
    const before = await figures();
    await world.db.query('SAVEPOINT home');
    await goHome(41); // after 300 min, past every limit
    const late = await figures();
    await goHome(44); // after 10 min, within every limit
    const early = await figures();
    await world.db.query('ROLLBACK TO home');

    expect(late.quality).toEqual({ ...before.quality, stillWaiting: 2 });
    expect(late.gaps).toEqual(before.gaps);
    expect(late.waits).toEqual({ ...before.waits, stillWaiting: { n: 3, meanMin: 16810 / 3, longestMin: 16320, overTarget: 2 } });
    // The second one is decided now, and no miss.
    expect(early.quality).toMatchObject({ units: before.quality.units + 1, defects: before.quality.defects, stillWaiting: 2 });
    expect(early.waits.byAcuity.at(-1)).toMatchObject({ acuity: 4, n: 1, meanMin: 10, withinTarget: 1 });
  });

  it('gives gaps by the same rule and leaves transfers out of the off-unit share', async () => {
    const gaps: GapRow[] = await get('/api/analytics/gaps');
    const current = Object.fromEntries(gaps.map((g) => [g.indicator, g.current]));
    expect(current).toMatchObject({
      // Roomed in 7 days: 25 to 29, 30, 5, 10 and 10 min; in the waiting room 90 and 30.
      'Mean wait to see a provider': expect.closeTo(310 / 11),
      'Mean wait for a bed': expect.closeTo(17230 / 11),
      // The one waiting 10 min is still open: 3 of 10 are too late, and 1 of 3 urgent ones was in time.
      'Bed waits over 4 hours': expect.closeTo(30),
      'Urgent patients placed within target': expect.closeTo(100 / 3),
      'Patients placed off their unit': 0,
    });
  });

  it('charts full days only and counts late waiting patients as defects', async () => {
    const provider: QualityReport = await get('/api/analytics/quality?process=provider_wait');
    expect(provider.chart).toHaveLength(28);
    expect(provider.chart[0]).toMatchObject({ label: '2026-03-04', value: 18 }); // 3 and 33, the whole day
    expect(provider.chart.at(-1)).toMatchObject({ label: '2026-03-31', value: 30 });
    expect(provider).toMatchObject({ units: 34, defects: 1, stillWaiting: 1 });
    const bed: QualityReport = await get('/api/analytics/quality?process=bed_wait');
    expect(bed.chart.map((d) => d.label)).toEqual(provider.chart.map((d) => d.label));
    expect(bed).toMatchObject({
      units: 33, defects: 3, stillWaiting: 3, mean: expect.closeTo(17230 / 34),
      pareto: [{ cause: 'MED', count: 2 }, { cause: 'ISO', count: 1 }],
    });
    // Every request on the day it was made: the one from day 20 there, although it is still waiting, and the one from
    // day 29 there, although its bed came after midnight.
    const day = (label: string) => bed.chart.find((d) => d.label === label);
    expect(day('2026-03-21')).toEqual({ label: '2026-03-21', value: 8160, outOfControl: true });
    expect(day('2026-03-30')).toMatchObject({ value: 10 });
    expect(day('2026-03-31')).toMatchObject({ value: 100 });
  });

  it('keeps transfers out of the assignment facts and in the occupancy', async () => {
    expect(await rows('SELECT count(*) AS n FROM ops.bed_assignment WHERE is_transfer')).toEqual([{ n: 3 }]);
    expect(await rows(`SELECT count(*) AS n, count(*) FILTER (WHERE a.is_transfer) AS moved
      FROM dw.fact_bed_assignment f JOIN ops.bed_assignment a ON a.id = f.assignment_id`)).toEqual([{ n: 32, moved: 0 }]);
    const occupied = async (time: string) => Object.fromEntries((await rows(
      `SELECT dept, occupied FROM dw.fact_occupancy_hourly WHERE hour = '2026-04-01 ${time}'`)).map((r) => [r.dept, r.occupied]));
    expect(await occupied('05:00')).toMatchObject({ MED: 1, SUR: 0, ICU: 1 });
    expect(await occupied('08:00')).toMatchObject({ MED: 0, SUR: 1, ICU: 1 });
  });

  it('shows imaging under readable names', async () => {
    const imaging = (await get('/api/analytics/utilisation')).filter((u: { group: string }) => u.group === 'Imaging');
    expect(imaging.map((u: { resource: string }) => u.resource)).toEqual(['CT scanner', 'MRI scanner', 'X-ray', 'Ultrasound']);
    // Patients 43 to 46 arrived in the last 24 hours, 25 min each on one machine.
    expect(imaging.at(-1)).toMatchObject({ used: 100, capacity: 1440 });
  });

  it('says when an indicator could not be measured', async () => {
    await world.db.query('SAVEPOINT empty');
    await world.db.query(`UPDATE ops.kpi_target SET indicator = 'unknown' WHERE indicator = 'occupancy'`);
    const gaps: GapRow[] = await get('/api/analytics/gaps');
    await world.db.query('ROLLBACK TO empty');
    expect(gaps).toHaveLength(6);
    expect(gaps.filter((g) => g.current === null)).toMatchObject([{ indicator: 'unknown', gapPct: null, met: null }]);
  });

  it('writes nothing over a hospital that another program has saved', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const second = await loadLive(world.store);
    await second.clock({ policy: 'fcfs' });
    const before = await rows('SELECT now_min, revision FROM ops.engine_state');
    const stays = await rows('SELECT count(*) AS n FROM ops.bed_assignment');

    expect(await post('/api/patients/42/transfer', { bedId: 6, reason: 'back to the ward' })).toMatchObject({ status: 409 });
    expect(await rows('SELECT now_min, revision FROM ops.engine_state')).toEqual(before);
    expect(await rows('SELECT count(*) AS n FROM ops.bed_assignment')).toEqual(stays);
    expect(hospital.state()).toMatchObject({ running: false, policy: 'fcfs' });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    // Loaded again, so the next change is accepted.
    expect((await post('/api/patients/42/transfer', { bedId: 6, reason: 'back to the ward' })).status).toBe(200);
  });
});

describe.skipIf(!ready)('routes of the full hospital', () => {
  let world: World;
  let app: FastifyInstance;
  let hospital: LiveHospital;
  const get = getter(() => app);
  const post = poster(() => app);

  beforeAll(async () => {
    world = await openWorld();
    await world.migrate(migrations);
    const model = buildHospital();
    const days = 34;
    const roster = makeRoster({ days, seed: 5, model });
    const cases = generateCases(visits, { days, perDay: BASE_ARRIVALS_PER_DAY, seed: 5, icuShare: 0.4 }).map((g) => g.case);
    await fill(world.db, { model, cases, roster, equipment: generateEquipment(model), days });
    const engine = new HospitalEngine(model, cases, roster, { policy: 'priority', mode: 'auto', cleaningMinutes: 60 });
    await applyEvents(world.db, engine.advanceTo(30 * DAY + 480));
    await saveSnapshot(world.db, engine.snapshot());
    hospital = await loadLive(world.store);
    app = await serve(world, hospital);
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await world.close();
  });

  it('answers every read route', async () => {
    const { model, zones } = await get('/api/hospital');
    expect(model.beds).toHaveLength(139);
    expect(zones).toHaveLength(12);
    const live = await get('/api/live');
    expect(live.beds).toHaveLength(139);
    for (const request of await get('/api/requests')) expect(request.patientCode).toMatch(/^P-/);

    const patients = await get('/api/patients?limit=5');
    expect(patients.rows).toHaveLength(5);
    expect(patients.total).toBeGreaterThan(1000);
    const detail = await get(`/api/patients/${patients.rows[0].id}`);
    expect(detail.code).toBe(patients.rows[0].code);
    expect((await get(`/api/patients?q=${detail.code}`)).total).toBe(1);
    expect((await get('/api/patients?q=%25')).total).toBe(0);
    const inpatient = (await get('/api/patients?status=inpatient&limit=1')).rows[0];
    expect((await get(`/api/patients/${inpatient.id}`)).stays.length).toBeGreaterThan(0);

    const occupied = live.beds.find((b: { status: string }) => b.status === 'occupied');
    expect((await get(`/api/beds/${occupied.bedId}`)).patient).not.toBeNull();

    expect((await get('/api/staff?dept=MED')).length).toBeGreaterThan(0);
    expect(await get('/api/staffing')).toHaveLength(7 * 3);
    expect((await get('/api/equipment')).length).toBeGreaterThan(100);
    expect((await get('/api/analytics/occupancy?days=2')).length).toBeGreaterThan(200);
    const waits = await get('/api/analytics/waits');
    expect(waits.daily.length).toBeGreaterThan(20);
    expect(waits.realBoarding).toEqual({ n: 1, meanMin: 90, medianMin: 90, p90Min: 90 });
    const utilisation = await get('/api/analytics/utilisation');
    expect(new Set(utilisation.map((u: { group: string }) => u.group))).toEqual(new Set(['Beds', 'Nurses', 'Equipment', 'Imaging']));
    for (const u of utilisation.filter((x: { group: string }) => x.group === 'Imaging')) expect(u.capacity).toBeGreaterThan(0);
    expect(await get('/api/analytics/gaps')).toHaveLength(6);
    for (const process of ['provider_wait', 'bed_wait']) {
      const report = await get(`/api/analytics/quality?process=${process}`);
      expect(report.units).toBeGreaterThan(0);
      expect(report.lcl).toBeGreaterThanOrEqual(0);
    }
    expect((await get('/api/zones')).rows).toHaveLength(12);
    expect((await get('/api/layout')).current.layout).toHaveLength(12);
    expect(await get('/api/experiments')).toEqual([]);
    expect(await get('/api/audit?limit=3')).toHaveLength(3);
    expect(await get('/api/sources')).toEqual([]);
  }, 60_000);

  it('optimises the layout with emergency and reception on the ground floor', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/layout/optimise', payload: { method: 'local_search', seed: 1 } });
    expect(res.statusCode).toBe(200);
    for (const dept of ['ER', 'OPD']) expect(res.json().layout.indexOf(dept)).toBeLessThan(3);
  });

  it('guards writes and validates input', async () => {
    const status = async (o: { method?: 'POST'; url: string; payload?: object; headers?: Record<string, string> }) => {
      const res = await app.inject(o);
      expect(res.json()).toHaveProperty('error');
      return res.statusCode;
    };
    const clock = { method: 'POST', url: '/api/clock', payload: { running: false } } as const;
    expect(await status(clock)).toBe(403);
    expect(await status({ ...clock, headers: { ...manager, origin: 'https://evil.example' } })).toBe(403);
    expect(await status({ ...clock, headers: manager, payload: { speed: 7 } })).toBe(400);
    expect(await status({ ...clock, headers: manager, payload: { extra: 1 } })).toBe(400);
    expect(await status({ url: '/api/patients?limit=500' })).toBe(400);
    expect(await status({ url: `/api/patients?q=${'a'.repeat(61)}` })).toBe(400);
    expect(await status({ url: '/api/patients?q=%00' })).toBe(400);
    expect(await status({ url: '/api/live?x=1' })).toBe(400);
    expect(await status({ url: '/api/patients/999999' })).toBe(404);
    expect(await status({ url: '/api/nothing' })).toBe(404);
    expect(await status({
      method: 'POST', url: '/api/requests/999999/decision', headers: manager, payload: { action: 'accept', bedId: 1 },
    })).toBe(404);

    const ok = await app.inject({ ...clock, headers: { ...manager, origin: 'http://localhost:5174' } });
    expect(ok.json().running).toBe(false);
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['content-security-policy']).toContain("default-src 'self'");
    expect(ok.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('takes the values of a body as they are and converts only those of an address', async () => {
    const before = hospital.state();
    const refused = async (url: string, payload: unknown) => {
      const res = await app.inject({ method: 'POST', url, headers: { ...manager, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
      expect(res.statusCode, `${url} ${JSON.stringify(payload)} ${res.body}`).toBe(400);
      expect(res.json().error).toBeTypeOf('string');
    };
    for (const running of ['true', 'false', 1, 0, null, [true], '']) await refused('/api/clock', { running });
    for (const speed of ['60', [60], null, true]) await refused('/api/clock', { speed });
    for (const mode of [['auto'], null]) await refused('/api/clock', { mode });
    for (const bedId of ['133', [136], true, null]) await refused('/api/requests/1/decision', { action: 'accept', bedId });
    for (const seed of ['1', [1], null, false]) await refused('/api/layout/optimise', { method: 'local_search', seed });
    const config = { replicates: 2, days: 21, warmupDays: 7, demand: 1, seed: 1 };
    for (const [key, value] of [['replicates', '2'], ['demand', '1'], ['demand', true], ['seed', null]] as const) {
      await refused('/api/experiments', { ...config, [key]: value });
    }
    for (const payload of [null, 'text', 5, [], [{ running: true }]]) await refused('/api/clock', payload);
    for (const [open, close] of [['[', ']'], ['{"a":', '}']]) {
      const text = `${open.repeat(100_000)}1${close.repeat(100_000)}`;
      for (const url of ['/api/clock', '/api/reset']) {
        const res = await app.inject({ method: 'POST', url, headers: { ...manager, 'content-type': 'application/json' }, payload: text });
        expect(res.statusCode, url).toBe(400);
        expect(res.json().error).toBeTypeOf('string');
      }
    }
    for (const payload of ['', '{', 'null']) {
      const res = await app.inject({ method: 'POST', url: '/api/clock', headers: { ...manager, 'content-type': 'application/json' }, payload });
      expect(res.statusCode, payload).toBe(400);
    }
    expect(hospital.state()).toBe(before);
    expect((await get('/api/patients?limit=2&offset=3')).rows).toHaveLength(2);
  });

  it('answers only to a name of this computer', async () => {
    const asked = async (host: string) => (await app.inject({ url: '/api/live', headers: { host } })).statusCode;
    for (const host of ['localhost', 'localhost:4310', '127.0.0.1:5174', '[::1]:4310']) expect(await asked(host), host).toBe(200);
    for (const host of ['evil.example', 'evil.example:4310', 'localhost.evil.example', '127.0.0.1.evil.example']) {
      expect(await asked(host), host).toBe(403);
    }
  });

  it('refuses an override reason that PostgreSQL cannot hold, before the engine is touched', async () => {
    await post('/api/clock', { mode: 'manual', running: true, speed: 60 });
    for (let i = 0; i < 48 && hospital.state().kpis.pending === 0; i++) await hospital.tick();
    const [request] = await get('/api/requests');
    for (const reason of ['nul \u0000 byte', 'half \ud800 pair', '   a   ', '\u0085\u0085\u0085', '\u200b\u200b\u200b']) {
      const { status } = await post(`/api/requests/${request.id}/decision`, { action: 'override', bedId: 60, reason });
      expect(status, JSON.stringify(reason)).toBe(400);
    }
    expect(hospital.state()).toMatchObject({ running: true, kpis: { pending: expect.any(Number) } });
    expect((await get('/api/requests'))[0].id).toBe(request.id);
  });

  it('keeps the tables equal to the engine through a day of ticks and transfers', async () => {
    await post('/api/clock', { mode: 'auto', running: true, speed: 60 });
    let moved = 0;
    for (let hour = 0; hour < 24; hour++) {
      await hospital.tick();
      const settled = hospital.state().beds.filter((b) => b.caseId !== null && !b.boarding && b.bedId % 5 === hour % 5);
      for (const { caseId } of settled.slice(0, 6)) {
        const options: MoveOptions = await get(`/api/patients/${caseId}/moves`);
        const free = options.beds.find((b) => b.reasons.length === 0);
        if (options.kind !== 'transfer' || !free) continue;
        const { status, body } = await post(`/api/patients/${caseId}/transfer`, { bedId: free.bedId, reason: 'random move' });
        expect(status, JSON.stringify(body)).toBe(200);
        moved++;
      }
    }
    expect(moved).toBeGreaterThan(20);
    const { rows: beds } = await world.db.query('SELECT id, status, visit_id, since FROM ops.bed ORDER BY id');
    expect(beds).toEqual([...hospital.state().beds].sort((a, b) => a.bedId - b.bedId).map((b) => ({
      id: b.bedId, status: b.status, visit_id: b.caseId, since: minToIso(b.sinceMin),
    })));
    const open = await world.db.query('SELECT bed_id AS id, visit_id FROM ops.bed_assignment WHERE ended_at IS NULL ORDER BY bed_id');
    const inpatient = await world.db.query(`SELECT id, visit_id FROM ops.bed WHERE status = 'occupied' AND dept <> 'ER' ORDER BY id`);
    expect(open.rows).toEqual(inpatient.rows);
    expect((await loadSnapshot(world.db))!.snapshot.nowMin).toBe(hospital.state().nowMin);
    const used = (await get('/api/equipment')).filter((e: { type: string; status: string }) => e.type === 'ventilator' && e.status === 'in_use');
    expect(used.length).toBe(Math.min(8, hospital.state().kpis.ventilatorsInUse));
  }, 60_000);

  it('runs one experiment at a time', async () => {
    const start = () => post('/api/experiments', { replicates: 2, days: 21, warmupDays: 7, demand: 1, seed: 1 });
    expect((await start()).body).toEqual({ jobId: 1 });
    expect((await start()).status).toBe(409);
    expect(await get('/api/experiments/job')).toMatchObject({ running: true, total: 6 });
  });

  it('streams the live state and lets the server close', async () => {
    const res = await app.inject({ url: '/api/stream', payloadAsStream: true });
    const first = await new Promise<string>((resolve) => res.stream().once('data', (d) => resolve(String(d))));
    expect(first).toMatch(/^event: live\ndata: \{/);
    const ended = new Promise((resolve) => res.stream().once('end', resolve));
    await app.close();
    await ended;
    await hospital.stop();
  });
});

describe.skipIf(!ready)('starting again', () => {
  let world: World;
  let app: FastifyInstance;
  let hospital: LiveHospital;
  let start: { live: LiveState; tables: Record<string, string[]> };
  const get = getter(() => app);
  const post = poster(() => app);

  /** Every row of every table. Left out: the entry of the reset itself, the experiments and the wall clock. */
  const tables = async (): Promise<Record<string, string[]>> => {
    const { rows } = await world.db.query<{ name: string }>(
      `SELECT replace(schemaname, 'test_', '') || '.' || tablename AS name FROM pg_tables WHERE schemaname LIKE 'test\\_%' ORDER BY 1`);
    const all: Record<string, string[]> = {};
    for (const { name } of rows) {
      if (name === 'ops.experiment') continue;
      const columns = name === 'ops.engine_state' ? '(now_min, snapshot)::text' : 't::text';
      const where = name === 'ops.audit_log' ? `WHERE action <> 'reset'` : '';
      all[name] = (await world.db.query<{ row: string }>(`SELECT ${columns} AS row FROM ${name} t ${where} ORDER BY 1`)).rows.map((r) => r.row);
    }
    return all;
  };
  const resets = async () => (await world.db.query(`SELECT at, actor, entity, detail FROM ops.audit_log WHERE action = 'reset'`)).rows;

  beforeAll(async () => {
    world = await openWorld();
    await world.migrate(migrations);
    const model = buildHospital();
    const days = 38;
    const roster = makeRoster({ days, seed: 5, model });
    const cases = generateCases(visits, { days, perDay: BASE_ARRIVALS_PER_DAY, seed: 5, icuShare: 0.4 }).map((g) => g.case);
    await fill(world.db, { model, cases, roster, equipment: generateEquipment(model), days });
    await runStart(world.db, model, cases, roster);
    hospital = await loadLive(world.store);
    app = await serve(world, hospital);
    // Every run of the hospital has a mark of its own; all the rest has to come back as it was.
    start = { live: { ...hospital.state(), run: expect.any(String) as string }, tables: await tables() };
    await world.db.query(`INSERT INTO ops.experiment (config, results, ms) VALUES ('{}', '[]', 1)`);
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await world.close();
  });

  /** Moves, an override, other methods, then on until the patient data ends. */
  const useIt = async (): Promise<void> => {
    await post('/api/clock', { mode: 'manual', policy: 'optimiser', speed: 60, running: true });
    let moved = 0;
    for (const { caseId } of hospital.state().beds.filter((b) => b.caseId !== null && !b.boarding)) {
      const options: MoveOptions = await get(`/api/patients/${caseId}/moves`);
      const free = options.beds.find((b) => b.reasons.length === 0);
      if (options.kind !== 'transfer' || !free) continue;
      expect((await post(`/api/patients/${caseId}/transfer`, { bedId: free.bedId, reason: 'random move' })).status).toBe(200);
      if (++moved === 5) break;
    }
    expect(moved).toBe(5);
    let decided = false;
    for (let i = 0; i < 48 && !decided; i++) {
      await hospital.tick();
      for (const { id, suggestion } of await get('/api/requests') as RequestView[]) {
        const bedId = suggestion.alternatives.find((a) => a.bedId !== suggestion.bedId)?.bedId;
        if (bedId === undefined) continue;
        decided = (await post(`/api/requests/${id}/decision`, { action: 'override', bedId, reason: 'closer to family' })).status === 200;
        break;
      }
    }
    expect(decided).toBe(true);
    await post('/api/clock', { mode: 'auto' });
    // The clock runs until the midnight after the last arrival.
    for (let i = 0; i < 1500 && !hospital.state().ended; i++) await hospital.tick();
    const end = await world.db.query(`SELECT to_char(date_trunc('day', max(arrival_at)) + interval '1 day', 'YYYY-MM-DD"T"HH24:MI:SS') AS at FROM ops.ed_visit`);
    expect(hospital.state()).toMatchObject({ ended: true, running: false, nowIso: end.rows[0].at });
  };

  it('is for the bed manager and the clinical lead, and takes no settings', async () => {
    const before = hospital.state();
    expect((await post('/api/reset', undefined, { 'x-role': 'triage_nurse' })).status).toBe(403);
    expect((await post('/api/reset', undefined, {})).status).toBe(403);
    expect((await post('/api/reset', undefined, { 'x-role': 'viewer' })).status).toBe(403);
    expect((await post('/api/reset', { days: 3 })).status).toBe(400);
    expect((await app.inject({ url: '/api/reset' })).statusCode).toBe(404);
    expect(hospital.state()).toBe(before);
    expect(await resets()).toEqual([]);
  });

  it('waits for other programs before it writes, and never without a limit', async () => {
    const seen: Record<string, { limit: string; locked: string[] }> = {};
    const query = world.db.query.bind(world.db) as (sql: string, args?: unknown[]) => Promise<{ rows: never[] }>;
    const spy = vi.spyOn(world.db, 'query').mockImplementation((async (sql: string, args?: unknown[]) => {
      if (/^\s*(UPDATE|INSERT|SELECT dw\.refresh)/.test(sql)) {
        const { rows: [now] } = await query(
          `SELECT current_setting('lock_timeout') AS limit, ARRAY(
             SELECT DISTINCT relation::regclass::text FROM pg_locks
             WHERE pid = pg_backend_pid() AND locktype = 'relation' AND mode = 'ExclusiveLock' ORDER BY 1) AS locked`);
        seen[sql] = now;
      }
      return query(sql, args);
    }) as never);
    expect((await post('/api/reset')).status).toBe(200);
    spy.mockRestore();
    expect(Object.keys(seen).length).toBeGreaterThan(8);
    for (const [sql, { limit, locked }] of Object.entries(seen)) {
      expect(limit, sql).toMatch(/^([1-9]\d*ms|[1-9]s|10s)$/);
      // Whoever holds one row of these has been waited for: no single row can stop the reset later.
      expect(locked, sql).toEqual([
        'test_dw.dim_date', 'test_dw.fact_ed_visit', 'test_dw.fact_occupancy_hourly', 'test_ops.bed', 'test_ops.ed_visit',
      ]);
    }
  }, 60_000);

  it('gives the seeded hospital back, row for row, and runs it once for two presses', async () => {
    await useIt();
    const endedAt = hospital.state().nowIso;
    await get('/api/analytics/waits');
    const used = await tables();
    for (const name of ['ops.bed', 'ops.ed_visit', 'ops.bed_request', 'ops.bed_assignment', 'ops.admission', 'ops.audit_log',
      'ops.engine_state', 'dw.fact_ed_visit', 'dw.fact_bed_assignment', 'dw.fact_occupancy_hourly', 'dw.dim_date']) {
      expect(used[name], name).not.toEqual(start.tables[name]);
    }

    const run = vi.spyOn(world.store, 'reset');
    const json = { ...manager, 'content-type': 'application/json' };
    const answers = await Promise.all([post('/api/reset', undefined, json), post('/api/reset')]);
    expect(run).toHaveBeenCalledTimes(1);
    run.mockRestore();
    const live = { ...start.live, running: true, speed: 60 };
    for (const { status, body } of answers) expect({ status, body }).toEqual({ status: 200, body: live });
    expect(hospital.state()).toEqual(live);

    const now = await tables();
    expect(Object.keys(now).length).toBeGreaterThan(25);
    for (const name of Object.keys(start.tables)) expect(now[name], name).toEqual(start.tables[name]);
    const at = minToIso(LIVE_START_MIN);
    expect(await resets()).toEqual([{ at, actor: 'bed_manager', entity: 'clock', detail: `clock: ${endedAt} -> ${at}` }]);
    expect(await get('/api/experiments')).toHaveLength(1);
    // The pages load at once: nothing of the later time is left in them.
    expect((await get('/api/analytics/waits')).daily.at(-1).day <= at.slice(0, 10)).toBe(true);
    expect((await get('/api/analytics/occupancy?days=1')).at(-1).hour).toBe(at);
  }, 60_000);

  it('goes on from there like a new hospital, and can start again with an empty object', async () => {
    await hospital.tick();
    expect(hospital.state()).toMatchObject({ nowMin: LIVE_START_MIN + 60, running: true });
    await post('/api/clock', { running: false, speed: 30 });
    expect((await post('/api/reset', {})).body).toEqual({ ...start.live, running: true, speed: 30 });
    expect(await tables()).toEqual(start.tables);
  }, 60_000);

  it('lets the clinical lead run the beds, and writes the lead down', async () => {
    const lead = { 'x-role': 'clinical_lead' };
    expect((await post('/api/reset', {}, lead)).status).toBe(200);
    expect(await resets()).toMatchObject([{ actor: 'clinical_lead' }]);
    expect((await post('/api/clock', { mode: 'manual', policy: 'fcfs', speed: 60, running: true }, lead)).status).toBe(200);
    let decided = false;
    for (let i = 0; i < 48 && !decided; i++) {
      await hospital.tick();
      for (const { id, suggestion } of await get('/api/requests') as RequestView[]) {
        if (suggestion.bedId === null) continue;
        decided = (await post(`/api/requests/${id}/decision`, { action: 'accept', bedId: suggestion.bedId }, lead)).status === 200;
        break;
      }
    }
    expect(decided).toBe(true);
    const { rows: written } = await world.db.query(
      `SELECT action FROM ops.audit_log WHERE actor = 'clinical_lead' AND action <> 'reset' ORDER BY id`);
    expect(written.map((r) => r.action)).toEqual(['set_mode', 'set_policy', 'assign']);
    await post('/api/clock', { running: false, speed: 30 });
    await post('/api/reset');
  }, 60_000);

  it('forgets the warehouse of the run before, also at the very same time', async () => {
    await post('/api/clock', { speed: 60, running: true });
    const twoDays = async () => {
      for (let hour = 0; hour < 48; hour++) await hospital.tick();
      const rows: { hour: string }[] = await get('/api/analytics/occupancy?days=1');
      return { rows: rows.length, last: rows.at(-1)?.hour, now: hospital.state().nowIso };
    };
    const first = await twoDays();
    expect(first).toMatchObject({ rows: 24 * 6, last: first.now });
    await post('/api/reset');
    expect(await twoDays()).toEqual(first);
    await post('/api/clock', { speed: 30 });
    await post('/api/reset');
  }, 60_000);

  it('refuses each write of a page that still shows the run before', async () => {
    const old = hospital.state().run!;
    const { caseId } = hospital.state().beds.find((b) => b.caseId !== null)!;
    const { bedId } = hospital.state().beds.find((b) => b.status === 'available')!;
    const writes: [string, object | undefined][] = [
      ['/api/clock', { speed: 60 }], ['/api/reset', undefined], ['/api/requests/1/decision', { action: 'accept', bedId }],
      [`/api/patients/${caseId}/transfer`, { bedId, reason: 'closer to family' }],
    ];
    expect((await post('/api/reset', undefined, { ...manager, 'x-run': old })).status).toBe(200);
    const { run } = hospital.state();
    expect(run).not.toBe(old);
    const before = { live: hospital.state(), tables: await tables(), resets: await resets() };
    for (const [url, body] of writes) {
      expect(await post(url, body, { ...manager, 'x-run': old }), url)
        .toEqual({ status: 409, body: { error: 'The hospital was started again. Nothing was changed.' } });
    }
    expect(hospital.state()).toBe(before.live);
    expect({ tables: await tables(), resets: await resets() }).toEqual({ tables: before.tables, resets: before.resets });
    expect((await post('/api/clock', { speed: 30 }, { ...manager, 'x-run': run! })).status).toBe(200);
  }, 60_000);

  it('changes nothing when it fails, and the old hospital goes on', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await hospital.tick();
    const before = { live: hospital.state(), tables: await tables(), resets: await resets() };
    const query = world.db.query.bind(world.db) as (sql: string, args?: unknown[]) => Promise<unknown>;
    const failing = async (when: string, error: () => Error, message: string) => {
      const spy = vi.spyOn(world.db, 'query').mockImplementation(((sql: string, args?: unknown[]) =>
        sql.includes(when) ? Promise.reject(error()) : query(sql, args)) as never);
      expect(await post('/api/reset')).toEqual({ status: 503, body: { error: message } });
      spy.mockRestore();
      expect(hospital.state()).toEqual(before.live);
      expect(await tables()).toEqual(before.tables);
      expect(await resets()).toEqual(before.resets);
    };
    await failing('SELECT dw.refresh(', () => new Error('disk full'),
      'The database could not be written, so the hospital was not started again. Nothing has changed.');
    // A reader that never lets go. Every try takes a second of a clock of our own.
    let clock = Date.now();
    const time = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    await failing('TRUNCATE', () => {
      clock += 1000;
      return Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    }, 'Another program is using the database, so the hospital was not started again. Nothing has changed.');
    time.mockRestore();
    log.mockRestore();
    await hospital.tick();
    expect(hospital.state()).toMatchObject({ running: true, nowMin: before.live.nowMin + 30 });
  }, 60_000);

  it('is noticed by a second server', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const second = await loadLive(world.store);
    expect((await post('/api/reset')).status).toBe(200);
    await expect(second.tick()).rejects.toMatchObject({ status: 409 });
    expect(second.state()).toMatchObject({ nowMin: LIVE_START_MIN, running: false });
    expect(second.state().beds).toEqual(hospital.state().beds);
    expect(await tables()).toEqual(start.tables);
    log.mockRestore();
  }, 60_000);

  it('happens by itself when the data has ended, once for two servers', async () => {
    await useIt();
    const endedAt = hospital.state().nowIso;
    const server = async () => new LiveHospital(world.store, await world.store.load(), { restartAfterMs: 0 });
    const [first, second] = [await server(), await server()];
    expect(first.state()).toMatchObject({ ended: true, running: false, restartsAt: expect.any(Number) });
    await first.tick();
    expect(first.state()).toEqual({ ...start.live, running: true });
    await second.tick();
    expect(second.state()).toEqual({ ...start.live, running: false });
    expect(await tables()).toEqual(start.tables);
    const at = minToIso(LIVE_START_MIN);
    expect(await resets()).toEqual([
      { at, actor: 'system', entity: 'clock', detail: `clock: ${endedAt} -> ${at} (automatic, the data had ended)` },
    ]);
    expect(await get('/api/experiments')).toHaveLength(1);
  }, 60_000);
});

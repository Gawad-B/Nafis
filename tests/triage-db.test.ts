// The triage desk through the server and the database: roles, sealed readings, rules in SQL, the tamper-evident log.
// Everything happens in private schemas inside one transaction that is rolled back.
import { readdirSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { minToIso } from '../src/core/time';
import { readPatient } from '../src/core/triage/model';
import { insertRows } from '../src/db/insert';
import { loadCases } from '../src/db/load';
import { pool } from '../src/db/pool';
import { runStart } from '../src/db/start';
import { LIVE_START_MIN } from '../src/etl/generate';
import { readNhamcs } from '../src/etl/nhamcs';
import { factsOf, isCritical, readTriage } from '../src/etl/nhamcs-triage';
import { generateStaff } from '../src/etl/generate';
import { makeRefresh } from '../src/server/analytics';
import { buildApp } from '../src/server/app';
import { Experiments } from '../src/server/experiments';
import type { LiveHospital, LiveStore } from '../src/server/live-hospital';
import { loadLive, makeStore } from '../src/server/store';
import type { Paged, PatientSummary, TriageDesk, TriageRecord } from '../src/shared/types';
import { flatRoster, tinyModel } from './helpers';

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);
const ready = await pool.query('SELECT 1').then(() => true, () => false);
if (!ready) console.warn('triage database tests skipped: no database (npm run db:start)');

const raw = readNhamcs();
const extra = readTriage();
const read = (i: number) => readPatient(factsOf(raw[i], extra[i]), extra[i].fold);
const adult = (i: number) => raw[i].age >= 16 && !extra[i].dead_on_arrival;
/** A real critical patient whom the real nurse put at level 3 and about whom the AI warns, and a real quiet one. */
const overlooked = raw.findIndex((v, i) => adult(i) && v.triage === 3 && isCritical(extra[i].outcome) && read(i).level === 2);
const quiet = raw.findIndex((v, i) => adult(i) && v.triage === 4 && !isCritical(extra[i].outcome) && read(i).state === 'quiet');

const model = tinyModel([{ dept: 'ER', type: 'bay', beds: 4 }, { dept: 'MED', type: 'ward', beds: 2 }]);
const S = LIVE_START_MIN;
/** [source row, minutes after the live start] of visits 1 to 6. The first two are over before a person takes the desk. */
const SOURCE = [[overlooked, -300], [quiet, -290], [overlooked, 1], [quiet, 2], [overlooked, 3], [overlooked, 4]];

describe.skipIf(!ready)('triage in the running hospital', () => {
  let client: PoolClient;
  let db: PoolClient;
  let store: LiveStore;
  let hospital: LiveHospital;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const own = (sql: string) => sql.replace(/\b(raw|ops|dw)(?=\.[a-z_])/g, 'triage_$1');
    db = { query: (sql: string, args?: unknown[]) => client.query(own(sql), args) } as unknown as PoolClient;
    store = makeStore(async (fn) => {
      await client.query('SAVEPOINT inner_tx');
      try {
        const result = await fn(db);
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        await client.query('SET CONSTRAINTS ALL DEFERRED');
        await client.query('RELEASE inner_tx');
        return result;
      } catch (e) {
        await client.query('ROLLBACK TO inner_tx');
        throw e;
      }
    });
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
      await db.query(readFileSync(new URL(name, MIGRATIONS), 'utf8').replace(/CREATE SCHEMA (raw|ops|dw);/, 'CREATE SCHEMA triage_$1;'));
    }
    const sources = [overlooked, quiet];
    await insertRows(db, 'raw.nhamcs_ed', sources.map((i) => raw[i]));
    await insertRows(db, 'raw.nhamcs_triage', sources.map((i) => {
      const { hospital: _, ...row } = extra[i];
      return row;
    }));
    await insertRows(db, 'ops.slot', model.slots);
    await insertRows(db, 'ops.department', model.departments.map((d) => ({
      code: d.code, name: d.name, kind: d.kind, slot_id: d.slotId, nurse_ratio: d.nurseRatio,
    })));
    await insertRows(db, 'ops.room', model.rooms);
    await insertRows(db, 'ops.bed', model.beds.map((b) => ({ id: b.id, code: b.code, room_id: b.roomId, dept: b.dept, x: b.x, z: b.z })));
    await insertRows(db, 'ops.patient', SOURCE.map(([i], n) => ({
      id: n + 1, code: `P-0000${n + 1}`, age: raw[i].age, sex: raw[i].sex, source_visit_id: raw[i].id,
    })));
    await insertRows(db, 'ops.ed_visit', SOURCE.map(([i, at], n) => ({
      id: n + 1, patient_id: n + 1, arrival_at: minToIso(S + at), planned_room_at: minToIso(S + at + 60), planned_end_at: minToIso(S + at + 200),
      acuity: raw[i].triage, acuity_imputed: false, wait_imputed: false, los_imputed: false, isolation: 'none',
      needs_ventilator: false, admitted: false,
    })));
    const roster = flatRoster(model, 2);
    const { staff, shifts } = generateStaff(model, roster, 40);
    await insertRows(db, 'ops.staff', staff);
    await insertRows(db, 'ops.shift_assignment', shifts);
    await runStart(db, model, await loadCases(db), roster);
    hospital = await loadLive(store);
    app = await buildApp({
      db: db as unknown as Pool, hospital, refresh: makeRefresh(db as unknown as Pool),
      experiments: new Experiments({ input: () => new Promise(() => {}), save: async () => 0 }), webDir: '/nonexistent',
    });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await client?.query('ROLLBACK');
    client?.release();
    await pool.end();
  });

  const get = async <T>(url: string): Promise<T> => {
    const res = await app.inject({ url });
    expect(res.statusCode, `${url} ${res.body}`).toBe(200);
    return res.json();
  };
  const post = async (role: string, url: string, payload: object) => {
    const res = await app.inject({ method: 'POST', url, payload, headers: { 'x-role': role } });
    return { status: res.statusCode, body: res.json() };
  };
  const rows = async (sql: string) => (await db.query(sql)).rows;
  /** Runs a statement that must be refused, without spoiling the transaction. */
  const refused = async (sql: string): Promise<string> => {
    await client.query('SAVEPOINT attempt');
    const message = await db.query(sql).then(() => 'accepted', (e: Error) => e.message);
    await client.query('ROLLBACK TO attempt');
    return message;
  };

  it('has real patients to work with, and reads their facts without the hospital number', async () => {
    expect([overlooked, quiet].every((i) => i >= 0)).toBe(true);
    expect((await loadCases(db))[2].triage).toEqual({
      facts: factsOf(raw[overlooked], extra[overlooked]), fold: extra[overlooked].fold, nurseKnown: true, critical: true,
      outcome: extra[overlooked].outcome,
    });
    const names = await rows(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'triage_raw'`);
    expect(names.length).toBeGreaterThan(20);
    // Its days in hospital and its diagnosis there are kept, but nothing that tells one hospital from another.
    expect(names.map((n) => n.column_name).filter((n) => /hosp/.test(n) && !/_(days|diagnosis)$/.test(n))).toEqual([]);
  });

  it('lets each role do its own work and nothing else', async () => {
    expect((await post('bed_manager', '/api/triage/desk', { mode: 'manual' })).status).toBe(403);
    expect((await post('triage_nurse', '/api/ai/authority', { to: 1, reason: 'less noise' })).status).toBe(403);
    expect((await post('triage_nurse', '/api/ai/settings', { accept: 1 })).status).toBe(403);
    expect((await post('clinical_lead', '/api/triage/3/level', { level: 3 })).status).toBe(403);
    expect((await post('viewer', '/api/clock', { running: false })).status).toBe(403);
    expect((await post('triage_nurse', '/api/clock', { mode: 'manual' })).status).toBe(403);
    expect((await post('triage_nurse', '/api/clock', { running: false })).status).toBe(200);
    expect((await post('triage_nurse', '/api/triage/desk', { mode: 'manual' })).body.triage).toMatchObject({ mode: 'manual', ai: 2, hold: true, holding: false });
  });

  it('lets the clock wait while a patient is at a desk with a person, if they want that', async () => {
    await hospital.clock({ running: true, speed: 10 });
    await hospital.tick();
    // The patient of minute 1 needs a decision; the hospital does not run on without it.
    expect(hospital.state()).toMatchObject({ nowMin: S + 1, triage: { hold: true, holding: true }, ed: { atTriage: 1 } });
    await hospital.tick();
    expect(hospital.state().nowMin).toBe(S + 1);
    expect((await post('triage_nurse', '/api/triage/desk', { mode: 'manual', hold: false })).body.triage).toMatchObject({ hold: false, holding: false });
    await hospital.clock({ running: false });
  });

  it('keeps the AI sealed until the nurse has chosen', async () => {
    await hospital.clock({ running: true, speed: 10 });
    await hospital.tick();
    await hospital.clock({ running: false });
    const desk = await get<TriageDesk>('/api/triage');
    expect(desk.queue.map((p) => [p.caseId, p.code, p.nurseLevel, p.warning, p.alarm]))
      .toEqual([3, 4, 5, 6].map((id) => [id, `P-0000${id}`, null, null, null]));
    expect(desk.queue[0].complaints.length).toBeGreaterThan(0);
    // Not in any other answer either.
    const everywhere = [desk, await get('/api/live'), await get('/api/patients/3')].map((x) => JSON.stringify(x)).join();
    expect(everywhere).not.toMatch(/"risk"|"critical"|"outcome"/);
    // The level of the real nurse and the diagnosis would give the answer away as well.
    expect(await get('/api/patients/3')).toMatchObject({ acuity: null, diagnosis: null });
    expect((await get<Paged<PatientSummary>>('/api/patients?acuity=3')).rows.map((p) => p.id)).not.toContain(3);
    expect((await get<Paged<PatientSummary>>('/api/patients')).rows.find((p) => p.id === 1)!.acuity).not.toBeNull();
  });

  it('shows the warning after the first choice, takes the answer, and then tells what really happened', async () => {
    expect(await post('triage_nurse', '/api/triage/3/level', { level: 3 }))
      .toMatchObject({ status: 200, body: { done: false, warning: { state: 'warning', level: 2 } } });
    // Refused, and the hospital is none the worse for it.
    expect((await post('triage_nurse', '/api/triage/3/level', { level: 2 })).status).toBe(409);
    expect(await post('triage_nurse', '/api/triage/3/answer', { accept: true })).toMatchObject({
      status: 200, body: { done: true, note: { nurseLevel: 3, finalLevel: 2, answer: 'accepted' }, truth: { nurseLevel: 3, critical: true } },
    });
    expect(await post('triage_nurse', '/api/triage/4/level', { level: 4 }))
      .toMatchObject({ status: 200, body: { done: true, note: { finalLevel: 4 }, truth: { critical: false } } });
    expect(hospital.state().triage!.raised).toEqual([3]);
    expect(await rows('SELECT id, acuity, nurse_acuity FROM ops.ed_visit WHERE id IN (3, 4) ORDER BY id')).toEqual([
      { id: 3, acuity: 2, nurse_acuity: 3 }, { id: 4, acuity: 4, nurse_acuity: 4 },
    ]);
    expect((await get<{ triage: object }>('/api/patients/3')).triage).toMatchObject({ finalLevel: 2, truth: { critical: true } });
  });

  it('asks for a reason to turn a warning down, and for a senior when the gap is wide', async () => {
    await post('triage_nurse', '/api/triage/5/level', { level: 4 });
    expect((await post('triage_nurse', '/api/triage/5/answer', { accept: false })).status).toBe(400);
    expect((await post('triage_nurse', '/api/triage/5/answer', { accept: false, reason: 'known condition' })).body.error).toMatch(/senior/);
    expect(await post('triage_nurse', '/api/triage/5/answer', { accept: false, reason: 'known condition', senior: true }))
      .toMatchObject({ status: 200, body: { done: true, note: { finalLevel: 4, answer: 'rejected', senior: true } } });
  });

  it('gives authority back one step at a time, with a reason, and writes it down', async () => {
    expect((await post('clinical_lead', '/api/ai/authority', { to: 0, reason: '' })).status).toBe(400);
    expect((await post('clinical_lead', '/api/ai/authority', { to: 0, reason: 'maintenance' })).body.triage.ai).toBe(0);
    expect((await post('clinical_lead', '/api/ai/authority', { to: 2, reason: 'ready' })).status).toBe(409);
    // Without the AI there is nothing to answer.
    expect(await post('triage_nurse', '/api/triage/6/level', { level: 3 })).toMatchObject({ body: { done: true, note: { ai: null, finalLevel: 3 } } });
    for (const to of [1, 2]) expect((await post('clinical_lead', '/api/ai/authority', { to, reason: 'ready' })).status).toBe(200);
    const record = await get<TriageRecord>('/api/ai');
    expect(record.changes[0]).toMatchObject({ actor: 'clinical_lead', detail: 'AI authority: silent -> second reading. Reason: ready' });
    // Visits 1, 3, 5 and 6 are the overlooked patient. Visit 3 was raised; visit 1 went to the duty nurse.
    expect(record.nurse).toEqual({ patients: 6, critical: 4, missed: 4, overcalled: 0 });
    expect(record.warnings).toMatchObject({ shown: 3, unanswered: 0 });
    expect(record.final.missed).toBe(4 - record.warnings.accepted);
  });

  it('refuses in the database what the desk does not allow', async () => {
    const set = (what: string, id = 5) => refused(`UPDATE ops.triage SET ${what} WHERE visit_id = ${id}`);
    expect(await set('final_level = 5')).toMatch(/triage_ai_only_raises|triage_level_changes/);
    expect(await set('final_level = 2')).toMatch(/triage_level_changes_only_by_acceptance/);
    expect(await set(`reason = ' '`)).toMatch(/triage_rejection_needs_reason/);
    expect(await set(`final_by = 'ai'`)).toMatch(/triage_a_person_decides/);
    expect(await set(`answer = 'unanswered'`, 6)).toMatch(/triage_answer_needs_warning/);
  });

  it('notices every change of the log, wherever it is', async () => {
    const check = () => get<{ rows: number; brokenAt: number | null }>('/api/audit/check');
    const { rows: n, brokenAt } = await check();
    expect(brokenAt).toBeNull();
    expect(n).toBeGreaterThan(6);
    for (const [sql, at] of [
      [`UPDATE ops.audit_log SET detail = 'nothing happened' WHERE id = 3`, 3],
      ['UPDATE ops.audit_log SET entity_id = 99 WHERE id = 2', 2],
      ['DELETE FROM ops.audit_log WHERE id = 4', 5],
      // Sealed again by somebody who knows how: the row after it does not fit any more.
      [`UPDATE ops.audit_log a SET actor = 'somebody', seal = ops.seal_of((SELECT seal FROM ops.audit_log WHERE id = 2),
         (a.id, a.at, 'somebody', a.action, a.entity, a.entity_id, a.detail, a.seal)::ops.audit_log) WHERE id = 3`, 4],
    ] as const) {
      await client.query('SAVEPOINT tamper');
      await db.query(sql);
      expect(await check()).toMatchObject({ brokenAt: at });
      await client.query('ROLLBACK TO tamper');
    }
    expect((await check()).brokenAt).toBeNull();
  });

  it('comes back with nothing lost when the server is started again', async () => {
    const again = await loadLive(store);
    // Whether the clock waits is the only thing not kept: after a start it waits.
    expect(again.state()).toMatchObject({ triage: { ...hospital.state().triage, hold: true }, beds: hospital.state().beds });
  });
});

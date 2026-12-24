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
/** [source row, minutes after the live start] of visits 1 to 10. The first two are over before a person takes the desk. */
const SOURCE = [[overlooked, -300], [quiet, -290], [overlooked, 1], [quiet, 2], [overlooked, 3], [overlooked, 4], [quiet, 5],
  [overlooked, 400], [overlooked, 401], [overlooked, 402]];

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
    // The lead may sit at the desk too. This patient has not arrived yet, so there is nobody to judge.
    expect((await post('clinical_lead', '/api/triage/3/level', { level: 3 })).status).toBe(404);
    expect((await post('clinical_lead', '/api/triage/desk', { mode: 'manual' })).status).toBe(200);
    expect((await rows(`SELECT actor FROM ops.audit_log WHERE action = 'set_triage'`)).at(-1)).toEqual({ actor: 'clinical_lead' });
    expect((await post('viewer', '/api/clock', { running: false })).status).toBe(403);
    expect((await post('triage_nurse', '/api/clock', { mode: 'manual' })).status).toBe(403);
    expect((await post('triage_nurse', '/api/clock', { running: false })).status).toBe(200);
    expect((await post('triage_nurse', '/api/triage/desk', { mode: 'manual' })).body.triage).toMatchObject({ mode: 'manual', ai: 2, hold: true, holding: false });
  });

  it('refuses a viewer everything, and names who may', async () => {
    const writes = ['/api/clock', '/api/reset', '/api/requests/1/decision', '/api/patients/1/transfer', '/api/experiments',
      '/api/triage/desk', '/api/triage/3/level', '/api/triage/3/answer', '/api/ai/authority', '/api/ai/settings', '/api/ai/studies',
      '/api/practice/approval'];
    for (const role of ['viewer', '', 'porter']) {
      for (const url of writes) expect((await post(role, url, {})).status, `${role} ${url}`).toBe(403);
    }
    expect((await post('viewer', '/api/reset', {})).body.error).toBe('Only the bed manager or the clinical lead can do this.');
    expect((await post('viewer', '/api/clock', {})).body.error).toBe('Only the triage nurse, the bed manager or the clinical lead can do this.');
    expect((await post('viewer', '/api/ai/authority', {})).body.error).toBe('Only the clinical lead can do this.');
  });

  it('gives every write route to its roles and to nobody else', async () => {
    const all = ['viewer', 'triage_nurse', 'bed_manager', 'clinical_lead'];
    const [desk, beds, lead] = [['triage_nurse', 'clinical_lead'], ['bed_manager', 'clinical_lead'], ['clinical_lead']];
    const table: [string, string[]][] = [
      ['/api/clock', ['triage_nurse', 'bed_manager', 'clinical_lead']],
      ['/api/reset', beds], ['/api/requests/1/decision', beds], ['/api/patients/1/transfer', beds], ['/api/experiments', beds],
      ['/api/triage/desk', desk], ['/api/triage/3/level', desk], ['/api/triage/3/answer', desk],
      ['/api/ai/authority', lead], ['/api/ai/settings', lead], ['/api/ai/studies', lead], ['/api/practice/approval', lead],
      // These change nothing in the hospital.
      ['/api/layout/optimise', all], ['/api/practice', all], ['/api/practice/x/level', all], ['/api/practice/x/withdraw', all],
    ];
    // A new write route has to be added here.
    expect(app.printRoutes({ commonPrefix: false }).match(/\bPOST\b/g)).toHaveLength(table.length);
    // No route knows this key, so whoever may pass is told that the request is wrong, and nothing changes.
    const answers: Record<string, string[]> = {};
    for (const [url] of table) {
      answers[url] = [];
      for (const role of all) if ((await post(role, url, { nonsense: true })).status !== 403) answers[url].push(role);
    }
    expect(answers).toEqual(Object.fromEntries(table));
    // The clock is for everybody at work, how beds are given out is not.
    for (const role of all) {
      expect((await post(role, '/api/clock', { policy: 'priority' })).status, role).toBe(beds.includes(role) ? 200 : 403);
    }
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
      .toEqual([3, 4, 5, 6, 7].map((id) => [id, `P-0000${id}`, null, null, null]));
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

  it('takes the clinical lead as the senior, and writes the lead down', async () => {
    expect(await post('clinical_lead', '/api/triage/6/level', { level: 4 })).toMatchObject({ body: { done: false, warning: { level: 2 } } });
    const no = { accept: false, reason: 'known condition' };
    expect((await post('triage_nurse', '/api/triage/6/answer', no)).body.error).toMatch(/senior/);
    // Whoever answers can see that somebody else chose.
    expect((await get<TriageDesk>('/api/triage')).queue.map((p) => [p.caseId, p.nurseBy])).toEqual([[6, 'clinical_lead'], [7, null]]);
    expect(await post('clinical_lead', '/api/triage/6/answer', no))
      .toMatchObject({ status: 200, body: { done: true, note: { finalLevel: 4, answer: 'rejected', senior: true } } });
    expect(await rows('SELECT senior, nurse_by, final_by FROM ops.triage WHERE visit_id = 6'))
      .toEqual([{ senior: true, nurse_by: 'clinical_lead', final_by: 'clinical_lead' }]);
    // The log names no second person, because there was none.
    expect(await rows(`SELECT actor, detail FROM ops.audit_log WHERE action = 'triage' AND entity_id = 6`))
      .toEqual([{ actor: 'clinical_lead', detail: expect.stringMatching(/turned down by the clinical lead\. Reason: known condition$/) }]);
  });

  it('gives authority back one step at a time, with a reason, and writes it down', async () => {
    expect((await post('clinical_lead', '/api/ai/authority', { to: 0, reason: '' })).status).toBe(400);
    expect((await post('clinical_lead', '/api/ai/authority', { to: 0, reason: 'maintenance' })).body.triage.ai).toBe(0);
    expect((await post('clinical_lead', '/api/ai/authority', { to: 2, reason: 'ready' })).status).toBe(409);
    // Without the AI there is nothing to answer.
    expect(await post('triage_nurse', '/api/triage/7/level', { level: 3 })).toMatchObject({ body: { done: true, note: { ai: null, finalLevel: 3 } } });
    for (const to of [1, 2]) expect((await post('clinical_lead', '/api/ai/authority', { to, reason: 'ready' })).status).toBe(200);
    const record = await get<TriageRecord>('/api/ai');
    expect(record.changes[0]).toMatchObject({ actor: 'clinical_lead', detail: 'AI authority: silent -> second reading. Reason: ready' });
    // Visits 1, 3, 5 and 6 are the overlooked patient. Visit 3 was raised; visit 1 went to the duty nurse.
    expect(record.nurse).toEqual({ patients: 7, critical: 4, missed: 4, overcalled: 0 });
    expect(record.warnings).toMatchObject({ shown: 4, unanswered: 0 });
    expect(record.final.missed).toBe(4 - record.warnings.accepted);
  });

  it('lists the finished triages, newest first and without what became of the patients', async () => {
    const { latest, queue } = await get<TriageDesk>('/api/triage');
    expect(queue).toEqual([]);
    expect(latest.map((t) => t.caseId)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(latest[0]).toMatchObject({ code: 'P-00007', nurseLevel: 3, ai: null, answer: null, finalLevel: 3 });
    expect(latest[1]).toEqual({
      caseId: 6, code: 'P-00006', at: expect.any(String), nurseLevel: 4, nurseBy: 'clinical_lead',
      ai: { state: 'warning', level: 2 }, answer: 'rejected', finalLevel: 4, finalBy: 'clinical_lead',
    });
    expect(JSON.stringify(latest)).not.toMatch(/"risk"|"critical"|"outcome"|"truth"/);
  });

  it('refuses in the database what the desk does not allow', async () => {
    const set = (what: string, id = 5) => refused(`UPDATE ops.triage SET ${what} WHERE visit_id = ${id}`);
    expect(await set('final_level = 5')).toMatch(/triage_ai_only_raises|triage_level_changes/);
    expect(await set('final_level = 2')).toMatch(/triage_level_changes_only_by_acceptance/);
    expect(await set(`reason = ' '`)).toMatch(/triage_rejection_needs_reason/);
    expect(await set(`final_by = 'ai'`)).toMatch(/triage_a_person_decides/);
    expect(await set(`answer = 'unanswered'`, 7)).toMatch(/triage_answer_needs_warning/);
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

  /** Runs the clock until this patient is at the desk, where it waits. */
  const nextAtDesk = async (id: number) => {
    await hospital.clock({ running: true, speed: 60 });
    for (let i = 0; i < 20 && hospital.state().ed.atTriage === 0; i++) await hospital.tick();
    expect((await get<TriageDesk>('/api/triage')).queue.map((p) => p.caseId)).toEqual([id]);
  };

  it.each([[8, 1], [9, 0]])('leaves the warning of patient %i open when the AI is set to %i, and takes the answer', async (id, to) => {
    await post('triage_nurse', '/api/triage/desk', { mode: 'manual', hold: true });
    await nextAtDesk(id);
    const level = id === 8 ? 4 : 3;
    expect(await post('clinical_lead', `/api/triage/${id}/level`, { level })).toMatchObject({ body: { done: false } });
    expect((await post('clinical_lead', '/api/ai/authority', { to, reason: 'maintenance' })).status).toBe(200);
    expect((await get<TriageDesk>('/api/triage')).queue).toMatchObject([{ caseId: id, nurseLevel: level, warning: { level: 2 } }]);
    const answer = id === 8 ? { accept: true } : { accept: false, reason: 'known condition' };
    const stored = () => rows(`SELECT ai_shown, answer, senior, final_level FROM ops.triage WHERE visit_id = ${id}`);
    const expected = [
      id === 8 ? { ai_shown: true, answer: 'accepted', senior: false, final_level: 2 }
        // One level apart: nobody had to be the senior, not even the lead.
        : { ai_shown: true, answer: 'rejected', senior: false, final_level: 3 },
    ];
    // A server that is started now loads the open warning, and can take the answer too.
    await client.query('SAVEPOINT restarted');
    const again = await loadLive(store);
    expect(await again.triageQueue()).toMatchObject([{ caseId: id, nurseLevel: level, warning: { level: 2 } }]);
    expect(await again.answerWarning(id, answer, 'clinical_lead')).toMatchObject({ done: true, note: { ai: { level: 2, shown: true } } });
    expect(await stored()).toEqual(expected);
    await client.query('ROLLBACK TO restarted');
    expect(await post('clinical_lead', `/api/triage/${id}/answer`, answer))
      .toMatchObject({ status: 200, body: { done: true, note: { ai: { level: 2, shown: true } } } });
    expect(hospital.state()).toMatchObject({ running: true, ed: { atTriage: 0 } });
    expect(await stored()).toEqual(expected);
    for (let step = to + 1; step <= 2; step++) await post('clinical_lead', '/api/ai/authority', { to: step, reason: 'ready' });
  });

  it('keeps what a silent AI read to itself, also later', async () => {
    await nextAtDesk(10);
    await post('clinical_lead', '/api/ai/authority', { to: 1, reason: 'silent trial' });
    expect(await post('triage_nurse', '/api/triage/10/level', { level: 4 })).toMatchObject({ body: { done: true, note: { ai: null, finalLevel: 4 } } });
    expect(await rows('SELECT ai_state, ai_shown FROM ops.triage WHERE visit_id = 10')).toEqual([{ ai_state: 'warning', ai_shown: false }]);
    const stays = async () => {
      expect((await get<TriageDesk>('/api/triage')).latest[0]).toMatchObject({ caseId: 10, ai: null, answer: null });
      expect((await get<{ triage: object }>('/api/patients/10')).triage).toMatchObject({ ai: null, answer: null });
    };
    await stays();
    await post('clinical_lead', '/api/ai/authority', { to: 2, reason: 'ready' });
    await stays();
  });
});

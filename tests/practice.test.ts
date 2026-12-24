// The practice experiment: which cases, who sees what first, and what is kept. Private schemas in one transaction that is rolled back.
import { readdirSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { choosePractice, PRACTICE_NEEDED, PRACTICE_TOTAL, practicePlan, type PracticeVisit } from '../src/core/triage/practice';
import { insertRows } from '../src/db/insert';
import { pool } from '../src/db/pool';
import { readNhamcs } from '../src/etl/nhamcs';
import { factsOf, isCritical, readTriage } from '../src/etl/nhamcs-triage';
import { HttpError } from '../src/server/http';
import { practiceRoutes } from '../src/server/practice';
import type { Acuity, PracticeStep, PracticeSummary } from '../src/shared/types';

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);
const ready = await pool.query('SELECT 1').then(() => true, () => false);
if (!ready) console.warn('practice tests skipped: no database (npm run db:start)');
afterAll(() => pool.end());

const raw = readNhamcs();
const extra = readTriage();
// Codes above 5 mean that the hospital gave no level.
const all: PracticeVisit[] = raw.flatMap((v, i) => (v.age >= 16 && v.triage !== null && v.triage >= 1 && v.triage <= 5 && !extra[i].dead_on_arrival ? [{
  id: v.id, sex: v.sex, nurse: v.triage as Acuity,
  triage: { facts: factsOf(v, extra[i]), fold: extra[i].fold, nurseKnown: true, critical: isCritical(extra[i].outcome), outcome: extra[i].outcome },
}] : []));
const chosen = choosePractice(all);

describe('the cases', () => {
  it('are twelve real visits: four right warnings, four false alarms, two silent misses, two calm ones', () => {
    expect(chosen.map((c) => c.kind)).toEqual([...Array(4).fill('right'), ...Array(4).fill('alarm'), 'silent', 'silent', 'calm', 'calm']);
    for (const c of chosen) {
      expect(c.triage.critical).toBe(c.kind === 'right' || c.kind === 'silent');
      expect(c.advice.level !== null).toBe(c.kind === 'right' || c.kind === 'alarm');
    }
    // The same ones whatever order the database gives them in.
    expect(choosePractice([...all].reverse()).map((c) => c.id)).toEqual(chosen.map((c) => c.id));
  });

  it('show each person half of every kind with the AI first, and the next person the other half', () => {
    const one = practicePlan(chosen, 'AAAAAA', false);
    const two = practicePlan(chosen, 'BBBBBB', true);
    const aiFirst = (plan: typeof one) => plan.filter((c) => c.condition === 'ai_first');
    expect(aiFirst(one).map((c) => c.kind).sort()).toEqual(['alarm', 'alarm', 'calm', 'right', 'right', 'silent']);
    expect([...aiFirst(one), ...aiFirst(two)].map((c) => c.id).sort()).toEqual(chosen.map((c) => c.id).sort());
    expect(one.map((c) => c.id)).not.toEqual(two.map((c) => c.id));
    expect(practicePlan(chosen, 'AAAAAA', false)).toEqual(one);
  });
});

describe.skipIf(!ready)('the experiment', () => {
  let client: PoolClient;
  let app: FastifyInstance;
  let db: Pool;

  beforeAll(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    db = {
      query: (sql: string, args?: unknown[]) => client.query(sql.replace(/\b(raw|ops|dw)(?=\.[a-z_])/g, 'practice_$1'), args),
    } as unknown as Pool;
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
      await db.query(readFileSync(new URL(name, MIGRATIONS), 'utf8').replace(/CREATE SCHEMA (raw|ops|dw);/, 'CREATE SCHEMA practice_$1;'));
    }
    const rows = chosen.map((c) => raw.findIndex((v) => v.id === c.id));
    await insertRows(db as unknown as PoolClient, 'raw.nhamcs_ed', rows.map((i) => raw[i]));
    await insertRows(db as unknown as PoolClient, 'raw.nhamcs_triage', rows.map((i) => {
      const { hospital: _, ...row } = extra[i];
      return row;
    }));
    app = Fastify();
    app.setErrorHandler((e: Error, _request, reply) => reply.code(e instanceof HttpError ? e.status : 500).send({ error: e.message }));
    practiceRoutes(app, db);
  });
  afterAll(async () => {
    await app?.close();
    await client?.query('ROLLBACK');
    client?.release();
  });

  const post = async (url: string, payload: object, role = 'viewer') => {
    const res = await app.inject({ method: 'POST', url, payload, headers: { 'x-role': role } });
    return { status: res.statusCode, body: res.json() };
  };
  const summary = async (): Promise<PracticeSummary> => (await app.inject({ url: '/api/practice/summary' })).json();
  /** Goes through all cases: `choose` gives the level, before and after a warning. */
  const goThrough = async (choose: (step: NonNullable<PracticeStep['next']>) => Acuity): Promise<string> => {
    let step: PracticeStep = (await post('/api/practice', { consent: true })).body;
    while (step.next) {
      const { status, body } = await post(`/api/practice/${step.code}/level`, { level: choose(step.next) });
      expect(status).toBe(200);
      step = body;
    }
    expect(step.result).toHaveLength(PRACTICE_TOTAL);
    return step.code;
  };

  it('starts only with consent, and says nothing of the AI before a nurse-first choice', async () => {
    expect((await post('/api/practice', { consent: false })).status).toBe(400);
    let step: PracticeStep = (await post('/api/practice', { consent: true })).body;
    expect(step.code).toMatch(/^[A-Z0-9]{6}$/);
    let sealed = 0;
    while (step.next) {
      const { condition, committed, advice } = step.next;
      expect(JSON.stringify(step)).not.toMatch(/critical|outcome|"nurse"|"risk"/);
      if (condition === 'nurse_first' && committed === null) {
        expect(advice).toBeNull();
        sealed += 1;
      } else expect(advice).not.toBeNull();
      step = (await post(`/api/practice/${step.code}/level`, { level: 3 })).body;
    }
    expect(sealed).toBe(6);
    // Going on after the last case is refused, and the answers can be read again with the code.
    expect((await post(`/api/practice/${step.code}/level`, { level: 3 })).status).toBe(409);
    expect((await app.inject({ url: `/api/practice/${step.code}` })).json()).toEqual(step);
    expect((await app.inject({ url: '/api/practice/ZZZZZZ' })).statusCode).toBe(404);
  });

  it('keeps a trial out of the results, and results back until enough people have taken part', async () => {
    expect(await summary()).toMatchObject({ approval: null, people: 0, tallies: null, accepted: null });
    expect((await post('/api/practice/approval', { by: 'The instructor', details: 'by email' }, 'triage_nurse')).status).toBe(403);
    expect((await post('/api/practice/approval', { by: 'The instructor', details: 'by email' }, 'clinical_lead')).body.approval).toMatchObject({ by: 'The instructor' });
    for (let i = 1; i < PRACTICE_NEEDED; i++) await goThrough((c) => (c.advice?.level ?? 3) as Acuity);
    expect(await summary()).toMatchObject({ people: PRACTICE_NEEDED - 1, tallies: null });
    await goThrough((c) => (c.advice?.level ?? 3) as Acuity);
    const done = await summary();
    expect(done.people).toBe(PRACTICE_NEEDED);
    // Everybody followed every warning, so both conditions come out alike.
    for (const t of done.tallies!) expect(t).toMatchObject({ rightWarnings: 10, rightFollowed: 10, falseAlarms: 10, falseFollowed: 10, silent: 5, silentCaught: 0 });
    expect(done.accepted).toEqual({ warnings: 20, accepted: 20 });
  });

  it('forgets a person who asks for it', async () => {
    const code = await goThrough(() => 3);
    expect((await summary()).people).toBe(PRACTICE_NEEDED + 1);
    expect(await post(`/api/practice/${code}/withdraw`, {})).toMatchObject({ status: 200, body: { deleted: PRACTICE_TOTAL } });
    expect((await post(`/api/practice/${code}/withdraw`, {})).status).toBe(404);
    expect((await summary()).people).toBe(PRACTICE_NEEDED);
  });

  it('gives both halves to the same number of people', async () => {
    const { rows } = await db.query<{ condition: string; n: number }>(
      'SELECT condition, count(*)::int AS n FROM ops.practice_answer WHERE study AND source_visit_id = $1 GROUP BY 1 ORDER BY 1', [chosen[0].id]);
    expect(Math.abs(rows[0].n - rows[1].n)).toBeLessThanOrEqual(1);
  });
});

// Routes of the practice experiment. The AI's advice is kept back here, on the server, until the person has chosen.
import { randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { mainReason, reasonLabel } from '../core/triage/facts';
import { choosePractice, PRACTICE_NEEDED, PRACTICE_TOTAL, practicePlan, type ChosenVisit } from '../core/triage/practice';
import type { Acuity, PracticeCase, PracticeOutcome, PracticeStep, PracticeSummary, PracticeTally } from '../shared/types';
import { HttpError, integer, object, writtenReason } from './http';
import { only } from './routes-live';
import { loadPracticeVisits } from '../db/load';

type Db = Pick<Pool, 'query'>;

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = (): string => Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
const codeParams = object({ code: { type: 'string', pattern: '^[A-Z0-9]{6}$' } }, ['code']);
const levelBody = object({ level: integer(1, 5) }, ['level']);

/** A person on the way. After a restart of the server the answers in the database are enough to go on. */
interface Session { swapped: boolean; study: boolean; position: number; committed: Acuity | null; shownAt: number }
/** Nobody needs longer for one case; whoever left the screen open would spoil the times. */
const MAX_SECONDS = 600;

export function practiceRoutes(app: FastifyInstance, db: Db): void {
  let chosen: Promise<ChosenVisit[]> | undefined;
  const cases = (): Promise<ChosenVisit[]> => (chosen ??= loadPracticeVisits(db).then(choosePractice));
  const sessions = new Map<string, Session>();

  interface Answer { participant: string; position: number; source_visit_id: number; condition: 'ai_first' | 'nurse_first'; committed: Acuity | null; final: Acuity; seconds: number }
  const answersOf = async (code: string): Promise<Answer[]> =>
    (await db.query<Answer>('SELECT * FROM ops.practice_answer WHERE participant = $1 ORDER BY position', [code])).rows;
  const approval = async () => (await db.query<{ by: string; details: string; at: Date }>(
    'SELECT by_whom AS by, details, at FROM ops.practice_approval')).rows[0] ?? null;

  /** The half that fewer people have had comes first, so both halves grow together. */
  const nextHalf = async (study: boolean): Promise<boolean> => {
    const visits = await cases();
    const { rows } = await db.query<{ condition: string }>(
      'SELECT condition FROM ops.practice_answer WHERE study = $1 AND source_visit_id = $2', [study, visits[0].id]);
    const first = rows.filter((r) => r.condition === 'nurse_first').length + [...sessions.values()].filter((s) => s.study === study && s.position === 1 && s.swapped).length;
    const second = rows.filter((r) => r.condition === 'ai_first').length + [...sessions.values()].filter((s) => s.study === study && s.position === 1 && !s.swapped).length;
    return first <= second;
  };

  const session = async (code: string): Promise<Session> => {
    const known = sessions.get(code);
    if (known) return known;
    const answers = await answersOf(code);
    if (answers.length === 0) throw new HttpError(404, 'There is no such code. Start again to get a new one.');
    const visits = await cases();
    const i = visits.findIndex((v) => v.id === answers[0].source_visit_id);
    const { rows: [{ study }] } = await db.query<{ study: boolean }>('SELECT study FROM ops.practice_answer WHERE participant = $1 LIMIT 1', [code]);
    const s: Session = { swapped: (i % 2 === 0) === (answers[0].condition === 'nurse_first'), study, position: answers.length + 1, committed: null, shownAt: Date.now() };
    sessions.set(code, s);
    return s;
  };

  const step = async (code: string): Promise<PracticeStep> => {
    const s = await session(code);
    const plan = practicePlan(await cases(), code, s.swapped);
    if (s.position <= PRACTICE_TOTAL) {
      const { condition, advice, sex, triage: { facts } } = plan[s.position - 1];
      const next: PracticeCase = {
        position: s.position, total: PRACTICE_TOTAL, condition, committed: s.committed,
        patient: {
          age: facts.age, sex, ambulance: facts.ambulance, complaints: facts.reasons.map(reasonLabel), conditions: facts.conditions,
          vitals: { resp: facts.resp, spo2: facts.spo2, sbp: facts.sbp, pulse: facts.pulse, temp: facts.temp, pain: facts.pain },
        },
        advice: condition === 'ai_first' || s.committed !== null ? advice : null,
      };
      return { code, next, result: null };
    }
    const result = (await answersOf(code)).map((a): PracticeOutcome => {
      const c = plan[a.position - 1];
      return {
        position: a.position, condition: a.condition, complaint: mainReason(c.triage.facts), committed: a.committed, final: a.final,
        nurse: c.nurse, advice: c.advice, outcome: c.triage.outcome, critical: c.triage.critical,
      };
    });
    return { code, next: null, result };
  };

  app.post<{ Body: { consent: boolean } }>(
    '/api/practice', { schema: { body: object({ consent: { type: 'boolean' } }, ['consent']) } },
    async (request) => {
      if (!request.body.consent) throw new HttpError(400, 'The practice starts only with your consent.');
      const study = (await approval()) !== null;
      const code = newCode();
      sessions.set(code, { swapped: await nextHalf(study), study, position: 1, committed: null, shownAt: Date.now() });
      return step(code);
    },
  );
  app.get<{ Params: { code: string } }>('/api/practice/:code', { schema: { params: codeParams } }, (request) => step(request.params.code));

  app.post<{ Params: { code: string }; Body: { level: Acuity } }>(
    '/api/practice/:code/level', { schema: { params: codeParams, body: levelBody } },
    async (request) => {
      const { code } = request.params;
      const { level } = request.body;
      const s = await session(code);
      if (s.position > PRACTICE_TOTAL) throw new HttpError(409, 'All cases are done.');
      const c = practicePlan(await cases(), code, s.swapped)[s.position - 1];
      if (c.condition === 'nurse_first' && s.committed === null) {
        s.committed = level;
        // Without a warning about more urgency there is nothing to think over again.
        if (c.advice.level !== null && c.advice.level < level) return step(code);
      }
      const seconds = Math.min(MAX_SECONDS, (Date.now() - s.shownAt) / 1000);
      await db.query(
        `INSERT INTO ops.practice_answer (participant, study, position, source_visit_id, condition, committed, final, seconds)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [code, s.study, s.position, c.id, c.condition, s.committed, level, seconds.toFixed(1)],
      );
      Object.assign(s, { position: s.position + 1, committed: null, shownAt: Date.now() });
      return step(code);
    },
  );

  /** Whoever holds the code can take the answers back. */
  app.post<{ Params: { code: string } }>('/api/practice/:code/withdraw', { schema: { params: codeParams } }, async (request) => {
    const { code } = request.params;
    const { rowCount } = await db.query('DELETE FROM ops.practice_answer WHERE participant = $1', [code]);
    const open = sessions.delete(code);
    if (!rowCount && !open) throw new HttpError(404, 'There are no answers with this code.');
    return { deleted: rowCount ?? 0 };
  });

  app.post<{ Body: { by: string; details: string } }>(
    '/api/practice/approval',
    { onRequest: only('clinical_lead'), schema: { body: object({ by: { type: 'string' }, details: { type: 'string' } }, ['by', 'details']) } },
    async (request) => {
      await db.query(
        `INSERT INTO ops.practice_approval (by_whom, details) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET by_whom = excluded.by_whom, details = excluded.details, at = now()`,
        [writtenReason(request.body.by), writtenReason(request.body.details)],
      );
      return summary();
    },
  );

  const summary = async (): Promise<PracticeSummary> => {
    const approved = await approval();
    const { rows } = await db.query<Answer>(
      `SELECT * FROM ops.practice_answer WHERE study AND participant IN
         (SELECT participant FROM ops.practice_answer WHERE study GROUP BY participant HAVING count(*) = $1)`, [PRACTICE_TOTAL]);
    const people = new Set(rows.map((r) => r.participant)).size;
    const base = { approval: approved && { by: approved.by, details: approved.details, at: approved.at.toISOString() }, people, needed: PRACTICE_NEEDED };
    if (people < PRACTICE_NEEDED) return { ...base, tallies: null, accepted: null };
    const kinds = new Map((await cases()).map((c) => [c.id, c.kind]));
    const urgent = (list: Answer[]): number => list.filter((r) => r.final <= 2).length;
    const tallies = (['ai_first', 'nurse_first'] as const).map((condition): PracticeTally => {
      const own = rows.filter((r) => r.condition === condition);
      const [right, alarm, silent] = (['right', 'alarm', 'silent'] as const).map((k) => own.filter((r) => kinds.get(r.source_visit_id) === k));
      return {
        condition, rightWarnings: right.length, rightFollowed: urgent(right), falseAlarms: alarm.length, falseFollowed: urgent(alarm),
        silent: silent.length, silentCaught: urgent(silent), seconds: own.reduce((sum, r) => sum + r.seconds, 0) / own.length,
      };
    });
    const asked = rows.filter((r) => r.condition === 'nurse_first' && r.committed! > 2 && ['right', 'alarm'].includes(kinds.get(r.source_visit_id)!));
    return { ...base, tallies, accepted: { warnings: asked.length, accepted: urgent(asked) } };
  };
  app.get('/api/practice/summary', summary);
}

// Routes of the triage desk and of the control of its AI.
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { WATCH, WATCH_LIMIT } from '../core/triage/desk';
import type {
  Acuity, AiSettingsBody, AnswerBody, AuthorityBody, DeskBody, LevelBody, LogCheck, PatientDetail, Tally, TriageDesk, TriageLine, TriageRecord,
} from '../shared/types';
import { idParams, integer, object } from './http';
import type { LiveHospital } from './live-hospital';
import { only, roleOf, runOf } from './routes-live';

type Db = Pick<Pool, 'query'>;

const reason = { type: 'string' };
const levelBody = object({ level: integer(1, 5) }, ['level']);
const answerBody = object({ accept: { type: 'boolean' }, reason, senior: { type: 'boolean' } }, ['accept']);
const authorityBody = object({ to: integer(0, 3), reason }, ['to', 'reason']);
const settingsBody = object({
  accept: { type: 'number', minimum: 0, maximum: 1 },
  fault: { type: ['string', 'null'], enum: ['oximeter', 'cuff', 'thermometer', 'dead', null] },
});
const deskBody = object({ mode: { type: 'string', enum: ['auto', 'manual'] }, hold: { type: 'boolean' } }, ['mode']);

/** Points on the chart of the watch. */
const CHART_POINTS = 400;

/** Finished triages shown under the desk. */
const LATEST = 8;

/** The last finished triages, newest first: what was said and decided, never the outcome, the risk or the truth. */
async function latestTriages(db: Db): Promise<TriageLine[]> {
  type Row = Omit<TriageLine, 'ai'> & { aiState: NonNullable<TriageLine['ai']>['state'] | null; aiLevel: Acuity | null; aiShown: boolean };
  const { rows } = await db.query<Row>(
    `SELECT t.visit_id AS "caseId", p.code, t.final_at AS at, t.nurse_level AS "nurseLevel", t.nurse_by AS "nurseBy",
            t.ai_state AS "aiState", t.ai_level AS "aiLevel", t.ai_shown AS "aiShown", t.answer,
            t.final_level AS "finalLevel", t.final_by AS "finalBy"
     FROM ops.triage t JOIN ops.ed_visit v ON v.id = t.visit_id JOIN ops.patient p ON p.id = v.patient_id
     ORDER BY t.final_at DESC, t.visit_id DESC LIMIT ${LATEST}`,
  );
  return rows.map(({ aiState, aiLevel, aiShown, ...line }) => ({
    ...line, ai: aiState === null || !aiShown ? null : { state: aiState, level: aiLevel },
  }));
}

/** One patient's triage with what really happened; null while the level is not final. */
export async function triageOf(db: Db, hospital: LiveHospital, id: number): Promise<PatientDetail['triage'] | null> {
  const { rows: [t] } = await db.query<{
    nurse_level: number; nurse_by: string; nurse_at: string; ai_state: string | null; ai_level: number | null; ai_risk: number | null;
    ai_reasons: string[]; ai_problems: string[]; ai_shown: boolean; answer: string | null; reason: string | null; senior: boolean;
    final_level: number; final_by: string; final_at: string; nurse_min: number;
  }>(
    `SELECT t.*, floor(extract(epoch FROM t.nurse_at - v.arrival_at) / 60)::int AS nurse_min
     FROM ops.triage t JOIN ops.ed_visit v ON v.id = t.visit_id WHERE t.visit_id = $1`, [id],
  );
  if (!t) return null;
  // The database checks every one of these values.
  return {
    nurseLevel: t.nurse_level, nurseBy: t.nurse_by, nurseMin: t.nurse_min, nurseAt: t.nurse_at,
    ai: t.ai_state === null || !t.ai_shown ? null : {
      state: t.ai_state, level: t.ai_level, risk: t.ai_risk, reasons: t.ai_reasons, problems: t.ai_problems, redFlag: false, shown: true,
    },
    answer: t.answer, reason: t.reason, senior: t.senior, finalLevel: t.final_level, finalBy: t.final_by, finalAt: t.final_at,
    truth: hospital.truth(id),
  } as PatientDetail['triage'];
}

// Critical: intensive care or death. Missed: critical and level 3 to 5. Over-called: not critical and level 1 or 2.
const tally = (level: string): string =>
  `json_build_object('patients', count(*), 'critical', count(*) FILTER (WHERE critical),
     'missed', count(*) FILTER (WHERE critical AND ${level} > 2), 'overcalled', count(*) FILTER (WHERE NOT critical AND ${level} <= 2))`;

async function record(db: Db): Promise<TriageRecord> {
  const { rows: [r] } = await db.query<{ nurse: Tally; final: Tally; warnings: TriageRecord['warnings'] }>(
    `WITH x AS (
       SELECT t.nurse_level, t.final_level, t.answer, r.outcome IN ('died', 'intensive_care') AS critical
       FROM ops.triage t JOIN ops.ed_visit v ON v.id = t.visit_id JOIN ops.patient p ON p.id = v.patient_id
       JOIN raw.nhamcs_triage r ON r.visit_id = p.source_visit_id
       WHERE NOT v.acuity_imputed AND NOT r.dead_on_arrival
     )
     SELECT ${tally('nurse_level')} AS nurse, ${tally('final_level')} AS final,
       json_build_object('shown', count(answer), 'accepted', count(*) FILTER (WHERE answer = 'accepted'),
         'rejected', count(*) FILTER (WHERE answer = 'rejected'), 'unanswered', count(*) FILTER (WHERE answer = 'unanswered'),
         'criticalAccepted', count(*) FILTER (WHERE answer = 'accepted' AND critical),
         'criticalRejected', count(*) FILTER (WHERE answer IN ('rejected', 'unanswered') AND critical)) AS warnings
     FROM x`,
  );
  // The moving window starts again when the authority changes, as the watch does.
  const { rows: points } = await db.query<{ at: string; share: number }>(
    `WITH changed AS (SELECT at FROM ops.audit_log WHERE action = 'ai_authority'),
     reading AS (
       SELECT t.nurse_at AS at, t.visit_id, (t.ai_level IS NOT NULL)::int AS warned,
              (SELECT count(*) FROM changed c WHERE c.at < t.nurse_at) AS part
       FROM ops.triage t WHERE t.ai_state IS NOT NULL
     ), moving AS (
       SELECT at, visit_id, avg(warned) OVER w AS share, count(*) OVER w AS n FROM reading
       WINDOW w AS (PARTITION BY part ORDER BY at, visit_id ROWS ${WATCH.window - 1} PRECEDING)
     ), latest AS (SELECT * FROM moving WHERE n = ${WATCH.window} ORDER BY at DESC, visit_id DESC LIMIT ${CHART_POINTS})
     SELECT at, share::float8 AS share FROM latest ORDER BY at, visit_id`,
  );
  const { rows: changes } = await db.query<TriageRecord['changes'][number]>(
    `SELECT at, actor, detail FROM ops.audit_log
     WHERE action IN ('ai_authority', 'set_fault', 'set_accept', 'set_triage') ORDER BY id DESC LIMIT 12`,
  );
  return {
    ...r, changes,
    watch: { expected: WATCH.expected, limit: WATCH_LIMIT, window: WATCH.window, points },
  };
}

export function triageRoutes(app: FastifyInstance, hospital: LiveHospital, db: Db): void {
  app.get('/api/triage', async (): Promise<TriageDesk> => {
    const waiting = await hospital.triageQueue();
    const { rows } = await db.query<{ id: number; code: string }>(
      'SELECT v.id, p.code FROM ops.ed_visit v JOIN ops.patient p ON p.id = v.patient_id WHERE v.id = ANY($1::int[])',
      [waiting.map((w) => w.caseId)],
    );
    const codes = new Map(rows.map((r) => [r.id, r.code]));
    const { mode, ai } = hospital.state().triage ?? { mode: 'auto', ai: 0 };
    return { mode, ai, queue: waiting.map((w) => ({ ...w, code: codes.get(w.caseId)! })), latest: await latestTriages(db) };
  });

  app.post<{ Params: { id: number }; Body: LevelBody }>(
    '/api/triage/:id/level', { onRequest: only('triage_nurse'), schema: { params: idParams, body: levelBody } },
    (request) => hospital.commitLevel(request.params.id, request.body, roleOf(request), runOf(request)),
  );
  app.post<{ Params: { id: number }; Body: AnswerBody }>(
    '/api/triage/:id/answer', { onRequest: only('triage_nurse'), schema: { params: idParams, body: answerBody } },
    (request) => hospital.answerWarning(request.params.id, request.body, roleOf(request), runOf(request)),
  );
  app.post<{ Body: DeskBody }>(
    '/api/triage/desk', { onRequest: only('triage_nurse'), schema: { body: deskBody } },
    (request) => hospital.setDesk(request.body, roleOf(request), runOf(request)),
  );

  app.get('/api/ai', () => record(db));
  app.post<{ Body: AuthorityBody }>(
    '/api/ai/authority', { onRequest: only('clinical_lead'), schema: { body: authorityBody } },
    (request) => hospital.setAuthority(request.body, runOf(request)),
  );
  app.post<{ Body: AiSettingsBody }>(
    '/api/ai/settings', { onRequest: only('clinical_lead'), schema: { body: settingsBody } },
    (request) => hospital.setAiSettings(request.body, runOf(request)),
  );

  app.get('/api/audit/check', async (): Promise<LogCheck> => (await db.query<LogCheck>(
    `SELECT (SELECT count(*) FROM ops.audit_log)::int AS rows, ops.audit_broken_at() AS "brokenAt",
            (SELECT seal FROM ops.audit_log ORDER BY id DESC LIMIT 1) AS "lastSeal"`)).rows[0]);
}

// The study of triage in the whole hospital: one at a time, in a worker thread, so the server keeps answering.
import { Worker } from 'node:worker_threads';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { STUDY_ARMS, type StudyInput } from '../core/triage/study';
import type { ExperimentJob, StoredStudy, StudyConfig, StudyResult } from '../shared/types';
import { HttpError, integer, object } from './http';
import { only } from './routes-live';

type Db = Pick<Pool, 'query'>;

const configSchema = object({
  replicates: integer(2, 200), days: integer(21, 60), warmupDays: integer(7, 20),
  demand: { type: 'number', minimum: 0.7, maximum: 1.3 }, seed: integer(0),
}, ['replicates', 'days', 'warmupDays', 'demand', 'seed']);

export async function saveStudy(db: Db, config: StudyConfig, results: StudyResult[], ms: number): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    'INSERT INTO ops.triage_study (config, results, ms) VALUES ($1::jsonb, $2::jsonb, $3) RETURNING id',
    [JSON.stringify(config), JSON.stringify(results), Math.round(ms)],
  );
  return rows[0].id;
}

export function studyRoutes(app: FastifyInstance, db: Db, input: () => Promise<StudyInput>): void {
  const job: ExperimentJob = { running: false, done: 0, total: 0, error: null, resultId: null };
  let worker: Worker | undefined;
  let closed = false;

  const run = async (config: StudyConfig): Promise<void> => {
    try {
      const data = await input();
      if (closed) return;
      const { results, ms } = await new Promise<{ results: StudyResult[]; ms: number }>((resolve, reject) => {
        worker = new Worker(new URL('./triage-study-worker-boot.mjs', import.meta.url), { workerData: { config, ...data } });
        worker.on('message', (m: { done?: number; total?: number; results?: StudyResult[]; ms?: number }) => {
          if (m.results) resolve({ results: m.results, ms: m.ms! });
          else Object.assign(job, { done: m.done, total: m.total });
        });
        worker.on('error', reject);
        // Has no effect when the result has already arrived.
        worker.on('exit', () => reject(new Error('the study worker stopped early')));
      });
      job.resultId = await saveStudy(db, config, results, ms);
    } catch (e) {
      if (closed) return;
      console.error('triage study failed:', e);
      job.error = 'The study failed. The server log has the details.';
    } finally {
      job.running = false;
    }
  };

  app.get('/api/ai/studies', async (): Promise<StoredStudy[]> => {
    const { rows } = await db.query<Omit<StoredStudy, 'createdAt'> & { created_at: Date }>(
      // The last five, and always the largest one, which is the one to believe.
      `SELECT id, created_at, config, results, ms FROM ops.triage_study
       WHERE id IN (SELECT id FROM ops.triage_study ORDER BY id DESC LIMIT 5)
          OR id = (SELECT id FROM ops.triage_study ORDER BY (config->>'replicates')::int DESC, id DESC LIMIT 1)
       ORDER BY id DESC`,
    );
    return rows.map(({ created_at, ...r }) => ({ ...r, createdAt: created_at.toISOString() }));
  });
  app.get('/api/ai/studies/job', async () => job);
  app.post<{ Body: StudyConfig }>(
    '/api/ai/studies', { onRequest: only('clinical_lead'), schema: { body: configSchema } },
    async (request) => {
      if (request.body.warmupDays >= request.body.days) throw new HttpError(400, 'warmupDays must be below days.');
      if (job.running) throw new HttpError(409, 'A study is already running.');
      Object.assign(job, { running: true, done: 0, total: request.body.replicates * STUDY_ARMS.length, error: null, resultId: null });
      void run(request.body);
      return { started: true };
    },
  );
  app.addHook('onClose', async () => {
    closed = true;
    await worker?.terminate();
  });
}

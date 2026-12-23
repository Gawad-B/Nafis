// Simulation experiments: one at a time, in a worker thread, so the server keeps answering.
import { Worker } from 'node:worker_threads';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { PreparedVisit } from '../core/cases';
import type { ExperimentConfig, ExperimentResult, PolicyResult } from '../shared/types';
import { HttpError, integer, object } from './http';
import { bedManager } from './routes-live';

type Db = Pick<Pool, 'query'>;

export const configSchema = object(
  {
    replicates: integer(2, 40),
    days: integer(21, 60),
    warmupDays: integer(7, 21),
    demand: { type: 'number', minimum: 0.7, maximum: 1.3 },
    seed: integer(0),
  },
  ['replicates', 'days', 'warmupDays', 'demand', 'seed'],
);

export interface ExperimentInput { visits: PreparedVisit[]; icuShare: number }

export function startWorker(
  config: ExperimentConfig, input: ExperimentInput, onProgress: (done: number, total: number) => void,
): { finished: Promise<{ results: PolicyResult[]; ms: number }>; stop: () => Promise<unknown> } {
  const worker = new Worker(new URL('./experiment-worker-boot.mjs', import.meta.url), {
    workerData: { config, ...input },
  });
  const finished = new Promise<{ results: PolicyResult[]; ms: number }>((resolve, reject) => {
    worker.on('message', (m: { done?: number; total?: number; results?: PolicyResult[]; ms?: number }) => {
      if (m.results) resolve({ results: m.results, ms: m.ms! });
      else onProgress(m.done!, m.total!);
    });
    worker.on('error', reject);
    // Has no effect when the result has already arrived.
    worker.on('exit', () => reject(new Error('the experiment worker stopped early')));
  });
  return { finished, stop: () => worker.terminate() };
}

export async function saveExperiment(
  db: Db, config: ExperimentConfig, results: PolicyResult[], ms: number,
): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    'INSERT INTO ops.experiment (config, results, ms) VALUES ($1::jsonb, $2::jsonb, $3) RETURNING id',
    [JSON.stringify(config), JSON.stringify(results), Math.round(ms)],
  );
  return rows[0].id;
}

export interface ExperimentStore {
  input(): Promise<ExperimentInput>;
  save(config: ExperimentConfig, results: PolicyResult[], ms: number): Promise<number>;
}

export class Experiments {
  private readonly store: ExperimentStore;
  private status = { running: false, done: 0, total: 0, error: null as string | null, resultId: null as number | null };
  private jobId = 0;
  private stopWorker: (() => Promise<unknown>) | undefined;
  private closed = false;

  constructor(store: ExperimentStore) {
    this.store = store;
  }

  job(): Experiments['status'] {
    return { ...this.status };
  }

  /** Returns at once with the job number; null when one is already running. */
  start(config: ExperimentConfig): number | null {
    if (this.status.running) return null;
    this.status = { running: true, done: 0, total: config.replicates * 3, error: null, resultId: null };
    void this.run(config);
    return ++this.jobId;
  }

  private async run(config: ExperimentConfig): Promise<void> {
    try {
      const input = await this.store.input();
      if (this.closed) return;
      const worker = startWorker(config, input, (done, total) => Object.assign(this.status, { done, total }));
      this.stopWorker = worker.stop;
      const { results, ms } = await worker.finished;
      this.status.resultId = await this.store.save(config, results, ms);
    } catch (e) {
      console.error('experiment failed:', e);
      this.status.error = 'The experiment failed. The server log has the details.';
    } finally {
      this.status.running = false;
    }
  }

  async stop(): Promise<void> {
    this.closed = true;
    await this.stopWorker?.();
  }
}

export function experimentRoutes(app: FastifyInstance, experiments: Experiments, db: Db): void {
  app.get('/api/experiments', async (): Promise<ExperimentResult[]> => {
    const { rows } = await db.query<Omit<ExperimentResult, 'createdAt'> & { created_at: Date }>(
      'SELECT id, created_at, config, results, ms FROM ops.experiment ORDER BY id DESC LIMIT 20',
    );
    return rows.map(({ created_at, ...r }) => ({ ...r, createdAt: created_at.toISOString() }));
  });

  app.post<{ Body: ExperimentConfig }>(
    '/api/experiments',
    { onRequest: bedManager, schema: { body: configSchema } },
    async (request) => {
      if (request.body.warmupDays >= request.body.days) throw new HttpError(400, 'warmupDays must be below days.');
      const jobId = experiments.start(request.body);
      if (jobId === null) throw new HttpError(409, 'An experiment is already running.');
      return { jobId };
    },
  );

  app.get('/api/experiments/job', async () => experiments.job());

  app.addHook('onClose', () => experiments.stop());
}

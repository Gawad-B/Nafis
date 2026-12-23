// npm run server: load the hospital, serve it on this machine only, stop cleanly.
// In Docker (HOST=0.0.0.0) it listens inside the container; the published port is still on this machine only.
import { loadIcuShare, loadPreparedVisits } from '../db/load';
import { pool, tx } from '../db/pool';
import { runStandardExperiments } from '../etl/first-run';
import { makeRefresh } from './analytics';
import { buildApp } from './app';
import { Experiments, saveExperiment } from './experiments';
import { loadLive } from './store';

async function main(): Promise<void> {
  const hospital = await loadLive().catch(() => null);
  if (!hospital) {
    console.error('The database is not ready: run `npm run db:up`, `npm run db:migrate` and `npm run db:seed`, then start the server again.');
    await pool.end();
    process.exitCode = 1;
    return;
  }

  const experiments = new Experiments({
    input: () => tx(async (c) => ({ visits: await loadPreparedVisits(c), icuShare: await loadIcuShare(c) })),
    save: (config, results, ms) => saveExperiment(pool, config, results, ms),
  });
  const app = await buildApp({ db: pool, hospital, refresh: makeRefresh(pool), experiments });

  let closing = false;
  const background = new AbortController();
  let standard: Promise<void> | undefined;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    background.abort();
    await standard;
    await hospital.stop(); // no more ticks, and the running write finishes
    await app.close();
    await pool.end();
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  const address = await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 4310) });
  hospital.start();
  console.log(`hospital server on ${address}`);
  // Set by the Docker image: the first start also fills the Simulation page.
  if (process.env.STANDARD_EXPERIMENTS === '1' && !closing) standard = runStandardExperiments(background.signal);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});

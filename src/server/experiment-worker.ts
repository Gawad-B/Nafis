// Runs one experiment off the main thread. It has no database: everything arrives in workerData.
import { parentPort, workerData } from 'node:worker_threads';
import { runExperiment } from '../core/experiment';
import type { PreparedVisit } from '../core/cases';
import type { ExperimentConfig } from '../shared/types';

const input = workerData as { config: ExperimentConfig; visits: PreparedVisit[]; icuShare: number };

const started = performance.now();
const results = runExperiment({
  ...input,
  onProgress: (done, total) => parentPort!.postMessage({ done, total }),
});
parentPort!.postMessage({ results, ms: Math.round(performance.now() - started) });

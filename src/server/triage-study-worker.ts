// Runs one triage study off the main thread. It has no database: everything arrives in workerData.
import { parentPort, workerData } from 'node:worker_threads';
import { runTriageStudy, type StudyInput } from '../core/triage/study';
import type { StudyConfig } from '../shared/types';

const started = performance.now();
const results = runTriageStudy({
  ...(workerData as StudyInput & { config: StudyConfig }),
  onProgress: (done, total) => parentPort!.postMessage({ done, total }),
});
parentPort!.postMessage({ results, ms: Math.round(performance.now() - started) });

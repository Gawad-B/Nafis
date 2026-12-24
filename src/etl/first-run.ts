// For Docker and `npm run hospital`. Run before the server: brings the database up to date and fills it when it holds no hospital yet.
// The server then runs the three standard experiments and the study of triage, those that are not stored yet.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pool } from '../db/pool';
import type { ExperimentConfig } from '../shared/types';
import { MIMIC_DIR } from './mimic';
import { NHAMCS_FILE } from './nhamcs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// The files the seed reads, relative to the project folder.
const DATA_FILES = [NHAMCS_FILE, `${MIMIC_DIR}/admissions.csv.gz`, `${MIMIC_DIR}/icustays.csv.gz`];
// The planned study, as isPlanned() in the Simulation page's helpers knows it; run-experiment.ts has these as defaults.
const PLANNED = { replicates: 30, days: 42, warmupDays: 14, seed: 412 } as const;
const DEMANDS = [0.85, 1.15, 1];

/** Runs another script of this project. It is stopped when `signal` aborts; the promise settles when it has ended. */
function runScript(script: string, args: string[] = [], signal?: AbortSignal, low = false): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], { cwd: ROOT, stdio: 'inherit', signal });
    if (low && child.pid !== undefined) setPriority(child.pid, constants.priority.PRIORITY_LOW);
    let failed: Error | undefined;
    child.on('error', (e) => {
      failed = e;
    });
    child.on('close', (code, killedBy) => {
      if (code === 0) resolve();
      else reject(failed ?? new Error(`${script} ended with ${killedBy ?? `code ${code}`}`));
    });
  });
}

export interface FirstRunSteps {
  migrate(): Promise<void>;
  /** Must throw, not answer false, when the database cannot say. */
  hasHospital(): Promise<boolean>;
  missingFiles(): string[];
  seed(): Promise<void>;
  log(text: string): void;
}

export async function firstRun(steps: FirstRunSteps): Promise<void> {
  await steps.migrate();
  // The seed replaces everything, so it runs only after a clear answer that nothing is saved.
  if (await steps.hasHospital()) {
    steps.log('the saved hospital is kept');
    return;
  }
  const missing = steps.missingFiles();
  if (missing.length > 0) {
    throw new Error(`missing data file ${missing.join(', ')}. data/README.md says where to download it; then build again.`);
  }
  steps.log('no hospital saved yet: creating one');
  await steps.seed();
}

export interface ExperimentSteps {
  saved(): Promise<ExperimentConfig[]>;
  run(demand: number, signal: AbortSignal): Promise<void>;
  log(text: string): void;
}

const storedSteps: ExperimentSteps = {
  saved: async () =>
    (await pool.query<{ config: ExperimentConfig }>('SELECT config FROM ops.experiment')).rows.map((r) => r.config),
  run: (demand, signal) => runScript('src/etl/run-experiment.ts', ['--demand', String(demand)], signal, true),
  log: (text) => console.log(text),
};

/** Those not saved yet, one after the other. Never throws: a failure must not stop the server. */
export async function runStandardExperiments(signal: AbortSignal, steps: ExperimentSteps = storedSteps): Promise<void> {
  try {
    const planned = Object.entries(PLANNED) as [keyof typeof PLANNED, number][];
    for (const demand of DEMANDS) {
      if (signal.aborted) return;
      // Asked again before each one: somebody may have run it while the one before was running.
      const saved = await steps.saved();
      // A run of the user's own, with any other setting, does not count.
      if (saved.some((c) => c.demand === demand && planned.every(([key, value]) => c[key] === value))) continue;
      if (signal.aborted) return;
      steps.log(`running the standard experiment with demand ${demand} in the background`);
      await steps.run(demand, signal);
    }
  } catch (e) {
    if (!signal.aborted) steps.log(`the standard experiments stopped: ${describe(e)}`);
  }
}

export interface TriageStudySteps {
  /** The largest number of simulated hospitals in a stored study of triage; 0 when there is none. */
  largest(): Promise<number>;
  run(signal: AbortSignal): Promise<void>;
  log(text: string): void;
}

/** So many hospitals: with the 40 of the first plan the effect on all critical patients together stayed unclear. */
export const TRIAGE_REPLICATES = 200;

const storedTriage: TriageStudySteps = {
  largest: async () =>
    (await pool.query<{ n: number | null }>("SELECT max((config->>'replicates')::int) AS n FROM ops.triage_study")).rows[0].n ?? 0,
  run: (signal) => runScript('src/etl/run-triage-study.ts', ['--replicates', String(TRIAGE_REPLICATES)], signal, true),
  log: (text) => console.log(text),
};

/** The study of triage in the whole hospital, unless one of that size is stored. Never throws. */
export async function runTriageStudyOnce(signal: AbortSignal, steps: TriageStudySteps = storedTriage): Promise<void> {
  try {
    if (signal.aborted || (await steps.largest()) >= TRIAGE_REPLICATES || signal.aborted) return;
    steps.log('running the study of triage in the background');
    await steps.run(signal);
  } catch (e) {
    if (!signal.aborted) steps.log(`the study of triage stopped: ${describe(e)}`);
  }
}

/** Message only: the error object could carry connection details. A refused connection can have just a code. */
function describe(e: unknown): string {
  return e instanceof Error ? e.message || (e as NodeJS.ErrnoException).code || e.name : String(e);
}

async function main(): Promise<void> {
  try {
    await firstRun({
      migrate: () => runScript('src/etl/migrate.ts'),
      hasHospital: async () =>
        (await pool.query<{ saved: boolean }>('SELECT EXISTS (SELECT 1 FROM ops.engine_state) AS saved')).rows[0].saved,
      missingFiles: () => DATA_FILES.filter((file) => !existsSync(ROOT + file)),
      seed: () => runScript('src/etl/seed.ts'),
      log: (text) => console.log(text),
    });
  } catch (e) {
    console.error(`first start failed, the server is not started: ${describe(e)}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();

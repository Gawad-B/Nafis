// npm run experiment -- --replicates 30 --days 42 --warmup 14 --demand 1 --seed 412
// Compares the three assignment methods, prints a table and stores the result for the Simulation page.
import { parseArgs } from 'node:util';
import { runExperiment } from '../core/experiment';
import { loadIcuShare, loadPreparedVisits } from '../db/load';
import { pool, tx } from '../db/pool';
import { saveExperiment } from '../server/experiments';
import type { ExperimentConfig, RunMetrics } from '../shared/types';

function readConfig(): ExperimentConfig {
  const { values } = parseArgs({
    options: {
      replicates: { type: 'string', default: '30' }, days: { type: 'string', default: '42' },
      warmup: { type: 'string', default: '14' }, demand: { type: 'string', default: '1' },
      seed: { type: 'string', default: '412' },
    },
  });
  const number = (name: keyof typeof values, min: number, max: number, whole = true): number => {
    const n = Number(values[name]);
    if (!(n >= min && n <= max) || (whole && !Number.isInteger(n))) throw new Error(`--${name} must be from ${min} to ${max}`);
    return n;
  };
  return {
    replicates: number('replicates', 2, 40), days: number('days', 21, 60), warmupDays: number('warmup', 7, 21),
    demand: number('demand', 0.7, 1.3, false), seed: number('seed', 0, 2147483647),
  };
}

// [label, metric, how to print it]
const share = (v: number): string => `${(100 * v).toFixed(1)}%`;
const plain = (v: number): string => v.toFixed(1);
const ROWS: [string, keyof RunMetrics, (v: number) => string][] = [
  ['Wait, triage 1-2 (min)', 'urgentWaitMin', plain], ['Wait, all (min)', 'meanWaitMin', plain],
  ['Wait, 90th percentile (min)', 'p90WaitMin', plain], ['Waited over 4 h', 'over4hShare', share],
  ['Sigma level', 'sigmaLevel', (v) => v.toFixed(2)], ['Bed occupancy', 'occupancy', share],
  ['Off-unit placements', 'offUnitShare', share], ['Nurse utilisation', 'nurseUtilisation', share],
  ['Ventilator utilisation', 'ventilatorUtilisation', share], ['Placed', 'placed', plain],
  ['Still waiting', 'stillWaiting', plain],
];

async function main(): Promise<void> {
  const config = readConfig();
  const input = await tx(async (c) => ({ visits: await loadPreparedVisits(c), icuShare: await loadIcuShare(c) }));
  const started = performance.now();
  const results = runExperiment({ config, ...input });
  const ms = performance.now() - started;

  console.log(`Mean over ${config.replicates} replicates, ± 95% half-width. Days ${config.warmupDays} to ${config.days}, demand ${config.demand}.`);
  console.table(Object.fromEntries(ROWS.map(([label, key, print]) => [
    label,
    Object.fromEntries(results.map((r) => [r.policy, `${print(r.mean[key])} ± ${print(r.ci[key])}`])),
  ])));
  for (const r of results) {
    const d = r.urgentDiff;
    if (d) console.log(`${r.policy} - fcfs, triage 1-2 wait: ${plain(d.mean)} min (95% CI ${plain(d.lo)} to ${plain(d.hi)})`);
  }
  const id = await saveExperiment(pool, config, results, ms);
  console.log(`Stored as experiment ${id} (${(ms / 1000).toFixed(1)} s).`);
}

try {
  await main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}

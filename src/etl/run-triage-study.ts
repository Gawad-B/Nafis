// npm run triage:study -- --replicates 20 --days 42 --warmup 14 --demand 1 --seed 412
// Runs the study of triage in the whole hospital, prints it and stores it for the AI page.
import { parseArgs } from 'node:util';
import { runTriageStudy, STUDY_ARMS } from '../core/triage/study';
import { loadStudyInput } from '../db/load';
import { pool, tx } from '../db/pool';
import { saveStudy } from '../server/triage-study';
import type { StudyMetrics } from '../shared/types';

const { values } = parseArgs({
  options: {
    replicates: { type: 'string', default: '20' }, days: { type: 'string', default: '42' }, warmup: { type: 'string', default: '14' },
    demand: { type: 'string', default: '1' }, seed: { type: 'string', default: '412' },
  },
});
const config = {
  replicates: Number(values.replicates), days: Number(values.days), warmupDays: Number(values.warmup),
  demand: Number(values.demand), seed: Number(values.seed),
};
const share = (v: number): string => `${(100 * v).toFixed(1)}%`;
const minutes = (v: number): string => `${v.toFixed(1)} min`;
const ROWS: [string, keyof StudyMetrics, (v: number) => string][] = [
  ['Critical patients missed', 'missedShare', share], ['Others called urgent', 'overcalledShare', share],
  ['To the doctor, critical', 'doctorCriticalMin', minutes], ['To the doctor, overlooked by the nurse', 'doctorOverlookedMin', minutes],
  ['To the doctor, caught by the AI', 'doctorCaughtMin', minutes], ['To the doctor, others', 'doctorOthersMin', minutes], ['To a bed, critical', 'bedCriticalMin', minutes],
  ['To a bed, overlooked by the nurse', 'bedOverlookedMin', minutes], ['To a bed, others', 'bedOthersMin', minutes],
  ['To a bed, caught by the AI', 'bedCaughtMin', minutes], ['To a bed, other critical patients', 'bedCriticalRestMin', minutes],
  ['Warnings to answer a day', 'warningsPerDay', (v) => v.toFixed(1)],
];
try {
  const input = await tx(loadStudyInput);
  const started = performance.now();
  const results = runTriageStudy({ config, ...input });
  const ms = performance.now() - started;
  console.log(`${config.replicates} replicates of days ${config.warmupDays} to ${config.days}; ` +
    `${Math.round(results[0].mean.critical)} critical of ${Math.round(results[0].mean.patients)} patients each.`);
  console.table(Object.fromEntries(ROWS.map(([label, k, print]) => [
    label, Object.fromEntries(results.map((r) => [r.arm, `${print(r.mean[k])} ± ${print(r.ci[k])}`])),
  ])));
  console.log('Difference to the nurse alone, 95% interval:');
  console.table(Object.fromEntries(ROWS.map(([label, k, print]) => [
    label, Object.fromEntries(results.flatMap((r) => (r.diff ? [[r.arm, `${print(r.diff[k].mean)} (${print(r.diff[k].lo)} to ${print(r.diff[k].hi)})`]] : []))),
  ])));
  console.log(`Stored as study ${await saveStudy(pool, config, results, ms)}: ${STUDY_ARMS.length} arms, ${(ms / 1000).toFixed(1)} s.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}

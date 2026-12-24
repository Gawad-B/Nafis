// npm run triage:train
// Trains the triage AI on the real CDC visits, tests it on hospitals it never saw, and writes model.json and
// evaluation.json next to the code that uses them. No random choice is left open: the same file gives the same numbers.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluate, trainVersions } from '../core/triage/train';
import { FEATURES } from '../core/triage/model';
import { studyVisits } from './study-visits';

const file = (name: string): string => fileURLToPath(new URL(`../core/triage/${name}`, import.meta.url));

const visits = studyVisits();
const versions = trainVersions(visits);
const result = evaluate(visits, versions);
writeFileSync(file('model.json'), `${JSON.stringify({ features: FEATURES, versions }, null, 1)}\n`);
writeFileSync(file('evaluation.json'), `${JSON.stringify(result, null, 1)}\n`);

const pct = (v: { value: number; lo: number; hi: number }): string =>
  `${(100 * v.value).toFixed(1)}% (${(100 * v.lo).toFixed(1)} to ${(100 * v.hi).toFixed(1)})`;
const num = (v: { value: number; lo: number; hi: number }): string => `${v.value.toFixed(3)} (${v.lo.toFixed(3)} to ${v.hi.toFixed(3)})`;
console.log(`${result.visits} adult visits to ${result.hospitals} hospitals, ${result.critical} critical; ` +
  `${result.triaged.visits} triaged by a nurse, ${result.triaged.critical} of them critical.`);
console.table({
  'Sorts critical from other (AUC), AI': num(result.auc.ai),
  'AUC, early warning score alone': num(result.auc.earlyWarningScore),
  'AUC, real nurse level': num(result.auc.nurse),
  'Critical missed, real nurse': pct(result.missed.nurse),
  'Critical missed, all warnings accepted': pct(result.missed.withAi),
  'Others called urgent, real nurse': pct(result.overcalled.nurse),
  'Others called urgent, all warnings accepted': pct(result.overcalled.withAi),
});
console.log(result.warnings, result.byGroup);
console.log(result.calibration.map((c) => `${(100 * c.expected).toFixed(1)}/${(100 * c.happened).toFixed(1)}`).join('  '));
console.log(result.tradeOff.map((t) => `${100 * t.share}%:${t.warnings}->${(100 * t.caught).toFixed(0)}%`).join('  '));

// npm run triage:cost: what the AI at the desk costs over five years, and what a hospital gets for it.
import { basePrices, COST_INPUTS, costDraws, lifecycleCost, VISITS_PER_YEAR, YEARS, type CostInput } from '../core/triage/cost';

const n = (x: number): string => Math.round(x).toLocaleString('en-US');
const p = basePrices();
console.log(`EGP, constant late-2026 prices, ${n(VISITS_PER_YEAR)} visits a year, ${YEARS} years, compared with the nurse alone.\n`);
for (const accept of [0.05, 0.5, 1]) {
  const r = lifecycleCost(p, accept);
  const d = costDraws(accept, 20_000, 412);
  console.log(`${100 * accept}% of warnings accepted`);
  console.log(`  critical patients noticed a year   ${n(r.avoidedPerYear)} (and ${n(r.raisedPerYear - r.avoidedPerYear)} others made more urgent)`);
  console.log(`  spent a year                       ${n(r.spentPerYear)} (${(r.spentPerYear / VISITS_PER_YEAR).toFixed(0)} a visit)`);
  console.log(`  for each critical patient noticed  ${n(r.perAvoided)} (80% of random prices: ${n(d.perAvoided[0])} to ${n(d.perAvoided[1])})`);
  console.log(`  hospital cost avoided a year       ${n(r.harmAvoidedPerYear)}, net ${n(r.netPerYear)}; saves money in ${(100 * d.savesMoney).toFixed(0)}% of random prices`);
  console.log(`  five years by part                 ${Object.entries(r.parts).map(([k, v]) => `${k} ${n(v)}`).join(', ')}`);
}
console.log('\nWhat moves the cost of one critical patient noticed, at 50% accepted (low value, high value):');
const base = lifecycleCost(p, 0.5).perAvoided;
(Object.keys(COST_INPUTS) as CostInput[])
  .map((k) => ({ k, ends: [COST_INPUTS[k].low, COST_INPUTS[k].high].map((v) => lifecycleCost({ ...p, [k]: v }, 0.5).perAvoided) }))
  .sort((a, b) => Math.abs(b.ends[1] - b.ends[0]) - Math.abs(a.ends[1] - a.ends[0]))
  .slice(0, 6)
  .forEach(({ k, ends }) => console.log(`  ${COST_INPUTS[k].label.padEnd(52)} ${n(ends[0])} to ${n(ends[1])}`));
console.log(`  (base ${n(base)})`);

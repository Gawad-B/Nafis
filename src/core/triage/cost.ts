// Lifecycle cost of the AI at the desk over five years, compared with the nurse alone. Same method as Lab 8: development,
// running, finding and fixing errors, and the cost of the errors that stay. Effects come from the test on real visits
// (evaluation.json), prices from cost-inputs.json. Staff time is added, never saved: the nurse still does the whole triage.
import { BASE_ARRIVALS_PER_DAY } from '../cases';
import { makeRng } from '../rng';
import file from './cost-inputs.json' with { type: 'json' };
import evaluation from './evaluation.json' with { type: 'json' };

export const COST_INPUTS = file.inputs;
export type CostInput = keyof typeof COST_INPUTS;
export type Prices = Record<CostInput, number>;

export const YEARS = 5;
export const VISITS_PER_YEAR = BASE_ARRIVALS_PER_DAY * 365;
const UPDATE_AFTER = 3;
// Minutes, as in the first version of the project: read the AI's reading, answer a warning, and two people for three
// minutes each when a warning about a level 4 or 5 patient is refused.
const [READ, ANSWER, SECOND_PERSON] = [0.5, 1, 6];

const { triaged, missed, warnings, byNurseLevel } = evaluation;
const farApart = byNurseLevel.filter((l) => l.level >= 4).reduce((a, l) => a + l.warned, 0);

export interface CostResult {
  /** Present value over the whole period, EGP. */
  parts: Record<'development' | 'running' | 'errors' | 'staff' | 'falseAlarms', number>;
  spentPerYear: number;
  avoidedPerYear: number;
  raisedPerYear: number;
  perAvoided: number;
  harmAvoidedPerYear: number;
  netPerYear: number;
}

export const basePrices = (): Prices =>
  Object.fromEntries(Object.entries(COST_INPUTS).map(([k, v]) => [k, v.value])) as Prices;

/** accept: share of warnings that nurses accept. caught: of the overlooked critical patients, how many the AI warns about. */
export function lifecycleCost(p: Prices, accept: number, caught = warnings.critical): CostResult {
  let annuity = 0;
  for (let y = 1; y <= YEARS; y++) annuity += (1 + p.discount) ** -y;
  const working = VISITS_PER_YEAR * (1 - p.faultShare);
  const perVisit = working / triaged.visits;
  const avoided = perVisit * caught * accept;
  const raisedInVain = perVisit * (warnings.count - warnings.critical) * accept;
  const minutes = working * READ + perVisit * (warnings.count * ANSWER + farApart * (1 - accept) * SECOND_PERSON);
  const parts = {
    development: p.build + p.validation + p.equipment + p.trainingHours * p.nurseHour,
    running: p.running * annuity + (p.updateShare * p.build) / (1 + p.discount) ** UPDATE_AFTER,
    errors: annuity * 52 * (p.leadHoursPerWeek * p.leadHour + p.auditHoursPerWeek * p.nurseHour),
    staff: (annuity * minutes * p.nurseHour) / 60,
    falseAlarms: annuity * ((avoided + raisedInVain) * p.monitoredHoursPerRaised * p.monitoredBedHour + raisedInVain * p.testsPerRaised),
  };
  const spentPerYear = Object.values(parts).reduce((a, b) => a + b, 0) / annuity;
  const harmAvoidedPerYear = avoided * p.harmShare * p.costPerHarmed;
  return {
    parts, spentPerYear, avoidedPerYear: avoided, raisedPerYear: avoided + raisedInVain, perAvoided: spentPerYear / avoided,
    harmAvoidedPerYear, netPerYear: harmAvoidedPerYear - spentPerYear,
  };
}

/** Random prices within their ranges, and chance in the 98 overlooked patients of the test. */
export function costDraws(accept: number, draws: number, seed: number): { perAvoided: [number, number]; savesMoney: number } {
  const rng = makeRng(seed);
  // Triangular on a log scale, so that half the base value is as natural as double.
  const draw = ({ low, value, high }: { low: number; value: number; high: number }): number => {
    const [a, c, b] = [Math.log(low), Math.log(value), Math.log(high)];
    const u = rng.next();
    return Math.exp(u < (c - a) / (b - a) ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c)));
  };
  const costs: number[] = [];
  let saves = 0;
  for (let i = 0; i < draws; i++) {
    const p = Object.fromEntries(Object.entries(COST_INPUTS).map(([k, v]) => [k, draw(v)])) as Prices;
    let caught = 0;
    for (let n = 0; n < missed.nurseCount; n++) if (rng.next() < missed.caught / missed.nurseCount) caught++;
    const r = lifecycleCost(p, accept, Math.max(1, caught));
    costs.push(r.perAvoided);
    if (r.netPerYear > 0) saves++;
  }
  costs.sort((x, y) => x - y);
  return { perAvoided: [costs[Math.floor(draws * 0.1)], costs[Math.floor(draws * 0.9)]], savesMoney: saves / draws };
}

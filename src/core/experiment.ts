// Compares the three assignment methods on identical patients (design section 7).
//
// Definitions, fixed before the 30-replicate runs:
// - Replicate r (0, 1, ...) uses seed deriveSeed(config.seed, 'rep' + r) for its cases and roster.
//   All three methods get the same cases and roster (paired). Cleaning takes 60 minutes, mode is auto,
//   the hospital starts empty and the measurement window is [warmupDays, days) in minutes.
// - Waits are those of first bed requests from the emergency department made inside the window. A request
//   not placed by the end of the run counts with its wait so far (end - requested) and is counted in
//   stillWaiting; placed counts the others. urgentWaitMin: mean for acuity 1-2; meanWaitMin; p90WaitMin;
//   over4hShare: share waiting more than 240 min; dpmo = over4hShare * 1e6; sigmaLevel from dpmo.
// - offUnitShare: share of all assignments inside the window (both care phases) that were off-unit.
// - occupancy: occupied inpatient bed-minutes / (inpatient beds x window).
//   nurseUtilisation: occupied bed-minutes / allowed patient-minutes (nurses x ratio), over all
//   inpatient departments, each integrated over time.
//   ventilatorUtilisation: minutes of ventilated patients in their first inpatient bed /
//   (VENTILATOR_COUNT x window).
// - Over replicates: the mean, and ci = 95% half-width with Student t, n-1 degrees of freedom (0 if n = 1).
//   urgentDiff: the paired difference (method - fcfs) of urgentWaitMin with its own t interval.
import type {
  CareCase, EngineEvent, ExperimentConfig, HospitalModel, NurseRoster, Policy, PolicyResult, RunMetrics,
} from '../shared/types';
import { buildHospital } from './building';
import { BASE_ARRIVALS_PER_DAY, generateCases, type PreparedVisit } from './cases';
import { HospitalEngine } from './engine';
import { quantile, sigmaLevel } from './quality';
import { VENTILATOR_COUNT } from './resources';
import { deriveSeed } from './rng';
import { makeRoster, nursesOn } from './roster';

const POLICIES: Policy[] = ['fcfs', 'priority', 'optimiser'];
const DAY = 1440;

const mean = (values: number[]): number => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0);

// Two-sided 95% points of Student's t for 1..30 degrees of freedom.
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131,
  2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

export function tQuantile95(df: number): number {
  // Beyond the table: the normal value 1.96 plus the first two correction terms.
  return T95[df - 1] ?? 1.96 + 2.372 / df + 2.82 / (df * df);
}

/** 95% half-width of the mean; one value has no spread to measure. */
export function halfWidth(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const m = mean(values);
  const variance = values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (n - 1);
  return tQuantile95(n - 1) * Math.sqrt(variance / n);
}

/** Interval for the difference a - b, replicate by replicate. */
export function pairedDiff(a: number[], b: number[]): { mean: number; lo: number; hi: number } {
  const diffs = a.map((v, i) => v - b[i]);
  const m = mean(diffs);
  const h = halfWidth(diffs);
  return { mean: m, lo: m - h, hi: m + h };
}

/** Area under a step function, counting only the part inside [from, to). */
function integral(from: number, to: number): { change: (t: number, delta: number) => void; total: () => number } {
  let value = 0;
  let last = 0;
  let area = 0;
  const change = (t: number, delta: number): void => {
    area += value * Math.max(0, Math.min(t, to) - Math.max(last, from));
    value += delta;
    last = t;
  };
  return { change, total: () => (change(to, 0), area) };
}

/** Patient-minutes the nurses on duty could have looked after in [from, to). */
function allowedMinutes(model: HospitalModel, roster: NurseRoster, from: number, to: number): number {
  const inpatient = model.departments.filter((d) => d.kind === 'inpatient');
  let area = 0;
  // Capacity is constant between shift changes (06:00, 14:00, 22:00).
  for (let t = from; t < to;) {
    const next = Math.min(to, 360 + 480 * (Math.floor((t - 360) / 480) + 1));
    const allowed = inpatient.reduce((sum, d) => sum + nursesOn(roster, d.code, t) * d.nurseRatio!, 0);
    area += allowed * (next - t);
    t = next;
  }
  return area;
}

/** Metrics of one run, from its events (all before `to`). */
export function measure(
  model: HospitalModel, cases: CareCase[], roster: NurseRoster, events: EngineEvent[], from: number, to: number,
): RunMetrics {
  const bedDept = new Map(model.beds.map((b) => [b.id, b.dept]));
  const kind = new Map(model.departments.map((d) => [d.code, d.kind]));
  const inpatientBeds = model.beds.filter((b) => kind.get(b.dept) === 'inpatient').length;
  const needsVentilator = new Set(cases.filter((c) => c.needsVentilator).map((c) => c.id));

  const occupied = integral(from, to);
  const ventilated = integral(from, to);
  const ventilatorBeds = new Set<number>();
  const placedBefore = new Set<number>();
  // First requests made inside the window; wait stays null until placed.
  const waits = new Map<number, { requested: number; urgent: boolean; wait: number | null }>();
  let assigns = 0;
  let offUnit = 0;

  for (const e of events) {
    if (e.kind === 'request') {
      const r = e.request;
      if (kind.get(r.fromDept) === 'emergency' && e.t >= from && e.t < to) {
        waits.set(r.id, { requested: e.t, urgent: r.acuity <= 2, wait: null });
      }
    } else if (e.kind === 'assign') {
      const request = waits.get(e.requestId);
      if (request) request.wait = e.waitMin;
      if (e.t >= from) {
        assigns++;
        if (e.offUnit) offUnit++;
      }
      occupied.change(e.t, 1);
      if (needsVentilator.has(e.caseId) && !placedBefore.has(e.caseId)) {
        ventilatorBeds.add(e.bedId);
        ventilated.change(e.t, 1);
      }
      placedBefore.add(e.caseId);
    } else if (e.kind === 'cleaning' && kind.get(bedDept.get(e.bedId)!) === 'inpatient') {
      // Every way of leaving an inpatient bed (discharge or move) ends in cleaning.
      occupied.change(e.t, -1);
      if (ventilatorBeds.delete(e.bedId)) ventilated.change(e.t, -1);
    }
  }

  const all = [...waits.values()];
  const minutes = all.map((r) => r.wait ?? to - r.requested).sort((a, b) => a - b);
  const over4hShare = all.length > 0 ? minutes.filter((m) => m > 240).length / all.length : 0;
  const placed = all.filter((r) => r.wait !== null).length;
  const occupiedMinutes = occupied.total();
  return {
    urgentWaitMin: mean(all.filter((r) => r.urgent).map((r) => r.wait ?? to - r.requested)),
    meanWaitMin: mean(minutes),
    p90WaitMin: quantile(minutes, 0.9),
    occupancy: occupiedMinutes / (inpatientBeds * (to - from)),
    offUnitShare: assigns > 0 ? offUnit / assigns : 0,
    over4hShare,
    dpmo: over4hShare * 1e6,
    sigmaLevel: sigmaLevel(over4hShare * 1e6),
    nurseUtilisation: occupiedMinutes / allowedMinutes(model, roster, from, to),
    ventilatorUtilisation: ventilated.total() / (VENTILATOR_COUNT * (to - from)),
    placed,
    stillWaiting: all.length - placed,
  };
}

function validate(c: ExperimentConfig): void {
  const whole = (v: number, lo: number, hi: number): boolean => Number.isInteger(v) && v >= lo && v <= hi;
  if (!whole(c.replicates, 1, 100)) throw new Error('replicates must be a whole number from 1 to 100');
  if (!whole(c.days, 7, 120)) throw new Error('days must be a whole number from 7 to 120');
  if (!whole(c.warmupDays, 0, c.days - 1)) throw new Error('warmupDays must be a whole number below days');
  if (!(c.demand >= 0.5 && c.demand <= 1.5)) throw new Error('demand must be from 0.5 to 1.5');
  if (!Number.isInteger(c.seed)) throw new Error('seed must be a whole number');
}

function summarise(runs: RunMetrics[], of: (values: number[]) => number): RunMetrics {
  const keys = Object.keys(runs[0]) as (keyof RunMetrics)[];
  return Object.fromEntries(keys.map((k) => [k, of(runs.map((r) => r[k]))])) as unknown as RunMetrics;
}

export function runExperiment(o: {
  config: ExperimentConfig; visits: PreparedVisit[]; icuShare: number;
  onProgress?: (done: number, total: number) => void;
}): PolicyResult[] {
  const { config } = o;
  validate(config);
  const model = buildHospital();
  const from = config.warmupDays * DAY;
  const to = config.days * DAY;
  const runs: RunMetrics[][] = POLICIES.map(() => []);

  for (let r = 0; r < config.replicates; r++) {
    const seed = deriveSeed(config.seed, `rep${r}`);
    const cases = generateCases(o.visits, {
      days: config.days, perDay: BASE_ARRIVALS_PER_DAY * config.demand, seed, icuShare: o.icuShare,
    }).map((g) => g.case);
    const roster = makeRoster({ days: config.days, seed, model });
    POLICIES.forEach((policy, p) => {
      const engine = new HospitalEngine(model, cases, roster, { policy, mode: 'auto', cleaningMinutes: 60 });
      // The window is half open: the last minute simulated is to - 1.
      runs[p].push(measure(model, cases, roster, engine.advanceTo(to - 1), from, to));
      o.onProgress?.(r * POLICIES.length + p + 1, config.replicates * POLICIES.length);
    });
  }

  const urgent = runs.map((list) => list.map((m) => m.urgentWaitMin));
  return POLICIES.map((policy, p) => ({
    policy,
    mean: summarise(runs[p], mean),
    ci: summarise(runs[p], halfWidth),
    urgentDiff: policy === 'fcfs' ? null : pairedDiff(urgent[p], urgent[0]),
    urgentByReplicate: urgent[p],
  }));
}

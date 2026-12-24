// What does the second reading change in the whole hospital? The same patients, beds, nurses and doctors' turns, run
// once with the real nurse's level alone and once for each share of warnings that nurses accept.
//
// Definitions, fixed before the runs that are reported:
// - Critical: intensive care or death of the real patient. Missed: critical with a final level of 3 to 5.
//   Over-called: not critical with a final level of 1 or 2.
// - Only patients whom a real nurse gave a level, who arrive inside the window [warmupDays, days).
// - Wait for a doctor: arrival to first provider. Wait for a bed: first bed request to bed, or to the end of the run.
//   overlooked: the critical patients whom the real nurse put at level 3 to 5. others: patients who are not critical.
//   Added after the first run, to see why critical patients as a whole did not get their beds sooner:
//   caught: overlooked patients about whom the AI warns. They are the same people in every arm. rest: other critical ones.
// - Over replicates: the mean, its 95% half-width with Student t, and the paired difference to the nurse alone.
//   These intervals hold the chance of who arrives when. They do not hold the chance in the CDC sample itself; for
//   that see evaluation.json, whose intervals come from drawing whole hospitals again.
import type { CareCase, EngineEvent, StudyArm, StudyConfig, StudyMetrics, StudyResult, TriageCase, TriageConfig } from '../../shared/types';
import { buildHospital } from '../building';
import { BASE_ARRIVALS_PER_DAY, generateCases, type PreparedVisit } from '../cases';
import { HospitalEngine } from '../engine';
import { halfWidth, pairedDiff } from '../experiment';
import { deriveSeed } from '../rng';
import { makeRoster } from '../roster';
import { aiReading } from './desk';

const DAY = 1440;
const ARMS: Record<StudyArm, Pick<TriageConfig, 'ai' | 'accept'>> = {
  nurse: { ai: 0, accept: 0 },
  accept5: { ai: 2, accept: 0.05 },
  accept50: { ai: 2, accept: 0.5 },
  accept100: { ai: 2, accept: 1 },
};
export const STUDY_ARMS = Object.keys(ARMS) as StudyArm[];

const mean = (values: number[]): number => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0);

export function measureTriage(cases: CareCase[], events: EngineEvent[], from: number, to: number): StudyMetrics {
  const doctor = new Map<number, number>();
  const level = new Map<number, number>();
  const asked = new Map<number, number>();
  const bed = new Map<number, number>();
  let warnings = 0;
  for (const e of events) {
    if (e.kind === 'ed_roomed') {
      // Again when somebody moves from the hallway to a bay: the first one counts.
      if (!doctor.has(e.caseId)) doctor.set(e.caseId, e.t);
    } else if (e.kind === 'triage') {
      level.set(e.caseId, e.note.finalLevel);
      if (e.note.answer !== null && e.t >= from) warnings++;
    } else if (e.kind === 'request' && !asked.has(e.request.caseId)) asked.set(e.request.caseId, e.t);
    else if (e.kind === 'assign' && !bed.has(e.caseId)) bed.set(e.caseId, e.t);
  }
  const here = cases.filter((c) => c.arrivalMin >= from && c.arrivalMin < to && c.triage?.nurseKnown && level.has(c.id));
  const critical = here.filter((c) => c.triage!.critical);
  const others = here.filter((c) => !c.triage!.critical);
  const overlooked = critical.filter((c) => c.acuity > 2);
  const noticed = new Set(overlooked.filter((c) => aiReading(c, null)!.level !== null).map((c) => c.id));
  const caught = overlooked.filter((c) => noticed.has(c.id));
  const toDoctor = (list: CareCase[]): number => mean(list.map((c) => (doctor.get(c.id) ?? to) - c.arrivalMin));
  const toBed = (list: CareCase[]): number =>
    mean(list.filter((c) => asked.has(c.id)).map((c) => (bed.get(c.id) ?? to) - asked.get(c.id)!));
  return {
    patients: here.length, critical: critical.length,
    missedShare: critical.filter((c) => level.get(c.id)! > 2).length / critical.length,
    overcalledShare: others.filter((c) => level.get(c.id)! <= 2).length / others.length,
    doctorCriticalMin: toDoctor(critical), doctorOverlookedMin: toDoctor(overlooked), doctorOthersMin: toDoctor(others),
    bedCriticalMin: toBed(critical), bedOverlookedMin: toBed(overlooked), bedOthersMin: toBed(others),
    caught: caught.length, doctorCaughtMin: toDoctor(caught), bedCaughtMin: toBed(caught),
    bedCriticalRestMin: toBed(critical.filter((c) => !noticed.has(c.id))),
    warningsPerDay: warnings / ((to - from) / DAY),
  };
}

export interface StudyInput { visits: PreparedVisit[]; icuShare: number; triage: Map<number, TriageCase> }

export function runTriageStudy(o: StudyInput & { config: StudyConfig; onProgress?: (done: number, total: number) => void }): StudyResult[] {
  const { config } = o;
  const model = buildHospital();
  const from = config.warmupDays * DAY;
  const to = config.days * DAY;
  const runs = new Map<StudyArm, StudyMetrics[]>(STUDY_ARMS.map((a) => [a, []]));
  for (let r = 0; r < config.replicates; r++) {
    const seed = deriveSeed(config.seed, `triage${r}`);
    const cases = generateCases(o.visits, {
      days: config.days, perDay: BASE_ARRIVALS_PER_DAY * config.demand, seed, icuShare: o.icuShare,
    }).map((g): CareCase => ({ ...g.case, triage: o.triage.get(g.sourceId) }));
    const roster = makeRoster({ days: config.days, seed, model });
    STUDY_ARMS.forEach((arm, a) => {
      const engine = new HospitalEngine(model, cases, roster, {
        policy: 'priority', mode: 'auto', cleaningMinutes: 60, triage: { mode: 'auto', fault: null, ...ARMS[arm] },
      });
      runs.get(arm)!.push(measureTriage(cases, engine.advanceTo(to - 1), from, to));
      o.onProgress?.(r * STUDY_ARMS.length + a + 1, config.replicates * STUDY_ARMS.length);
    });
  }
  const alone = runs.get('nurse')!;
  const keys = Object.keys(alone[0]) as (keyof StudyMetrics)[];
  const each = <T>(of: (k: keyof StudyMetrics) => T) => Object.fromEntries(keys.map((k) => [k, of(k)])) as Record<keyof StudyMetrics, T>;
  return STUDY_ARMS.map((arm) => {
    const own = runs.get(arm)!;
    return {
      arm,
      mean: each((k) => mean(own.map((m) => m[k]))),
      ci: each((k) => halfWidth(own.map((m) => m[k]))),
      diff: arm === 'nurse' ? null : each((k) => pairedDiff(own.map((m) => m[k]), alone.map((m) => m[k]))),
    };
  });
}

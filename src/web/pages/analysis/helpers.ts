// Pure wording and arithmetic for the five analysis pages. No React, so it can be tested on its own.
import type {
  DeptCode, ExperimentConfig, ExperimentResult, LayoutReport, LayoutResult, PolicyResult, QualityReport, TransitionZone, Zone,
} from '../../../shared/types';
import { pairedDiff } from '../../../core/experiment';
import { DEPT_NAMES, POLICY_NAMES, fmtDateTime, fmtMin, fmtNum, fmtPct } from '../../format';
import { TRANSITION_RULE, zoneWords } from '../../scene/zoneFacts';
import type { RoomNow } from '../../scene/zoneFacts';

// ---------- Simulation ----------

/** A wait or a length of time, in whole minutes, with a minus sign when negative. */
export function fmtWait(min: number): string {
  const text = fmtMin(Math.abs(min));
  return min < 0 && Math.round(-min) > 0 ? `−${text}` : text;
}

/** A difference, with its sign. */
export const fmtDiff = (min: number): string => (Math.round(min) > 0 ? `+${fmtWait(min)}` : fmtWait(min));

/** Short labels for a time axis: "0", "30 min", "8 h". */
export const axisWait = (min: number): string => (min === 0 ? '0' : fmtWait(min));
export const axisDiff = (min: number): string => (min === 0 ? '0' : fmtDiff(min));

type Diff = NonNullable<PolicyResult['urgentDiff']>;

/** `unclear` when the 95% interval includes zero. */
export const verdict = (d: Diff): 'shorter' | 'longer' | 'unclear' =>
  d.hi < 0 ? 'shorter' : d.lo > 0 ? 'longer' : 'unclear';

const length = (v: number) => (Math.round(Math.abs(v)) === 0 ? 'under 1 min' : fmtMin(Math.abs(v)));
const side = (v: number) => `${length(v)} ${v < 0 ? 'less' : 'more'}`;

/** Every method against first come, first served, in one line: what the sentences below it say at length. */
export function shortVerdict(results: PolicyResult[], replicates: number): string {
  const each = results.flatMap(({ policy, urgentDiff: d }) => {
    if (!d) return [];
    const kind = verdict(d);
    // A single run has no interval, so it cannot be called clear or unclear.
    const words = replicates < 2 ? `${side(d.mean)}, from a single run` : kind === 'unclear' ? 'no clear difference' : kind;
    return [`${POLICY_NAMES[policy].toLowerCase()} ${words}`];
  });
  return each.length === 0
    ? 'There is no other method to compare with first come, first served.'
    : `Urgent waits against first come, first served: ${each.join('; ')}.`;
}

/** The difference "`name` minus `other`" in one sentence. */
export function diffSentence(name: string, d: Diff, replicates: number, other = 'first come, first served'): string {
  if (replicates < 2) return `${name}: ${side(d.mean)} than with ${other}, from a single run, so no interval can be given.`;
  const kind = verdict(d);
  if (kind === 'unclear') {
    return `${name}: no clear difference. The average was ${side(d.mean)} than with ${other}, `
      + `but the 95% interval runs from ${side(d.lo)} to ${side(d.hi)}, which includes zero.`;
  }
  const [near, far] = kind === 'shorter' ? [d.hi, d.lo] : [d.lo, d.hi];
  return `${name}: urgent patients waited ${side(d.mean)} on average than with ${other} `
    + `(95% interval ${length(near)} to ${side(far)}).`;
}

/**
 * What happens to the average wait over everyone, or null when the figures do not support saying it.
 * Only the urgent wait is stored run by run, so this compares each method's own interval: a rough check.
 */
export function averageSentence(results: PolicyResult[]): string | null {
  const fcfs = results.find((r) => r.policy === 'fcfs');
  const others = results.filter((r) => r.policy !== 'fcfs');
  if (!fcfs || others.length === 0) return null;
  const overlaps = others.every(
    (r) => Math.abs(r.mean.meanWaitMin - fcfs.mean.meanWaitMin) <= r.ci.meanWaitMin + fcfs.ci.meanWaitMin,
  );
  if (!overlaps) return null;
  const means = results.map((r) => r.mean.meanWaitMin);
  const [low, high] = [fmtWait(Math.min(...means)), fmtWait(Math.max(...means))];
  const range = low === high ? low : `${low} to ${high}`;
  const shorter = others.some((r) => r.urgentDiff && verdict(r.urgentDiff) === 'shorter');
  return `The average wait over all patients does not clearly change (${range}; the methods' 95% intervals overlap).`
    + (shorter ? ' The methods move waiting time from urgent to less urgent patients. They do not create beds.' : '');
}

/** The study whose settings and main measure were fixed before it ran (docs/evaluation.md). It has three demand levels. */
const PLANNED = { replicates: 30, days: 42, warmupDays: 14, seed: 412 } as const;
const PLANNED_KEYS = Object.keys(PLANNED) as (keyof typeof PLANNED)[];

const PLANNED_DEMAND = [0.85, 1, 1.15];

export const isPlanned = (config: ExperimentConfig): boolean =>
  PLANNED_KEYS.every((k) => config[k] === PLANNED[k]) && PLANNED_DEMAND.includes(config.demand);

/** What the page opens with: the planned study at normal demand, else the newest result. Newest first in. */
export const openingResult = (results: ExperimentResult[]): ExperimentResult | undefined =>
  results.find((r) => isPlanned(r.config) && r.config.demand === 1) ?? results[0];

/** With fewer replicates than this the interval says little: a few unusual runs move it. */
const ENOUGH_REPLICATES = 10;

/** Said above any result that is not the planned study, else null. */
export function ownRunSentence(config: ExperimentConfig): string | null {
  if (isPlanned(config)) return null;
  const n = config.replicates;
  return `A run of your own: ${n} ${n === 1 ? 'replicate' : 'replicates'}. It is not the planned study.`
    + (n < ENOUGH_REPLICATES ? ` With fewer than ${ENOUGH_REPLICATES} replicates the interval is unreliable.` : '');
}

const percent = (demand: number) => `${Math.round(demand * 100)}%`;
const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/**
 * What the second comparison, optimiser against priority rules, may be taken to mean. `set` holds one result
 * per demand level. It was not the planned question, and it can point different ways at different demand.
 */
export function rivalSentence(set: ExperimentResult[]): string {
  const caution = 'This second comparison was not the planned main question, so it is weak evidence.';
  const found = set.flatMap(({ config, results }) => {
    const priority = results.find((r) => r.policy === 'priority');
    const optimiser = results.find((r) => r.policy === 'optimiser');
    if (!priority || !optimiser) return [];
    const kind = verdict(pairedDiff(optimiser.urgentByReplicate, priority.urgentByReplicate));
    return [{ demand: config.demand, kind }];
  });
  if (found.length < 2 || found.every((f) => f.kind !== 'unclear' && f.kind === found[0].kind)) return caution;
  const at = (kind: string) => found.filter((f) => f.kind === kind).map((f) => percent(f.demand));
  const parts = [
    { levels: at('shorter'), words: 'the optimiser was better' },
    { levels: at('longer'), words: 'the priority score was better' },
    { levels: at('unclear'), words: 'there is no clear difference' },
  ].filter((p) => p.levels.length > 0).map((p) => `at ${listed(p.levels)} demand ${p.words}`);
  return `${caution} There is no consistent winner: ${parts.join('; ')}.`;
}

/**
 * Said only when the figures bear it out: priority rules clearly beat first come, first served, and what the
 * optimiser adds or loses on top of that is small beside it (a tenth at most).
 */
export function simplerSentence(results: PolicyResult[]): string | null {
  const priority = results.find((r) => r.policy === 'priority');
  const optimiser = results.find((r) => r.policy === 'optimiser');
  const diff = priority?.urgentDiff;
  if (!diff || !optimiser || verdict(diff) !== 'shorter') return null;
  const gap = Math.abs(optimiser.mean.urgentWaitMin - priority!.mean.urgentWaitMin);
  return gap <= 0.1 * Math.abs(diff.mean) ? 'The simpler priority rules get nearly all of the benefit.' : null;
}

/** How many patients each method still had without a bed when a run ended, on average over the runs. */
export function unplacedSentence(results: PolicyResult[], name: (p: PolicyResult) => string): string {
  const each = results.map((r) => `${fmtNum(r.mean.stillWaiting, 1)} with ${name(r)}`);
  return 'A patient still without a bed when a run ended is counted with the wait so far. '
    + `Per run, on average, that was ${listed(each)}.`;
}

/** In how many replicates `a` was lower than `b`, pair by pair. */
export const lowerIn = (a: number[], b: number[]): number => a.filter((v, i) => v < b[i]).length;

/** The newest result at each demand level among those that otherwise match `chosen`. Newest first in, lowest demand first out. */
export function demandSet(results: ExperimentResult[], chosen: ExperimentResult): ExperimentResult[] {
  const key = ({ config: c }: ExperimentResult) => [c.replicates, c.days, c.warmupDays, c.seed].join(' ');
  const found = new Map<number, ExperimentResult>([[chosen.config.demand, chosen]]);
  for (const r of results) {
    if (key(r) === key(chosen) && !found.has(r.config.demand)) found.set(r.config.demand, r);
  }
  return [...found.values()].sort((a, b) => a.config.demand - b.config.demand);
}

// ---------- Layout ----------

const WINGS = ['west', 'middle', 'east'];
export const floorName = (floor: number): string => (floor === 0 ? 'Ground floor' : `Floor ${floor}`);
/** Slot ids are floor * 3 + wing. */
export const slotName = (slot: number): string => `${floorName(Math.floor(slot / 3))}, ${WINGS[slot % 3]} wing`;

/** Departments that sit elsewhere in `after`, each with the slot it had before. */
export function movedFrom(before: DeptCode[], after: DeptCode[]): Map<DeptCode, number> {
  return new Map(before.flatMap((dept, slot) => (after[slot] === dept ? [] : [[dept, slot] as const])));
}

export function topFlows({ current, flows, distances }: LayoutReport, count: number) {
  return [...flows]
    .sort((a, b) => b.trips - a.trips)
    .slice(0, count)
    .map((f) => {
      const metres = distances[current.layout.indexOf(f.a)][current.layout.indexOf(f.b)];
      return { ...f, metres, total: f.trips * metres };
    });
}

export const savedShare = (now: number, proposed: number): number => (now > 0 ? (now - proposed) / now : 0);

const STEPS = [0, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000];

/**
 * Best cost so far at a few evaluation counts, roughly doubling: the searches improve mostly at the start,
 * which an even scale would squeeze into one step. `x` is the position in `steps`.
 */
export function convergence(results: LayoutResult[]) {
  const most = Math.max(0, ...results.map((r) => r.convergence.at(-1)?.evaluations ?? 0));
  const last = STEPS.findIndex((s) => s >= most);
  const steps = last < 0 ? STEPS : STEPS.slice(0, last + 1);
  const lines = results.map((r) => ({
    method: r.method,
    points: steps.map((s, x) => ({ x, y: r.convergence.filter((p) => p.evaluations <= s).at(-1)?.best ?? null })),
  }));
  return { steps, lines };
}

// ---------- Quality ----------

type Process = QualityReport['process'];

export const PROCESS_STEPS: Record<Process, string> = {
  provider_wait: 'arrival to the first doctor or nurse practitioner',
  bed_wait: 'the bed request to the bed assignment',
};

/** Pareto causes are times of day ("06-12") for provider waits and unit codes for bed waits. */
export function causeName(process: Process, cause: string): string {
  if (process === 'bed_wait') return DEPT_NAMES[cause as DeptCode] ?? cause;
  const [from, to] = cause.split('-');
  return to ? `Arrived ${from}:00 to ${to}:00` : cause;
}

export function controlSentence(chart: QualityReport['chart'], centre: number, day: (label: string) => string): string {
  const out = chart.filter((p) => p.outOfControl);
  if (out.length === 0) return 'No day is outside the control limits, so the daily means vary only as much as usual.';
  const named = out.map((p) => `${day(p.label)} (${fmtWait(p.value)}, ${p.value > centre ? 'above' : 'below'})`);
  return `${out.length === 1 ? 'One day is' : `${out.length} days are`} out of control, meaning outside the limits: ${named.join('; ')}.`;
}

export function dmaic(r: QualityReport): { step: string; text: string }[] {
  const worst = r.pareto[0];
  const group = worst ? causeName(r.process, worst.cause) : '';
  const outDays = r.chart.filter((p) => p.outOfControl).length;
  const lateShare = r.units > 0 ? r.defects / r.units : 0;
  const improve = !worst
    ? 'No wait was over the limit, so there is nothing to fix in this window.'
    : r.process === 'bed_wait'
      ? `Start with ${group}: check its bed and nurse numbers, and compare assignment methods on the Simulation page.`
      : `Start with the group "${group}": check staffing and free emergency bays in those hours.`;
  return [
    { step: 'Define', text: `A defect is a wait from ${PROCESS_STEPS[r.process]} longer than ${fmtWait(r.uslMin)}.` },
    {
      step: 'Measure',
      text: `${fmtNum(r.defects)} of ${fmtNum(r.units)} waits were defects (${fmtPct(lateShare)}); the average wait was ${fmtWait(r.mean)}.`,
    },
    {
      step: 'Analyse',
      text: worst
        ? `The largest group of defects is "${group}" with ${fmtNum(worst.count)} of ${fmtNum(r.defects)}; ${outDays} of ${r.chart.length} days were outside the control limits.`
        : `There are no defects to group; ${outDays} of ${r.chart.length} days were outside the control limits.`,
    },
    { step: 'Improve', text: improve },
    { step: 'Control', text: `Keep plotting the daily mean and look into any day above ${fmtWait(r.ucl)} (the upper control limit).` },
  ];
}

// ---------- Data ----------

/** Database notes carry raw times such as 2026-04-05T08:00:00. */
export const readableDates = (text: string): string =>
  text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?Z?)?/g, (iso) => fmtDateTime(iso));

// ---------- Zones ----------

/** The room's own code, without its department: "ER-N3" is "N3" on the plan. */
export const shortCode = (code: string): string => code.slice(code.indexOf('-') + 1);

const ZONE_LETTERS: Record<Zone, string> = { green: 'G', yellow: 'Y', red: 'R' };
/** The letters in a room on the plan. A dynamic room is D, with the zone it has now. */
export const zoneLetters = (now: RoomNow): string => (now.room.dynamic ? `D/${ZONE_LETTERS[now.zone]}` : ZONE_LETTERS[now.zone]);

/** Heading over a wing. "Reception" would sit over yellow clinics while the reception hall itself is green. */
export const planDept = (dept: DeptCode): string => (dept === 'OPD' ? 'Clinics' : DEPT_NAMES[dept]);

/** Why a room is in its zone. A dynamic room says what it is now, a public room that the score does not count. */
export function roomReason(now: RoomNow, dept: DeptCode, scored: { score: number; zone: Zone } | undefined): string {
  const words = zoneWords(now);
  if (now.room.dynamic) return `${words}.`;
  if (now.zone === 'green' && scored?.zone !== 'green') return `${words}: public and office rooms are green whatever their department scores.`;
  return `${words}${scored ? `: ${DEPT_NAMES[dept]} scores ${fmtNum(scored.score, 2)} out of 5` : ''}.`;
}

export const transitionReason = (t: TransitionZone): string => `Transition from ${t.from} to ${t.to}. ${TRANSITION_RULE}.`;

/** Neighbouring anterooms on one side of a corridor, as one strip, so that the word is written once across them. */
export function anteroomRuns(transitions: TransitionZone[]): { first: TransitionZone; x: number; z: number; w: number; d: number }[] {
  const runs: ReturnType<typeof anteroomRuns> = [];
  for (const t of transitions.filter((a) => a.kind === 'anteroom').sort((a, b) => a.z - b.z || a.x - b.x)) {
    const last = runs.at(-1);
    if (last && last.z === t.z && Math.abs(last.x + last.w - t.x) < 0.01) last.w += t.w;
    else runs.push({ first: t, x: t.x, z: t.z, w: t.w, d: t.d });
  }
  return runs;
}

export type Direction = 'left' | 'right' | 'up' | 'down';
interface Box { left: number; right: number; top: number; bottom: number }

/**
 * Index of the place next to `at` on that side of the plan, or `at` itself at the edge. Only places in the same row
 * (left, right) or column (up, down) count: the nearest first, and of two equally near the one straighter ahead.
 */
export function placeTowards(boxes: Box[], at: number, way: Direction): number {
  // Turned so that every direction reads as "further along `a`"; `b` runs across it.
  const turned = boxes.map(({ left, right, top, bottom }) => (
    way === 'right' ? { a0: left, a1: right, b0: top, b1: bottom }
      : way === 'left' ? { a0: -right, a1: -left, b0: top, b1: bottom }
        : way === 'down' ? { a0: top, a1: bottom, b0: left, b1: right }
          : { a0: -bottom, a1: -top, b0: left, b1: right }
  ));
  const from = turned[at];
  const middle = (p: number, q: number) => (p + q) / 2;
  let best = at;
  let bestScore = [Infinity, Infinity];
  turned.forEach((to, i) => {
    const beyond = middle(to.a0, to.a1) - middle(from.a0, from.a1);
    const shared = Math.min(from.b1, to.b1) - Math.max(from.b0, to.b0);
    if (i === at || beyond <= 1 || shared <= 1) return;
    // An anteroom lies inside its room, so the distance can be less than nothing: it is the next place then.
    const score = [Math.round(Math.max(0, to.a0 - from.a1)), Math.abs(middle(to.b0, to.b1) - middle(from.b0, from.b1)) + beyond / 1000];
    if (score[0] < bestScore[0] || (score[0] === bestScore[0] && score[1] < bestScore[1])) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

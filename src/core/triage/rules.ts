// Fixed safety rules. Nothing here is learned.
// Points: Royal College of Physicians, National Early Warning Score 2 (2017), oxygen scale 1. It is meant for adults who
// are not pregnant. The CDC file records neither consciousness nor oxygen therapy, so those two parts are left out and
// an unconscious patient is recognised from the reason for the visit instead.
import { LIFE_THREATENING, VITALS, type TriageFacts, type Vital } from './facts';

// [highest value of the band, points]; the last band has no upper end.
const BANDS: Record<Vital, [number, number][]> = {
  resp: [[8, 3], [11, 1], [20, 0], [24, 2], [Infinity, 3]],
  spo2: [[91, 3], [93, 2], [95, 1], [Infinity, 0]],
  sbp: [[90, 3], [100, 2], [110, 1], [219, 0], [Infinity, 3]],
  pulse: [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [Infinity, 3]],
  temp: [[35, 3], [36, 1], [38, 0], [39, 1], [Infinity, 2]],
};
/** Outside these limits a value is a recording error, not an illness. */
export const POSSIBLE: Record<Vital, [number, number]> = {
  resp: [3, 70], spo2: [50, 100], sbp: [40, 280], pulse: [20, 250], temp: [28, 43],
};
export const VITAL_TEXT: Record<Vital, (v: number) => string> = {
  resp: (v) => `Breathing rate ${v} a minute`,
  spo2: (v) => `Oxygen saturation ${v}%`,
  sbp: (v) => `Systolic pressure ${v} mmHg`,
  pulse: (v) => `Pulse ${v} a minute`,
  temp: (v) => `Temperature ${v.toFixed(1)} °C`,
};
export const VITAL_NAME: Record<Vital, string> = {
  resp: 'breathing rate', spo2: 'oxygen saturation', sbp: 'blood pressure', pulse: 'pulse', temp: 'temperature',
};

/** The value when it is there and possible, else null. */
export function usable(f: TriageFacts, v: Vital): number | null {
  const value = f[v];
  const [min, max] = POSSIBLE[v];
  return value !== null && value >= min && value <= max ? value : null;
}

/** Points of one vital sign, 0 to 3; a value that is missing or impossible gives none. */
export function points(f: TriageFacts, v: Vital): number {
  const value = usable(f, v);
  return value === null ? 0 : BANDS[v].find(([top]) => value <= top)![1];
}

/** How the note about a value outside POSSIBLE begins. */
export const IMPOSSIBLE = 'Impossible';

export interface RuleCheck {
  total: number;
  /** In plain words, why the rules demand a warning: a high total, or a stopped heart or breathing. */
  flags: string[];
  /** Single dangerous values. Alone they are a note, not a warning: docs/triage.md has the measurement behind that. */
  dangers: string[];
  /** Vital signs to measure again. */
  problems: string[];
  /** The least urgent level the rules allow; null when nothing is flagged. */
  atLeast: 1 | 2 | null;
}

export function checkRules(f: TriageFacts): RuleCheck {
  const flags: string[] = [];
  const dangers: string[] = [];
  const problems: string[] = [];
  let total = 0;
  for (const v of VITALS) {
    const p = points(f, v);
    total += p;
    if (p === 3) dangers.push(VITAL_TEXT[v](f[v]!));
    if (f[v] === null) problems.push(`No ${VITAL_NAME[v]}`);
    else if (usable(f, v) === null) problems.push(`${IMPOSSIBLE} ${VITAL_NAME[v]}: ${f[v]}`);
  }
  if (total >= 7) flags.push(`Early warning score ${total}, and 7 or more is an emergency`);
  const collapsed = f.reasons.some((r) => LIFE_THREATENING.includes(r));
  if (collapsed) flags.unshift('Unconscious, or breathing or heart had stopped');
  return { total, flags, dangers, problems, atLeast: collapsed ? 1 : flags.length > 0 ? 2 : null };
}

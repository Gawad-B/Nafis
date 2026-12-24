// The AI's second reading: the fixed rules first, then one small logistic regression. Plain arithmetic with weights
// from model.json, so every reading can be repeated by hand and explained.
//
// Five versions of the model exist. Each was trained without one fifth of the real hospitals, and a patient is always
// read by the version that never saw their hospital. So what the screens show is an honest test, not a memory.
import { COMPLAINTS, inGroup, reasonLabel, VITALS, type TriageFacts } from './facts';
import trained from './model.json' with { type: 'json' };
import { checkRules, points, usable, VITAL_TEXT } from './rules';

export const FOLDS = 5;
export const FEATURES: string[] = [
  ...VITALS.map((v) => `points_${v}`), 'age', 'ambulance', 'shock', 'conditions', ...COMPLAINTS.map((c) => `reason_${c}`),
];

export interface ModelVersion {
  intercept: number;
  weights: number[];
  /** Average of each input in the training visits: reasons are told against this average patient. */
  means: number[];
  /** From this risk on the AI warns. */
  warnFrom: number;
}

export type AiState = 'warning' | 'unsure' | 'quiet' | 'unreadable';
export interface Reading {
  state: AiState;
  /** The most urgent level the AI argues for: 1 or 2 with a warning, else null. It never argues for less urgency. */
  level: 1 | 2 | null;
  /** Chance of intensive care or death, 0..1; null when too little was measured. */
  risk: number | null;
  reasons: string[];
  /** True when a fixed safety rule was broken, not only a learned risk. */
  redFlag: boolean;
  problems: string[];
}

/** One patient as numbers, in the order of FEATURES. */
export function features(f: TriageFacts): number[] {
  const pulse = usable(f, 'pulse');
  const sbp = usable(f, 'sbp');
  return [
    ...VITALS.map((v) => points(f, v)),
    f.age / 10,
    f.ambulance ? 1 : 0,
    // Pulse divided by systolic pressure; 0.65 is an ordinary value, used when one of them is missing.
    pulse !== null && sbp !== null ? Math.min(pulse / sbp, 2) : 0.65,
    Math.min(f.conditions, 5),
    ...COMPLAINTS.map((c) => (f.reasons.some((r) => inGroup(r, c)) ? 1 : 0)),
  ];
}

export function riskOf(m: Pick<ModelVersion, 'intercept' | 'weights'>, x: number[]): number {
  return 1 / (1 + Math.exp(-m.weights.reduce((sum, w, i) => sum + w * x[i], m.intercept)));
}

/** The inputs that raise this patient's risk most, compared with the average patient. */
function reasonsFor(m: ModelVersion, f: TriageFacts, x: number[]): string[] {
  return FEATURES
    .map((name, i) => ({ name, push: m.weights[i] * (x[i] - m.means[i]) }))
    .filter((r) => r.push >= 0.1)
    .sort((a, b) => b.push - a.push)
    .map(({ name }) => describe(name, f))
    .filter((text): text is string => text !== null)
    .slice(0, 4);
}

function describe(name: string, f: TriageFacts): string | null {
  if (name.startsWith('points_')) {
    const v = VITALS.find((vital) => name === `points_${vital}`)!;
    return f[v] === null ? null : VITAL_TEXT[v](f[v]);
  }
  if (name.startsWith('reason_')) {
    const group = COMPLAINTS.find((c) => name === `reason_${c}`)!;
    const code = f.reasons.find((r) => inGroup(r, group));
    return code === undefined ? null : reasonLabel(code);
  }
  if (name === 'age') return `Age ${f.age}`;
  if (name === 'ambulance') return f.ambulance ? 'Came by ambulance' : null;
  if (name === 'conditions') return `${f.conditions} long-term condition${f.conditions === 1 ? '' : 's'}`;
  return usable(f, 'pulse') !== null && usable(f, 'sbp') !== null ? 'Pulse high for the blood pressure' : null;
}

export const VERSIONS = trained.versions as ModelVersion[];

/** Reads one patient. `fold` is the group of the patient's real hospital, which picks the version that never saw it. */
export function readPatient(f: TriageFacts, fold: number, versions: ModelVersion[] = VERSIONS): Reading {
  const rule = checkRules(f);
  // What the values that are there show still counts; without that the AI admits that it cannot tell.
  if (rule.problems.length >= 2 && rule.atLeast === null && rule.dangers.length === 0) {
    return { state: 'unreadable', level: null, risk: null, reasons: [], redFlag: false, problems: rule.problems };
  }
  const m = versions[fold];
  const x = features(f);
  const risk = riskOf(m, x);
  const fixed = [...rule.flags, ...rule.dangers];
  const learned = reasonsFor(m, f, x).filter((r) => !fixed.includes(r));
  const base = { risk, reasons: [...fixed, ...learned].slice(0, 5), redFlag: rule.flags.length > 0, problems: rule.problems };
  if (rule.atLeast !== null) return { ...base, state: 'warning', level: rule.atLeast };
  if (risk >= m.warnFrom) return { ...base, state: 'warning', level: 2 };
  // A dangerous value, or half of the warning risk: not enough to interrupt anybody, too much to call the patient safe.
  return { ...base, state: rule.dangers.length > 0 || risk >= m.warnFrom / 2 ? 'unsure' : 'quiet', level: null };
}

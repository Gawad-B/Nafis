// Trains the five versions of the model, and tests them on the hospitals they never saw.
import { makeRng } from '../rng';
import type { TriageFacts } from './facts';
import { features, FOLDS, readPatient, riskOf, type ModelVersion } from './model';
import { checkRules } from './rules';

export interface StudyVisit {
  facts: TriageFacts;
  sex: 'F' | 'M';
  fold: number;
  hospital: number;
  /** The level the real nurse gave; null when that hospital did not triage or did not write it down. */
  nurse: number | null;
  /** Intensive care or death. */
  critical: boolean;
  admitted: boolean;
}

/** How strongly the weights are held back (ridge). Any value from 10 to 300 gives the same result to two digits. */
const PENALTY = 100;
/** The learned part may interrupt at most this share of the patients whom the nurse called level 3, 4 or 5. */
export const WARN_SHARE = 0.05;

/** Solves a x = b for a symmetric positive definite matrix, by elimination. */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const f = m[j][i] / m[i][i];
      for (let k = i; k <= n; k++) m[j][k] -= f * m[i][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = m[i][n];
    for (let k = i + 1; k < n; k++) sum -= m[i][k] * x[k];
    x[i] = sum / m[i][i];
  }
  return x;
}

export const quantileOf = (values: number[], q: number): number => {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};

/** Logistic regression with a ridge penalty on standardised inputs, by Newton's method. */
export function fit(x: number[][], y: number[], penalty = PENALTY): { intercept: number; weights: number[]; means: number[] } {
  const n = x.length;
  const p = x[0].length;
  const means = Array.from({ length: p }, (_, j) => x.reduce((s, r) => s + r[j], 0) / n);
  const sds = means.map((m, j) => Math.sqrt(x.reduce((s, r) => s + (r[j] - m) ** 2, 0) / n) || 1);
  const z = x.map((r) => [1, ...r.map((v, j) => (v - means[j]) / sds[j])]);
  let beta = new Array<number>(p + 1).fill(0);
  for (let step = 0; step < 50; step++) {
    const gradient = beta.map((b, j) => (j === 0 ? 0 : -penalty * b));
    const curvature = beta.map((_, j) => beta.map((__, k) => (j === k && j > 0 ? penalty : 0)));
    z.forEach((row, i) => {
      const q = 1 / (1 + Math.exp(-row.reduce((s, v, j) => s + v * beta[j], 0)));
      const w = q * (1 - q);
      for (let j = 0; j <= p; j++) {
        gradient[j] += row[j] * (y[i] - q);
        for (let k = 0; k <= p; k++) curvature[j][k] += w * row[j] * row[k];
      }
    });
    const move = solve(curvature, gradient);
    beta = beta.map((b, j) => b + move[j]);
    if (Math.max(...move.map(Math.abs)) < 1e-9) break;
  }
  const weights = means.map((_, j) => beta[j + 1] / sds[j]);
  return { weights, means, intercept: beta[0] - weights.reduce((s, w, j) => s + w * means[j], 0) };
}

const round = (v: number, digits = 6): number => Number(v.toFixed(digits));

/** Version i is trained on every hospital outside group i. */
export function trainVersions(visits: StudyVisit[]): ModelVersion[] {
  return Array.from({ length: FOLDS }, (_, fold) => {
    const own = visits.filter((v) => v.fold !== fold);
    const x = own.map((v) => features(v.facts));
    const m = fit(x, own.map((v) => (v.critical ? 1 : 0)));
    // Patients in a clear emergency are warned about by the fixed rules, whatever the model says.
    const low = own.flatMap((v, i) =>
      (v.nurse !== null && v.nurse >= 3 && checkRules(v.facts).atLeast === null ? [riskOf(m, x[i])] : []));
    return {
      intercept: round(m.intercept), weights: m.weights.map((w) => round(w)), means: m.means.map((v) => round(v)),
      warnFrom: round(quantileOf(low, 1 - WARN_SHARE)),
    };
  });
}

// ---------- The test ----------

/** Chance that a critical patient scores higher than another one; ties count half. */
export function auc(scores: number[], critical: boolean[]): number {
  const order = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  let rankSum = 0;
  let positives = 0;
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j < order.length && scores[order[j]] === scores[order[i]]) j++;
    const rank = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) {
      if (critical[order[k]]) {
        rankSum += rank;
        positives++;
      }
    }
    i = j;
  }
  const negatives = order.length - positives;
  return (rankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

export interface Estimate { value: number; lo: number; hi: number }

interface Scored extends StudyVisit {
  risk: number; news: number; warned: boolean; redFlag: boolean; unsure: boolean; unreadable: boolean;
}

export function score(visits: StudyVisit[], versions: ModelVersion[]): Scored[] {
  return visits.map((v) => {
    const r = readPatient(v.facts, v.fold, versions);
    return {
      ...v, risk: riskOf(versions[v.fold], features(v.facts)), news: checkRules(v.facts).total,
      warned: r.state === 'warning', redFlag: r.redFlag, unsure: r.state === 'unsure', unreadable: r.state === 'unreadable',
    };
  });
}

const share = <T>(list: T[], test: (v: T) => boolean): number =>
  (list.length > 0 ? list.filter(test).length / list.length : 0);

/** 95% interval by drawing whole hospitals again and again, since patients of one hospital resemble each other. */
function interval(rows: Scored[], statistic: (rows: Scored[]) => number, repeats: number): Estimate {
  const byHospital = new Map<number, Scored[]>();
  for (const r of rows) byHospital.set(r.hospital, [...(byHospital.get(r.hospital) ?? []), r]);
  const groups = [...byHospital.values()];
  const rng = makeRng(412);
  const values = Array.from({ length: repeats }, () => statistic(groups.flatMap(() => rng.pick(groups))));
  return {
    value: round(statistic(rows), 4), lo: round(quantileOf(values, 0.025), 4), hi: round(quantileOf(values, 0.975), 4),
  };
}

export interface Evaluation {
  visits: number;
  hospitals: number;
  critical: number;
  /** Visits with a level from a real nurse: all that follows is about these. */
  triaged: { visits: number; critical: number };
  auc: { ai: Estimate; earlyWarningScore: Estimate; nurse: Estimate };
  /** Critical patients whom the nurse called level 3, 4 or 5; and what is left when every warning is accepted. */
  missed: { nurse: Estimate; withAi: Estimate; nurseCount: number; caught: number };
  /** Patients who were not critical and were called level 1 or 2. */
  overcalled: { nurse: Estimate; withAi: Estimate };
  /** Of the patients whom the nurse called level 3 to 5. */
  warnings: {
    count: number; shareOfLow: number; shareOfAll: number;
    critical: number; admitted: number; redFlags: number; unsure: number; unreadable: number;
    /** Of all readings, whatever the nurse said: what the live watch expects to see. */
    shareWarned: number;
  };
  byNurseLevel: { level: number; visits: number; critical: number; admitted: number; warned: number }[];
  byGroup: { group: string; critical: number; nurseMissed: number; withAiMissed: number }[];
  /** Ten equal groups by risk: what the AI expected and what happened. */
  calibration: { expected: number; happened: number; visits: number }[];
  /** What another warning threshold would do among the patients called level 3 to 5. */
  tradeOff: { share: number; caught: number; warnings: number }[];
}

export function evaluate(visits: StudyVisit[], versions: ModelVersion[], repeats = 1000): Evaluation {
  const all = score(visits, versions);
  const rows = all.filter((r) => r.nurse !== null);
  const low = rows.filter((r) => r.nurse! >= 3);
  const lowCritical = low.filter((r) => r.critical);
  const urgent = (r: Scored, ai: boolean): boolean => r.nurse! <= 2 || (ai && r.warned);
  const missed = (ai: boolean) => (list: Scored[]): number => share(list.filter((r) => r.critical), (r) => !urgent(r, ai));
  const over = (ai: boolean) => (list: Scored[]): number => share(list.filter((r) => !r.critical), (r) => urgent(r, ai));
  const by = (of: (r: Scored) => number) => (list: Scored[]): number => auc(list.map(of), list.map((r) => r.critical));
  const warned = low.filter((r) => r.warned);
  const count = (list: Scored[], test: (r: Scored) => boolean): number => list.filter(test).length;

  const byRisk = [...rows].sort((a, b) => a.risk - b.risk);
  const tenth = (i: number): number => Math.floor((i * byRisk.length) / 10);
  // The fixed rules come first: they warn at any threshold.
  const ordered = [...low].sort((a, b) => Number(b.redFlag) - Number(a.redFlag) || b.risk - a.risk);
  const groups: [string, (r: Scored) => boolean][] = [
    ['Women', (r) => r.sex === 'F'], ['Men', (r) => r.sex === 'M'],
    ['Age 16 to 44', (r) => r.facts.age < 45], ['Age 45 to 64', (r) => r.facts.age >= 45 && r.facts.age < 65],
    ['Age 65 to 79', (r) => r.facts.age >= 65 && r.facts.age < 80], ['Age 80 and over', (r) => r.facts.age >= 80],
  ];

  return {
    visits: all.length, hospitals: new Set(all.map((r) => r.hospital)).size, critical: count(all, (r) => r.critical),
    triaged: { visits: rows.length, critical: count(rows, (r) => r.critical) },
    auc: {
      ai: interval(rows, by((r) => r.risk), repeats), earlyWarningScore: interval(rows, by((r) => r.news), repeats),
      nurse: interval(rows, by((r) => -r.nurse!), repeats),
    },
    missed: {
      nurse: interval(rows, missed(false), repeats), withAi: interval(rows, missed(true), repeats),
      nurseCount: lowCritical.length, caught: count(lowCritical, (r) => r.warned),
    },
    overcalled: { nurse: interval(rows, over(false), repeats), withAi: interval(rows, over(true), repeats) },
    warnings: {
      count: warned.length, shareOfLow: round(warned.length / low.length, 4), shareOfAll: round(warned.length / rows.length, 4),
      critical: count(warned, (r) => r.critical), admitted: count(warned, (r) => r.admitted),
      redFlags: count(warned, (r) => r.redFlag), unsure: count(low, (r) => r.unsure),
      unreadable: count(low, (r) => r.unreadable), shareWarned: round(share(all, (r) => r.warned), 4),
    },
    byNurseLevel: [1, 2, 3, 4, 5].map((level) => {
      const own = rows.filter((r) => r.nurse === level);
      return {
        level, visits: own.length, critical: count(own, (r) => r.critical), admitted: count(own, (r) => r.admitted),
        warned: count(own, (r) => r.warned),
      };
    }),
    byGroup: groups.map(([group, test]) => {
      const own = rows.filter((r) => r.critical && test(r));
      return {
        group, critical: own.length, nurseMissed: count(own, (r) => !urgent(r, false)), withAiMissed: count(own, (r) => !urgent(r, true)),
      };
    }),
    calibration: Array.from({ length: 10 }, (_, i) => {
      const part = byRisk.slice(tenth(i), tenth(i + 1));
      return {
        expected: round(part.reduce((s, r) => s + r.risk, 0) / part.length, 4),
        happened: round(share(part, (r) => r.critical), 4), visits: part.length,
      };
    }),
    tradeOff: [0.01, 0.02, 0.03, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4].map((s) => {
      const part = ordered.slice(0, Math.round(s * ordered.length));
      return { share: s, warnings: part.length, caught: round(count(part, (r) => r.critical) / lowCritical.length, 4) };
    }),
  };
}

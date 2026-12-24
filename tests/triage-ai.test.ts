// The triage AI: fixed rules, the trained model, and that the numbers in the repository come from the real file.
import { describe, expect, it } from 'vitest';
import type { TriageFacts } from '../src/core/triage/facts';
import { mainReason, toCelsius } from '../src/core/triage/facts';
import evaluation from '../src/core/triage/evaluation.json' with { type: 'json' };
import { FEATURES, features, FOLDS, readPatient, riskOf, VERSIONS } from '../src/core/triage/model';
import { checkRules, points } from '../src/core/triage/rules';
import { auc, evaluate, trainVersions } from '../src/core/triage/train';
import { foldOf } from '../src/etl/nhamcs-triage';
import { studyVisits } from '../src/etl/study-visits';

const healthy: TriageFacts = {
  age: 30, ambulance: false, resp: 16, spo2: 98, sbp: 125, pulse: 75, temp: 36.8, pain: 2, conditions: 0, reasons: [1900],
};
const visits = studyVisits();
const versions = trainVersions(visits);

describe('fixed rules', () => {
  it('give the points of the published early warning score at the edges of its bands', () => {
    const at = (patch: Partial<TriageFacts>, v: Parameters<typeof points>[1]) => points({ ...healthy, ...patch }, v);
    expect([8, 9, 11, 12, 20, 21, 24, 25].map((resp) => at({ resp }, 'resp'))).toEqual([3, 1, 1, 0, 0, 2, 2, 3]);
    expect([91, 92, 93, 94, 95, 96].map((spo2) => at({ spo2 }, 'spo2'))).toEqual([3, 2, 2, 1, 1, 0]);
    expect([90, 91, 100, 101, 110, 111, 219, 220].map((sbp) => at({ sbp }, 'sbp'))).toEqual([3, 2, 2, 1, 1, 0, 0, 3]);
    expect([40, 41, 50, 51, 90, 91, 110, 111, 130, 131].map((pulse) => at({ pulse }, 'pulse'))).toEqual([3, 1, 1, 0, 0, 1, 1, 2, 2, 3]);
    expect([35, 35.1, 36, 36.1, 38, 38.1, 39, 39.1].map((temp) => at({ temp }, 'temp'))).toEqual([3, 1, 1, 0, 0, 1, 1, 2]);
  });

  it('warn from 7 points and for a collapse, and only note a single dangerous value', () => {
    expect(checkRules(healthy)).toMatchObject({ total: 0, flags: [], dangers: [], problems: [], atLeast: null });
    expect(checkRules({ ...healthy, spo2: 88 })).toMatchObject({ total: 3, flags: [], atLeast: null });
    expect(checkRules({ ...healthy, spo2: 88 }).dangers).toHaveLength(1);
    expect(checkRules({ ...healthy, spo2: 88, resp: 26, pulse: 95 })).toMatchObject({ total: 7, atLeast: 2 });
    expect(checkRules({ ...healthy, reasons: [5840] }).atLeast).toBe(1);
  });

  it('take a value that cannot be right for a fault, not for an illness', () => {
    const f = { ...healthy, temp: 98.6 };
    expect(points(f, 'temp')).toBe(0);
    expect(checkRules(f).problems).toEqual(['Impossible temperature: 98.6']);
  });
});

describe('a reading', () => {
  it('stays quiet about a healthy adult, warns about a very ill one, and names reasons', () => {
    expect(readPatient(healthy, 0)).toMatchObject({ state: 'quiet', level: null });
    const ill = readPatient({ ...healthy, age: 82, ambulance: true, resp: 28, spo2: 87, sbp: 92, pulse: 118, conditions: 4, reasons: [1415] }, 0);
    expect(ill).toMatchObject({ state: 'warning', level: 2, redFlag: true });
    expect(ill.risk).toBeGreaterThan(0.2);
    expect(ill.reasons.length).toBeGreaterThan(2);
  });

  it('says that it cannot tell when too little was measured', () => {
    expect(readPatient({ ...healthy, resp: null, spo2: null, sbp: null }, 0)).toMatchObject({ state: 'unreadable', risk: null, level: null });
  });

  it('never argues for less urgency than level 2', () => {
    for (const v of visits.slice(0, 3000)) expect([null, 1, 2]).toContain(readPatient(v.facts, v.fold).level);
  });

  it('can be repeated by hand from the weights in the file', () => {
    const m = VERSIONS[2];
    const x = features(healthy);
    expect(x).toHaveLength(FEATURES.length);
    const sum = m.intercept + x.reduce((s, v, i) => s + v * m.weights[i], 0);
    expect(readPatient(healthy, 2).risk).toBeCloseTo(1 / (1 + Math.exp(-sum)), 12);
  });
});

describe('training and test', () => {
  it('comes out of the real file exactly as it is stored', () => {
    expect(visits).toHaveLength(12990);
    expect(versions).toHaveLength(FOLDS);
    versions.forEach((v, k) => {
      expect(v.intercept).toBeCloseTo(VERSIONS[k].intercept, 9);
      v.weights.forEach((w, i) => expect(w).toBeCloseTo(VERSIONS[k].weights[i], 9));
      expect(v.warnFrom).toBeCloseTo(VERSIONS[k].warnFrom, 9);
    });
    // Through JSON, as it is stored.
    expect(JSON.parse(JSON.stringify(evaluate(visits, versions)))).toEqual(evaluation);
    // Trains five versions and draws a thousand samples of hospitals: seconds of work, more beside other tests.
  }, 30_000);

  it('keeps every patient away from the version that knows their hospital', () => {
    const folds = new Map<number, Set<number>>();
    for (const v of visits) folds.set(v.hospital, (folds.get(v.hospital) ?? new Set()).add(v.fold));
    expect([...folds.values()].every((s) => s.size === 1)).toBe(true);
    expect([...folds].every(([hospital, s]) => s.has(foldOf(hospital)))).toBe(true);
    // Another outcome in the hospitals of group 3 changes every version except number 3.
    const changed = trainVersions(visits.map((v) => (v.fold === 3 ? { ...v, critical: !v.critical } : v)));
    changed.forEach((v, k) => {
      if (k === 3) expect(v.weights).toEqual(versions[3].weights);
      else expect(v.weights).not.toEqual(versions[k].weights);
    });
  });

  it('counts the area under the curve like a direct count of pairs', () => {
    const some = visits.filter((v, i) => v.critical || i % 40 === 0).slice(0, 400);
    const score = some.map((v) => Math.round(50 * riskOf(VERSIONS[v.fold], features(v.facts))));
    let wins = 0;
    let pairs = 0;
    some.forEach((a, i) => some.forEach((b, j) => {
      if (!a.critical || b.critical) return;
      pairs += 1;
      wins += score[i] > score[j] ? 1 : score[i] === score[j] ? 0.5 : 0;
    }));
    expect(auc(score, some.map((v) => v.critical))).toBeCloseTo(wins / pairs, 9);
  });
});

it('reads units and codes', () => {
  expect(toCelsius(98.6)).toBe(37);
  expect(mainReason({ reasons: [] })).toBe('Reason not recorded');
  expect(mainReason({ reasons: [1050] })).toMatch(/chest pain/i);
});

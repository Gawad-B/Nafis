import { describe, expect, it } from 'vitest';
import { generateCases, prepareVisits } from '../src/core/cases';
import type { SourceVisit } from '../src/core/cases';

const visit = (id: number, over: Partial<SourceVisit> = {}): SourceVisit => ({
  id, weekday: id % 7, arrivalMinute: (id % 24) * 60 + 5, waitMin: 20, lovMin: 200, boardedMin: null, losDays: null,
  acuity: 3, age: 30, sex: id % 2 ? 'F' : 'M', admitted: false, admitUnit: null, diagnosis: 'R07-',
  ventilator: false, weight: 1, ...over,
});
const admitted = (id: number, over: Partial<SourceVisit> = {}): SourceVisit =>
  visit(id, { admitted: true, admitUnit: 6, boardedMin: 90, losDays: 3, lovMin: 400, ...over });

const rows = Array.from({ length: 168 * 2 }, (_, i) =>
  i % 8 === 0 ? admitted(i, { admitUnit: i % 16 === 0 ? 1 : 6, diagnosis: 'I214' }) : visit(i));
const visits = prepareVisits(rows, 1);
const options = { days: 70, perDay: 121, seed: 5, icuShare: 0.388 };

describe('prepareVisits', () => {
  it('drops under-16s and imputes from the same group only', () => {
    const out = prepareVisits([
      visit(1, { age: 15 }),
      visit(2, { age: 30, waitMin: 11 }),
      visit(3, { age: 40, waitMin: null }),
      visit(4, { age: 70, waitMin: 99 }),
      admitted(5, { age: 30, waitMin: 55, losDays: 7, boardedMin: 33, acuity: 1 }),
      admitted(6, { age: 20, waitMin: null, losDays: null, boardedMin: null, acuity: null, lovMin: null }),
    ], 3);
    expect(out.map((v) => v.id)).toEqual([2, 3, 4, 5, 6]);
    expect(out[1].waitMin).toBe(11);
    expect(out[1].imputed).toEqual({ wait: true, lov: false, boarded: false, los: false, acuity: false });
    expect(out[4]).toMatchObject({ waitMin: 55, losDays: 7, boardedMin: 33, acuity: 1, lovMin: 400 });
    expect(out[4].imputed).toEqual({ wait: true, lov: true, boarded: true, los: true, acuity: true });
    expect(out[0].imputed.boarded).toBe(false);
  });
});

describe('generateCases', () => {
  const cases = generateCases(visits, options);

  it('is decided by the seed', () => {
    expect(generateCases(visits, options)).toEqual(cases);
    expect(generateCases(visits, { ...options, seed: 6 })).not.toEqual(cases);
  });

  it('averages perDay arrivals', () => {
    expect(Math.abs(cases.length / 70 - 121)).toBeLessThan(3);
  });

  it('follows the weighted hour profile', () => {
    // Hour 3 has weight 9 of 10, hour 15 has 1 of 10.
    const two = prepareVisits([
      visit(1, { weekday: 0, arrivalMinute: 185, weight: 9 }),
      visit(2, { weekday: 0, arrivalMinute: 900, weight: 1 }),
    ], 1);
    const out = generateCases(two, { ...options, days: 140 });
    const early = out.filter((c) => c.sourceId === 1);
    expect(early.length / out.length).toBeCloseTo(0.9, 1);
    for (const c of early) expect(Math.floor((c.case.arrivalMin % 1440) / 60)).toBe(3);
    // All weight is on Sundays.
    for (const c of out) expect(Math.floor(c.case.arrivalMin / 1440) % 7).toBe(0);
    expect(Math.abs(out.length / 140 - 121)).toBeLessThan(5);
  });

  it('keeps integers, ordering and phase rules', () => {
    let previous = 0;
    cases.forEach(({ case: c }, i) => {
      expect(c.id).toBe(i + 1);
      expect(c.arrivalMin).toBeGreaterThanOrEqual(previous);
      previous = c.arrivalMin;
      expect(c.roomedMin).toBeGreaterThanOrEqual(c.arrivalMin);
      expect(c.roomedMin).toBeLessThanOrEqual(c.edEndMin);
      for (const n of [c.arrivalMin, c.roomedMin, c.edEndMin, ...c.phases.map((p) => p.minutes)]) {
        expect(Number.isInteger(n)).toBe(true);
      }
    });
    const icu = cases.find((c) => c.case.phases.length === 2)!.case;
    expect(icu.phases.map((p) => p.unit)).toEqual(['ICU', 'SDU']);
    const total = icu.phases[0].minutes + icu.phases[1].minutes;
    expect(icu.phases[0].minutes).toBe(Math.round(total * 0.388));
    expect(cases.some((c) => c.case.phases.length === 0)).toBe(true);
    expect(cases.some((c) => c.case.phases.length === 1)).toBe(true);
  });

  it('never rooms a patient after they went home', () => {
    const slow = prepareVisits([visit(1, { waitMin: 500, lovMin: 100 })], 1);
    for (const { case: c } of generateCases(slow, options)) {
      expect(c.roomedMin).toBe(c.arrivalMin + 100);
      expect(c.edEndMin).toBe(c.roomedMin);
    }
  });

  it('is fast enough for experiments', () => {
    const many = prepareVisits(Array.from({ length: 16000 }, (_, i) => (i % 8 ? visit(i) : admitted(i))), 1);
    const started = performance.now();
    for (let seed = 0; seed < 90; seed++) generateCases(many, { ...options, days: 42, seed });
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

import { describe, expect, it } from 'vitest';
import {
  controlLimits, cpkUpper, dpmo, gapPct, normalCdf, normalInv, pareto, quantile, sigmaLevel,
} from '../src/core/quality';

describe('quality', () => {
  it('gives DPMO and sigma level', () => {
    expect(dpmo(35, 10_000, 5)).toBe(700);
    expect(sigmaLevel(700)).toBeCloseTo(4.69, 1);
    expect(sigmaLevel(0)).toBe(6);
    expect(sigmaLevel(1e6)).toBe(0);
    expect(dpmo(0, 0, 5)).toBe(0);
  });

  it('has a consistent normal distribution', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    for (const p of [0.001, 0.2, 0.5, 0.9, 0.999]) expect(normalCdf(normalInv(p))).toBeCloseTo(p, 5);
  });

  it('draws control limits from moving ranges', () => {
    const c = controlLimits([10, 12, 11, 13]);
    expect(c.centre).toBe(11.5);
    expect(c.sd).toBeCloseTo(5 / 3 / 1.128);
    expect(c.ucl - c.centre).toBeCloseTo(3 * c.sd);
    expect(c.centre - c.lcl).toBeCloseTo(3 * c.sd);
    expect(controlLimits([4]).sd).toBe(0);
  });

  it('gives Cpk, Pareto, gap and quantiles', () => {
    expect(cpkUpper(30, 10, 60)).toBe(1);
    expect(cpkUpper(30, 0, 60)).toBe(0);
    expect(pareto({ b: 1, a: 3 })).toEqual([{ cause: 'a', count: 3, cumulative: 0.75 }, { cause: 'b', count: 1, cumulative: 1 }]);
    expect(gapPct(90, 60)).toBe(50);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 1)).toBe(4);
    expect(quantile([], 0.5)).toBe(0);
  });
});

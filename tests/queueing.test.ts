import { describe, expect, it } from 'vitest';
import { mmc } from '../src/core/queueing';

describe('mmc', () => {
  it('matches the worked example', () => {
    const q = mmc(10, 5, 3);
    expect(q.rho).toBeCloseTo(2 / 3);
    expect(q.p0).toBeCloseTo(1 / 9);
    expect(q.lq).toBeCloseTo(8 / 9);
    expect(q.wq * 60).toBeCloseTo(5.33, 2);
    expect(q.w).toBeCloseTo(0.2889, 4);
  });

  it('is infinite when unstable', () => {
    expect(mmc(15, 5, 3)).toMatchObject({ rho: 1, lq: Infinity, wq: Infinity, w: Infinity });
  });
});

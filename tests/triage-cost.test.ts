import { describe, expect, it } from 'vitest';
import { basePrices, COST_INPUTS, costDraws, lifecycleCost, VISITS_PER_YEAR, type CostInput } from '../src/core/triage/cost';
import evaluation from '../src/core/triage/evaluation.json' with { type: 'json' };

const p = basePrices();

describe('lifecycle cost of the AI at the desk', () => {
  it('counts the patients of the real test, scaled to a year of this hospital', () => {
    const r = lifecycleCost({ ...p, faultShare: 0 }, 1);
    expect(r.avoidedPerYear).toBeCloseTo((VISITS_PER_YEAR * evaluation.warnings.critical) / evaluation.triaged.visits, 6);
    expect(r.raisedPerYear).toBeCloseTo((VISITS_PER_YEAR * evaluation.warnings.count) / evaluation.triaged.visits, 6);
  });

  it('adds up: the parts are what is spent, and nobody noticed means nothing avoided', () => {
    const r = lifecycleCost(p, 0.5);
    const annuity = [1, 2, 3, 4, 5].reduce((a, y) => a + (1 + p.discount) ** -y, 0);
    expect(r.spentPerYear * annuity).toBeCloseTo(Object.values(r.parts).reduce((a, b) => a + b, 0), 2);
    expect(r.netPerYear).toBeCloseTo(r.avoidedPerYear * p.harmShare * p.costPerHarmed - r.spentPerYear, 6);
    expect(lifecycleCost(p, 0).harmAvoidedPerYear).toBe(0);
  });

  it('gets cheaper per patient noticed when more warnings are accepted', () => {
    const cost = [0.05, 0.5, 1].map((a) => lifecycleCost(p, a).perAvoided);
    expect(cost[0]).toBeGreaterThan(cost[1]);
    expect(cost[1]).toBeGreaterThan(cost[2]);
  });

  it('gives the figures of the report', () => {
    const r = lifecycleCost(p, 0.5);
    expect(Math.round(r.avoidedPerYear)).toBe(82);
    expect(Math.round(r.perAvoided / 100) * 100).toBe(18_400);
    expect(r.netPerYear).toBeLessThan(0);
  });

  it('has a sensible range around every price, and the same draws for the same seed', () => {
    for (const k of Object.keys(COST_INPUTS) as CostInput[]) {
      const { low, value, high } = COST_INPUTS[k];
      expect(low, k).toBeLessThan(value);
      expect(value, k).toBeLessThan(high);
    }
    const [a, b] = [costDraws(0.5, 500, 1), costDraws(0.5, 500, 1)];
    expect(a).toEqual(b);
    expect(a.perAvoided[0]).toBeLessThan(a.perAvoided[1]);
  });
});

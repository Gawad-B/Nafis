import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { DEPT_FLOWS, flowMatrix, layoutCost, optimiseLayout, slotDistances, swapDelta } from '../src/core/layout';
import type { DeptCode, FlowRow, LayoutMethod } from '../src/shared/types';

const methods: LayoutMethod[] = ['local_search', 'annealing', 'genetic'];
const model = buildHospital();
const distances = slotDistances(model);
const depts = model.departments.map((d) => d.code);

describe('layout', () => {
  const flows: FlowRow[] = [
    { a: 'ICU', b: 'RAD', trips: 50 }, { a: 'ICU', b: 'ER', trips: 40 }, { a: 'RAD', b: 'ER', trips: 30 },
  ];
  const three = [[0, 10, 20], [10, 0, 15], [20, 15, 0]];

  it('solves the course example with all methods', () => {
    for (const method of methods) {
      const out = optimiseLayout({ method, start: ['ER', 'ICU', 'RAD'], flows, distances: three, seed: 1 });
      expect(out.cost).toBe(1700);
      expect(out.layout).toEqual(['RAD', 'ICU', 'ER']);
    }
  });

  it('computes swap deltas like a full recomputation', () => {
    const F = flowMatrix(depts, DEPT_FLOWS);
    const perm = depts.map((_, i) => i);
    const cost = (p: number[]) => layoutCost(p.map((i) => depts[i]), DEPT_FLOWS, distances);
    for (let s = 0; s < 12; s++) {
      for (let t = s + 1; t < 12; t++) {
        const swapped = perm.slice();
        [swapped[s], swapped[t]] = [swapped[t], swapped[s]];
        expect(swapDelta(perm, F, distances, s, t)).toBeCloseTo(cost(swapped) - cost(perm), 6);
      }
    }
  });

  const fixed: { dept: DeptCode; slots: number[] }[] = [{ dept: 'ER', slots: [0, 1, 2] }, { dept: 'OPD', slots: [0, 1, 2] }];

  it('improves the real building, keeps fixed slots and is seeded', () => {
    const startCost = layoutCost(depts, DEPT_FLOWS, distances);
    for (const method of methods) {
      const o = { method, start: depts, flows: DEPT_FLOWS, distances, fixed, seed: 7 };
      const out = optimiseLayout(o);
      expect(out.cost).toBeLessThan(startCost);
      expect([...out.layout].sort()).toEqual([...depts].sort());
      expect(out.layout.indexOf('ER')).toBeLessThan(3);
      expect(out.layout.indexOf('OPD')).toBeLessThan(3);
      expect(out.cost).toBeCloseTo(layoutCost(out.layout, DEPT_FLOWS, distances));
      expect(out.convergence.length).toBeLessThanOrEqual(200);
      expect(out.convergence.at(-1)!.best).toBeCloseTo(out.cost);
      expect(out.convergence.at(-1)!.evaluations).toBeLessThan(201_000);
      expect(optimiseLayout(o)).toEqual(out);
    }
  });

  it('repairs a start that breaks a fixed slot', () => {
    const start = [...depts].reverse();
    for (const method of methods) {
      const out = optimiseLayout({ method, start, flows: DEPT_FLOWS, distances, fixed, seed: 2 });
      expect(out.layout.indexOf('ER')).toBeLessThan(3);
      expect(out.layout.indexOf('OPD')).toBeLessThan(3);
    }
  });
});

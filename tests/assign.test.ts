import { describe, expect, it } from 'vitest';
import { plan, suggest } from '../src/core/assign/index';
import { addEdge, createGraph, minCostFlow } from '../src/core/assign/mincostflow';
import { bedCost, checkBed, occupy, copyContext, scoreRequest, type AssignContext } from '../src/core/assign/rules';
import { makeRng } from '../src/core/rng';
import type { Acuity, Policy, UnitCode } from '../src/shared/types';
import { context, request, tinyModel } from './helpers';

const bedFor = (ctx: AssignContext, policy: Policy) => new Map(suggest(ctx, policy).map((s) => [s.requestId, s.bedId]));

describe('methods', () => {
  it('priority lets an urgent patient pass an earlier one; fcfs does not', () => {
    const model = tinyModel([{ dept: 'MED', type: 'ward', beds: 1 }, { dept: 'ER', type: 'bay', beds: 1 }]);
    const ctx = context(model, [request(1, { acuity: 4 }), request(2, { acuity: 1, requestedMin: 10 })], { nowMin: 20 });
    expect(bedFor(ctx, 'fcfs').get(1)).toBe(1);
    expect(bedFor(ctx, 'priority').get(2)).toBe(1);
    expect(bedFor(ctx, 'optimiser').get(2)).toBe(1);
    const waiting = suggest(ctx, 'priority')[1];
    expect(waiting).toMatchObject({ requestId: 1, bedId: null, cost: null, blocked: {} });
  });

  it('optimiser holds the only aiir bed for the airborne patient who came second', () => {
    const model = tinyModel([{ dept: 'ICU', type: 'aiir', beds: 1 }, { dept: 'ER', type: 'bay', beds: 1 }]);
    const ctx = context(model, [request(1, { unit: 'ICU' }), request(2, { unit: 'ICU', isolation: 'airborne', requestedMin: 5 })], { nowMin: 5 });
    expect(bedFor(ctx, 'fcfs').get(1)).toBe(1);
    expect(bedFor(ctx, 'optimiser').get(2)).toBe(1);
    expect(suggest(ctx, 'optimiser')[1].blocked).toEqual({});
  });

  it('optimiser keeps a low-score patient waiting before using an off-unit bed, then gives in', () => {
    const model = tinyModel([{ dept: 'ER', type: 'bay', beds: 1 }, { dept: 'SUR', type: 'ward', beds: 1 }]);
    const fresh = context(model, [request(1, { acuity: 5 })]);
    expect(bedFor(fresh, 'priority').get(1)).toBe(2);
    expect(bedFor(fresh, 'optimiser').get(1)).toBeNull();
    expect(suggest(fresh, 'optimiser')[0].alternatives.map((a) => a.bedId)).toEqual([2]);
    expect(bedFor(context(model, [request(1, { acuity: 5 })], { nowMin: 480 }), 'optimiser').get(1)).toBe(2);
  });

  it('later placements see the sex of a shared room, over several rounds', () => {
    const model = tinyModel([{ dept: 'MED', type: 'ward', beds: 3 }, { dept: 'ER', type: 'bay', beds: 1 }]);
    const ctx = context(model, [request(1), request(2, { sex: 'M' }), request(3)]);
    for (const policy of ['fcfs', 'priority', 'optimiser'] as const) {
      const beds = bedFor(ctx, policy);
      expect(beds.get(2)).toBeNull();
      expect([beds.get(1), beds.get(3)].every((b) => b !== null)).toBe(true);
    }
    expect(suggest(ctx, 'fcfs')[1].blocked).toEqual({});
  });

  it('optimiser fills both beds of an empty home room instead of sending one patient off-unit', () => {
    const model = tinyModel([
      { dept: 'MED', type: 'ward', beds: 2 }, { dept: 'SUR', type: 'ward', beds: 2 }, { dept: 'ER', type: 'bay', beds: 1 },
    ]);
    const beds = bedFor(context(model, [request(1), request(2)]), 'optimiser');
    expect([beds.get(1), beds.get(2)].sort()).toEqual([1, 2]);
  });

  it('reports why nothing is possible', () => {
    const model = tinyModel([{ dept: 'MED', type: 'ward', beds: 2 }, { dept: 'ER', type: 'bay', beds: 1 }]);
    const ctx = context(model, [request(1, { sex: 'M' })], { occupied: { 1: 'F' } });
    expect(suggest(ctx, 'priority')[0].blocked).toEqual({ bed_unavailable: 1, sex_mismatch: 1 });
  });
});

describe('min-cost flow', () => {
  it('matches brute force on random assignment problems', () => {
    const rng = makeRng(7);
    for (let run = 0; run < 300; run++) {
      const patients = 1 + rng.int(4);
      const beds = 1 + rng.int(4);
      const capacity = [rng.int(3), rng.int(3)];
      const deptOf = Array.from({ length: beds }, () => rng.int(2));
      // Infinity: the pair is not allowed.
      const cost = Array.from({ length: patients }, () => Array.from({ length: beds }, () => (rng.next() < 0.3 ? Infinity : rng.int(100))));
      const wait = Array.from({ length: patients }, () => rng.int(100));

      const best = (p: number, taken: Set<number>, left: number[]): number => {
        if (p === patients) return 0;
        let value = wait[p] + best(p + 1, taken, left);
        for (let b = 0; b < beds; b++) {
          if (taken.has(b) || cost[p][b] === Infinity || left[deptOf[b]] === 0) continue;
          const next = [...left];
          next[deptOf[b]]--;
          value = Math.min(value, cost[p][b] + best(p + 1, new Set([...taken, b]), next));
        }
        return value;
      };

      const g = createGraph(2 + patients + beds + 2);
      cost.forEach((row, p) => {
        addEdge(g, 0, 2 + p, 1, 0);
        row.forEach((c, b) => c < Infinity && addEdge(g, 2 + p, 2 + patients + b, 1, c));
        addEdge(g, 2 + p, 1, 1, wait[p]);
      });
      deptOf.forEach((d, b) => addEdge(g, 2 + patients + b, 2 + patients + beds + d, 1, 0));
      capacity.forEach((c, d) => addEdge(g, 2 + patients + beds + d, 1, c, 0));

      expect(minCostFlow(g, 0, 1)).toEqual({ flow: patients, cost: best(0, new Set(), capacity) });
    }
  });
});

// Single rooms only, so no shared-room sex rule can arise.
const singles = tinyModel([
  ...(['MED', 'SDU', 'SUR', 'ICU', 'ISO'] as const).flatMap((dept) =>
    Array.from({ length: 12 }, () => ({ dept, type: dept === 'ISO' ? 'aiir' as const : 'single' as const, beds: 1 }))),
  { dept: 'ER', type: 'bay', beds: 1 },
]);

function randomState(seed: number, patients: number, capacity: number): AssignContext {
  const rng = makeRng(seed);
  const units: UnitCode[] = ['MED', 'SUR', 'SDU', 'ICU', 'ISO'];
  const pending = Array.from({ length: patients }, (_, i) => {
    const unit = rng.pick(units);
    const acuity = rng.pick<Acuity>([1, 2, 3, 4, 5]);
    return request(i + 1, { unit, acuity, isolation: unit === 'ISO' ? 'airborne' : 'none', requestedMin: rng.int(600) });
  });
  return context(singles, pending, { nowMin: 600, capacity });
}

/** Bed costs of the placed plus the price of keeping the others waiting; also checks joint feasibility. */
function totalCost(ctx: AssignContext, policy: Policy): number {
  const state = copyContext(ctx);
  return plan(ctx, policy).reduce((sum, { req, bedId }) => {
    if (bedId === null) return sum + 20 + scoreRequest(ctx, req).total;
    expect(checkBed(state, req, bedId)).toEqual([]);
    occupy(state, req, bedId);
    return sum + bedCost(ctx, req, bedId).total;
  }, 0);
}

describe('optimiser', () => {
  it('never costs more than priority on random states', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const ctx = randomState(seed, 1 + (seed % 25), 1 + (seed % 7));
      // Costs are rounded to hundredths inside the solver.
      expect(totalCost(ctx, 'optimiser')).toBeLessThanOrEqual(totalCost(ctx, 'priority') + 0.5);
    }
  });

  it('is fast with 40 patients and 60 free beds', () => {
    const ctx = randomState(3, 40, 1000);
    plan(ctx, 'optimiser');
    const start = performance.now();
    for (let i = 0; i < 20; i++) plan(ctx, 'optimiser');
    const ms = (performance.now() - start) / 20;
    console.log(`optimiser 40x60: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(30);
  });
});

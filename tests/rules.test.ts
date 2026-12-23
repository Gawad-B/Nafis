import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { plan, suggest } from '../src/core/assign/index';
import { addEdge, createGraph, minCostFlow } from '../src/core/assign/mincostflow';
import {
  bedCost, byScore, byWait, checkBed, copyContext, indexModel, occupiedIn, occupy, scoreRequest,
  type AssignContext, type Placement,
} from '../src/core/assign/rules';
import { makeRng } from '../src/core/rng';
import { UNIT_OPTIONS } from '../src/core/units';
import type { Acuity, BedState, BlockReason, Isolation, PendingRequest, Policy, Sex, Suggestion, UnitCode } from '../src/shared/types';
import { context, request, tinyModel } from './helpers';

// Beds: ER 1; MED 2-3 shared ward, 4 single; ICU 5 single, 6 aiir; SDU 7; PSY 8.
const model = tinyModel([
  { dept: 'ER', type: 'bay', beds: 1 },
  { dept: 'MED', type: 'ward', beds: 2 },
  { dept: 'MED', type: 'single', beds: 1 },
  { dept: 'ICU', type: 'icu', beds: 1 },
  { dept: 'ICU', type: 'aiir', beds: 1 },
  { dept: 'SDU', type: 'ward', beds: 1 },
  { dept: 'PSY', type: 'ward', beds: 1 },
]);
const check = (bedId: number, patch: Partial<PendingRequest> = {}, o: Parameters<typeof context>[2] = {}) => checkBed(context(model, [], o), request(1, patch), bedId);

describe('hard rules', () => {
  it('allows a normal placement', () => expect(check(2)).toEqual([]));
  it('needs an available bed', () => expect(check(2, {}, { occupied: { 2: 'F' } })).toContain('bed_unavailable'));
  it('keeps units apart and never uses emergency bays', () => {
    expect(check(8)).toEqual(['unit_not_allowed']);
    expect(check(1)).toContain('unit_not_allowed');
  });
  it('does not move a patient within one inpatient department', () => {
    expect(check(4, { fromDept: 'MED', fromBedId: 2 })).toEqual(['unit_not_allowed']);
  });
  it('puts airborne patients in aiir rooms', () => {
    expect(check(5, { unit: 'ICU', isolation: 'airborne' })).toEqual(['needs_aiir']);
    expect(check(6, { unit: 'ICU', isolation: 'airborne' })).toEqual([]);
  });
  it('gives contact isolation a single-bed room', () => {
    expect(check(2, { isolation: 'contact' })).toEqual(['needs_single']);
    expect(check(4, { isolation: 'contact' })).toEqual([]);
  });
  it('keeps shared rooms single-sex', () => {
    expect(check(3, {}, { occupied: { 2: 'M' } })).toEqual(['sex_mismatch']);
    expect(check(3, {}, { occupied: { 2: 'F' } })).toEqual([]);
  });
  it('respects nurse capacity', () => {
    expect(check(3, {}, { occupied: { 2: 'F' }, capacity: 1 })).toEqual(['nurse_capacity']);
  });
  it('returns every reason at once', () => {
    expect(check(3, { unit: 'PSY', isolation: 'airborne' }, { occupied: { 2: 'M', 3: 'M' }, capacity: 0 }))
      .toEqual(['bed_unavailable', 'unit_not_allowed', 'needs_aiir', 'sex_mismatch', 'nurse_capacity']);
  });
});

describe('hard rules for a transfer', () => {
  // A woman settled in bed 2 (shared medical ward); capacity counts her already.
  const transfer = (bedId: number, patch: Partial<PendingRequest> = {}, o: Parameters<typeof context>[2] = {}) =>
    checkBed(context(model, [], { occupied: { 2: 'F' }, ...o }), request(1, { fromDept: 'MED', fromBedId: 2, ...patch }), bedId, true);

  it('may stay in the department, also when that is over its nurse limit', () => {
    expect(transfer(3)).toEqual([]);
    expect(transfer(4, {}, { capacity: 1 })).toEqual([]);
    expect(transfer(4, {}, { capacity: 0 })).toEqual([]);
    expect(transfer(7, {}, { capacity: 0 })).toEqual(['nurse_capacity']);
  });
  it('keeps every other rule', () => {
    expect(transfer(2)).toEqual(['bed_unavailable']);
    expect(transfer(1)).toEqual(['unit_not_allowed']);
    expect(transfer(8)).toEqual(['unit_not_allowed']);
    expect(transfer(3, { isolation: 'contact' })).toEqual(['needs_single']);
    expect(transfer(4, { isolation: 'airborne' })).toEqual(['needs_aiir']);
    expect(transfer(3, { fromBedId: 4 }, { occupied: { 2: 'M', 4: 'F' } })).toEqual(['sex_mismatch']);
  });
});

describe('score and cost', () => {
  it('scores acuity, waiting against the target and context', () => {
    const icuQueue = request(2, { unit: 'ICU' });
    const held = request(1, { acuity: 1, fromDept: 'ICU', fromBedId: 5 });
    const ctx = context(model, [held, icuQueue], { nowMin: 30 });
    expect(scoreRequest(ctx, held)).toEqual({ acuity: 50, wait: 17.5, context: 15, total: 82.5 });
    expect(scoreRequest(ctx, request(3, { acuity: 5, isolation: 'airborne' })).context).toBe(7.5);
    expect(scoreRequest(context(model, [], { nowMin: 10000 }), request(1)).wait).toBe(35);
  });
  it('prices off-unit beds, wasted isolation rooms and distance', () => {
    const ctx = context(model, []);
    const cost = (bedId: number, patch: Partial<PendingRequest> = {}) => bedCost(ctx, request(1, patch), bedId);
    expect(cost(7).offUnit).toBe(30);
    expect(cost(6).aiir).toBe(25);
    expect(cost(6, { isolation: 'airborne' }).aiir).toBe(0);
    expect(cost(4).single).toBe(8);
    expect(cost(4, { isolation: 'contact' }).single).toBe(0);
    expect(cost(5).single).toBe(0);
    expect(cost(2).distance).toBeCloseTo(3.6);
  });
});

// ---------- The fast suggestions against the plain ones ----------
// The three methods and the explanations as they were first written: every rule asked again for every patient, and the
// textbook min-cost flow. The shortcuts in src must never change a bed, an order, a score or a count.

function plainFeasible(ctx: AssignContext, req: PendingRequest): number[] {
  return UNIT_OPTIONS[req.unit].flatMap((dept) => ctx.index.deptBeds.get(dept) ?? [])
    .filter((id) => checkBed(ctx, req, id).length === 0);
}

function plainRound(ctx: AssignContext, waiting: PendingRequest[], price: (r: PendingRequest) => number): Placement[] {
  const beds = [...ctx.index.roomBeds.values()].flatMap((ids) => {
    const free = ids.filter((id) => ctx.beds.get(id)!.status === 'available');
    return ids.length > 1 && !ids.some((id) => ctx.beds.get(id)!.status === 'occupied') ? free.slice(0, 1) : free;
  });
  const patients = waiting.map((req) => ({ req, options: beds.filter((id) => checkBed(ctx, req, id).length === 0) }))
    .filter((p) => p.options.length > 0);
  const used = [...new Set(patients.flatMap((p) => p.options))];
  const deptOf = (id: number) => ctx.index.beds.get(id)!.dept;
  const depts = [...new Set(used.map(deptOf))];
  const bedNode = (id: number) => 2 + patients.length + used.indexOf(id);
  const deptNode = (id: number) => 2 + patients.length + used.length + depts.indexOf(deptOf(id));
  const g = createGraph(2 + patients.length + used.length + depts.length);
  const choices: { req: PendingRequest; bedId: number; edge: number }[] = [];
  patients.forEach(({ req, options }, i) => {
    addEdge(g, 0, 2 + i, 1, 0);
    for (const bedId of options) {
      choices.push({ req, bedId, edge: addEdge(g, 2 + i, bedNode(bedId), 1, Math.round(bedCost(ctx, req, bedId).total * 100)) });
    }
    addEdge(g, 2 + i, 1, 1, price(req));
  });
  for (const id of used) addEdge(g, bedNode(id), deptNode(id), 1, 0);
  depts.forEach((d, k) => addEdge(g, 2 + patients.length + used.length + k, 1, Math.max(0, ctx.nurseCapacity.get(d)! - occupiedIn(ctx, d)), 0));
  minCostFlow(g, 0, 1);
  const chosen = choices.filter((c) => g.edges[c.edge ^ 1].cap > 0).map(({ req, bedId }) => ({ req, bedId }));
  const onUnit = chosen.filter((c) => deptOf(c.bedId) === c.req.unit);
  return onUnit.length > 0 ? onUnit : chosen;
}

function plainPlan(ctx: AssignContext, policy: Policy): Placement[] {
  const state = copyContext(ctx);
  const scores = new Map(ctx.pending.map((r) => [r.id, scoreRequest(ctx, r)]));
  let waiting = [...ctx.pending].sort(policy === 'fcfs' ? byWait : byScore(scores));
  if (policy !== 'optimiser') {
    return waiting.map((req) => {
      const beds = plainFeasible(state, req);
      if (policy === 'priority') beds.sort((a, b) => bedCost(state, req, a).total - bedCost(state, req, b).total || a - b);
      if (beds.length > 0) occupy(state, req, beds[0]);
      return { req, bedId: beds[0] ?? null };
    });
  }
  const placed: Placement[] = [];
  for (;;) {
    const round = plainRound(state, waiting, (r) => Math.round((20 + scores.get(r.id)!.total) * 100));
    if (round.length === 0) return [...placed, ...waiting.map((req) => ({ req, bedId: null }))];
    for (const { req, bedId } of round) occupy(state, req, bedId!);
    placed.push(...round);
    waiting = waiting.filter((r) => !round.some((p) => p.req.id === r.id));
  }
}

function plainSuggest(ctx: AssignContext, policy: Policy): Suggestion[] {
  return plainPlan(ctx, policy).map(({ req, bedId }) => {
    const alternatives = plainFeasible(ctx, req).filter((id) => id !== bedId).map((id) => ({ bedId: id, cost: bedCost(ctx, req, id) }))
      .sort((a, b) => a.cost.total - b.cost.total || a.bedId - b.bedId).slice(0, 5);
    const blocked: Partial<Record<BlockReason, number>> = {};
    for (const dept of bedId === null ? UNIT_OPTIONS[req.unit] : []) {
      for (const id of ctx.index.deptBeds.get(dept)!) for (const r of checkBed(ctx, req, id)) blocked[r] = (blocked[r] ?? 0) + 1;
    }
    const cost = bedId === null ? null : bedCost(ctx, req, bedId);
    return { requestId: req.id, bedId, policy, score: scoreRequest(ctx, req), cost, alternatives, blocked };
  });
}

const hospital = buildHospital();
const index = indexModel(hospital);

/** A legal hospital with `count` patients waiting. Few different scores, so ties are common. */
function randomHospital(seed: number, count: number): AssignContext {
  const rng = makeRng(seed);
  const free = rng.pick([0.05, 0.3, 0.8]);
  const beds = new Map<number, BedState>();
  const occupantSex = new Map<number, Sex>();
  for (const ids of index.roomBeds.values()) {
    const sex = rng.pick<Sex>(['F', 'M']);
    for (const bedId of ids) {
      const x = rng.next();
      const status = x < free ? 'available' : x < free + 0.05 ? 'cleaning' : 'occupied';
      beds.set(bedId, { bedId, status, caseId: null, sinceMin: 0, cleaningUntilMin: null });
      if (status === 'occupied') occupantSex.set(bedId, sex);
    }
  }
  const icu = [...occupantSex.keys()].filter((id) => index.beds.get(id)!.dept === 'ICU');
  const pending = Array.from({ length: count }, (_, i) => {
    const fromBedId = rng.next() < 0.05 ? icu.pop() ?? null : null;
    return request(i + 1, {
      unit: rng.pick<UnitCode>(fromBedId === null ? ['MED', 'MED', 'SUR', 'SUR', 'SDU', 'ICU', 'PSY', 'ISO'] : ['SDU', 'MED', 'SUR']),
      isolation: rng.pick<Isolation>(['none', 'none', 'none', 'none', 'contact', 'airborne']),
      sex: fromBedId === null ? rng.pick<Sex>(['F', 'M']) : occupantSex.get(fromBedId)!,
      acuity: rng.pick<Acuity>([2, 3, 4]), requestedMin: 60 * rng.int(20),
      ...(fromBedId === null ? {} : { fromBedId, fromDept: 'ICU' as const }),
    });
  });
  const ctx: AssignContext = { nowMin: 1200, model: hospital, index, beds, occupantSex, nurseCapacity: new Map(), pending };
  const slack = rng.pick([1, 4, 40]);
  for (const { code } of hospital.departments) ctx.nurseCapacity.set(code, occupiedIn(ctx, code) + rng.int(slack));
  return ctx;
}

describe('fast suggestions', () => {
  for (const policy of ['fcfs', 'priority', 'optimiser'] as const) {
    it(`${policy}: the same as the plain method on random hospitals`, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const ctx = () => randomHospital(seed, [2, 10, 40, 90][seed % 4]);
        const expected = plainSuggest(ctx(), policy);
        expect(suggest(ctx(), policy), `seed ${seed}`).toEqual(expected);
        expect(plan(ctx(), policy).map((p) => [p.req.id, p.bedId])).toEqual(expected.map((s) => [s.requestId, s.bedId]));
      }
    }, 60_000);
  }

  it('the optimiser answers 700 waiting patients quickly', () => {
    suggest(randomHospital(2, 700), 'optimiser');
    const times = [5, 8, 11].map((seed) => {
      const ctx = randomHospital(seed, 700);
      const start = performance.now();
      suggest(ctx, 'optimiser');
      return performance.now() - start;
    });
    console.log(`optimiser with 700 waiting: ${times.map((t) => t.toFixed(0)).join(', ')} ms`);
    // It took seconds before; generous here because other work may share the machine.
    expect(Math.min(...times)).toBeLessThan(1000);
  });
});

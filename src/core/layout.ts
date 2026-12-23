// Department layout as a quadratic assignment problem (QAP):
// put departments into slots so that sum(trips between two departments * distance between their slots) is small.
import type { DeptCode, FlowRow, HospitalModel, LayoutMethod, LayoutResult } from '../shared/types';
import { slotDistance } from './building';
import { deriveSeed, makeRng } from './rng';
import type { Rng } from './rng';

const flow = (a: DeptCode, b: DeptCode, trips: number): FlowRow => ({ a, b, trips });

// Daily trips (patients, staff, samples, drugs). Generated: plausible, not measured.
export const DEPT_FLOWS: FlowRow[] = [
  flow('ER', 'RAD', 60), flow('ER', 'LAB', 45), flow('ER', 'PHA', 20), flow('ER', 'MED', 14),
  flow('ER', 'SUR', 9), flow('ER', 'ICU', 8), flow('ER', 'SDU', 8), flow('ER', 'OR', 4), flow('ER', 'PSY', 3),
  flow('OR', 'SUR', 30), flow('OR', 'ICU', 12), flow('OR', 'LAB', 10), flow('OR', 'PHA', 8),
  flow('ICU', 'LAB', 35), flow('ICU', 'PHA', 18), flow('ICU', 'RAD', 15), flow('ICU', 'SDU', 7),
  flow('MED', 'LAB', 40), flow('MED', 'PHA', 35), flow('MED', 'RAD', 16),
  flow('SUR', 'PHA', 26), flow('SUR', 'LAB', 22), flow('SUR', 'RAD', 10),
  flow('SDU', 'LAB', 20), flow('SDU', 'PHA', 16), flow('SDU', 'RAD', 8),
  flow('ISO', 'LAB', 8), flow('ISO', 'PHA', 7), flow('PSY', 'PHA', 5),
  flow('OPD', 'LAB', 40), flow('OPD', 'RAD', 35), flow('OPD', 'PHA', 30),
];

export const slotDistances = (model: HospitalModel): number[][] =>
  model.slots.map((a) => model.slots.map((b) => slotDistance(a, b)));

/** layout[slot] = department. */
export function layoutCost(layout: DeptCode[], flows: FlowRow[], distances: number[][]): number {
  const slot = new Map(layout.map((dept, i) => [dept, i]));
  let cost = 0;
  for (const { a, b, trips } of flows) {
    const i = slot.get(a);
    const j = slot.get(b);
    if (i !== undefined && j !== undefined) cost += trips * distances[i][j];
  }
  return cost;
}

// Inside the search, departments are numbers 0..n-1 and perm[slot] = department.

/** Symmetric trip table for the given departments. */
export function flowMatrix(depts: DeptCode[], flows: FlowRow[]): number[][] {
  const F = depts.map(() => depts.map(() => 0));
  for (const { a, b, trips } of flows) {
    const i = depts.indexOf(a);
    const j = depts.indexOf(b);
    if (i < 0 || j < 0) continue;
    F[i][j] += trips;
    F[j][i] += trips;
  }
  return F;
}

/**
 * Change in cost when the departments in slots s and t trade places. Only pairs with one of the two
 * change (their own distance stays), so this is O(n) instead of O(n^2).
 */
export function swapDelta(perm: number[], F: number[][], D: number[][], s: number, t: number): number {
  const a = perm[s];
  const b = perm[t];
  let delta = 0;
  for (let k = 0; k < perm.length; k++) {
    if (k === s || k === t) continue;
    const c = perm[k];
    delta += (F[a][c] - F[b][c]) * (D[t][k] - D[s][k]);
  }
  return delta;
}

interface Problem { n: number; F: number[][]; D: number[][]; allowed: boolean[][]; rng: Rng }
interface Best { perm: number[]; cost: number; evaluations: number; trace: LayoutResult['convergence'] }

const BUDGET = 200_000;
const EPS = 1e-9;

const fullCost = ({ n, F, D }: Problem, perm: number[]): number => {
  let cost = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) cost += F[perm[i]][perm[j]] * D[i][j];
  return cost;
};

const swapAllowed = ({ allowed }: Problem, perm: number[], s: number, t: number): boolean =>
  s !== t && allowed[perm[s]][t] && allowed[perm[t]][s];

const swap = (perm: number[], s: number, t: number): void => {
  [perm[s], perm[t]] = [perm[t], perm[s]];
};

function offer(best: Best, perm: number[], cost: number): void {
  if (cost >= best.cost - EPS) return;
  best.cost = cost;
  best.perm = perm.slice();
  best.trace.push({ evaluations: best.evaluations, best: cost });
}

function shuffled(n: number, rng: Rng): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) swap(a, i, rng.int(i + 1));
  return a;
}

/** A random layout that respects the fixed slots, by backtracking with the most restricted department first. */
function randomLayout({ n, allowed, rng }: Problem): number[] {
  const choices = (d: number): number => allowed[d].filter(Boolean).length;
  const order = shuffled(n, rng).sort((a, b) => choices(a) - choices(b));
  const perm = new Array<number>(n).fill(-1);
  const place = (k: number): boolean => {
    if (k === n) return true;
    const dept = order[k];
    for (const slot of shuffled(n, rng)) {
      if (perm[slot] !== -1 || !allowed[dept][slot]) continue;
      perm[slot] = dept;
      if (place(k + 1)) return true;
      perm[slot] = -1;
    }
    return false;
  };
  if (!place(0)) throw new Error('The fixed slots allow no layout');
  return perm;
}

// Take the first improving swap until none is left, then restart from a random layout.
function localSearch(p: Problem, start: number[], best: Best): void {
  for (let restart = 0; restart < 500 && best.evaluations < BUDGET; restart++) {
    const perm = restart === 0 ? start.slice() : randomLayout(p);
    let cost = fullCost(p, perm);
    offer(best, perm, cost);
    let improved = true;
    while (improved && best.evaluations < BUDGET) {
      improved = false;
      for (let s = 0; s < p.n; s++) {
        for (let t = s + 1; t < p.n; t++) {
          if (!swapAllowed(p, perm, s, t)) continue;
          best.evaluations++;
          const delta = swapDelta(perm, p.F, p.D, s, t);
          if (delta >= -EPS) continue;
          swap(perm, s, t);
          cost += delta;
          improved = true;
          offer(best, perm, cost);
        }
      }
    }
  }
}

// Random swaps; a worse one is accepted with probability exp(-delta / temperature), which cools geometrically.
function annealing(p: Problem, start: number[], best: Best): void {
  const perm = start.slice();
  let cost = fullCost(p, perm);
  // Start hot enough to accept a typical bad swap (mean size of 200 random ones).
  let typical = 0;
  for (let i = 0; i < 200; i++) typical += Math.abs(swapDelta(perm, p.F, p.D, p.rng.int(p.n), p.rng.int(p.n))) / 200;
  let temperature = typical || 1;
  const cooling = Math.pow(1e-4, 1 / BUDGET); // ends at 1/10000 of the start
  for (let i = 0; i < BUDGET; i++, temperature *= cooling) {
    const s = p.rng.int(p.n);
    const t = p.rng.int(p.n);
    if (!swapAllowed(p, perm, s, t)) continue;
    best.evaluations++;
    const delta = swapDelta(perm, p.F, p.D, s, t);
    if (delta > 0 && p.rng.next() >= Math.exp(-delta / temperature)) continue;
    swap(perm, s, t);
    cost += delta;
    offer(best, perm, cost);
  }
}

/**
 * Cycle crossover: positions are split into cycles and each cycle is copied whole from one parent.
 * The child is always a permutation, and every department sits where one of its parents had it,
 * so fixed slots stay respected without any repair.
 */
function cycleCrossover(a: number[], b: number[], rng: Rng): number[] {
  const slotInA = new Array<number>(a.length);
  a.forEach((dept, slot) => { slotInA[dept] = slot; });
  const child = new Array<number>(a.length).fill(-1);
  for (let first = 0; first < a.length; first++) {
    if (child[first] !== -1) continue;
    const parent = rng.next() < 0.5 ? a : b;
    for (let s = first; child[s] === -1; s = slotInA[b[s]]) child[s] = parent[s];
  }
  return child;
}

function genetic(p: Problem, start: number[], best: Best): void {
  const SIZE = 60;
  const ELITE = 4;
  const member = (perm: number[]) => {
    best.evaluations++;
    const cost = fullCost(p, perm);
    offer(best, perm, cost);
    return { perm, cost };
  };
  let population = Array.from({ length: SIZE }, (_, i) => member(i === 0 ? start.slice() : randomLayout(p)));
  // Tournament of three: the cheapest of three random members becomes a parent.
  const parent = (): number[] => {
    let winner = p.rng.pick(population);
    for (let i = 0; i < 2; i++) {
      const rival = p.rng.pick(population);
      if (rival.cost < winner.cost) winner = rival;
    }
    return winner.perm;
  };
  for (let generation = 0; generation < 2000 && best.evaluations < BUDGET; generation++) {
    population.sort((a, b) => a.cost - b.cost);
    const next = population.slice(0, ELITE);
    while (next.length < SIZE) {
      const child = member(cycleCrossover(parent(), parent(), p.rng));
      // Mutation: one or two swaps, keeping a swap only if it is allowed.
      for (let m = p.rng.int(3); m > 0; m--) {
        const s = p.rng.int(p.n);
        const t = p.rng.int(p.n);
        if (!swapAllowed(p, child.perm, s, t)) continue;
        best.evaluations++;
        child.cost += swapDelta(child.perm, p.F, p.D, s, t);
        swap(child.perm, s, t);
        offer(best, child.perm, child.cost);
      }
      next.push(child);
    }
    population = next;
  }
}

const METHODS: Record<LayoutMethod, (p: Problem, start: number[], best: Best) => void> = {
  local_search: localSearch,
  annealing,
  genetic,
};

// Keep the plot small: at most `max` points, always with the first and the last.
function thin<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  return Array.from({ length: max }, (_, i) => points[Math.round((i * (points.length - 1)) / (max - 1))]);
}

export function optimiseLayout(o: {
  method: LayoutMethod;
  start: DeptCode[];
  flows: FlowRow[];
  distances: number[][];
  fixed?: { dept: DeptCode; slots: number[] }[];
  seed: number;
}): LayoutResult {
  const n = o.start.length;
  const allowed = o.start.map((dept) => {
    const rule = o.fixed?.find((f) => f.dept === dept);
    return Array.from({ length: n }, (_, slot) => !rule || rule.slots.includes(slot));
  });
  const p: Problem = {
    n, F: flowMatrix(o.start, o.flows), D: o.distances, allowed,
    rng: makeRng(deriveSeed(o.seed, o.method)),
  };
  // In the search, department i starts in slot i. A start that breaks a fixed slot is replaced.
  let start = o.start.map((_, i) => i);
  if (!start.every((dept, slot) => allowed[dept][slot])) start = randomLayout(p);

  const first = fullCost(p, start);
  const best: Best = { perm: start.slice(), cost: first, evaluations: 0, trace: [{ evaluations: 0, best: first }] };
  METHODS[o.method](p, start, best);
  best.trace.push({ evaluations: best.evaluations, best: best.cost });

  const layout = best.perm.map((dept) => o.start[dept]);
  return {
    method: o.method,
    layout,
    cost: layoutCost(layout, o.flows, o.distances), // recomputed: no rounding drift from the deltas
    convergence: thin(best.trace, 200),
    ms: 0,
  };
}

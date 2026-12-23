// All waiting patients and free beds are decided together, as one minimum-cost flow.
//
//   source -> patient          capacity 1            each patient is decided once
//   patient -> bed             capacity 1, bed cost  only if every hard rule allows it
//   bed -> its department      capacity 1            a bed takes one patient
//   department -> sink         capacity = nurses     what the staff on duty can still take on
//   patient -> sink            cost 20 + score       "keep waiting"; dearer the more urgent the patient
//
// Every unit of flow is one patient, going either through a bed or through "keep waiting", so the
// cheapest flow is the best overall choice.
//
// A flow cannot express "one sex per room", so an empty shared room offers one bed per round.
// The next round sees who moved in and can offer the other beds to the same sex.
//
// Because of that limit a round may send someone to another unit although a second bed of a home
// room opens in the next round. So a round first commits only the patients placed on their own unit
// and decides the rest again. Only a round with no such placement is committed as a whole.
//
// The search is the one in mincostflow.ts, shortened for this graph (see cheapestPlan): hundreds of patients may
// wait, but only a few kinds of them. A test compares the two, down to the choice between equally cheap plans.
import {
  alike, bedCost, byScore, checkBed, copyContext, occupiedIn, occupy,
  type AssignContext, type Placement, type Scores,
} from './rules';
import type { PendingRequest } from '../../shared/types';

const WAIT_BASE = 20;
// Integer costs, in hundredths of a point.
const points = (x: number): number => Math.round(x * 100);

function offeredBeds(ctx: AssignContext): number[] {
  const offered: number[] = [];
  for (const ids of ctx.index.roomBeds.values()) {
    const free = ids.filter((id) => ctx.beds.get(id)?.status === 'available');
    const emptyShared = ids.length > 1 && !ids.some((id) => ctx.beds.get(id)?.status === 'occupied');
    offered.push(...(emptyShared ? free.slice(0, 1) : free));
  }
  return offered;
}

/** One round as numbers. Patients come dearest to keep waiting first. */
interface Problem {
  patients: { kind: number; wait: number }[];
  /** Per kind of patient, the beds open to it and their costs. */
  options: { bed: number; cost: number }[][];
  /** The department of each bed, and how many patients each department can still take. */
  deptOf: number[];
  capacity: number[];
}

const UNDECIDED = -1;
const WAITS = -2;

/**
 * The bed of each patient, or WAITS. Successive cheapest paths with potentials, exactly as minCostFlow would find them:
 * nodes are numbered 0 source, 1 sink, then patients, beds, departments, and ties go to the lower number.
 *
 * Two facts keep each search small. Among undecided patients of one kind only the first can open a cheaper way to a bed,
 * because their bed costs are equal, and only the first of the cheapest to keep waiting can open one to the sink. Patients
 * who wait are reached through the sink alone, all at its distance, so again only the first of each kind matters.
 *
 * It also stops early. Keeping someone waiting never makes a way through a bed cheaper, so once no undecided patient has
 * one that is cheaper than waiting, all of them wait. On a tie they wait too: their nodes have lower numbers than the beds.
 */
function cheapestPlan({ patients, options, deptOf, capacity }: Problem): number[] {
  const SOURCE = 0;
  const SINK = 1;
  const firstBed = 2 + patients.length;
  const firstDept = firstBed + deptOf.length;
  const nodes = firstDept + capacity.length;

  const place = patients.map(() => UNDECIDED);
  const occupant = deptOf.map(() => UNDECIDED);
  const load = capacity.map(() => 0);
  const bedsOf = capacity.map((_, k) => deptOf.flatMap((dept, bed) => (dept === k ? [bed] : [])));
  const price = options.map((list) => new Map(list.map((o) => [o.bed, o.cost])));
  const members = options.map((_, kind) => patients.flatMap((p, i) => (p.kind === kind ? [i] : [])));
  const nextMember = options.map(() => 0);
  const firstWaiting = options.map(() => UNDECIDED);
  let last = patients.length - 1;

  const potential = new Float64Array(nodes);
  const dist = new Float64Array(nodes);
  const via = new Int32Array(nodes);
  // A heap of dist * nodes + node: the nearest node first, the lower number on ties.
  const heap: number[] = [];
  const reach = (from: number, to: number, d: number): void => {
    if (d >= dist[to]) return;
    dist[to] = d;
    via[to] = from;
    const key = d * nodes + to;
    let i = heap.push(key) - 1;
    for (let up = (i - 1) >> 1; i > 0 && key < heap[up]; up = (i - 1) >> 1) {
      heap[i] = heap[up];
      i = up;
    }
    heap[i] = key;
  };
  const nearest = (): number => {
    const top = heap[0];
    const key = heap.pop()!;
    if (heap.length > 0) {
      let i = 0;
      for (let child = 1; child < heap.length; child = 2 * i + 1) {
        if (child + 1 < heap.length && heap[child + 1] < heap[child]) child++;
        if (heap[child] >= key) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = key;
    }
    return top;
  };

  const along = (u: number, to: number, cost: number): void =>
    reach(u, to, dist[u] + cost + potential[u] - potential[to]);

  /**
   * Distances from the source. `bedsOnly`: only ways to the sink that give an undecided patient a bed, and each patient
   * starts behind by how much cheaper they are to keep waiting than `dearest`, so all kinds are compared at once.
   */
  let dearest = 0;
  const search = (bedsOnly: boolean): void => {
    dist.fill(Infinity);
    heap.length = 0;
    members.forEach((list, kind) => {
      while (nextMember[kind] < list.length && place[list[nextMember[kind]]] !== UNDECIDED) nextMember[kind]++;
      const first = list[nextMember[kind]];
      if (first !== undefined) reach(SOURCE, 2 + first, bedsOnly ? patients[dearest].wait - patients[first].wait : 0);
    });
    if (!bedsOnly) {
      while (place[last] !== UNDECIDED) last--;
      let cheapest = last;
      for (let i = last; i >= 0 && patients[i].wait === patients[last].wait; i--) if (place[i] === UNDECIDED) cheapest = i;
      reach(SOURCE, 2 + cheapest, 0);
    }

    while (heap.length > 0) {
      const key = nearest();
      const u = key % nodes;
      if ((key - u) / nodes > dist[u]) continue; // reached on a shorter way since
      if (u === SINK) {
        if (bedsOnly) return;
        for (let k = 0; k < load.length; k++) if (load[k] > 0) along(u, firstDept + k, 0);
        for (const i of firstWaiting) {
          if (i === UNDECIDED) continue;
          potential[2 + i] = potential[SINK] - patients[i].wait;
          along(u, 2 + i, -patients[i].wait);
        }
      } else if (u < firstBed) {
        const { kind, wait } = patients[u - 2];
        const own = place[u - 2];
        for (const { bed, cost } of options[kind]) if (bed !== own) along(u, firstBed + bed, cost);
        if (own !== WAITS && !(bedsOnly && own === UNDECIDED)) along(u, SINK, wait);
      } else if (u < firstDept) {
        const bed = u - firstBed;
        const i = occupant[bed];
        if (i === UNDECIDED) along(u, firstDept + deptOf[bed], 0);
        else along(u, 2 + i, -price[patients[i].kind].get(bed)!);
      } else {
        const k = u - firstDept;
        if (load[k] < capacity[k]) along(u, SINK, 0);
        for (const bed of bedsOf[k]) if (occupant[bed] !== UNDECIDED) along(u, firstBed + bed, 0);
      }
    }
  };

  let check = true;
  for (let decided = 0; decided < patients.length; decided++) {
    search(false);
    for (let v = 0; v < nodes; v++) if (dist[v] < Infinity) potential[v] += dist[v];

    // Walk the path back from the sink: each patient on it takes the next bed, or waits.
    for (let v = SINK; v !== SOURCE; v = via[v]) {
      const u = via[v];
      const i = u >= 2 && u < firstBed ? u - 2 : UNDECIDED;
      if (v === SINK) {
        if (i === UNDECIDED) load[u - firstDept]++;
        else {
          place[i] = WAITS;
          const { kind } = patients[i];
          firstWaiting[kind] = firstWaiting[kind] === UNDECIDED ? i : Math.min(firstWaiting[kind], i);
        }
      } else if (v >= firstBed && v < firstDept) {
        occupant[v - firstBed] = i;
        if (i !== UNDECIDED) place[i] = v - firstBed;
      }
    }

    // Only a new way through a bed changes the answer, so it is asked once after each run of them.
    const throughBed = via[via[SINK]] !== SOURCE;
    if (throughBed) check = true;
    else if (check) {
      check = false;
      while (dearest < patients.length && place[dearest] !== UNDECIDED) dearest++;
      if (dearest === patients.length) break;
      search(true);
      if (dist[SINK] + potential[SINK] >= patients[dearest].wait) break;
    }
  }
  return place.map((bed) => (bed === UNDECIDED ? WAITS : bed));
}

function solveRound(ctx: AssignContext, waiting: PendingRequest[], scores: Scores): Placement[] {
  const offered = offeredBeds(ctx);
  // Beds and departments are numbered in the order the patients first ask for them.
  const beds: number[] = [];
  const kinds = new Map<string, number>();
  const options: Problem['options'] = [];
  const patients: (Problem['patients'][number] & { req: PendingRequest })[] = [];
  for (const req of waiting) {
    let kind = kinds.get(alike(req));
    if (kind === undefined) {
      kinds.set(alike(req), (kind = options.length));
      options.push(offered.filter((id) => checkBed(ctx, req, id).length === 0).map((id) => {
        if (!beds.includes(id)) beds.push(id);
        return { bed: beds.indexOf(id), cost: points(bedCost(ctx, req, id).total) };
      }));
    }
    // A patient with no allowed bed can only wait, so they are left out of the graph.
    if (options[kind].length > 0) patients.push({ req, kind, wait: points(WAIT_BASE + scores.get(req.id)!.total) });
  }
  if (patients.length === 0) return [];

  const deptOfBed = beds.map((id) => ctx.index.beds.get(id)!.dept);
  const depts = [...new Set(deptOfBed)];
  const place = cheapestPlan({
    patients, options, deptOf: deptOfBed.map((d) => depts.indexOf(d)),
    capacity: depts.map((d) => Math.max(0, (ctx.nurseCapacity.get(d) ?? 0) - occupiedIn(ctx, d))),
  });
  const chosen = patients.flatMap(({ req }, i) => (place[i] === WAITS ? [] : [{ req, bedId: beds[place[i]] }]));
  const onUnit = chosen.filter(({ req, bedId }) => ctx.index.beds.get(bedId)!.dept === req.unit);
  return onUnit.length > 0 ? onUnit : chosen;
}

export function placeOptimiser(ctx: AssignContext, scores: Scores): Placement[] {
  const state = copyContext(ctx);
  const order = byScore(scores);
  let waiting = [...ctx.pending].sort(order);
  const placed: Placement[] = [];
  for (;;) {
    const round = solveRound(state, waiting, scores);
    if (round.length === 0) break;
    for (const { req, bedId } of round) occupy(state, req, bedId!);
    placed.push(...round);
    const done = new Set(round.map((p) => p.req.id));
    waiting = waiting.filter((r) => !done.has(r.id));
  }
  return [...placed, ...waiting.map((req) => ({ req, bedId: null }))];
}

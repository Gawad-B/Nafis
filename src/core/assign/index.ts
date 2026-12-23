// The three assignment methods behind one call.
import type { BlockReason, PendingRequest, Policy, Suggestion } from '../../shared/types';
import { UNIT_OPTIONS } from '../units';
import { placeFcfs } from './fcfs';
import { placeOptimiser } from './optimiser';
import { placePriority } from './priority';
import { alike, bedCost, checkBed, feasibleBeds, scoreRequest, type AssignContext, type Placement, type Scores } from './rules';

function scoreAll(ctx: AssignContext): Scores {
  return new Map(ctx.pending.map((r) => [r.id, scoreRequest(ctx, r)]));
}

function place(ctx: AssignContext, policy: Policy, scores: Scores): Placement[] {
  if (policy === 'fcfs') return placeFcfs(ctx);
  return policy === 'priority' ? placePriority(ctx, scores) : placeOptimiser(ctx, scores);
}

/** Only the decisions, without explanations: what the engine needs in auto mode. */
export function plan(ctx: AssignContext, policy: Policy): Placement[] {
  // fcfs does not use scores, so they are not computed for it.
  return place(ctx, policy, policy === 'fcfs' ? new Map() : scoreAll(ctx));
}

/** What patients who are alike have in common: every allowed bed, cheapest first, and the beds each rule excludes. */
function explain(ctx: AssignContext, req: PendingRequest): { beds: Suggestion['alternatives']; blocked: Suggestion['blocked'] } {
  const beds = feasibleBeds(ctx, req)
    .map((id) => ({ bedId: id, cost: bedCost(ctx, req, id) }))
    .sort((a, b) => a.cost.total - b.cost.total || a.bedId - b.bedId);
  const blocked: Partial<Record<BlockReason, number>> = {};
  for (const dept of UNIT_OPTIONS[req.unit]) {
    for (const id of ctx.index.deptBeds.get(dept) ?? []) {
      for (const reason of checkBed(ctx, req, id)) blocked[reason] = (blocked[reason] ?? 0) + 1;
    }
  }
  return { beds, blocked };
}

/** One suggestion per pending request, in decision order, with what a bed manager needs to judge it. */
export function suggest(ctx: AssignContext, policy: Policy): Suggestion[] {
  const scores = scoreAll(ctx);
  const known = new Map<string, ReturnType<typeof explain>>();
  return place(ctx, policy, scores).map(({ req, bedId }) => {
    const key = alike(req);
    const { beds, blocked } = known.get(key) ?? explain(ctx, req);
    known.set(key, { beds, blocked });
    return {
      requestId: req.id, bedId, policy, score: scores.get(req.id)!,
      cost: bedId === null ? null : bedCost(ctx, req, bedId),
      // Six are enough to leave five when the suggested bed is among them.
      alternatives: beds.slice(0, 6).filter((b) => b.bedId !== bedId).slice(0, 5),
      blocked: bedId === null ? { ...blocked } : {},
    };
  });
}

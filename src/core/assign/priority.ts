// Greedy: most urgent patient first, each takes the cheapest bed still allowed.
import { bedCost, byScore, copyContext, feasibleBeds, occupy, type AssignContext, type Placement, type Scores } from './rules';

export function placePriority(ctx: AssignContext, scores: Scores): Placement[] {
  const state = copyContext(ctx);
  return [...ctx.pending].sort(byScore(scores)).map((req) => {
    const cheapest = feasibleBeds(state, req)
      .map((id) => ({ id, cost: bedCost(state, req, id).total }))
      .sort((a, b) => a.cost - b.cost || a.id - b.id)[0];
    if (cheapest) occupy(state, req, cheapest.id);
    return { req, bedId: cheapest?.id ?? null };
  });
}

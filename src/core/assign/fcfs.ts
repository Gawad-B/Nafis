// Baseline: longest-waiting first, first allowed bed (home unit first, then by bed id).
import { byWait, copyContext, feasibleBeds, occupy, type AssignContext, type Placement } from './rules';

export function placeFcfs(ctx: AssignContext): Placement[] {
  const state = copyContext(ctx);
  return [...ctx.pending].sort(byWait).map((req) => {
    const bedId = feasibleBeds(state, req)[0] ?? null;
    if (bedId !== null) occupy(state, req, bedId);
    return { req, bedId };
  });
}

// The half-written answer to a warning. It is kept here and not in the form, so that it is there again when the panel or
// the page was closed meanwhile.
export interface Draft { reason: string; senior: boolean }

let kept: { run: string | undefined; drafts: Map<number, Draft> } = { run: undefined, drafts: new Map() };

/** The drafts of one run of the hospital. Those of another run are forgotten. */
function draftsIn(run: string | undefined): Map<number, Draft> {
  if (kept.run !== run) kept = { run, drafts: new Map() };
  return kept.drafts;
}

export const draftOf = (run: string | undefined, caseId: number): Draft => draftsIn(run).get(caseId) ?? { reason: '', senior: false };

export function keepDraft(run: string | undefined, caseId: number, draft: Draft): void {
  draftsIn(run).set(caseId, draft);
}

/** Forgets every patient who is decided or gone: `waiting` are those still at the desk. */
export function pruneDrafts(run: string | undefined, waiting: number[]): void {
  const drafts = draftsIn(run);
  for (const caseId of drafts.keys()) if (!waiting.includes(caseId)) drafts.delete(caseId);
}

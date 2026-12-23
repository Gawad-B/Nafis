// When a press on a decision button counts. The page has one gate for all patients, because after a decision
// the next patient's button appears where the last one was.

/** A patient who took the place of another by itself takes no pointer click for this long. */
export const SETTLE_MS = 700;

export type Verdict = 'go'
  /** Another decision is still being saved. */
  | 'busy'
  /** The second half of a double click while its first half is being saved: nothing to say about it. */
  | 'echo'
  /** The click was begun before this patient was on screen. */
  | 'early';

/**
 * `detail` is the click count of the event: 0 for a key or a screen reader, 2 or more for a double click.
 * `shownMs` is how long this patient has been on screen, or null when the user opened the patient.
 */
export function judge(detail: number, busy: boolean, shownMs: number | null): Verdict {
  if (busy) return detail > 1 ? 'echo' : 'busy';
  if (detail === 0) return 'go';
  return detail > 1 || (shownMs !== null && shownMs < SETTLE_MS) ? 'early' : 'go';
}

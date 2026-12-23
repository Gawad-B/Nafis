// The one rule for signal colour: amber for a missed target, red for a severe breach only.

export type Breach = 'met' | 'missed' | 'severe';

/**
 * Equal to the target is met. Severe: at least twice a limit that should not be passed, or at most half of a share
 * or number that should be reached. A figure that was not measured is for the caller to say.
 */
export function breach(current: number, target: number, lowerIsBetter: boolean): Breach {
  if (lowerIsBetter ? current <= target : current >= target) return 'met';
  return (lowerIsBetter ? current >= target * 2 : current <= target / 2) ? 'severe' : 'missed';
}

/** Tone of the `Pill` that says it. */
export const BREACH_TONE = { met: 'good', missed: 'warning', severe: 'bad' } as const satisfies Record<Breach, string>;

export const BREACH_RULE = 'Amber, "Not met": the target is missed. Red, "Far from target": at least twice a limit that should not be passed, or at most half of a share or number that should be reached.';

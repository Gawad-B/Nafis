// Words and facts of "Start again". No React, no three.js.
import { minToIso } from '../../core/time';
import type { LiveState } from '../../shared/types';

/** The virtual minute a fresh hospital starts at: LIVE_START_MIN of src/etl/generate.ts (a test keeps them equal). */
export const START_MIN = 35 * 1440 + 8 * 60;

/** "Sunday 5 April 2026, 08:00": written out, because this is a question about deleting. */
export function longDateTime(iso: string): string {
  const day = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  const words = (options: Intl.DateTimeFormatOptions) => day.toLocaleDateString('en-GB', { timeZone: 'UTC', ...options });
  return `${words({ weekday: 'long' })} ${words({ day: 'numeric' })} ${words({ month: 'long' })} ${words({ year: 'numeric' })}, ${iso.slice(11, 16)}`;
}

/**
 * Sent on `window` when another run of the hospital begins, whoever or whatever began it, so that open views can forget
 * what they held. A CustomEvent whose `detail` says in words what happened.
 */
export const RESTARTED = 'hospital-restarted';

/** A hospital that was only loaded again, by a new server for instance, goes on where it was. */
export const restartedWords = (from: Pick<LiveState, 'nowMin'>, to: Pick<LiveState, 'nowMin'>): string =>
  to.nowMin < from.nowMin || (to.nowMin === from.nowMin && to.nowMin === START_MIN)
    ? 'The hospital started again.' : 'The hospital was loaded again.';

export const confirmWords = (): string =>
  `Start again from ${longDateTime(minToIso(START_MIN))}? All moves and decisions since then are deleted. Saved simulation results stay.`;

const ends = (nowIso: string) => `The patient data ends here (${longDateTime(nowIso)}).`;

/** `left`: seconds until the hospital starts again by itself, or null when it does not. */
export function endedWords(nowIso: string, left: number | null): string {
  if (left === null) return `${ends(nowIso)} Start again to see more.`;
  return `${ends(nowIso)} ${left === 0 ? 'Starting again...' : `The hospital starts again in ${left} ${left === 1 ? 'second' : 'seconds'}.`}`;
}

/** The same for the top bar of the dashboards. */
export const endedShort = (left: number | null): string =>
  left === null ? 'The simulated timeline has ended.' : left === 0 ? 'Starting again...' : `The data has ended. New start in ${left} s.`;

/** Said once to screen readers, in place of the numbers. */
export const endedSpoken = (nowIso: string): string => `${ends(nowIso)} The hospital starts again by itself within ${COUNTDOWN_S} seconds.`;

/** How long the server lets an ended hospital stand: RESTART_AFTER_MS of src/server/live-hospital.ts (a test keeps them equal). */
export const COUNTDOWN_S = 20;
/** How long the start itself may take, so how late a page can still find the countdown at zero. */
const START_S = 12;

/**
 * Milliseconds left when a page first sees `restartsAt`. The clock of the browser may differ from the server's. A
 * moment that cannot be right then counts as a countdown that has just begun.
 */
export function firstLeft(restartsAt: number, now: number): number {
  const left = restartsAt - now;
  if (left > COUNTDOWN_S * 1000 || left < -START_S * 1000) return COUNTDOWN_S * 1000;
  return Math.max(0, left);
}

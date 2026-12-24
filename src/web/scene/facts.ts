// Two small readings of the live state that are easy to get wrong.
import type { DeptCode, LiveState } from '../../shared/types';

/**
 * Who is waiting because of this department. Requests are counted by the unit wanted, which is never
 * the emergency department, so there the waiting room and those waiting for a ward bed are counted.
 */
export function waitingFor(dept: DeptCode, live: LiveState | null): number {
  if (!live) return 0;
  if (dept === 'ER') return live.ed.waiting + live.ed.boarding;
  return live.departments.find((d) => d.code === dept)?.pending ?? 0;
}

/** Patients in a department's beds whom triage put on level 1 or 2. */
export function urgentIn(beds: ReadonlySet<number>, live: LiveState | null): number {
  return live?.beds.filter((b) => beds.has(b.bedId) && b.status === 'occupied' && b.acuity !== null && b.acuity <= 2).length ?? 0;
}

/**
 * The virtual time at minute `sinceMin`, worked out from "now". Virtual time has no time zone, so it is
 * counted as UTC on the way in and on the way out and never shifts with the reader's clock.
 */
export function sinceIso(nowIso: string, nowMin: number, sinceMin: number): string {
  const now = Date.parse(`${nowIso.slice(0, 19)}Z`);
  return new Date(now - (nowMin - sinceMin) * 60_000).toISOString().slice(0, 19);
}

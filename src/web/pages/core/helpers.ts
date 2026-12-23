// Pure wording and arithmetic for the five dashboard pages. No React, so it can be tested on its own.
import type {
  AuditRow, BlockReason, CostParts, GapRow, OccupancyPoint, PatientSummary, PendingRequest, RequestView, ScoreParts, StaffingGap,
  UtilisationRow, WaitStats,
} from '../../../shared/types';
import { ACUITY_NAMES, DEPT_NAMES, POLICY_NAMES, fmtDateTime, fmtMin, fmtNum, fmtPct } from '../../format';
import { breach } from './breach';
import type { Breach } from './breach';

export const plural = (n: number, one: string, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;

// ---------- Virtual time ----------

/** Virtual time has no time zone, so it is counted as if it were UTC and never converted. */
const millis = (iso: string) => Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : `${iso}Z`);

export const hourNumber = (iso: string) => millis(iso) / 3_600_000;
export const dayNumber = (iso: string) => Math.floor(millis(iso) / 86_400_000);

const isoAt = (ms: number) => new Date(ms).toISOString().slice(0, 19);
/** "5 Apr": short enough for a chart axis. */
export const shortDay = (day: number) => fmtDateTime(isoAt(day * 86_400_000)).split(' ').slice(1, 3).join(' ');
export const shortHour = (hour: number) =>
  `${shortDay(Math.floor(hour / 24))} ${isoAt(hour * 3_600_000).slice(11, 16)}`;

// ---------- Overview ----------

export type WeekTrend =
  | { kind: 'compared'; recent: number; before: number; direction: 'better' | 'worse' | 'same' }
  /** Days with a placement in each of the two weeks, too few to compare. */
  | { kind: 'too_few'; recentDays: number; beforeDays: number };

/** Days with a placement that each week needs before the two are compared. */
export const WEEK_MIN_DAYS = 4;

/**
 * Mean bed wait of patients placed in the last 7 full calendar days against the 7 days before them.
 * A day on which nobody was placed has no row, so weeks are cut by date and never by counting rows.
 */
export function weekTrend(daily: WaitStats['daily'], today: string): WeekTrend {
  const now = dayNumber(today.slice(0, 10));
  const week = (from: number) => daily.filter((d) => {
    const day = dayNumber(d.day.slice(0, 10));
    return day >= from && day < from + 7 && d.n > 0;
  });
  const mean = (days: WaitStats['daily']) =>
    days.reduce((sum, d) => sum + d.meanMin * d.n, 0) / days.reduce((sum, d) => sum + d.n, 0);
  const last = week(now - 7);
  const earlier = week(now - 14);
  if (last.length < WEEK_MIN_DAYS || earlier.length < WEEK_MIN_DAYS) {
    return { kind: 'too_few', recentDays: last.length, beforeDays: earlier.length };
  }
  const recent = mean(last);
  const before = mean(earlier);
  // Under five minutes is noise, not a change.
  const direction = Math.abs(recent - before) < 5 ? 'same' : recent < before ? 'better' : 'worse';
  return { kind: 'compared', recent, before, direction };
}

export type TrendVerdict = 'better' | 'worse' | 'same' | 'unclear';

/**
 * The week comparison counts placed patients only. It is no improvement while those still waiting have, on
 * average, already waited longer than the ones placed this week: their waits are not in it yet.
 */
export function trendVerdict(trend: Extract<WeekTrend, { kind: 'compared' }>, still: WaitStats['stillWaiting']): TrendVerdict {
  return trend.direction === 'better' && still.n > 0 && still.meanMin > trend.recent ? 'unclear' : trend.direction;
}

/** Signal colour of the week comparison: amber for worse, red only when this week is at least twice last week. */
export function trendTone(
  verdict: TrendVerdict, trend: Extract<WeekTrend, { kind: 'compared' }>,
): 'good' | 'warning' | 'bad' | 'neutral' {
  if (verdict === 'worse') return trend.recent >= trend.before * 2 ? 'bad' : 'warning';
  return verdict === 'better' ? 'good' : 'neutral';
}

/**
 * How many wait is always the live count, as in the menu. Averages and targets come with an answer that is a little
 * older. When it counted another number of patients, these words say so.
 */
export const agedWords = (answered: number, now: number | undefined): string =>
  now === undefined || answered === now ? '' : ' a moment ago';

/** Under the live count of those who wait. */
export const targetWords = (still: Pick<WaitStats['stillWaiting'], 'n' | 'overTarget'> | undefined, now: number | undefined): string =>
  still === undefined || now === 0 ? 'Right now' : `${fmtNum(still.overTarget)} past their target wait${agedWords(still.n, now)}`;

/** One entry per calendar day up to today, null where nobody was placed, so a chart or sparkline shows the gap. */
export function calendarDays(daily: WaitStats['daily'], today: string, limit = Infinity) {
  if (daily.length === 0) return [];
  const rows = new Map(daily.map((d) => [dayNumber(d.day.slice(0, 10)), d]));
  // `today` is noted when the figures are asked for; the answer can already hold the day after it.
  const end = Math.max(dayNumber(today.slice(0, 10)), ...rows.keys());
  // Today has a row only once somebody has been placed, and is not a gap before that.
  const last = rows.has(end) ? end : end - 1;
  const first = Math.max(Math.min(...rows.keys()), last - limit + 1);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
    const day = first + i;
    return { day, row: rows.get(day) ?? null };
  });
}

/** Share of inpatient beds occupied in each recorded hour, 0..1, all wards together. */
export function hourlyOccupancy(points: OccupancyPoint[]): number[] {
  const hours = new Map<string, [number, number]>();
  for (const p of points) {
    const sum = hours.get(p.hour) ?? [0, 0];
    hours.set(p.hour, [sum[0] + p.occupied, sum[1] + p.beds]);
  }
  return [...hours].sort((a, b) => a[0].localeCompare(b[0])).map(([, [used, beds]]) => (beds ? used / beds : 0));
}

const GROUP_ORDER = ['beds', 'nurses', 'equipment', 'imaging'];

export function groupUtilisation(rows: UtilisationRow[]): { group: string; rows: UtilisationRow[] }[] {
  const groups = new Map<string, UtilisationRow[]>();
  for (const row of rows) groups.set(row.group, [...(groups.get(row.group) ?? []), row]);
  const rank = (name: string) => {
    const at = GROUP_ORDER.indexOf(name.toLowerCase());
    return at < 0 ? GROUP_ORDER.length : at;
  };
  return [...groups]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([name, members]) => ({ group: name.charAt(0).toUpperCase() + name.slice(1), rows: members }));
}

/** Shown where nothing was measured in the window the server looks at: what was missing depends on the measure. */
export function notMeasured(indicator: string): string {
  const missing = /provider/i.test(indicator) ? 'arrivals'
    : /occupancy/i.test(indicator) ? 'bed counts'
    : /urgent/i.test(indicator) ? 'urgent placements' : 'placements';
  return `No ${missing} in the last 7 days`;
}

export function fmtMeasure(value: number, unit: string): string {
  if (unit === 'min') return fmtMin(value);
  if (unit === '%') return fmtPct(value / 100, 1);
  return `${fmtNum(value, 1)} ${unit}`;
}

export function gapWords(row: GapRow): string {
  if (row.current === null) return notMeasured(row.indicator);
  const difference = row.current - row.target;
  if (Math.abs(difference) < 0.05) return 'On target';
  const size = row.unit === '%' ? `${fmtNum(Math.abs(difference), 1)} points` : fmtMeasure(Math.abs(difference), row.unit);
  return `${size} ${difference > 0 ? 'above' : 'below'} target`;
}

/** How far a measure is from its target; null when nothing was measured. The server says whether it is met. */
export function targetState(row: GapRow): Breach | null {
  if (row.current === null || row.met === null) return null;
  if (row.met) return 'met';
  return breach(row.current, row.target, row.lowerIsBetter) === 'severe' ? 'severe' : 'missed';
}

// ---------- Bed queue ----------

/** Signal colour of a wait that is over its target (red from twice the target), or null while it is within it. */
export function overTone(waitMin: number, targetMin: number): 'warning' | 'bad' | null {
  if (waitMin <= targetMin) return null;
  return breach(waitMin, targetMin, true) === 'severe' ? 'bad' : 'warning';
}

/** The audit entries that placed or moved a patient. */
export type DecisionKind = 'assign' | 'override' | 'transfer';
const DECISIONS: string[] = ['assign', 'override', 'transfer'] satisfies DecisionKind[];

/** The decisions of one kind whose text (patient, bed, reason) holds the search words. */
export function filterDecisions(rows: AuditRow[], kind: DecisionKind | 'all', query: string): AuditRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (!DECISIONS.includes(r.action) || (kind !== 'all' && r.action !== kind)) return false;
    const text = readableDetail(r.detail).toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** Read out while the decisions are searched or filtered. */
export const matchWords = (n: number): string => (n === 1 ? '1 decision matches' : `${fmtNum(n)} decisions match`);

// The 3D view uses these words too. Each reason reads after "The bed is" or "12 beds are".
const BLOCKS: Record<BlockReason, { one: string; many: string }> = {
  bed_unavailable: { one: 'occupied or being cleaned', many: 'occupied or being cleaned' },
  unit_not_allowed: {
    one: 'in a department this patient cannot go to', many: 'in departments this patient cannot go to',
  },
  needs_aiir: {
    one: 'not an airborne isolation room, which this patient needs',
    many: 'not airborne isolation rooms, which this patient needs',
  },
  needs_single: {
    one: 'in a shared room, and this patient needs a single room',
    many: 'in shared rooms, and this patient needs a single room',
  },
  sex_mismatch: {
    one: 'in a room shared with a patient of the other sex',
    many: 'in rooms shared with patients of the other sex',
  },
  nurse_capacity: {
    one: 'in a department whose nurses cannot take another patient',
    many: 'in departments whose nurses cannot take another patient',
  },
};

/** "not an airborne isolation room, which this patient needs": one bed. */
export const blockWords = (reason: BlockReason) => BLOCKS[reason].one;

export function blockedLines(blocked: Partial<Record<BlockReason, number>>): string[] {
  return (Object.entries(blocked) as [BlockReason, number][])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([reason, n]) => `${plural(n, 'bed is', 'beds are')} ${BLOCKS[reason][n === 1 ? 'one' : 'many']}.`);
}

/** What a reader would see change in the queue: who is listed, in which order and place, the wait and the suggested bed. */
export const queueKey = (list: RequestView[]): string =>
  list.map((r) => `${r.id}:${r.fromBedId}:${r.waitMin}:${r.suggestion.bedId}`).join();

export interface Part { label: string; why: string; points: number }

export function scoreLines(req: PendingRequest, score: ScoreParts, waitMin: number, targetMin: number): Part[] {
  const context = score.context === 0 ? 'No special circumstance'
    : req.fromDept === 'ICU' && score.context > 10 ? 'Moving this patient frees an intensive care bed someone is waiting for'
    : 'Needs airborne isolation';
  return [
    { label: 'Triage', why: `Level ${req.acuity}, ${ACUITY_NAMES[req.acuity].toLowerCase()} (up to 50)`, points: score.acuity },
    { label: 'Waiting', why: `${fmtMin(waitMin)} against a target of ${fmtMin(targetMin)} (up to 35)`, points: score.wait },
    { label: 'Circumstances', why: `${context} (up to 15)`, points: score.context },
  ];
}

export function costLines(cost: CostParts): Part[] {
  return [
    { label: 'Other ward', why: cost.offUnit ? 'Not the ward this patient needs first' : 'The right ward', points: cost.offUnit },
    { label: 'Isolation room', why: cost.aiir ? 'Uses a scarce airborne isolation room without needing it' : 'No isolation room wasted', points: cost.aiir },
    { label: 'Single room', why: cost.single ? 'Uses a single room without needing it' : 'No single room wasted', points: cost.single },
    { label: 'Distance', why: `About ${fmtNum(cost.distance * 10)} metres between departments, 0.1 points each`, points: cost.distance },
  ];
}

/** The drawbacks of a bed in a few words. */
export function costSummary(cost: CostParts): string {
  const notes = [
    cost.offUnit ? 'other ward' : '',
    cost.aiir ? 'uses an isolation room' : '',
    cost.single ? 'uses a single room' : '',
    cost.distance ? `${fmtNum(cost.distance * 10)} metres away` : 'same department',
  ];
  return notes.filter(Boolean).join(', ');
}

/** Server audit text says "after waiting 618 min"; show it in hours without touching what is stored. */
export const readableDetail = (detail: string) =>
  detail.replace(/after waiting (\d+) min\b/, (_, min: string) => `after waiting ${fmtMin(Number(min))}`);

// ---------- Patients ----------

export const STATUS_NAMES: Record<PatientSummary['status'], string> = {
  waiting: 'Waiting',
  in_ed: 'In emergency',
  boarding: 'Waiting for a bed',
  inpatient: 'In a ward',
  discharged: 'Discharged',
  left_ed: 'Left',
};

export const STATUS_TONES: Record<PatientSummary['status'], 'good' | 'warning' | 'neutral'> = {
  waiting: 'warning', in_ed: 'neutral', boarding: 'warning', inpatient: 'good', discharged: 'neutral', left_ed: 'neutral',
};

/** How a bed was chosen for a stay. */
export function methodName(method: string): string {
  if (method === 'manual') return 'Chosen by the bed manager';
  if (method === 'arrival') return 'Placed in an emergency bay on arrival';
  return method in POLICY_NAMES ? POLICY_NAMES[method as keyof typeof POLICY_NAMES] : method;
}

export const SEX_NAMES = { F: 'Female', M: 'Male' } as const;

export const ISOLATION_NAMES = {
  none: 'None needed',
  contact: 'Contact or droplet (needs a single room)',
  airborne: 'Airborne (needs an airborne isolation room)',
} as const;

// ---------- Staff ----------

const SHIFT_ORDER = ['morning', 'evening', 'night'];
export const SHIFT_HOURS = { morning: '06:00 to 14:00', evening: '14:00 to 22:00', night: '22:00 to 06:00' } as const;

export const byShift = (a: StaffingGap, b: StaffingGap) => SHIFT_ORDER.indexOf(a.shift) - SHIFT_ORDER.indexOf(b.shift);

export const nursesShort = (g: StaffingGap) => Math.max(0, g.required - g.present);

/** Days with a roster, counted from the first day of the hospital. The seed writes this many (a test compares them). */
export const ROSTER_DAYS = 120;
/** Virtual time starts on 1 March 2026. */
const FIRST_DAY = dayNumber('2026-03-01');

/**
 * The last rostered day once the clock is past it, else null. A night shift belongs to the day it starts, so
 * the last one runs until 06:00 the next morning. An empty roster before that is a real gap and stays an alarm.
 */
export function rosterEnded(nowIso: string): string | null {
  const dutyDay = Math.floor((hourNumber(nowIso) - 6) / 24);
  const last = FIRST_DAY + ROSTER_DAYS - 1;
  return dutyDay > last ? fmtDateTime(isoAt(last * 86_400_000).slice(0, 10)) : null;
}

export function staffingSummary(gaps: StaffingGap[]): string {
  const short = gaps.filter((g) => nursesShort(g) > 0).sort((a, b) => b.gapPct - a.gapPct);
  if (gaps.length === 0) return 'No nurse requirement is recorded for today.';
  if (short.length === 0) return 'Every department has the nurses it requires on all of today’s shifts.';
  const total = short.reduce((sum, g) => sum + nursesShort(g), 0);
  const worst = short[0];
  return `${plural(short.length, 'department shift is', 'department shifts are')} short of nurses today, `
    + `${plural(total, 'nurse')} in all. The largest gap is ${DEPT_NAMES[worst.dept]} on the ${worst.shift} shift: `
    + `${worst.present} present of ${worst.required} required.`;
}

// ---------- Equipment ----------

export interface Service { words: string; tone: 'critical' | 'warning' | null }

export function serviceState(nextServiceOn: string, nowIso: string): Service {
  const days = dayNumber(nextServiceOn.slice(0, 10)) - dayNumber(nowIso.slice(0, 10));
  if (days < 0) return { words: `Overdue by ${plural(-days, 'day')}`, tone: 'critical' };
  if (days === 0) return { words: 'Due today', tone: 'warning' };
  return { words: `Due in ${plural(days, 'day')}`, tone: days <= 14 ? 'warning' : null };
}

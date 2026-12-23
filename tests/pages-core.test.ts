import { describe, expect, it } from 'vitest';
import { TIMELINE_DAYS } from '../src/etl/generate';
import {
  ROSTER_DAYS, blockWords, blockedLines, calendarDays, dayNumber, fmtMeasure, notMeasured, readableDetail, gapWords, groupUtilisation,
  hourlyOccupancy, methodName, queueKey, rosterEnded, serviceState, shortDay, shortHour, hourNumber, staffingSummary, trendVerdict,
  weekTrend,
} from '../src/web/pages/core/helpers';
import { SETTLE_MS, judge } from '../src/web/pages/core/decide';
import { viewOf } from '../src/web/useApi';
import type { RequestView, StaffingGap } from '../src/shared/types';

const days = (from: number, count: number, meanMin: number) => Array.from({ length: count }, (_, i) => ({
  day: `2026-03-${String(from + i).padStart(2, '0')}`, n: 4, meanMin, p90Min: meanMin * 2,
}));

describe('virtual time', () => {
  it('labels days and hours without converting time zones', () => {
    expect(shortDay(dayNumber('2026-04-05'))).toBe('5 Apr');
    expect(shortHour(hourNumber('2026-04-05T23:00:00'))).toBe('5 Apr 23:00');
  });
});

describe('weekTrend', () => {
  it('compares the last 7 full calendar days with the 7 before, leaving today out', () => {
    const daily = [...days(1, 7, 60), ...days(8, 7, 90), ...days(15, 1, 900)];
    expect(weekTrend(daily, '2026-03-15T10:00:00')).toEqual({ kind: 'compared', recent: 90, before: 60, direction: 'worse' });
  });
  it('does not call old days the last week when days are missing', () => {
    expect(weekTrend([...days(1, 7, 60), ...days(8, 7, 90)], '2026-03-29T10:00:00'))
      .toEqual({ kind: 'too_few', recentDays: 0, beforeDays: 0 });
  });
  it('needs four days with placements in each week', () => {
    expect(weekTrend([...days(1, 7, 60), ...days(8, 3, 90)], '2026-03-15T10:00:00'))
      .toEqual({ kind: 'too_few', recentDays: 3, beforeDays: 7 });
    expect(weekTrend([...days(1, 4, 60), ...days(8, 4, 57)], '2026-03-15')).toMatchObject({ direction: 'same' });
  });
});

describe('trendVerdict', () => {
  const better = { kind: 'compared', recent: 300, before: 420, direction: 'better' } as const;
  const still = (n: number, meanMin: number) => ({ n, meanMin, longestMin: meanMin, overTarget: 0 });
  it('is no improvement while those still waiting have waited longer than those placed', () => {
    expect(trendVerdict(better, still(26, 900))).toBe('unclear');
    expect(trendVerdict(better, still(26, 100))).toBe('better');
    expect(trendVerdict(better, still(0, 0))).toBe('better');
    expect(trendVerdict({ ...better, direction: 'worse' }, still(26, 900))).toBe('worse');
  });
});

describe('daily and hourly history', () => {
  it('keeps a day newer than the moment the figures were asked for', () => {
    expect(calendarDays(days(4, 2, 60), '2026-03-04T23:59:00').map((r) => r.row?.meanMin)).toEqual([60, 60]);
  });
  it('leaves a gap for a day without placements, and none for an unfinished today', () => {
    const rows = calendarDays([...days(1, 1, 60), ...days(3, 1, 70)], '2026-03-05T10:00:00');
    expect(rows.map((r) => r.row?.meanMin ?? null)).toEqual([60, null, 70, null]);
    expect(calendarDays([...days(1, 1, 60), ...days(3, 1, 70)], '2026-03-05', 2)).toHaveLength(2);
    expect(calendarDays([], '2026-03-05')).toEqual([]);
  });
  it('adds the wards together hour by hour', () => {
    const point = (hour: number, occupied: number) => ({ hour: `2026-03-01T0${hour}:00:00`, dept: 'MED' as const, occupied, beds: 10 });
    expect(hourlyOccupancy([point(2, 5), point(1, 1), point(1, 3)])).toEqual([0.2, 0.5]);
  });
});

describe('useApi', () => {
  it('never shows the answer of another path as this one', () => {
    const held = { path: '/a', data: 1, error: null, loading: false };
    expect(viewOf(held, '/a')).toEqual({ data: 1, error: null, loading: false, stale: false });
    expect(viewOf(held, '/b')).toEqual({ data: null, error: null, loading: true, stale: false });
    expect(viewOf(held, null)).toEqual({ data: null, error: null, loading: false, stale: false });
  });
});

describe('wording', () => {
  it('lists blocking rules, most common first', () => {
    expect(blockedLines({ needs_single: 1, bed_unavailable: 12 })).toEqual([
      '12 beds are occupied or being cleaned.',
      '1 bed is in a shared room, and this patient needs a single room.',
    ]);
  });
  it('words several ruled-out beds in the plural', () => {
    expect(blockedLines({ needs_aiir: 3 })).toEqual(['3 beds are not airborne isolation rooms, which this patient needs.']);
    expect(blockWords('needs_aiir')).toBe('not an airborne isolation room, which this patient needs');
  });
  it('words how a stay came about', () => {
    expect(methodName('arrival')).toBe('Placed in an emergency bay on arrival');
    expect(methodName('optimiser')).toBe('Optimiser');
  });
  it('says so when nothing was measured', () => {
    const row = { indicator: 'wait', current: null, target: 60, unit: 'min', lowerIsBetter: true, gapPct: null, met: null };
    expect(gapWords(row)).toBe('No placements in the last 7 days');
  });
  it('says what was missing, by measure', () => {
    expect(notMeasured('Mean wait to see a provider')).toBe('No arrivals in the last 7 days');
    expect(notMeasured('Bed waits over 4 hours')).toBe('No placements in the last 7 days');
    expect(notMeasured('Urgent patients placed within target')).toBe('No urgent placements in the last 7 days');
  });
  it('never writes a small share as none', () => {
    expect(fmtMeasure(0.04, '%')).toBe('under 0.1%');
    expect(fmtMeasure(85, '%')).toBe('85.0%');
  });
  it('sees a changed order, wait or bed in the queue', () => {
    const row = (id: number, waitMin: number, bedId: number | null) => ({ id, fromBedId: 1, waitMin, suggestion: { bedId } }) as RequestView;
    const before = queueKey([row(1, 5, 7), row(2, 4, null)]);
    expect(queueKey([row(1, 5, 7), row(2, 4, null)])).toBe(before);
    expect(queueKey([row(2, 4, null), row(1, 5, 7)])).not.toBe(before);
    expect(queueKey([row(1, 6, 7), row(2, 4, null)])).not.toBe(before);
    expect(queueKey([row(1, 5, 8), row(2, 4, null)])).not.toBe(before);
  });
  it('says which side of the target a measure is on', () => {
    const row = { indicator: 'occupancy', current: 88, target: 85, unit: '%', lowerIsBetter: true, gapPct: 3.5, met: false };
    expect(gapWords(row)).toBe('3.0 points above target');
    expect(gapWords({ ...row, current: 85 })).toBe('On target');
  });
  it('writes audit waits in hours', () => {
    expect(readableDetail('P-1 placed in X after waiting 618 min (priority). Reason: 30 min away'))
      .toBe('P-1 placed in X after waiting 10 h 18 min (priority). Reason: 30 min away');
  });
  it('sums the nurses missing today', () => {
    const gap: StaffingGap = { dept: 'MED', shift: 'night', required: 6, rostered: 6, present: 4, gapPct: 33.3 };
    expect(staffingSummary([gap])).toContain('1 department shift is short of nurses today, 2 nurses in all.');
    expect(staffingSummary([{ ...gap, present: 6, gapPct: 0 }])).toContain('Every department');
  });
  it('groups resources in a fixed order', () => {
    const row = { used: 1, capacity: 2, ratio: 0.5 };
    const groups = groupUtilisation([
      { ...row, resource: 'CT scanner', group: 'Imaging' }, { ...row, resource: 'ICU', group: 'Beds' },
    ]);
    expect(groups.map((g) => g.group)).toEqual(['Beds', 'Imaging']);
  });
});

describe('rosterEnded', () => {
  it('knows as many rostered days as the seed writes', () => {
    expect(ROSTER_DAYS).toBe(TIMELINE_DAYS);
  });
  it('ends with the last night shift, at 06:00 the next morning', () => {
    expect(rosterEnded('2026-06-28T12:00:00')).toBeNull();
    expect(rosterEnded('2026-06-29T05:59:00')).toBeNull();
    expect(rosterEnded('2026-06-29T06:00:00')).toBe('Sun 28 Jun 2026');
  });
});

describe('serviceState', () => {
  const now = '2026-03-10T08:00:00';
  it('flags overdue and close dates', () => {
    expect(serviceState('2026-03-09', now)).toEqual({ words: 'Overdue by 1 day', tone: 'critical' });
    expect(serviceState('2026-03-10', now)).toEqual({ words: 'Due today', tone: 'warning' });
    expect(serviceState('2026-03-24', now)).toEqual({ words: 'Due in 14 days', tone: 'warning' });
    expect(serviceState('2026-03-25', now)).toEqual({ words: 'Due in 15 days', tone: null });
  });
});

describe('judge', () => {
  it('takes one press at a time for the whole page', () => {
    expect(judge(1, true, null)).toBe('busy');
    expect(judge(0, true, null)).toBe('busy');
    expect(judge(2, true, null)).toBe('echo');
  });
  it('refuses the second half of a double click on the next patient', () => {
    for (const gap of [0, 150, 400, 2000]) expect(judge(2, false, gap)).toBe('early');
    expect(judge(1, false, SETTLE_MS - 1)).toBe('early');
    // Begun before the patient was on screen, handled after.
    expect(judge(1, false, -40)).toBe('early');
    expect(judge(1, false, SETTLE_MS)).toBe('go');
  });
  it('takes a key at once, and a click on a patient the user opened', () => {
    expect(judge(0, false, 10)).toBe('go');
    expect(judge(1, false, null)).toBe('go');
  });
});

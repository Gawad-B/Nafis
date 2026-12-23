import { describe, expect, it } from 'vitest';
import { ACUITY_NAMES, BED_STATUS, DEPT_NAMES, fmtDateTime, fmtMin, fmtNum, fmtPct, fmtTime } from '../src/web/format';

describe('fmtMin', () => {
  it('writes minutes alone under an hour', () => {
    expect(fmtMin(0)).toBe('0 min');
    expect(fmtMin(59.4)).toBe('59 min');
  });

  it('writes hours with two-digit minutes', () => {
    expect(fmtMin(125)).toBe('2 h 05 min');
    expect(fmtMin(59.6)).toBe('1 h');
    expect(fmtMin(120)).toBe('2 h');
  });

  it('writes waits from two days on in days and hours', () => {
    expect(fmtMin(2879)).toBe('47 h 59 min');
    expect(fmtMin(2880)).toBe('2 days');
    expect(fmtMin(65_885)).toBe('45 days 18 h');
    expect(fmtMin(4319)).toBe('3 days');
  });

  it('shows a dash for a missing value', () => {
    expect(fmtMin(null)).toBe('–');
    expect(fmtMin(Number.NaN)).toBe('–');
  });
});

describe('fmtNum and fmtPct', () => {
  it('groups thousands and keeps the digits asked for', () => {
    expect(fmtNum(12345)).toBe('12,345');
    expect(fmtNum(3, 2)).toBe('3.00');
    expect(fmtNum(undefined)).toBe('–');
  });

  it('turns a ratio into a whole percentage', () => {
    expect(fmtPct(0.784)).toBe('78%');
    expect(fmtPct(1)).toBe('100%');
    expect(fmtPct(null)).toBe('–');
  });

  it('writes 0% and 100% only for exactly none and all', () => {
    expect(fmtPct(0)).toBe('0%');
    expect(fmtPct(0.0004)).toBe('under 0.1%');
    expect(fmtPct(0.003)).toBe('0.3%');
    expect(fmtPct(0.996)).toBe('99.6%');
    expect(fmtPct(0.9996)).toBe('over 99.9%');
    expect(fmtPct(1.003)).toBe('100.3%');
    expect(fmtPct(0.1 + 0.2 + 0.7)).toBe('100%');
    expect(fmtPct(0.9999999999999999)).toBe('100%');
    expect(fmtPct(0.0004, 1)).toBe('under 0.1%');
    expect(fmtPct(0.0312, 1)).toBe('3.1%');
  });
});

describe('virtual time', () => {
  it('reads the string as written, with its weekday', () => {
    expect(fmtDateTime('2026-03-01T00:00:00')).toBe('Sun 1 Mar 2026, 00:00');
    expect(fmtDateTime('2026-04-05T08:30:00')).toBe('Sun 5 Apr 2026, 08:30');
    expect(fmtDateTime('2026-04-06')).toBe('Mon 6 Apr 2026');
  });

  it('gives the clock time', () => {
    expect(fmtTime('2026-04-05T23:05:00')).toBe('23:05');
    expect(fmtTime('2026-04-05')).toBe('–');
    expect(fmtTime(null)).toBe('–');
  });
});

describe('names', () => {
  it('covers every department, triage level and bed status', () => {
    expect(Object.keys(DEPT_NAMES)).toHaveLength(12);
    expect(Object.keys(ACUITY_NAMES)).toHaveLength(5);
    expect(Object.keys(BED_STATUS)).toEqual(['available', 'occupied', 'cleaning', 'waiting']);
  });
});

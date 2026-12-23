import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { BASE_NURSES, makeRoster, nursesOn } from '../src/core/roster';
import { isoToMin, minToIso, shiftIndex, shiftName, weekday } from '../src/core/time';

const model = buildHospital();

describe('time', () => {
  it('converts minutes and timestamps', () => {
    expect(minToIso(0)).toBe('2026-03-01T00:00:00');
    expect(minToIso(isoToMin('2026-04-05T08:00:00'))).toBe('2026-04-05T08:00:00');
    expect(minToIso(-1)).toBe('2026-02-28T23:59:00');
    expect(isoToMin('2027-01-01')).toBe(306 * 1440);
    expect(weekday(0)).toBe(0);
    expect(weekday(-1)).toBe(6);
  });

  it('puts the early hours in the night shift before', () => {
    expect([0, 359].map(shiftIndex)).toEqual([-1, -1]);
    expect([360, 839, 840, 1320].map(shiftIndex)).toEqual([0, 0, 1, 2]);
    expect([0, 360, 840, 1320].map(shiftName)).toEqual(['night', 'morning', 'evening', 'night']);
  });
});

describe('roster', () => {
  it('staffs to the ratio, one fewer at night on MED and SUR', () => {
    expect(BASE_NURSES).toEqual({
      ER: [7, 7, 7], ICU: [5, 5, 5], MED: [7, 7, 6], SDU: [5, 5, 5], ISO: [2, 2, 2], SUR: [5, 5, 4], PSY: [2, 2, 2],
    });
  });

  it('is seeded and never more than one short', () => {
    const roster = makeRoster({ days: 100, seed: 1, model });
    expect(makeRoster({ days: 100, seed: 1, model })).toEqual(roster);
    expect(makeRoster({ days: 100, seed: 2, model })).not.toEqual(roster);
    expect(Object.keys(roster.overrides).length).toBeGreaterThan(0);
    for (const [key, n] of Object.entries(roster.overrides)) {
      const [dept, shift] = key.split(':');
      const base = BASE_NURSES[dept as 'ER']![((Number(shift) % 3) + 3) % 3];
      expect(n).toBe(base - 1);
    }
  });

  it('uses the night shift -1 before 06:00', () => {
    const roster = { base: BASE_NURSES, overrides: { 'MED:-1': 3 } };
    expect(nursesOn(roster, 'MED', 0)).toBe(3);
    expect(nursesOn(roster, 'MED', 359)).toBe(3);
    expect(nursesOn(roster, 'MED', 360)).toBe(7);
    expect(nursesOn({ base: BASE_NURSES, overrides: {} }, 'MED', 0)).toBe(6);
    expect(nursesOn(roster, 'RAD', 0)).toBe(0);
  });
});

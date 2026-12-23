import { describe, expect, it } from 'vitest';
import { careUnitFor, homeUnit, isolationFor, stepDownUnit, TARGET_WAIT_MIN, UNIT_OPTIONS } from '../src/core/units';

describe('units', () => {
  it('derives the care unit', () => {
    expect([1, 2, 5, 4, 3].map((a) => careUnitFor(a, 'J189'))).toEqual(['ICU', 'SDU', 'SDU', 'PSY', 'SUR']);
    for (const d of ['S720', 'T81-', 'M545', 'O800', 'K35-', 'N390']) expect(careUnitFor(6, d)).toBe('SUR');
    for (const d of ['J189', 'R07-', null, '-9']) expect(careUnitFor(null, d)).toBe('MED');
  });

  it('finds isolation needs', () => {
    for (const d of ['A150', 'A199', 'B019', 'B05-', 'U071']) expect(isolationFor(d)).toBe('airborne');
    for (const d of ['J09X', 'J101', 'J111', 'A047', 'A084', 'A09-', 'B029']) expect(isolationFor(d)).toBe('contact');
    for (const d of ['J189', 'A20-', null, '-9']) expect(isolationFor(d)).toBe('none');
  });

  it('sends airborne patients to ISO except from ICU and SDU', () => {
    expect(homeUnit('MED', 'airborne')).toBe('ISO');
    expect(homeUnit('PSY', 'airborne')).toBe('ISO');
    expect(homeUnit('ICU', 'airborne')).toBe('ICU');
    expect(homeUnit('SDU', 'airborne')).toBe('SDU');
    expect(homeUnit('MED', 'contact')).toBe('MED');
  });

  it('steps down from ICU', () => {
    expect([stepDownUnit('I214'), stepDownUnit('J960'), stepDownUnit('S065'), stepDownUnit('E111')])
      .toEqual(['SDU', 'SDU', 'SUR', 'MED']);
  });

  it('keeps the hard rule table and targets', () => {
    expect(UNIT_OPTIONS.MED).toEqual(['MED', 'SDU', 'SUR', 'ISO']);
    expect(UNIT_OPTIONS.ICU).toEqual(['ICU']);
    expect(TARGET_WAIT_MIN).toEqual({ 1: 60, 2: 120, 3: 240, 4: 360, 5: 480 });
  });
});

// The parsers against the real downloaded files: totals, and single records read by eye from the text.
import { describe, expect, it } from 'vitest';
import { toSourceVisit } from '../src/core/visits';
import { readIcuStays } from '../src/etl/mimic';
import { readNhamcs } from '../src/etl/nhamcs';

const rows = readNhamcs();
const record = (id: number) => rows[id - 1];

describe('NHAMCS 2022 file', () => {
  it('has the expected totals', () => {
    const admitted = rows.filter((r) => r.admitted);
    expect(rows.length).toBe(16025);
    expect(admitted.length).toBe(2121);
    expect(admitted.filter((r) => r.los_days !== null).length).toBe(2023);
    expect(rows.filter((r) => r.boarded_min !== null).length).toBe(1673);
    expect([1, 2, 3, 4, 5, 6].map((u) => admitted.filter((r) => r.admit_unit === u).length))
      .toEqual([347, 81, 153, 105, 43, 1082]);
    const waits = rows.flatMap((r) => (r.wait_min === null ? [] : [r.wait_min]));
    expect(waits.length).toBe(13272);
    expect(Math.max(...waits)).toBe(1280);
    expect(rows.filter((r) => r.lov_min !== null).length).toBe(15328);
    expect(rows.every((r) => r.weekday >= 0 && r.weekday <= 6)).toBe(true);
  });

  it('reads a visit that went home', () => {
    expect(record(1)).toEqual({
      id: 1, month: 9, weekday: 1, arrival_min: 364, wait_min: 10, lov_min: 228, age: 23, sex: 'F',
      by_ambulance: false, temp_f: 98.4, pulse: 72, resp: 16, sbp: 104, dbp: 66, spo2: 72, triage: 3,
      diagnosis: 'T833', hospital_diagnosis: null, xray: false, ct: false, ultrasound: true, mri: false,
      bpap: false, intubated: false, admitted: false, admit_unit: null, los_days: null, boarded_min: null,
      died: false, weight: 3665.56954,
    });
  });

  it('reads an admission to critical care', () => {
    expect(record(605)).toMatchObject({
      weekday: 5, arrival_min: 922, sex: 'F', by_ambulance: true, temp_f: null, triage: null, diagnosis: 'R418',
      hospital_diagnosis: 'J709', bpap: true, admitted: true, admit_unit: 1, los_days: 32, boarded_min: 290, died: false,
    });
    expect(toSourceVisit(record(605))).toMatchObject({ acuity: null, diagnosis: 'J709', ventilator: true });
  });

  it('turns missing-value codes into null', () => {
    expect(record(203)).toMatchObject({ lov_min: null, by_ambulance: null, triage: null, died: true, admit_unit: null });
  });
});

describe('MIMIC-IV demo files', () => {
  it('gives 128 admissions with a median intensive care share of 0.388', () => {
    const shares = readIcuStays().map((s) => s.share).sort((a, b) => a - b);
    expect(shares.length).toBe(128);
    expect((shares[63] + shares[64]) / 2).toBeCloseTo(0.388, 3);
  });
});

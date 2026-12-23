import { describe, expect, it } from 'vitest';
import { BED_SIZE, buildHospital } from '../src/core/building';
import { classifyZone, DEPT_RISK, riskTotal, zoneNow, zoneReport } from '../src/core/zones';

const s = (infection: number, air: number, access: number, equipment: number, training: number) =>
  ({ infection, air, access, equipment, training });
const model = buildHospital();
const report = zoneReport(model, DEPT_RISK);
const rowOf = (dept: string) => report.rows.find((r) => r.dept === dept)!;

describe('zones', () => {
  it('reproduces the course examples', () => {
    expect(riskTotal(s(4, 3, 5, 2, 4))).toBe(3.75);
    expect(classifyZone(3.75)).toBe('yellow');
    expect(zoneReport(model, { ...DEPT_RISK, ER: s(4, 3, 5, 2, 4) }).rows[0].top).toBe('access');
    expect(riskTotal(s(5, 4, 3, 3, 4))).toBe(3.9);
  });

  it('is exact at the boundaries', () => {
    expect(riskTotal(s(3, 3, 2, 2, 2))).toBe(2.5);
    expect(classifyZone(riskTotal(s(3, 3, 2, 2, 2)))).toBe('yellow');
    expect(riskTotal(DEPT_RISK.LAB)).toBe(4);
    expect(classifyZone(4)).toBe('red');
    expect(classifyZone(2.49)).toBe('green');
    expect(classifyZone(3.99)).toBe('yellow');
  });

  it('classes the departments', () => {
    for (const row of report.rows) {
      expect(row.zone).toBe(['ICU', 'OR', 'ISO', 'LAB'].includes(row.dept) ? 'red' : 'yellow');
      for (const v of Object.values(row.scores)) expect(Number.isInteger(v) && v >= 1 && v <= 5).toBe(true);
    }
    expect(rowOf('RAD').total).toBe(3.65);
  });

  it('flips with the smallest single change', () => {
    // LAB sits on 4.00: one step down anywhere leaves red; training has the smallest weight.
    expect(rowOf('LAB').flip).toEqual({ factor: 'training', from: 5, to: 4, zone: 'yellow' });
    // 3.90: one step of training (0.10) is the smallest change that reaches 4.0.
    const near = zoneReport(model, { ...DEPT_RISK, ER: s(5, 4, 3, 3, 4) }).rows[0];
    expect(near.flip).toEqual({ factor: 'training', from: 4, to: 5, zone: 'red' });
  });

  it('gives every room a zone, with public rooms green', () => {
    expect(report.rooms.map((r) => r.roomId)).toEqual(model.rooms.map((r) => r.id));
    for (const room of model.rooms) {
      const { zone } = report.rooms.find((r) => r.roomId === room.id)!;
      const open = ['reception', 'waiting', 'office', 'meeting', 'dayroom'].includes(room.type);
      expect(zone).toBe(open ? 'green' : rowOf(room.dept).zone);
    }
  });

  const zoneOfRoom = (code: string) => report.rooms.find((r) => r.roomId === model.rooms.find((x) => x.code === code)!.id)!;

  it('turns a dynamic room red while a patient in it needs isolation', () => {
    const bay = zoneOfRoom('ER-N4');
    expect(bay).toMatchObject({ zone: 'yellow', dynamic: true });
    expect(zoneNow(bay, ['none', 'airborne', null])).toBe('red');
    expect(zoneNow(bay, ['contact'])).toBe('red');
    expect(zoneNow(bay, ['none', null])).toBe('yellow');
    // A 4-bed ward room and the rooms of a red department never change.
    for (const code of ['MED-N1', 'ICU-N1', 'ISO-N1']) expect(zoneOfRoom(code).dynamic).toBe(false);
    expect(zoneNow(zoneOfRoom('MED-N1'), ['airborne'])).toBe('yellow');
    for (const r of report.rooms.filter((x) => x.dynamic)) {
      expect(['bay', 'resus', 'single']).toContain(model.rooms[r.roomId - 1].type);
    }
  });

  it('puts transitions inside their room or corridor, clear of every bed', () => {
    const screening = report.transitions.filter((t) => t.kind === 'screening');
    expect(screening).toHaveLength(16);
    expect(screening.slice(0, 3).map((t) => [t.code, t.x])).toEqual([['ER-E1', 27.5], ['RAD-E1', 0], ['RAD-E2', 27.5]]);
    for (const t of report.transitions) {
      const room = model.rooms.find((r) => r.id === t.roomId);
      const inside = room ?? { x: 0, z: 9, w: 30, d: 4 };
      expect(t.x).toBeGreaterThanOrEqual(inside.x);
      expect(t.x + t.w).toBeLessThanOrEqual(inside.x + inside.w);
      expect(t.z).toBeGreaterThanOrEqual(inside.z);
      expect(t.z + t.d).toBeLessThanOrEqual(inside.z + inside.d);
      for (const bed of model.beds.filter((b) => b.dept === t.dept)) {
        const clear = Math.abs(bed.x - t.x - t.w / 2) >= (BED_SIZE.w + t.w) / 2
          || Math.abs(bed.z - t.z - t.d / 2) >= (BED_SIZE.d + t.d) / 2;
        expect(clear).toBe(true);
      }
    }
    // A department that is no longer red has no anterooms.
    const yellow = zoneReport(model, { ...DEPT_RISK, ICU: DEPT_RISK.MED });
    expect(yellow.transitions.filter((t) => t.kind === 'anteroom' && t.dept === 'ICU')).toEqual([]);
  });

  it('splits the whole floor area', () => {
    expect(report.area.map((a) => a.label)).toEqual(['Green', 'Yellow', 'Red', 'Dynamic', 'Transition', 'Corridors and lifts']);
    expect(report.area.reduce((sum, a) => sum + a.share, 0)).toBeCloseTo(1);
    const m2 = Object.fromEntries(report.area.map((a) => [a.label, a.m2]));
    const screening = 16 * 2.5 * 4;
    expect(m2['Corridors and lifts']).toBeCloseTo(4 * 102 * 22 - 12 * 30 * 18 - screening);
    const anterooms = report.transitions.filter((t) => t.kind === 'anteroom').reduce((sum, t) => sum + t.w * t.d, 0);
    expect(m2.Transition).toBeCloseTo(screening + anterooms);
    const dynamic = report.rooms.filter((r) => r.dynamic).reduce((sum, r) => sum + model.rooms[r.roomId - 1].w * 9, 0);
    expect(m2.Dynamic).toBeCloseTo(dynamic);
    expect(rowOf('MED').areaM2).toBeCloseTo(30 * 18);
  });
});

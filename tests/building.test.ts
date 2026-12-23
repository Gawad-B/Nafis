import { describe, expect, it } from 'vitest';
import { BED_SIZE, bedHead, buildHospital, deptDistance, slotDistance } from '../src/core/building';

const model = buildHospital();
const count = (dept: string): number => model.beds.filter((b) => b.dept === dept).length;

describe('building', () => {
  it('has the slots, departments and beds of the design', () => {
    expect(model.slots).toHaveLength(12);
    expect(model.departments).toHaveLength(12);
    expect(['ER', 'MED', 'SUR', 'SDU', 'ICU', 'ISO', 'PSY'].map(count)).toEqual([28, 37, 30, 18, 10, 8, 8]);
    expect(model.beds).toHaveLength(139);
    model.departments.forEach((d, i) => expect(d.slotId).toBe(i));
  });

  it('fills each side of each department to 30 m without gaps', () => {
    for (const d of model.departments) {
      for (const side of ['N', 'S']) {
        const rooms = model.rooms.filter((r) => r.dept === d.code && r.side === side);
        let x = 0;
        for (const room of rooms) {
          expect(room.x).toBeCloseTo(x);
          x += room.w;
        }
        expect(x).toBeCloseTo(30);
      }
    }
  });

  it('keeps beds inside their room and apart', () => {
    for (const bed of model.beds) {
      const room = model.rooms.find((r) => r.id === bed.roomId)!;
      expect(bed.x - BED_SIZE.w / 2).toBeGreaterThanOrEqual(room.x);
      expect(bed.x + BED_SIZE.w / 2).toBeLessThanOrEqual(room.x + room.w);
      expect(bed.z - BED_SIZE.d / 2).toBeGreaterThanOrEqual(room.z);
      expect(bed.z + BED_SIZE.d / 2).toBeLessThanOrEqual(room.z + room.d);
      for (const other of model.beds) {
        if (other.id <= bed.id || other.roomId !== bed.roomId) continue;
        const gapX = Math.abs(bed.x - other.x) - BED_SIZE.w;
        const gapZ = Math.abs(bed.z - other.z) - BED_SIZE.d;
        expect(Math.max(gapX, gapZ)).toBeGreaterThanOrEqual(0.9 - 1e-9);
      }
    }
  });

  it('lays every bed across the room with its head at a side wall', () => {
    for (const bed of model.beds) {
      const room = model.rooms.find((r) => r.id === bed.roomId)!;
      const west = bed.x - BED_SIZE.w / 2 - room.x;
      const east = room.x + room.w - bed.x - BED_SIZE.w / 2;
      const head = bedHead(bed, room);
      expect(head === 'W' ? west : east).toBeCloseTo(0.2);
      // The aisle at its foot: between two facing beds, or to the other wall.
      const beds = model.beds.filter((b) => b.roomId === room.id);
      if (beds.length === 4) expect(room.w - 2 * (0.2 + BED_SIZE.w)).toBeGreaterThanOrEqual(1.2);
      else expect(head === 'W' ? east : west).toBeGreaterThanOrEqual(0.6);
      // The corridor side stays free for the door.
      const fromDoor = room.side === 'N' ? room.z + room.d - bed.z : bed.z - room.z;
      expect(fromDoor - BED_SIZE.d / 2).toBeGreaterThanOrEqual(3);
    }
    const heads = (code: string) => {
      const room = model.rooms.find((r) => r.code === code)!;
      return model.beds.filter((b) => b.roomId === room.id).map((b) => bedHead(b, room)).join('');
    };
    expect([heads('MED-N1'), heads('SDU-N1'), heads('ICU-N1')]).toEqual(['WEWE', 'WW', 'W']);
  });

  it('has unique codes and ids in order', () => {
    for (const list of [model.rooms, model.beds]) {
      expect(new Set(list.map((x) => x.code)).size).toBe(list.length);
      list.forEach((x, i) => expect(x.id).toBe(i + 1));
    }
    expect(model.beds.some((b) => b.code === 'MED-N1-2')).toBe(true);
    expect(model.rooms.filter((r) => r.type === 'aiir').every((r) => r.pressure === 'negative')).toBe(true);
  });

  it('measures walking distance', () => {
    const [er, rad, , or] = model.slots;
    expect(slotDistance(er, er)).toBe(0);
    expect(slotDistance(er, rad)).toBe(36);
    expect(slotDistance(er, or)).toBeCloseTo(36 + 20 + 4.2);
    expect(deptDistance(model, 'ER', 'PHA')).toBeCloseTo(72 + 20 + 12.6);
  });
});

// Nurses on duty per department and shift. Generated: the source data has no staff.
import type { DeptCode, HospitalModel, NurseRoster } from '../shared/types';
import { buildHospital } from './building';
import { deriveSeed, makeRng } from './rng';
import { shiftIndex } from './time';

const ABSENCE = 0.04;

type Base = NurseRoster['base'];

// Enough nurses to fill every bed at the department's ratio; MED and SUR run one short at night.
function baseNurses(model: HospitalModel): Base {
  const base: Base = {};
  for (const { code, nurseRatio } of model.departments) {
    if (nurseRatio === null) continue;
    const n = Math.ceil(model.beds.filter((b) => b.dept === code).length / nurseRatio);
    base[code] = [n, n, code === 'MED' || code === 'SUR' ? n - 1 : n];
  }
  return base;
}

export const BASE_NURSES: Base = baseNurses(buildHospital());

// Position in the day (0 morning, 1 evening, 2 night); shift -1 is a night.
const slotOfShift = (shift: number): number => ((shift % 3) + 3) % 3;

export function makeRoster(o: { days: number; seed: number; model: HospitalModel }): NurseRoster {
  const rng = makeRng(deriveSeed(o.seed, 'roster'));
  const base = baseNurses(o.model);
  const overrides: Record<string, number> = {};
  // From -1: the night that is already running at minute 0.
  for (let shift = -1; shift < o.days * 3; shift++) {
    for (const [dept, perShift] of Object.entries(base)) {
      const nurses = perShift![slotOfShift(shift)]; // only staffed departments are keys
      let absent = 0;
      for (let i = 0; i < nurses; i++) if (rng.next() < ABSENCE) absent++;
      // At most one short: a bigger gap would be covered by a float nurse.
      if (absent > 0) overrides[`${dept}:${shift}`] = nurses - 1;
    }
  }
  return { base, overrides };
}

export function nursesOn(roster: NurseRoster, dept: DeptCode, min: number): number {
  const shift = shiftIndex(min);
  return roster.overrides[`${dept}:${shift}`] ?? roster.base[dept]?.[slotOfShift(shift)] ?? 0;
}

// One row of raw.nhamcs_ed, and how it becomes the SourceVisit the core works with.
import type { Acuity, Sex } from '../shared/types';
import type { SourceVisit } from './cases';

/** Column names of raw.nhamcs_ed. Blank source fields are null. */
export interface RawVisit {
  id: number;
  month: number;
  /** 0 = Sunday. */
  weekday: number;
  arrival_min: number | null;
  wait_min: number | null;
  lov_min: number | null;
  age: number;
  sex: Sex;
  by_ambulance: boolean | null;
  temp_f: number | null;
  pulse: number | null;
  resp: number | null;
  sbp: number | null;
  dbp: number | null;
  spo2: number | null;
  triage: number | null;
  diagnosis: string | null;
  hospital_diagnosis: string | null;
  xray: boolean;
  ct: boolean;
  ultrasound: boolean;
  mri: boolean;
  bpap: boolean;
  intubated: boolean;
  admitted: boolean;
  admit_unit: number | null;
  los_days: number | null;
  boarded_min: number | null;
  died: boolean;
  weight: number;
}

// ZZZ0..ZZZ5 are the codebook's "no usable diagnosis" codes, so they must not hide a real one.
const usable = (code: string | null): string | null => (code === null || code.startsWith('ZZZ') ? null : code);

export function toSourceVisit(r: RawVisit): SourceVisit {
  // Triage 0 (no triage) and 7 (the hospital does no triage) are not a level: imputed later.
  const acuity = r.triage !== null && r.triage >= 1 && r.triage <= 5 ? (r.triage as Acuity) : null;
  return {
    id: r.id, weekday: r.weekday, arrivalMinute: r.arrival_min, waitMin: r.wait_min, lovMin: r.lov_min,
    boardedMin: r.boarded_min, losDays: r.los_days, acuity, age: r.age, sex: r.sex,
    admitted: r.admitted, admitUnit: r.admit_unit,
    // The hospital's discharge diagnosis is more exact than the one made in the emergency department.
    diagnosis: usable(r.hospital_diagnosis) ?? usable(r.diagnosis),
    ventilator: r.bpap || r.intubated,
    weight: r.weight,
  };
}

// Parses the fixed-width NHAMCS 2022 emergency department file (CDC/NCHS codebook, column numbers from 1).
import { readFileSync } from 'node:fs';
import type { RawVisit } from '../core/visits';
import { readSingleEntry } from './zip';

export const NHAMCS_FILE = 'data/raw/nhamcs/ed2022.zip';
const RECORD_LENGTH = 2382;

export function parseRecord(line: string, id: number): RawVisit {
  const text = (from: number, to: number): string => line.slice(from - 1, to).trim();
  // Every negative code (-9 blank, -8 unknown, -7 not applicable) means missing.
  const num = (from: number, to: number): number | null => {
    const s = text(from, to);
    const n = Number(s);
    return s === '' || !Number.isFinite(n) || n < 0 ? null : n;
  };
  const flag = (column: number): boolean => text(column, column) === '1';
  const range = (value: number | null, min: number, max: number): number | null =>
    value !== null && value >= min && value <= max ? value : null;
  // 998 = measured by Doppler, so there is no number.
  const measured = (value: number | null): number | null => (value === 998 ? null : value);
  // A trailing "-" stands for a masked digit; a leading one is a missing-value code.
  const diagnosis = (from: number, to: number): string | null => {
    const s = text(from, to);
    return s === '' || s.startsWith('-') ? null : s.replace(/-+$/, '');
  };

  const arrival = num(4, 7); // HHMM
  const temp = num(48, 51); // one implied decimal
  const triage = num(67, 68);
  const ambulance = num(33, 34);
  const sex = num(25, 25);
  if (sex !== 1 && sex !== 2) throw new Error(`record ${id}: unknown sex code`);

  return {
    id,
    month: Number(text(1, 2)),
    weekday: Number(text(3, 3)) - 1, // VDAYR 1 = Sunday; we count from 0
    arrival_min: arrival === null ? null : Math.floor(arrival / 100) * 60 + (arrival % 100),
    wait_min: num(8, 11),
    lov_min: num(12, 15),
    age: Number(text(16, 18)),
    sex: sex === 1 ? 'F' : 'M',
    by_ambulance: ambulance === 1 ? true : ambulance === 2 ? false : null,
    temp_f: temp === null ? null : temp / 10,
    pulse: measured(num(52, 54)),
    resp: num(55, 57),
    sbp: num(58, 60),
    dbp: measured(num(61, 63)),
    spo2: num(64, 66),
    triage: triage === 7 ? triage : range(triage, 0, 5),
    diagnosis: diagnosis(122, 125),
    hospital_diagnosis: diagnosis(509, 512),
    xray: flag(207),
    ct: flag(208),
    mri: flag(216),
    ultrasound: flag(219),
    bpap: flag(226),
    intubated: flag(231),
    admitted: flag(499) || flag(500),
    admit_unit: range(num(503, 504), 1, 6),
    los_days: range(num(507, 508), 1, 99),
    boarded_min: num(2379, 2382),
    died: flag(495) || num(529, 530) === 2,
    weight: Number(text(2359, 2369)),
  };
}

/** One row per emergency visit; the id is the record number in the file. */
export function readNhamcs(path: string = NHAMCS_FILE): RawVisit[] {
  const lines = readSingleEntry(readFileSync(path)).toString('latin1').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line, i) => {
    const record = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (record.length !== RECORD_LENGTH) throw new Error(`record ${i + 1}: ${record.length} characters, expected ${RECORD_LENGTH}`);
    return parseRecord(record, i + 1);
  });
}

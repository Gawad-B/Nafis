// The columns of the CDC file that triage needs and that the bed side of the project never reads: pain, reasons for the
// visit, long-term conditions, and what became of the patient. Same file and record numbers as nhamcs.ts.
// Column numbers from the CDC input statements for 2022 (ed22inp.txt) and the codebook (doc22-ed-508.pdf).
import { readFileSync } from 'node:fs';
import { deriveSeed } from '../core/rng';
import { toCelsius, type TriageFacts } from '../core/triage/facts';
import { FOLDS } from '../core/triage/model';
import type { RawVisit } from '../core/visits';
import { NHAMCS_FILE } from './nhamcs';
import { readSingleEntry } from './zip';

export type Outcome = 'died' | 'intensive_care' | 'admitted' | 'home';

/** A row of raw.nhamcs_triage. */
export interface TriageRow {
  visit_id: number;
  /** 0 to 4: visits of one hospital always share it. The hospital's own number is not kept. */
  fold: number;
  pain: number | null;
  conditions: number;
  reasons: number[];
  /** Dead when they arrived: nothing to triage. */
  dead_on_arrival: boolean;
  outcome: Outcome;
}

/** Intensive care, or death in the emergency department or the hospital: the definition of Raita et al. 2019. */
export const isCritical = (o: Outcome): boolean => o === 'died' || o === 'intensive_care';

export const foldOf = (hospital: number): number => deriveSeed(412, `hospital${hospital}`) % FOLDS;

export function parseTriage(line: string, id: number): TriageRow & { hospital: number } {
  const num = (from: number, to: number): number | null => {
    const s = line.slice(from - 1, to).trim();
    const n = Number(s);
    return s === '' || !Number.isFinite(n) || n < 0 ? null : n;
  };
  const yes = (column: number): boolean => num(column, column) === 1;
  const hospital = num(544, 546);
  if (hospital === null) throw new Error(`record ${id}: no hospital number`);
  const died = yes(495) || num(529, 530) === 2;
  // Five digits in the file: the four of the classification and one of detail.
  const reasons = [73, 78, 83].map((from) => num(from, from + 4)).filter((r): r is number => r !== null && r > 0)
    .map((r) => Math.floor(r / 10));
  return {
    visit_id: id, fold: foldOf(hospital), hospital,
    pain: num(69, 70), conditions: num(175, 176) ?? 0, reasons: [...new Set(reasons)],
    dead_on_arrival: yes(494),
    outcome: died ? 'died' : num(503, 504) === 1 ? 'intensive_care' : yes(499) || yes(500) ? 'admitted' : 'home',
  };
}

export function readTriage(path: string = NHAMCS_FILE): (TriageRow & { hospital: number })[] {
  const lines = readSingleEntry(readFileSync(path)).toString('latin1').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((line, i) => parseTriage(line, i + 1));
}

export function factsOf(
  v: Pick<RawVisit, 'age' | 'by_ambulance' | 'resp' | 'spo2' | 'sbp' | 'pulse' | 'temp_f'>,
  t: Pick<TriageRow, 'pain' | 'conditions' | 'reasons'>,
): TriageFacts {
  return {
    age: v.age, ambulance: v.by_ambulance === true, resp: v.resp, spo2: v.spo2, sbp: v.sbp, pulse: v.pulse,
    temp: toCelsius(v.temp_f), pain: t.pain, conditions: t.conditions, reasons: t.reasons,
  };
}

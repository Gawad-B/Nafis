// MIMIC-IV demo: how much of a hospital stay is spent in intensive care, per admission that had any.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export const MIMIC_DIR = 'data/raw/mimic';

export interface IcuStayRow { hadm_id: number; hospital_days: number; icu_days: number; share: number }

// Splits one CSV line; a quoted field may contain commas.
function fields(line: string): string[] {
  const out = [''];
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) out.push('');
    else out[out.length - 1] += ch;
  }
  return out;
}

function readCsv(path: string): Record<string, string>[] {
  const [header, ...lines] = gunzipSync(readFileSync(path)).toString('utf8').split(/\r?\n/).filter((l) => l !== '');
  const names = fields(header);
  return lines.map((line) => Object.fromEntries(fields(line).map((value, i) => [names[i], value])));
}

// The demo dates are shifted into the future; only the differences matter.
const daysBetween = (from: string, to: string): number =>
  (Date.parse(`${to.replace(' ', 'T')}Z`) - Date.parse(`${from.replace(' ', 'T')}Z`)) / 86_400_000;

export function readIcuStays(dir: string = MIMIC_DIR): IcuStayRow[] {
  const icuDays = new Map<string, number>();
  for (const stay of readCsv(`${dir}/icustays.csv.gz`)) {
    icuDays.set(stay.hadm_id, (icuDays.get(stay.hadm_id) ?? 0) + Number(stay.los));
  }
  return readCsv(`${dir}/admissions.csv.gz`)
    .filter((a) => icuDays.has(a.hadm_id))
    .map((a) => {
      const hospital = daysBetween(a.admittime, a.dischtime);
      const icu = icuDays.get(a.hadm_id)!;
      // Not clamped to 1: some ICU out-times are after the hospital discharge, and the data stays as recorded.
      return { hadm_id: Number(a.hadm_id), hospital_days: hospital, icu_days: icu, share: icu / hospital };
    });
}

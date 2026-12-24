// What a triage nurse knows about a patient, taken from one real CDC visit. Nothing learned after triage is in here:
// diagnosis, tests, admission and outcome stay outside, so neither the nurse's screen nor the AI can see them.
import reasonText from './reasons.json' with { type: 'json' };

export const COMPLAINTS = [
  'breathing', 'chest', 'abdomen', 'nerves', 'consciousness', 'mental', 'weakness', 'bleeding', 'head', 'injury', 'limb',
] as const;
export type Complaint = (typeof COMPLAINTS)[number];

export interface TriageFacts {
  age: number;
  ambulance: boolean;
  /** Breaths a minute, oxygen saturation in %, systolic pressure in mmHg, beats a minute, degrees Celsius. */
  resp: number | null;
  spo2: number | null;
  sbp: number | null;
  pulse: number | null;
  temp: number | null;
  /** 0 to 10; not asked or not recorded is null. */
  pain: number | null;
  /** How many long-term conditions are known. */
  conditions: number;
  /** Up to three reasons for the visit: four-digit codes of the CDC reason-for-visit classification. */
  reasons: number[];
}

export type Vital = 'resp' | 'spo2' | 'sbp' | 'pulse' | 'temp';
export const VITALS: Vital[] = ['resp', 'spo2', 'sbp', 'pulse', 'temp'];

// Code ranges of the CDC classification, both ends included.
const GROUPS: Record<Complaint, [number, number][]> = {
  breathing: [[1415, 1430], [2620, 2640]],
  chest: [[1050, 1050], [1265, 1265], [2515, 2515]],
  abdomen: [[1545, 1565]],
  nerves: [[1205, 1205], [1215, 1215], [1230, 1240], [2525, 2525]],
  consciousness: [[5835, 5842]],
  mental: [[1100, 1165], [2300, 2330], [3130, 3130], [5818, 5820]],
  weakness: [[1015, 1025]],
  bleeding: [[1580, 1580], [1605, 1605], [1070, 1070]],
  head: [[1207, 1225]],
  injury: [[5005, 5760], [5805, 5815]],
  limb: [[1900, 1980]],
};

export const inGroup = (code: number, group: Complaint): boolean => GROUPS[group].some(([a, b]) => code >= a && code <= b);

/** Breathing or heart had stopped, or the patient was found unconscious. */
export const LIFE_THREATENING = [5836, 5837, 5838, 5839, 5840, 4401];

const texts = reasonText as Record<string, string>;
export const reasonLabel = (code: number): string => texts[code] ?? 'Reason not recorded';
/** The first reason in words, for lists. */
export const mainReason = (f: Pick<TriageFacts, 'reasons'>): string =>
  (f.reasons.length > 0 ? reasonLabel(f.reasons[0]) : 'Reason not recorded');

export const toCelsius = (f: number | null): number | null => (f === null ? null : Math.round(((f - 32) * 50) / 9) / 10);

// Which care unit a patient needs, and which departments may hold them (design sections 4 and 5).
import type { Acuity, DeptCode, Isolation, UnitCode } from '../shared/types';

/** Departments allowed for each unit (hard rule 2). The unit's own department comes first. */
export const UNIT_OPTIONS: Record<UnitCode, DeptCode[]> = {
  ICU: ['ICU'],
  SDU: ['SDU', 'ICU', 'ISO'],
  MED: ['MED', 'SDU', 'SUR', 'ISO'],
  SUR: ['SUR', 'MED', 'SDU', 'ISO'],
  PSY: ['PSY'],
  ISO: ['ISO', 'ICU'],
};

export const INPATIENT_UNITS: UnitCode[] = ['ICU', 'SDU', 'MED', 'SUR', 'PSY', 'ISO'];

/** Target minutes from bed request to assignment, by triage level. */
export const TARGET_WAIT_MIN: Record<Acuity, number> = { 1: 60, 2: 120, 3: 240, 4: 360, 5: 480 };

// ICD-10 chapters that belong to surgical, digestive and urology care.
const SURGICAL_CHAPTERS = 'STMOKN';

/** Unit from the NHAMCS ADMIT code and diagnosis, before isolation is considered. */
export function careUnitFor(admitUnit: number | null, diagnosis: string | null): UnitCode {
  if (admitUnit === 1) return 'ICU';
  if (admitUnit === 2 || admitUnit === 5) return 'SDU';
  if (admitUnit === 3) return 'SUR';
  if (admitUnit === 4) return 'PSY';
  // Other or unknown: decide by diagnosis chapter (the code's first letter).
  const chapter = diagnosis?.[0] ?? '-';
  return SURGICAL_CHAPTERS.includes(chapter) ? 'SUR' : 'MED';
}

// Three-character ICD-10 categories.
const AIRBORNE = ['A15', 'A16', 'A17', 'A18', 'A19', 'B01', 'B05', 'U07'];
const CONTACT = ['J09', 'J10', 'J11', 'A04', 'A08', 'A09', 'B02'];

export function isolationFor(diagnosis: string | null): Isolation {
  const category = diagnosis?.slice(0, 3) ?? '';
  if (AIRBORNE.includes(category)) return 'airborne';
  return CONTACT.includes(category) ? 'contact' : 'none';
}

/** Airborne patients belong in the isolation unit, unless they need ICU or step-down care. */
export function homeUnit(unit: UnitCode, isolation: Isolation): UnitCode {
  return isolation === 'airborne' && unit !== 'ICU' && unit !== 'SDU' ? 'ISO' : unit;
}

/** Where an ICU patient goes next: heart and lung (I, J) to step-down, otherwise the ward. */
export function stepDownUnit(diagnosis: string | null): UnitCode {
  const chapter = diagnosis?.[0];
  return chapter === 'I' || chapter === 'J' ? 'SDU' : careUnitFor(null, diagnosis);
}

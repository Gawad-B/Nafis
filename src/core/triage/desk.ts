// Triage in the running hospital: who has been triaged, what the AI said, and what a person answered.
//
// The rules of the work between nurse and AI are kept here, whatever a screen does:
// 1. The nurse chooses a level first. Until then the AI's reading is sealed.
// 2. The AI can argue for more urgency, never for less.
// 3. Only a person sets the final level. Turning a warning down needs a reason, and a senior when the gap is large.
// 4. Results can take authority away from the AI; only a person can give it back, one step at a time.
// 5. When the AI is off, silent or broken, triage goes on without it.
import type { Acuity, AiAuthority, AiFault, CareCase, TriageAnswer, TriageConfig, TriageNote } from '../../shared/types';
import { makeRng, deriveSeed } from '../rng';
import evaluation from './evaluation.json' with { type: 'json' };
import type { TriageFacts } from './facts';
import { readPatient, type Reading } from './model';
import { IMPOSSIBLE } from './rules';

/** Minutes from the door to the triage nurse when the work is automatic: an assumption, the CDC file does not say. */
export const TRIAGE_MIN = 5;
/** With a person at the triage desk, the duty nurse steps in for a patient who has waited this long. */
export const DUTY_NURSE_AFTER_MIN = 30;
export const DUTY_NURSE = 'duty_nurse';
export const WATCH_ACTOR = 'watch';
/** A gap of this many levels between nurse and AI needs a second person before the warning is turned down. */
export const SENIOR_GAP = 2;

export const DEFAULT_TRIAGE: TriageConfig = { mode: 'auto', ai: 2, accept: 0.5, fault: null };

const FAULTS: (AiFault | null)[] = [null, 'oximeter', 'cuff', 'thermometer', 'dead'];

export function validTriage(t: TriageConfig): TriageConfig {
  if (!['auto', 'manual'].includes(t.mode)) throw new Error(`unknown triage mode ${t.mode}`);
  if (![0, 1, 2, 3].includes(t.ai)) throw new Error(`unknown AI authority ${t.ai}`);
  if (!(t.accept >= 0 && t.accept <= 1)) throw new Error('accept must be from 0 to 1');
  if (!FAULTS.includes(t.fault)) throw new Error(`unknown fault ${t.fault}`);
  return { mode: t.mode, ai: t.ai, accept: t.accept, fault: t.fault };
}

/** What a broken link between the devices and the AI would send. The nurse still sees the true values. */
export function withFault(f: TriageFacts, fault: AiFault | null): TriageFacts {
  if (fault === 'oximeter' && f.spo2 !== null) return { ...f, spo2: Math.max(50, f.spo2 - 8) };
  if (fault === 'cuff' && f.sbp !== null) return { ...f, sbp: Math.max(40, f.sbp - 40) };
  // Fahrenheit in a field for Celsius.
  if (fault === 'thermometer' && f.temp !== null) return { ...f, temp: Math.round((f.temp * 9) / 5 + 32) };
  return f;
}

const SILENT_READING: Reading = { state: 'quiet', level: null, risk: 0, reasons: [], redFlag: false, problems: [] };

export function aiReading(c: CareCase, fault: AiFault | null): Reading | null {
  if (!c.triage) return null;
  return fault === 'dead' ? SILENT_READING : readPatient(withFault(c.triage.facts, fault), c.triage.fold);
}

/** Does the duty nurse accept this warning? Fixed per patient, so two runs differ only by what is compared. */
export const dutyNurseAccepts = (caseId: number, accept: number): boolean =>
  makeRng(deriveSeed(caseId, 'answer')).next() < accept;

// ---------- The watch ----------
// A control chart for the share of patients about whom the AI warns (a p-chart, as on the Quality page). The centre is
// what the test on real visits found. It needs no outcome, so a fault shows within a day or two instead of months.
// `npm run triage:watch` measures false alarms and delay; these values were chosen from its results.

export const WATCH = {
  expected: evaluation.warnings.shareWarned,
  /** Patients in the moving window. So many readings without one warning are too quiet to be true. */
  window: 120,
  /** Distance of the upper limit in standard errors. */
  sigmas: 4,
  /** Impossible values, such as a temperature of 99 °C, are rare, so a few of them in a short window are enough. */
  short: 20,
  impossible: 4,
};
export const WATCH_LIMIT = WATCH.expected + WATCH.sigmas * Math.sqrt((WATCH.expected * (1 - WATCH.expected)) / WATCH.window);

export interface WatchEntry { warned: boolean; impossible: boolean }
export const watchEntry = (r: Reading): WatchEntry =>
  ({ warned: r.level !== null, impossible: r.problems.some((p) => p.startsWith(IMPOSSIBLE)) });

/** What is wrong with the latest readings, oldest first; null when nothing is. */
export function watchProblem(readings: WatchEntry[]): string | null {
  const broken = readings.slice(-WATCH.short).filter((r) => r.impossible).length;
  if (broken >= WATCH.impossible) return `Impossible values in ${broken} of the last ${Math.min(readings.length, WATCH.short)} patients`;
  if (readings.length < WATCH.window) return null;
  const warned = readings.slice(-WATCH.window).filter((r) => r.warned).length;
  const usual = `${Math.round(WATCH.expected * WATCH.window)} are usual`;
  if (warned === 0) return `No warning in ${WATCH.window} patients; ${usual}`;
  return warned / WATCH.window > WATCH_LIMIT ? `Warned about ${warned} of the last ${WATCH.window} patients; ${usual}` : null;
}

// ---------- One patient ----------

/** A patient at the desk whose level is not final yet. */
export interface OpenTriage {
  caseId: number;
  nurseLevel: Acuity | null;
  nurseBy: string | null;
  nurseMin: number | null;
}

export const sealed = (ai: AiAuthority): boolean => ai < 2;

/** Is there a warning that a person must answer? */
export function needsAnswer(reading: Reading | null, nurse: Acuity, ai: AiAuthority): boolean {
  return !sealed(ai) && reading !== null && reading.level !== null && reading.level < nurse;
}

/** Everything that is kept about one triage, once a person has set the level. */
export function finished(o: {
  open: OpenTriage & { nurseLevel: Acuity; nurseBy: string; nurseMin: number };
  reading: Reading | null; ai: AiAuthority; answer: TriageAnswer | null; reason: string | null; senior: boolean; by: string;
}): TriageNote {
  const { open, reading, ai, answer } = o;
  // An answered warning was seen, whatever the AI may do by now.
  const shown = answer !== null || !sealed(ai);
  return {
    nurseLevel: open.nurseLevel, nurseBy: open.nurseBy, nurseMin: open.nurseMin,
    ai: reading === null || (ai === 0 && !shown) ? null : { ...reading, shown },
    answer, reason: o.reason, senior: o.senior,
    finalLevel: answer === 'accepted' ? reading!.level! : open.nurseLevel, finalBy: o.by,
  };
}

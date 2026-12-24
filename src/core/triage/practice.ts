// The practice experiment: does it matter whether people see the AI before or after they choose a level?
// Twelve real visits, the same for everybody. Each person sees half of every kind AI-first and the other half
// nurse-first; for the next person the halves are swapped. The order is drawn from the person's code.
import type { Acuity, PracticeAdvice, PracticeCondition, Sex, TriageCase } from '../../shared/types';
import { deriveSeed, makeRng } from '../rng';
import { VITALS } from './facts';
import { readPatient } from './model';

/** right: a warning about a critical patient. alarm: a warning about somebody who went home. silent: none about a critical patient. */
export type PracticeKind = 'right' | 'alarm' | 'silent' | 'calm';
const KINDS: [PracticeKind, number][] = [['right', 4], ['alarm', 4], ['silent', 2], ['calm', 2]];
export const PRACTICE_TOTAL = KINDS.reduce((sum, [, n]) => sum + n, 0);
/** Results of a study are shown from this many people on: fewer could be recognised, and prove nothing. */
export const PRACTICE_NEEDED = 5;

export interface PracticeVisit { id: number; sex: Sex; nurse: Acuity; triage: TriageCase }
export interface ChosenVisit extends PracticeVisit { kind: PracticeKind; advice: PracticeAdvice }

/** The same visits every time. Only complete records: nobody should have to guess what was not measured. */
export function choosePractice(visits: PracticeVisit[]): ChosenVisit[] {
  const usable = visits.filter(({ triage: { facts } }) => VITALS.every((v) => facts[v] !== null) && facts.reasons.length > 0)
    .sort((a, b) => a.id - b.id);
  const shuffled = shuffle(usable, deriveSeed(412, 'practice'));
  const taken: Record<PracticeKind, ChosenVisit[]> = { right: [], alarm: [], silent: [], calm: [] };
  for (const v of shuffled) {
    const reading = readPatient(v.triage.facts, v.triage.fold);
    // A collapse needs no thought, and "unsure" is neither a warning nor silence.
    if (reading.level === 1 || reading.state === 'unsure' || reading.state === 'unreadable') continue;
    const kind: PracticeKind | null = v.triage.critical ? (reading.level ? 'right' : 'silent')
      : v.triage.outcome === 'home' ? (reading.level ? 'alarm' : 'calm') : null;
    if (kind === null) continue;
    const list = taken[kind];
    // Different main complaints, so that the cases do not all look the same.
    if (list.length < KINDS.find(([k]) => k === kind)![1] && !list.some((c) => c.triage.facts.reasons[0] === v.triage.facts.reasons[0])) {
      list.push({ ...v, kind, advice: { level: reading.level, reasons: reading.level ? reading.reasons : [] } });
    }
  }
  return KINDS.flatMap(([kind, n]) => {
    if (taken[kind].length < n) throw new Error(`too few visits of the kind ${kind} for the practice`);
    return taken[kind];
  });
}

function shuffle<T>(list: T[], seed: number): T[] {
  const rng = makeRng(seed);
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** What one person sees, in order. `swapped` decides which half comes AI-first. */
export function practicePlan(chosen: ChosenVisit[], code: string, swapped: boolean): (ChosenVisit & { condition: PracticeCondition })[] {
  // Every kind has an even number of cases that stand side by side, so every other one is half of each kind.
  const planned = chosen.map((c, i) => ({ ...c, condition: (i % 2 === 0) === swapped ? 'nurse_first' as const : 'ai_first' as const }));
  return shuffle(planned, deriveSeed(412, `practice ${code}`));
}

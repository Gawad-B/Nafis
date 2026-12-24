// Who is working at the triage desk, and who said what: the words of the Triage page, apart from how they look.
import type { Acuity, AiAuthority, Role, TriageConfig, TriageLine, TriagePatient } from '../../../shared/types';
import { fmtMin, fmtPct } from '../../format';
import { ACTOR_NAMES, runsTriage } from '../../role';

export interface Turn {
  nurse: { title: string; who: string; status: string; active: boolean };
  ai: { status: string; speaking: boolean };
  lastWord: string;
  /** For a screen reader: only when it is the turn of this user, else empty. */
  spoken: string;
}

/**
 * `patient` is the one at the desk whose level is not final, null when there is none. `decided`: a decision of this user
 * is on the screen, and so many others wait. The AI never has the turn: it does not decide.
 */
export function turnOf({ mode, ai, role, running, patient, decided }: {
  mode: TriageConfig['mode']; ai: AiAuthority; role: Role; running: boolean;
  patient: Pick<TriagePatient, 'code' | 'nurseLevel' | 'warning' | 'alarm'> | null;
  decided: number | null;
}): Turn {
  const manual = mode === 'manual';
  const mine = manual && runsTriage(role);
  const warned = patient?.warning?.level ?? null;
  const alarm = patient?.alarm ?? null;

  const [title, who] = !manual ? ['Nurse', ACTOR_NAMES.duty_nurse]
    : !mine ? ['Nurse', 'A person at the desk']
      : role === 'clinical_lead' ? ['Clinical lead', 'You'] : ['Nurse', 'You, as triage nurse'];
  const idle = { status: running ? 'Waiting for the next patient' : 'Paused', active: false };
  const nurse = !patient
    ? mine && decided ? { status: `Decided. ${decided} more ${decided === 1 ? 'waits' : 'wait'} for you`, active: true } : idle
    : mine ? { status: warned !== null ? 'Your turn: answer the AI' : 'Your turn', active: true }
      : manual ? { status: 'Has to decide', active: true }
        // The duty nurse works only while the clock runs.
        : running ? { status: 'Working now', active: true } : idle;

  // A warning that a person has seen stays open, also when the authority was lowered since.
  const status = warned !== null ? `Speaking: argues for level ${warned}`
    : alarm ? 'Alarm: speaks first'
      : ai === 0 ? 'Off'
        : ai === 1 ? 'Reads silently'
          : manual ? 'Waits for the first choice' : 'Checks after the nurse';

  const spoken = !mine || !patient ? ''
    : `Patient ${patient.code}. ${warned !== null ? `The AI argues for level ${warned}. Your turn to answer.`
      : `${alarm ? `AI alarm: ${alarm.join('; ')}. ` : ''}Your turn: choose a level.`}`;

  return {
    nurse: { title, who, ...nurse }, ai: { status, speaking: warned !== null || alarm !== null }, spoken,
    lastWord: manual ? 'Final word: a person' : 'Final word: the nurse, here simulated',
  };
}

/** Who chose a level, for the person who looks at it. */
export const chosenBy = (actor: string | null, role: string): string =>
  (actor === role ? 'You' : ACTOR_NAMES[actor ?? ''] ?? 'Nurse');

export interface Step { name: string; state: 'now' | 'done' | null }

/**
 * The three steps of one triage. `now` is the step in progress, 1 to 3; 4 when all are done. An AI that says nothing
 * has no step: it is never in progress or done. `ai` null: it said nothing, and why is not known any more.
 */
export function stepsOf(ai: AiAuthority | null, now: number): Step[] {
  const speaks = ai !== null && ai >= 2;
  const at = !speaks && now === 2 ? 1 : now;
  const state = (step: number) => (step === at ? 'now' : step < at ? 'done' : null);
  return [
    { name: 'First choice', state: state(1) },
    { name: speaks ? 'AI checks' : ai === null ? 'AI was off or silent' : ai === 0 ? 'AI is off' : 'AI is silent', state: speaks ? state(2) : null },
    { name: 'Final decision', state: state(3) },
  ];
}

/** What the duty nurse does while nobody sits at the desk. */
export function dutyWords(ai: AiAuthority, accept: number): string {
  const start = 'The duty nurse is simulated and gives the real nurse’s level.';
  if (ai < 2) return `${start} The AI is ${ai === 0 ? 'off' : 'silent'}, so there is no warning to answer.`;
  return `${start} This nurse accepts ${fmtPct(accept)} of the AI’s warnings${ai === 3 ? ', and always accepts an alarm' : ''}.`;
}

/** What the clock does while a person sits at the desk. */
export function clockWords({ hold, holding }: { hold: boolean; holding: boolean }, running: boolean): string {
  if (!hold) return 'The clock does not wait: after 30 minutes the duty nurse takes over.';
  if (holding) return 'The clock waits for a decision.';
  return running ? 'The clock runs until the next patient comes.' : 'The clock is paused. Press Play to let patients come.';
}

/** How long a patient has waited and, when the clock does not wait for a person, when the duty nurse takes over. */
export const waitWords = ({ waitedMin, dutyNurseInMin }: Pick<TriagePatient, 'waitedMin' | 'dutyNurseInMin'>, counts: boolean): string =>
  `waited ${fmtMin(waitedMin)}${counts && dutyNurseInMin !== null ? `, duty nurse in ${fmtMin(dutyNurseInMin)}` : ''}`;

// ---------- Latest patients ----------

/** `level` without an answer means the AI agreed that the patient is urgent. */
export function aiSaid({ ai, answer }: Pick<TriageLine, 'ai' | 'answer'>): string {
  if (ai === null) return 'Off or silent';
  if (ai.state === 'unreadable') return 'Could not read';
  if (ai.level !== null) return answer === null ? 'Agreed' : `Argued for level ${ai.level}`;
  return ai.state === 'unsure' ? 'Not sure' : 'No warning';
}

/** What the person did with the warning; empty when there was none. */
export const answerWord = (answer: TriageLine['answer']): string =>
  answer === null ? '' : { accepted: 'accepted', rejected: 'kept', unanswered: 'kept, not answered' }[answer];

/** Words for a patient whose level the AI changed; null when the nurse's level stood. */
export function raisedWords({ nurseLevel, finalLevel, answer }: { nurseLevel: Acuity; finalLevel: Acuity; answer: TriageLine['answer'] }): string | null {
  return answer === 'accepted' && finalLevel < nurseLevel ? `AI raised ${nurseLevel} to ${finalLevel}, accepted` : null;
}

/** One finished patient in one line: who chose, what the AI said and the final level. */
export function finishedLine(l: Pick<TriageLine, 'code' | 'nurseLevel' | 'nurseBy' | 'ai' | 'answer' | 'finalLevel'>): string {
  const answer = answerWord(l.answer);
  return `${l.code}: ${ACTOR_NAMES[l.nurseBy] ?? l.nurseBy} chose ${l.nurseLevel}. AI: ${aiSaid(l)}${answer && `, ${answer}`}. Final level ${l.finalLevel}.`;
}

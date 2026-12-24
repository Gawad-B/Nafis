// One patient at the desk: the choice, the answer and what came of it. Used by the Triage page and the 3D view.
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { SENIOR_GAP } from '../../../core/triage/desk';
import type { Acuity, AiAuthority, Role, TriagePatient } from '../../../shared/types';
import { ACUITY_NAMES } from '../../format';
import { Link } from '../../router';
import { reasonOk } from '../../scene/reason';
import { Button, Icon } from '../../ui';
import { judge } from '../core/decide';
import { draftOf, keepDraft } from './draft';
import type { Draft } from './draft';
import { LevelScale, OUTCOMES, PatientFacts, Reasons, Slip, useLevelKeys, verdictOf } from './parts';
import type { Mark } from './parts';
import { chosenBy, stepsOf } from './turn';
import type { Finished } from './useDesk';

// ---------- One patient ----------

const argues = (level: Acuity) => `It argues for level ${level}, ${ACUITY_NAMES[level].toLowerCase()}.`;

/** The AI's words in the AI's box, and apart from them the person's answer. */
export function Answer({ patient, run, lead, busy, onAnswer }: {
  patient: TriagePatient; run: string | undefined; lead: boolean; busy: boolean; onAnswer(accept: boolean, reason?: string, senior?: boolean): void;
}) {
  const [draft, setDraft] = useState(() => draftOf(run, patient.caseId));
  const { reason, senior } = draft;
  const write = (part: Partial<Draft>) => {
    const next = { ...draft, ...part };
    keepDraft(run, patient.caseId, next);
    setDraft(next);
  };
  const both = useRef<HTMLDivElement>(null);
  // The answer buttons come into view with the warning, not only the warning.
  useEffect(() => { both.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const warning = patient.warning!;
  const nurse = patient.nurseLevel!;
  const wide = nurse - warning.level! >= SENIOR_GAP;
  // The clinical lead is the senior person, so nobody else has to agree.
  const second = wide && !lead;
  const keep = (e: FormEvent) => {
    e.preventDefault();
    onAnswer(false, reason, second ? senior : undefined);
  };
  return (
    <div className="desk-case" ref={both}>
      <Slip open quiet title="The AI says">
        <p><strong>{argues(warning.level!)}</strong></p>
        <Reasons reasons={warning.reasons} risk={warning.risk} />
        {warning.redFlag && <p className="note">A fixed safety rule was broken, not only a learned risk.</p>}
      </Slip>
      <section className="decide" aria-labelledby="decide-title">
        <h3 id="decide-title">Your turn: you decide</h3>
        <div>
          <Button kind="primary" aria-disabled={busy} onClick={() => onAnswer(true)}>Accept: raise to level {warning.level}</Button>
        </div>
        <form className="choose" onSubmit={keep}>
          <label className="field">
            Or keep level {nurse}. Reason (required, 3 to 300 characters)
            <textarea rows={2} value={reason} onChange={(e) => write({ reason: e.target.value })} />
          </label>
          {wide && lead && <p className="note">You are the clinical lead, so no second person is needed.</p>}
          {second && (
            <label className="check">
              <input type="checkbox" checked={senior} onChange={(e) => write({ senior: e.target.checked })} />
              A senior nurse or doctor agrees. The gap is {nurse - warning.level!} levels, so a second person is needed.
            </label>
          )}
          <div><Button type="submit" aria-disabled={busy || !reasonOk(reason) || (second && !senior)}>Keep level {nurse}</Button></div>
        </form>
      </section>
    </div>
  );
}

function Steps({ ai, now }: { ai: AiAuthority | null; now: number }) {
  return (
    <ol className="steps-of-triage">
      {stepsOf(ai, now).map(({ name, state }, i) => (
        <li key={i} className={state === 'now' ? 'now' : undefined} aria-current={state === 'now' ? 'step' : undefined}>
          <b>{i + 1}</b> {name}
          {state === 'now' && <span className="step-now">now</span>}
          {state === 'done' && <><Icon name="check" size={13} /><span className="sr-only">done</span></>}
        </li>
      ))}
    </ol>
  );
}

export function Result({ patient, step, onNext, left }: Finished & { onNext(): void; left: number }) {
  const { note, truth } = step;
  const next = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone, so the focus goes to the one that leads on.
  useEffect(() => next.current?.querySelector('button')?.focus(), []);
  // Another role may have chosen the level, before this one answered the warning.
  const chooser = chosenBy(note.nurseBy, note.finalBy);
  const marks: Mark[] = [
    { level: note.nurseLevel, who: chooser, tone: 'you' },
    ...(note.ai?.level ? [{ level: note.ai.level, who: 'AI', tone: 'ai' as const }] : []),
    ...(truth?.nurseLevel ? [{ level: truth.nurseLevel, who: 'Real nurse', tone: 'nurse' as const }] : []),
  ];
  const verdict = truth && verdictOf({
    first: note.nurseLevel, final: note.finalLevel, critical: truth.critical, outcome: truth.outcome,
    ai: note.ai === null || !note.ai.shown ? null : note.answer === null ? 'quiet' : 'warned',
    chooser: chooser === 'You' ? undefined : chooser,
  });
  return (
    <>
      <Steps ai={note.ai?.shown ? 2 : null} now={4} />
      <LevelScale marks={marks} final={note.finalLevel} />
      {truth && verdict && (
        <div className={`verdict ${verdict.tone}`} role="status">
          <strong>{verdict.text}</strong>
          <p>
            The real patient {OUTCOMES[truth.outcome]}.{' '}
            {truth.nurseLevel === null ? 'The hospital wrote no level down.' : `The real nurse gave level ${truth.nurseLevel}.`}
          </p>
        </div>
      )}
      {note.ai?.shown && note.answer === null && (
        <Slip open quiet title="The AI says">
          <p><strong>{note.ai.state === 'unreadable' ? 'It could not read this patient.' : note.ai.level ? 'It agrees that this is urgent.' : 'It has no warning.'}</strong></p>
          {note.ai.state === 'unreadable'
            ? <p>{note.ai.problems.join('; ')}.</p>
            : <Reasons reasons={note.ai.level ? note.ai.reasons : []} risk={note.ai.risk} />}
          {note.ai.state === 'unsure' && <p>It was not sure: worth a second look, but no reason for a warning.</p>}
        </Slip>
      )}
      <div className="toolbar" ref={next}>
        <Button kind="primary" onClick={onNext}>{left > 0 ? 'Next patient' : 'Back to the desk'}</Button>
        <Link to={`/patients?id=${patient.caseId}`}>Open the record of {patient.code}</Link>
      </div>
    </>
  );
}

const Alarm = ({ reasons }: { reasons: string[] | null }) =>
  (reasons ? <p className="alarm">AI alarm: {reasons.join('; ')}</p> : null);

/** The AI's part of an open triage: a warning that was seen counts, whatever the AI may do by now. */
const authorityFor = (patient: TriagePatient, ai: AiAuthority): AiAuthority => (patient.warning ? 2 : ai);

export function Case({ patient, run, ai, role, busy, sending, keys = true, onLevel, onAnswer }: {
  patient: TriagePatient; ai: AiAuthority; role: Role; busy: boolean;
  /** The run of the hospital, to which a half-written answer belongs. */
  run?: string;
  /** The level is on its way to the server, where the AI reads the patient. */
  sending: boolean;
  /** False where the number keys mean something else, as in the 3D view. */
  keys?: boolean;
  onLevel(level: Acuity): void;
  onAnswer(accept: boolean, reason?: string, senior?: boolean): void;
}) {
  // A patient can take the place of another under the pointer, when the duty nurse stepped in.
  const [shownAt] = useState(() => performance.now());
  const chosen = patient.nurseLevel;
  const chooser = chosenBy(patient.nurseBy, role);
  useLevelKeys(keys && chosen === null && !busy, onLevel);
  return (
    <>
      <Alarm reasons={patient.alarm} />
      <PatientFacts patient={patient} />
      <Steps ai={authorityFor(patient, ai)} now={chosen !== null ? 3 : sending ? 2 : 1} />
      <div>
        <h3>{chosen === null ? 'How urgent is this patient?' : chooser === 'You' ? 'Your choice' : `First choice, by the ${chooser.toLowerCase()}`}</h3>
        {chosen === null && <p className="note">Choose first.{keys && ' Keys 1 to 5 work too.'}</p>}
      </div>
      <LevelScale
        marks={chosen === null ? [] : [{ level: chosen, who: chooser, tone: 'you' }, ...(patient.warning?.level ? [{ level: patient.warning.level, who: 'AI', tone: 'ai' as const }] : [])]}
        disabled={busy}
        onChoose={chosen === null ? (level, detail) => { if (judge(detail, busy, performance.now() - shownAt) === 'go') onLevel(level); } : undefined}
      />
      {chosen !== null && patient.warning
        ? <Answer patient={patient} run={run} lead={role === 'clinical_lead'} busy={busy} onAnswer={onAnswer} />
        : (
          <Slip open={false} quiet title={patient.alarm ? 'The level the AI argues for is still sealed' : ai >= 2 ? 'The AI’s second reading is sealed' : ai === 1 ? 'The AI reads silently' : 'The AI is off'}>
            <p>{patient.alarm
              ? 'The AI spoke first because a fixed safety rule was broken. Its level opens after your choice.'
              : ai >= 2 ? 'It opens after your choice, so that it cannot lead you. It can only argue for more urgency.'
              : 'You decide alone. The clinical lead controls the AI on the AI control page.'}</p>
          </Slip>
        )}
    </>
  );
}

/** The patient at the desk, for somebody who does not decide. */
export function ReadOnlyCase({ patient, ai, manual }: { patient: TriagePatient; ai: AiAuthority; manual: boolean }) {
  return (
    <>
      <Alarm reasons={patient.alarm} />
      <PatientFacts patient={patient} />
      <Steps ai={authorityFor(patient, ai)} now={patient.warning ? 3 : 1} />
      {patient.nurseLevel && (
        <LevelScale marks={[
          { level: patient.nurseLevel, who: chosenBy(patient.nurseBy, ''), tone: 'you' },
          ...(patient.warning?.level ? [{ level: patient.warning.level, who: 'AI', tone: 'ai' as const }] : []),
        ]} />
      )}
      <p className="note">{manual ? 'Waits for the triage nurse or the clinical lead.' : 'With the duty nurse, who is simulated.'}</p>
    </>
  );
}

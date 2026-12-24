// The triage desk. The person chooses a level first; only then is the AI's second reading opened. Afterwards the page
// tells what became of the real patient.
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { SENIOR_GAP } from '../../core/triage/desk';
import type { Acuity, DeskBody, TriageDesk, TriagePatient, TriageStep } from '../../shared/types';
import { api, ofOtherRun } from '../api';
import { ACUITY_NAMES, fmtMin, fmtPct, fmtTime } from '../format';
import { useLive } from '../live';
import { useRole } from '../role';
import { Link } from '../router';
import { reasonOk } from '../scene/reason';
import { AcuityBadge, Button, ErrorNote, Page, Panel, Segmented, Table, Tip } from '../ui';
import { useApi } from '../useApi';
import { judge } from './core/decide';
import { plural } from './core/helpers';
import { Disconnected, Remote, useRestart } from './core/parts';
import { LevelScale, OUTCOMES, PatientFacts, Reasons, Slip, useLevelKeys, verdictOf } from './triage/parts';
import type { Mark } from './triage/parts';

type Done = Extract<TriageStep, { done: true }>;
interface Finished { patient: TriagePatient; step: Done }

// ---------- Your record in this run ----------

interface Kept { run: string | undefined; list: { first: Acuity; final: Acuity; nurse: Acuity | null; critical: boolean }[] }
const KEY = 'triage-record';
function keptFor(run: string | undefined): Kept {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    if (kept?.run === run && Array.isArray(kept?.list)) return kept;
  } catch {
    // Blocked or spoiled storage: begin again.
  }
  return { run, list: [] };
}

function YourRecord({ run, count }: { run: string | undefined; count: number }) {
  const { list } = keptFor(run);
  if (list.length === 0) return null;
  // Only patients whose real nurse wrote a level down can be compared.
  const known = list.filter((k) => k.nurse !== null);
  const line = (name: string, level: (k: Kept['list'][number]) => Acuity) => {
    const critical = known.filter((k) => k.critical);
    return {
      name,
      found: `${critical.filter((k) => level(k) <= 2).length} of ${critical.length}`,
      over: `${known.filter((k) => !k.critical && level(k) <= 2).length} of ${known.length - critical.length}`,
    };
  };
  return (
    <Panel
      title="Your record"
      tag="derived"
      note={`${plural(list.length, 'patient')} since you took the desk. Only about 3 in 100 real patients are critical, so a few patients prove nothing.`}
    >
      <Table
        key={count}
        rows={[line('Your first choice', (k) => k.first), line('After the second reading', (k) => k.final), line('The real nurse', (k) => k.nurse!)]}
        keyOf={(r) => r.name}
        empty=""
        columns={[
          { key: 'name', label: 'Who', render: (r) => r.name },
          { key: 'found', label: 'Critical patients recognised', num: true, render: (r) => r.found },
          { key: 'over', label: 'Others called urgent', num: true, render: (r) => r.over },
        ]}
      />
      <p className="note">Critical means intensive care or death. The <Link to="/practice">Practice page</Link> has more critical patients in less time.</p>
    </Panel>
  );
}

// ---------- One patient ----------

function Answer({ patient, busy, onAnswer }: { patient: TriagePatient; busy: boolean; onAnswer(accept: boolean, reason?: string, senior?: boolean): void }) {
  const [reason, setReason] = useState('');
  const [senior, setSenior] = useState(false);
  const warning = patient.warning!;
  const nurse = patient.nurseLevel!;
  const wide = nurse - warning.level! >= SENIOR_GAP;
  const keep = (e: FormEvent) => {
    e.preventDefault();
    onAnswer(false, reason, senior);
  };
  return (
    <Slip open title={`The AI argues for level ${warning.level}, ${ACUITY_NAMES[warning.level!].toLowerCase()}`}>
      <Reasons reasons={warning.reasons} risk={warning.risk} />
      {warning.redFlag && <p className="note">A fixed safety rule was broken, not only a learned risk.</p>}
      <div>
        <Button kind="primary" aria-disabled={busy} onClick={() => onAnswer(true)}>Accept: raise to level {warning.level}</Button>
      </div>
      <form className="choose" onSubmit={keep}>
        <label className="field">
          Or keep level {nurse}. Reason (required, 3 to 300 characters)
          <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        {wide && (
          <label className="check">
            <input type="checkbox" checked={senior} onChange={(e) => setSenior(e.target.checked)} />
            A senior nurse or doctor agrees. The gap is {nurse - warning.level!} levels, so a second person is needed.
          </label>
        )}
        <div><Button type="submit" aria-disabled={busy || !reasonOk(reason) || (wide && !senior)}>Keep level {nurse}</Button></div>
      </form>
    </Slip>
  );
}

function Result({ patient, step, onNext, left }: Finished & { onNext(): void; left: number }) {
  const { note, truth } = step;
  const next = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone, so the focus goes to the one that leads on.
  useEffect(() => next.current?.querySelector('button')?.focus(), []);
  const marks: Mark[] = [
    { level: note.nurseLevel, who: 'You', tone: 'you' },
    ...(note.ai?.level ? [{ level: note.ai.level, who: 'AI', tone: 'ai' as const }] : []),
    ...(truth?.nurseLevel ? [{ level: truth.nurseLevel, who: 'Real nurse', tone: 'nurse' as const }] : []),
  ];
  const verdict = truth && verdictOf({
    first: note.nurseLevel, final: note.finalLevel, critical: truth.critical, outcome: truth.outcome,
    ai: note.ai === null || !note.ai.shown ? null : note.answer === null ? 'quiet' : 'warned',
  });
  return (
    <>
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
        <Slip open title={note.ai.state === 'unreadable' ? 'The AI could not read this patient' : note.ai.level ? 'The AI agreed that this is urgent' : 'The AI had no warning'}>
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

function Case({ patient, ai, busy, onLevel, onAnswer }: {
  patient: TriagePatient; ai: number; busy: boolean;
  onLevel(level: Acuity): void;
  onAnswer(accept: boolean, reason?: string, senior?: boolean): void;
}) {
  // A patient can take the place of another under the pointer, when the duty nurse stepped in.
  const [shownAt] = useState(() => performance.now());
  const chosen = patient.nurseLevel;
  useLevelKeys(chosen === null && !busy, onLevel);
  return (
    <>
      {patient.alarm && <p className="alarm" role="alert">Alarm: {patient.alarm.join('; ')}</p>}
      <PatientFacts patient={patient} />
      <div>
        <h3>{chosen === null ? 'How urgent is this patient?' : 'Your choice'}</h3>
        {chosen === null && <p className="note">Choose first. Keys 1 to 5 work too.</p>}
      </div>
      <LevelScale
        marks={chosen === null ? [] : [{ level: chosen, who: 'You', tone: 'you' }, ...(patient.warning?.level ? [{ level: patient.warning.level, who: 'AI', tone: 'ai' as const }] : [])]}
        disabled={busy}
        onChoose={chosen === null ? (level, detail) => { if (judge(detail, busy, performance.now() - shownAt) === 'go') onLevel(level); } : undefined}
      />
      {chosen !== null && patient.warning
        ? <Answer patient={patient} busy={busy} onAnswer={onAnswer} />
        : (
          <Slip open={false} title={ai >= 2 ? 'The AI’s second reading is sealed' : ai === 1 ? 'The AI reads silently' : 'The AI is off'}>
            <p>{ai >= 2
              ? 'It opens after your choice, so that it cannot lead you. It can only argue for more urgency.'
              : 'You decide alone. The clinical lead controls the AI on the AI control page.'}</p>
          </Slip>
        )}
    </>
  );
}

// ---------- The page ----------

export default function Triage() {
  const { live, change } = useLive();
  const { role, setRole } = useRole();
  const state = useApi<TriageDesk>('/api/triage', 4000);
  const { reload } = state;
  const [chosen, setChosen] = useState<number | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triage = live?.triage;
  const nurse = role === 'triage_nurse';
  const manual = triage?.mode === 'manual';

  useRestart(() => { setChosen(null); setFinished(null); setError(null); });
  // The list follows the hospital, not only its own timer.
  useEffect(() => reload(), [live?.nowMin, live?.ed.atTriage, triage?.mode, triage?.ai, reload]);

  const queue = state.data?.queue ?? [];
  const current = queue.find((p) => p.caseId === chosen) ?? queue[0];

  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      if (!ofOtherRun(e)) setError(e instanceof Error ? e.message : 'This could not be saved.');
    }
    setBusy(false);
    reload();
  };
  const setDesk = (body: DeskBody) => act(async () => {
    await change('/api/triage/desk', body);
  });
  const send = (patient: TriagePatient, what: 'level' | 'answer', body: object) => act(async () => {
    const step = await api.post<TriageStep>(`/api/triage/${patient.caseId}/${what}`, body);
    setChosen(patient.caseId);
    if (!step.done) return;
    const { note, truth } = step;
    if (truth) {
      const kept = keptFor(live?.run);
      kept.list.push({ first: note.nurseLevel, final: note.finalLevel, nurse: truth.nurseLevel, critical: truth.critical });
      try {
        sessionStorage.setItem(KEY, JSON.stringify(kept));
      } catch {
        // The record then lasts as long as nothing, which is no harm.
      }
    }
    setFinished({ patient, step });
  });

  const left = queue.filter((p) => p.caseId !== finished?.patient.caseId).length;
  const raised = triage?.raised.length ?? 0;

  return (
    <Page
      title="Triage"
      intro="Every patient is read here first. A nurse chooses the level, the AI gives a second reading, and a person always has the last word."
    >
      <Disconnected />
      <div className="desk-bar">
        <p>
          <strong>{manual ? (nurse ? 'You are at the desk.' : 'A person is at the desk.') : 'The duty nurse is at the desk.'}</strong>{' '}
          {manual
            ? triage?.hold
              ? triage.holding ? 'The clock waits for your decision.' : live?.running ? 'The clock runs until the next patient comes.' : 'The clock is paused. Press Play to let patients come.'
              : 'The clock does not wait: after 30 minutes the duty nurse takes a patient over.'
            : `The duty nurse gives the level that the real nurse gave, and accepts ${fmtPct(triage?.accept ?? 0)} of the AI’s warnings.`}
        </p>
        {nurse ? (
          <>
            {manual && (
              <Segmented
                label="Does the clock wait for you?" value={triage?.hold ? 'wait' : 'run'} disabled={busy}
                options={[{ value: 'wait', label: 'Clock waits' }, { value: 'run', label: 'Clock runs' }]}
                onChange={(v) => void setDesk({ mode: 'manual', hold: v === 'wait' })}
              />
            )}
            <Button kind={manual ? 'plain' : 'primary'} aria-disabled={busy || !triage} onClick={() => void setDesk({ mode: manual ? 'auto' : 'manual' })}>
              {manual ? 'Hand back to the duty nurse' : 'Take the desk'}
            </Button>
          </>
        ) : <Button kind="primary" onClick={() => setRole('triage_nurse')}>Switch role to Triage nurse</Button>}
      </div>
      {error && <ErrorNote message={error} />}

      <Remote state={state} height={360}>
        {() => (
          <div className="desk">
            <Panel
              title="At the desk"
              note={queue.length === 0 ? 'Nobody is waiting for triage.' : `${plural(queue.length, 'patient')}, longest wait first.`}
              tip="Real visits to emergency departments, from the United States survey NHAMCS. Names and hospitals are not in the data."
            >
              {queue.length === 0
                ? <p className="empty">{raised > 0 ? `${plural(raised, 'patient')} in the hospital ${raised === 1 ? 'was' : 'were'} made more urgent by an accepted warning.` : 'New patients come as the clock runs.'}</p>
                : (
                  <ul className="desk-list">
                    {queue.map((p) => (
                      <li key={p.caseId}>
                        <button type="button" aria-current={!finished && p === current ? 'true' : undefined} onClick={() => { setChosen(p.caseId); setFinished(null); }}>
                          <strong>{p.code}</strong>
                          <span>{p.complaints[0] ?? 'Reason not recorded'}</span>
                          <span className="sub">
                            {fmtTime(p.arrivedAt)}, waited {fmtMin(p.waitedMin)}
                            {manual && !triage?.hold && p.dutyNurseInMin !== null && `, duty nurse in ${fmtMin(p.dutyNurseInMin)}`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
            </Panel>
            <Panel
              title={finished ? `Patient ${finished.patient.code}, decided` : current ? `Patient ${current.code}` : 'No patient'}
              tag="real"
              note={finished ? undefined : current ? 'What a nurse knows at the door. The end of the visit is held back until you have decided.' : undefined}
            >
              <div className="desk-case">
                {finished ? (
                  <Result {...finished} left={left} onNext={() => { setFinished(null); setChosen(null); }} />
                ) : !current ? (
                  <p className="empty">
                    {manual ? 'The next patient appears here.' : 'Take the desk to decide yourself, or watch the duty nurse work.'}{' '}
                    {live && !live.running && 'The clock is paused.'}
                  </p>
                ) : manual && nurse ? (
                  <Case
                    key={current.caseId} patient={current} ai={triage?.ai ?? 0} busy={busy}
                    onLevel={(level) => void send(current, 'level', { level })}
                    onAnswer={(accept, reason, senior) => void send(current, 'answer', accept ? { accept } : { accept, reason, ...(senior ? { senior } : {}) })}
                  />
                ) : (
                  <>
                    <PatientFacts patient={current} />
                    <p className="note">{manual ? 'Waits for the triage nurse.' : 'With the duty nurse.'} {current.nurseLevel && <AcuityBadge acuity={current.nurseLevel} />}</p>
                  </>
                )}
              </div>
            </Panel>
          </div>
        )}
      </Remote>
      <YourRecord run={live?.run} count={finished?.patient.caseId ?? 0} />
      <p className="note">
        How the AI works <Tip label="how the AI works">Fixed safety rules first, then a small statistical model trained on 12,990 real visits. Each patient is read by a version that never saw that patient’s hospital.</Tip>{' '}
        and how good it is: <Link to="/ai">AI control</Link>.
      </p>
    </Page>
  );
}

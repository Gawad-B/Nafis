// The practice: twelve real visits, half with the AI's advice first, half with the person's own choice first. It is a
// training tool for everybody, and an experiment once somebody has recorded an approval.
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Acuity, PracticeAdvice, PracticeCase, PracticeOutcome, PracticeStep, PracticeSummary, PracticeTally } from '../../shared/types';
import { api, ApiFailure } from '../api';
import { ACUITY_NAMES, fmtDateTime, fmtNum, fmtPct } from '../format';
import { useRole } from '../role';
import { reasonOk } from '../scene/reason';
import { AcuityBadge, Button, Disclosure, ErrorNote, Page, Panel, Pill, Table } from '../ui';
import { useApi } from '../useApi';
import { judge } from './core/decide';
import { plural } from './core/helpers';
import { Disconnected, Remote } from './core/parts';
import { LevelScale, OUTCOMES, PatientFacts, Reasons, Slip, useLevelKeys, verdictOf } from './triage/parts';

const KEY = 'practice-code';
const kept = (): string | null => {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const keep = (code: string | null): void => {
  try {
    if (code) sessionStorage.setItem(KEY, code);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Without storage a reload begins again.
  }
};

const words = (e: unknown) => (e instanceof Error ? e.message : 'This could not be saved.');

function Advice({ advice }: { advice: PracticeAdvice }) {
  return advice.level === null
    ? <Slip open title="The AI has no warning"><p>It would say so if it argued for level 1 or 2.</p></Slip>
    : <Slip open title={`The AI argues for level ${advice.level}, ${ACUITY_NAMES[advice.level].toLowerCase()}`}><Reasons reasons={advice.reasons} /></Slip>;
}

function Case({ step, busy, onLevel }: { step: PracticeCase; busy: boolean; onLevel(level: Acuity): void }) {
  const [shownAt] = useState(() => performance.now());
  const { committed, advice, condition, position, total } = step;
  useLevelKeys(!busy, onLevel);
  // A new patient is read from the top. After an own choice the opened advice comes into view by itself.
  useEffect(() => { if (position > 1 && committed === null) document.getElementById('practice-case')?.scrollIntoView({ block: 'start' }); }, [position, committed]);
  return (
    <Panel
      id="practice-case"
      title={`Patient ${position} of ${total}`} tag="real"
      note={condition === 'ai_first' ? 'This time the AI speaks first.' : 'This time you choose first, and the AI speaks after you.'}
    >
      <div className="progress-line" aria-hidden="true"><i style={{ width: `${((position - 1) / total) * 100}%` }} /></div>
      <div className="desk-case">
        <PatientFacts patient={step.patient} />
        {advice ? <Advice advice={advice} /> : <Slip open={false} title="The AI’s advice is sealed until you choose" />}
        <div>
          <h3>{committed === null ? 'How urgent is this patient?' : `You chose level ${committed}. What is your final level?`}</h3>
          <p className="note">{committed === null ? 'Keys 1 to 5 work too.' : 'Choose again: the same level keeps it.'}</p>
        </div>
        <LevelScale
          marks={committed === null ? [] : [{ level: committed, who: 'Your first choice', tone: 'you' }]}
          disabled={busy}
          onChoose={(level, detail) => { if (judge(detail, busy, performance.now() - shownAt) === 'go') onLevel(level); }}
        />
      </div>
    </Panel>
  );
}

function Outcome({ list, code, onLeave }: { list: PracticeOutcome[]; code: string; onLeave(): void }) {
  const critical = list.filter((r) => r.critical);
  const others = list.filter((r) => !r.critical);
  const alarms = others.filter((r) => r.advice.level !== null);
  const urgent = (rows: PracticeOutcome[], level: (r: PracticeOutcome) => Acuity) => rows.filter((r) => level(r) <= 2).length;
  return (
    <>
      <Panel title="What really happened" tag="real" note={`Your code is ${code}. Nobody but you knows it; with it you can delete your answers.`}>
        <p className="lead">
          Of the {critical.length} critical patients you recognised <strong>{urgent(critical, (r) => r.final)}</strong>, the real nurses{' '}
          <strong>{urgent(critical, (r) => r.nurse)}</strong>, and the AI alone <strong>{critical.filter((r) => r.advice.level !== null).length}</strong>.
          Of the {alarms.length} false alarms you followed <strong>{urgent(alarms, (r) => r.final)}</strong>.
        </p>
        <Table
          rows={list}
          keyOf={(r) => r.position}
          empty="No answers."
          columns={[
            { key: 'n', label: 'Patient', render: (r) => <>{r.position}. {r.complaint}<span className="sub">{r.condition === 'ai_first' ? 'AI spoke first' : 'You chose first'}</span></> },
            { key: 'you', label: 'You', render: (r) => <><AcuityBadge acuity={r.final} />{r.committed !== null && r.committed !== r.final && <span className="sub">first {r.committed}</span>}</> },
            { key: 'ai', label: 'AI', render: (r) => (r.advice.level === null ? 'No warning' : `Level ${r.advice.level}`) },
            { key: 'nurse', label: 'Real nurse', render: (r) => <AcuityBadge acuity={r.nurse} /> },
            { key: 'end', label: 'The patient', render: (r) => <>{OUTCOMES[r.outcome]}{r.critical && <> <Pill tone="bad" icon="alert">Critical</Pill></>}</> },
            {
              key: 'verdict', label: 'In short', render: (r) => verdictOf({
                first: r.committed ?? r.final, final: r.final, critical: r.critical, outcome: r.outcome, ai: r.advice.level === null ? 'quiet' : 'warned',
              }).text,
            },
          ]}
        />
        <p className="note">These twelve were chosen for practice: half of them are critical. Of all real patients only about 3 in 100 are.</p>
        <div><Button onClick={onLeave}>Close</Button></div>
      </Panel>
    </>
  );
}

const CONDITIONS: Record<PracticeTally['condition'], string> = { ai_first: 'AI speaks first', nurse_first: 'Person chooses first' };
const share = (n: number, of: number) => (of === 0 ? 'None' : `${n} of ${of} (${fmtPct(n / of)})`);

function Results({ s }: { s: PracticeSummary }) {
  if (s.tallies === null) {
    return (
      <p className="empty">
        {plural(s.people, 'person', 'people')} finished the study so far. Results appear from {s.needed} on: fewer could be recognised, and would prove nothing.
      </p>
    );
  }
  return (
    <>
      <Table
        rows={s.tallies}
        keyOf={(t) => t.condition}
        empty=""
        columns={[
          { key: 'who', label: 'Order', render: (t) => CONDITIONS[t.condition] },
          { key: 'right', label: 'Right warnings followed', num: true, render: (t) => share(t.rightFollowed, t.rightWarnings) },
          { key: 'false', label: 'False alarms followed', num: true, render: (t) => share(t.falseFollowed, t.falseAlarms) },
          { key: 'silent', label: 'Recognised where the AI was silent', num: true, render: (t) => share(t.silentCaught, t.silent) },
          { key: 'time', label: 'Seconds a patient', num: true, render: (t) => fmtNum(t.seconds) },
        ]}
      />
      {s.accepted && s.accepted.warnings > 0 && (
        <p>After an own choice of level 3 to 5, people accepted {share(s.accepted.accepted, s.accepted.warnings)} of the warnings.</p>
      )}
      <p className="note">{plural(s.people, 'person', 'people')}. A small group shows a direction, not a proof.</p>
    </>
  );
}

function Approval({ onSaved }: { onSaved(): void }) {
  const [by, setBy] = useState('');
  const [details, setDetails] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/practice/approval', { by, details });
      onSaved();
    } catch (failure) {
      setError(words(failure));
    }
  };
  return (
    <form className="toolbar" onSubmit={submit}>
      <label className="field">Approved by<input value={by} maxLength={300} onChange={(e) => setBy(e.target.value)} /></label>
      <label className="field">How and when<input value={details} maxLength={300} onChange={(e) => setDetails(e.target.value)} /></label>
      <Button type="submit" aria-disabled={!reasonOk(by) || !reasonOk(details)}>Record the approval</Button>
      {error && <ErrorNote message={error} />}
    </form>
  );
}

function Withdraw({ onDone }: { onDone(): void }) {
  const [code, setCode] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const clean = code.trim().toUpperCase();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { deleted } = await api.post<{ deleted: number }>(`/api/practice/${clean}/withdraw`, {});
      setSaid(`Deleted: ${plural(deleted, 'answer')}.`);
      if (kept() === clean) keep(null);
      onDone();
    } catch (failure) {
      setSaid(words(failure));
    }
  };
  return (
    <form className="toolbar" onSubmit={submit}>
      <label className="field">Your code<input value={code} maxLength={8} autoComplete="off" onChange={(e) => setCode(e.target.value)} /></label>
      <Button type="submit" kind="danger" aria-disabled={!/^[A-Z0-9]{6}$/.test(clean)}>Delete my answers</Button>
      <span role="status">{said}</span>
    </form>
  );
}

export default function Practice() {
  const { role } = useRole();
  const summary = useApi<PracticeSummary>('/api/practice/summary');
  const [step, setStep] = useState<PracticeStep | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Somebody who reloads the page goes on where they were.
  useEffect(() => {
    const code = kept();
    if (code === null) return;
    let stopped = false;
    api.get<PracticeStep>(`/api/practice/${code}`).then(
      (s) => { if (!stopped) setStep(s); },
      (e: unknown) => { if (e instanceof ApiFailure && e.status === 404) keep(null); },
    );
    return () => { stopped = true; };
  }, []);

  const act = async (work: () => Promise<PracticeStep>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      keep(next.code);
      setStep(next);
      if (next.result) summary.reload();
    } catch (e) {
      setError(words(e));
    }
    setBusy(false);
  };
  const leave = () => { keep(null); setStep(null); setConsent(false); };
  const approved = summary.data?.approval ?? null;

  return (
    <Page title="Practice" intro="Twelve real patients, and an AI that is sometimes wrong. Does it matter who speaks first?">
      <Disconnected />
      {error && <ErrorNote message={error} />}
      {step?.next && <Case key={`${step.next.position} ${step.next.committed}`} step={step.next} busy={busy} onLevel={(level) => void act(() => api.post<PracticeStep>(`/api/practice/${step.code}/level`, { level }))} />}
      {step?.result && <Outcome list={step.result} code={step.code} onLeave={leave} />}
      {!step && (
        <Panel title="Before you start">
          <ul className="prose">
            <li>You see what a nurse knew at the door, and choose a level from 1 to 5. It takes about ten minutes.</li>
            <li>For half of the patients the AI speaks first, for the others you do. Some of its warnings are false, and it misses some patients.</li>
            <li>Stored: your twelve levels, the seconds each took, and a random code. No name, no address, no account.</li>
            <li>You can stop at any time. With your code you can delete your answers.</li>
            <li>{approved
              ? `Approved by ${approved.by} (${approved.details}). Your answers count for the study.`
              : 'No approval is recorded yet, so this is a try-out: your answers do not count for the study.'}</li>
          </ul>
          <label className="check">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            I am at least 18, I have read this, and I take part of my own free will.
          </label>
          <div><Button kind="primary" aria-disabled={!consent || busy} onClick={() => void act(() => api.post<PracticeStep>('/api/practice', { consent: true }))}>Start with the first patient</Button></div>
        </Panel>
      )}
      <Panel title="Results of everybody" note="Only complete sets of twelve that were answered after the approval.">
        <Remote state={summary}>{(s) => <Results s={s} />}</Remote>
      </Panel>
      <Disclosure summary="Delete answers, record an approval">
        <Withdraw onDone={() => { summary.reload(); if (step && kept() === null) leave(); }} />
        {approved && <p className="note">Approval on record since {fmtDateTime(approved.at)}: {approved.by}.</p>}
        {role === 'clinical_lead'
          ? <Approval onSaved={summary.reload} />
          : <p className="note">Only the clinical lead can record who approved the study.</p>}
      </Disclosure>
    </Page>
  );
}

// The controls over the AI, without a panel around them: used by the AI control page and the 3D view.
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { AiAuthority, AiFault, LiveState } from '../../../shared/types';
import { ofOtherRun } from '../../api';
import { fmtPct } from '../../format';
import { useLive } from '../../live';
import { reasonOk } from '../../scene/reason';
import { Button, ErrorNote, Icon, Pill } from '../../ui';
import './ai.css';

type Triage = NonNullable<LiveState['triage']>;

const STEPS: { to: AiAuthority; name: string; does: string }[] = [
  { to: 0, name: 'Off', does: 'Reads nothing. Triage works without it.' },
  { to: 1, name: 'Silent', does: 'Reads every patient and shows nothing. The watch goes on.' },
  { to: 2, name: 'Second reading', does: 'Speaks after the nurse, and only for more urgency.' },
  { to: 3, name: 'Alarm', does: 'The same, and speaks first when a fixed safety rule is broken.' },
];

export const FAULTS: { value: AiFault; label: string }[] = [
  { value: 'oximeter', label: 'Oxygen sensor reads 8% too low' },
  { value: 'cuff', label: 'Blood pressure cuff reads 40 mmHg too low' },
  { value: 'thermometer', label: 'Temperature sent in Fahrenheit' },
  { value: 'dead', label: 'The AI no longer answers' },
];

/** Sends one change and keeps what went wrong with it. */
export function useChange() {
  const { change } = useLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (path: string, body: object): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await change(path, body);
    } catch (e) {
      ok = false;
      if (!ofOtherRun(e)) setError(e instanceof Error ? e.message : 'This could not be saved.');
    }
    setBusy(false);
    return ok;
  };
  return { send, busy, error };
}

/** `quiet`: it stands in a part that is hidden and shown again, and a screen reader is told elsewhere. */
export const Silenced = ({ triage, quiet }: { triage: Triage; quiet?: boolean }) => (triage.silencedByWatch
  ? <p className="alarm-line" role={quiet ? undefined : 'alert'}><Icon name="alert" size={16} /><span><strong>The watch has silenced the AI.</strong> {triage.silencedByWatch}. Patients are safe: the nurses go on without it.</span></p>
  : null);

/** The four steps, and for the clinical lead the buttons and the reason form. */
export function Ladder({ triage, lead }: { triage: Triage; lead: boolean }) {
  const { send, busy, error } = useChange();
  const [to, setTo] = useState<AiAuthority | null>(null);
  const [reason, setReason] = useState('');
  const next = STEPS.find((s) => s.to === to && s.to !== triage.ai);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next && await send('/api/ai/authority', { to: next.to, reason })) {
      setTo(null);
      setReason('');
    }
  };
  return (
    <>
      <ol className="ladder">
        {STEPS.map((s) => {
          const now = s.to === triage.ai;
          const far = s.to > triage.ai + 1;
          return (
            <li key={s.to} className={now ? 'rung now' : s.to < triage.ai ? 'rung below' : 'rung'} aria-current={now ? 'step' : undefined}>
              <strong>{s.name}</strong>
              <span className="sub">{s.does}</span>
              {now ? <Pill tone={s.to >= 2 ? 'good' : 'warning'} icon="ai">Now</Pill>
                : lead && (
                  <Button aria-disabled={busy || far} aria-pressed={to === s.to} aria-label={`${s.to < triage.ai ? 'Take back to here' : 'Give this step'}: ${s.name}`} title={far ? 'One step at a time' : undefined} onClick={() => setTo(s.to)}>
                    {s.to < triage.ai ? 'Take back to here' : 'Give this step'}
                  </Button>
                )}
            </li>
          );
        })}
      </ol>
      {next && lead && (
        <form className="choose" onSubmit={submit}>
          <label className="field">
            Why should the AI go to “{next.name}”? (required, 3 to 300 characters)
            <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="toolbar">
            <Button type="submit" kind="primary" aria-disabled={busy || !reasonOk(reason)}>Set to {next.name.toLowerCase()}</Button>
            <Button onClick={() => setTo(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {error && <ErrorNote message={error} />}
      {!lead && <p className="note">Only the clinical lead can change this. Switch the demo role in the top bar.</p>}
    </>
  );
}

export function FaultSelect({ triage, lead }: { triage: Triage; lead: boolean }) {
  const { send, busy, error } = useChange();
  return (
    <>
      <div className="toolbar">
        <label className="field">
          Fault
          <select value={triage.fault ?? ''} disabled={!lead || busy} onChange={(e) => void send('/api/ai/settings', { fault: (e.target.value || null) as AiFault | null })}>
            <option value="">None, everything works</option>
            {FAULTS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </label>
        {triage.fault && <Pill tone="warning">Fault switched on</Pill>}
      </div>
      {error && <ErrorNote message={error} />}
    </>
  );
}

/** How often the simulated duty nurse accepts a warning. Sent when the slider is let go. */
export function AcceptSlider({ triage, lead }: { triage: Triage; lead: boolean }) {
  const { send, busy, error } = useChange();
  const [accept, setAccept] = useState<number | null>(null);
  const shown = accept ?? triage.accept;
  const save = async () => {
    if (accept !== null && accept !== triage.accept) await send('/api/ai/settings', { accept });
    setAccept(null);
  };
  return (
    <>
      <label className="field accept">
        <span>The duty nurse accepts <strong>{fmtPct(shown)}</strong> of the warnings</span>
        <input
          type="range" min={0} max={1} step={0.05} value={shown} disabled={!lead || busy}
          onChange={(e) => setAccept(Number(e.target.value))} onPointerUp={() => void save()} onKeyUp={() => void save()} onBlur={() => void save()}
        />
      </label>
      <p className="note">An assumption, not a measurement: we found no figure for triage nurses. The nearest one is low. Veterinary radiologists who read an X-ray first and then saw the AI changed 5% of the findings it disagreed with (Fogliato 2022). A warning that nobody accepts helps nobody.</p>
      {error && <ErrorNote message={error} />}
    </>
  );
}

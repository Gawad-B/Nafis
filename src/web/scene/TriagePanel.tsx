// The Triage tab of the Operations panel: the whole work of the triage desk, without leaving the 3D view. The
// parts are those of the Triage and AI control pages.
import { memo } from 'react';
import { useLive } from '../live';
import { runsTriage, useRole } from '../role';
import { Link } from '../router';
import type { Role } from '../../shared/types';
import { AcceptSlider, FaultSelect, Ladder, Silenced } from '../pages/ai/controls';
import { Disconnected, Remote } from '../pages/core/parts';
import { Case, ReadOnlyCase, Result } from '../pages/triage/desk';
import { clockWords, dutyWords, finishedLine, waitWords } from '../pages/triage/turn';
import { useDesk } from '../pages/triage/useDesk';
import type { Desk } from '../pages/triage/useDesk';
import { Button, ErrorNote, Icon, Pill, Segmented } from '../ui';
import type { IconName } from '../ui';

export type OpsTab = 'triage' | 'beds';

/** The tab Operations opens on, until another one is chosen. */
export const firstTab = (role: Role): OpsTab => (runsTriage(role) ? 'triage' : 'beds');

/** The number on the button Operations: who waits at the desk for this user. Null shows no number. */
export const deskBadge = (mode: 'auto' | 'manual' | undefined, atDesk: number, role: Role): number | null =>
  (mode === 'manual' && runsTriage(role) ? atDesk : null);

function Worker({ kind, icon, title, who, status, active }: {
  kind: 'nurse' | 'ai'; icon: IconName; title: string; who?: string; status: string; active: boolean;
}) {
  return (
    <p className={`hv-turn turn-${kind}${active ? ' active' : ''}`}>
      <Icon name={icon} size={16} />
      <strong>{title}</strong>
      {who && <span>{who}</span>}
      <Pill tone="neutral" icon={active ? 'arrow' : 'clock'}>{status}</Pill>
    </p>
  );
}

/** What is on the desk now, for a person. */
function AtDesk({ desk, role, running }: { desk: Desk; role: Role; running: boolean }) {
  const { triage, canTriage, queue, current, finished, left, busy, sending } = desk;
  if (finished) {
    return (
      <div className="desk-case">
        <h3>Patient {finished.patient.code}, decided</h3>
        <Result {...finished} left={left} onNext={desk.next} />
      </div>
    );
  }
  const counts = !triage?.hold;
  if (!current) return <p className="hv-muted">Nobody is at the desk. The next patient appears here.{counts && !running && ' The clock is paused.'}</p>;
  return (
    <>
      {queue.length > 1 && (
        <>
          <h3>At the desk: {queue.length} patients, longest wait first</h3>
          <ul className="hv-rows">
            {queue.map((p) => (
              <li key={p.caseId} className={p === current ? 'hv-chosen' : undefined}>
                <button type="button" className="hv-row" aria-current={p === current ? 'true' : undefined} onClick={() => desk.choose(p.caseId)}>
                  <strong>{p.code}</strong>
                  <span className="hv-row-detail">{p.complaints[0] ?? 'Reason not recorded'}, {waitWords(p, counts)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="desk-case">
        <h3>Patient {current.code}</h3>
        {queue.length === 1 && <p className="hv-muted">This patient has {waitWords(current, counts)}.</p>}
        {canTriage ? (
          <Case
            key={current.caseId} patient={current} run={desk.run} ai={triage?.ai ?? 0} role={role} busy={busy} sending={sending === 'level'} keys={false}
            onLevel={(level) => void desk.sendLevel(current, level)}
            onAnswer={(accept, reason, senior) => void desk.sendAnswer(current, accept, reason, senior)}
          />
        ) : <ReadOnlyCase patient={current} ai={triage?.ai ?? 0} manual />}
      </div>
    </>
  );
}

/** Apart from the data it is given, it only draws. `onTake` runs when somebody takes the desk. */
export function TriageView({ desk, role, running, onTake }: { desk: Desk; role: Role; running: boolean; onTake(): void }) {
  const { state, data, triage, canTriage, manual, turn, busy, error, setDesk } = desk;
  const lead = role === 'clinical_lead';
  if (!triage) return <p className="hv-muted">There is no triage desk to show yet.</p>;
  return (
    <div className="hv-triage">
      <Disconnected />
      <div className="hv-who">
        <Worker kind="nurse" icon={manual && canTriage ? 'patient' : 'staff'} {...turn.nurse} />
        <Worker kind="ai" icon="ai" title="AI" status={turn.ai.status} active={turn.ai.speaking} />
        <p className="sr-only" aria-live="polite">{turn.spoken}</p>
      </div>
      {canTriage ? (
        <div className="hv-buttons">
          {manual && (
            <Segmented
              label="Does the clock wait for you?" value={triage.hold ? 'wait' : 'run'} disabled={busy}
              options={[{ value: 'wait', label: 'Clock waits' }, { value: 'run', label: 'Clock runs' }]}
              onChange={(v) => void setDesk({ mode: 'manual', hold: v === 'wait' })}
            />
          )}
          <Button
            kind={manual ? 'plain' : 'primary'} aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              if (!manual) onTake();
              void setDesk({ mode: manual ? 'auto' : 'manual' });
            }}
          >
            {manual ? 'Hand back to the duty nurse' : 'Take the desk'}
          </Button>
        </div>
      ) : <p className="hv-muted">Only the triage nurse or the clinical lead can take the desk. Switch the demo role in the top bar.</p>}
      {manual && <p className="hv-muted">{clockWords(triage, running)}</p>}
      {error && <ErrorNote message={error} />}
      <Silenced triage={triage} quiet />
      <Remote state={{ ...state, data }}>
        {({ latest }) => (manual ? <AtDesk desk={desk} role={role} running={running} /> : (
          <>
            <p>{dutyWords(triage.ai, triage.accept)}</p>
            {latest.length > 0 && (
              <>
                <h3>Latest patients</h3>
                <ul className="hv-plain">
                  {latest.slice(0, 3).map((l) => <li key={l.caseId}>{finishedLine(l)}</li>)}
                </ul>
              </>
            )}
          </>
        ))}
      </Remote>
      <details>
        <summary>What the AI may do</summary>
        <div className="hv-allowed">
          <Ladder triage={triage} lead={lead} />
          {lead && (
            <>
              <AcceptSlider triage={triage} lead={lead} />
              <FaultSelect triage={triage} lead={lead} />
            </>
          )}
        </div>
      </details>
      <p className="hv-actions"><Link to="/triage">Open the full triage page</Link></p>
    </div>
  );
}

/**
 * `on`: the tab is on the screen. The part stays in the page when it is not. With an `onTake` that stays the same, a pointer
 * that moves over the building does not draw it again.
 */
export const TriagePanel = memo(function TriagePanel({ on, onTake }: { on: boolean; onTake(): void }) {
  const { live } = useLive();
  const { role } = useRole();
  const desk = useDesk(on);
  return <TriageView desk={desk} role={role} running={live?.running ?? false} onTake={onTake} />;
});

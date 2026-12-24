// The panels in the 3D view of whoever runs the beds: the waiting list, the move with its list of beds, the
// confirm card and the panel Operations. They reuse the side panel's look.
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode, RefObject } from 'react';
import type { ClockBody, HospitalModel, LiveState, Policy, RequestView, Role } from '../../shared/types';
import { ofOtherRun } from '../api';
import { DEPT_NAMES, POLICY_NAMES, fmtMin } from '../format';
import { useLive } from '../live';
import { runsBeds, useRole } from '../role';
import { AcuityBadge, Button, Segmented, TabPart, Tabs } from '../ui';
import { Icon } from '../ui/icons';
import { allowedChoices, byDepartment, needsReason, oldBedWords, reasonOk, whyNot } from './moves';
import type { BedChoice } from './moves';
import { TriagePanel } from './TriagePanel';
import type { OpsTab } from './TriagePanel';
import type { Moves } from './useMoves';

export const VIEWER_HINT = 'Switch the demo role at the top to Bed manager or Clinical lead to move patients.';

export const isManager = (role: Role) => runsBeds(role);

/**
 * Moves the focus into a panel or card when it opens, and gives it back to whatever opened it when it
 * closes. `key` changes when the panel shows something else, which takes the focus to the top again.
 */
export function usePanelFocus(ref: RefObject<HTMLElement | null>, key: string) {
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = ref.current;
    return () => {
      // Only if the focus was still in the panel, or was lost with it.
      const at = document.activeElement;
      if (at && at !== document.body && !panel?.contains(at)) return;
      if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>('.hv-canvas canvas')?.focus({ preventScroll: true });
    };
  }, [ref]);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [ref, key]);
}

function Panel({ title, focusKey, onClose, closeLabel = 'Close', className, children }: {
  title: string; focusKey: string; onClose(): void; closeLabel?: string; className?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  usePanelFocus(ref, focusKey);
  return (
    <aside className={className ? `hv-panel ${className}` : 'hv-panel'} aria-label={title} tabIndex={-1} ref={ref}>
      <header className="hv-panel-head">
        <h2>{title}</h2>
        <Button onClick={onClose}><Icon name="close" size={16} />{closeLabel}</Button>
      </header>
      <div className="hv-panel-body steps">{children}</div>
    </aside>
  );
}

const bedCode = (model: HospitalModel, id: number | null) =>
  id === null ? 'Emergency hallway' : model.beds.find((b) => b.id === id)?.code ?? `bed number ${id}`;

export function QueuePanel({ model, requests, error, chosen, onChoose, onMove, onClose }: {
  model: HospitalModel;
  requests: RequestView[] | null;
  error: string | null;
  chosen: number | null;
  onChoose(request: RequestView): void;
  onMove(caseId: number): void;
  onClose(): void;
}) {
  const manager = isManager(useRole().role);
  return (
    <Panel title="Bed queue" focusKey="queue" onClose={onClose}>
      {!manager && <p className="hv-muted">{VIEWER_HINT}</p>}
      {!requests && <p className="hv-muted">{error ?? 'Loading…'}</p>}
      {requests?.length === 0 && <p className="hv-muted">Nobody is waiting for a bed.</p>}
      {requests && requests.length > 0 && (
        <ol className="hv-rows">
          {requests.map((r) => (
            <li key={r.id} className={r.id === chosen ? 'hv-chosen' : undefined}>
              <button type="button" className="hv-row" aria-pressed={r.id === chosen} onClick={() => onChoose(r)}>
                <span className="hv-row-head">
                  <strong>{r.patientCode}</strong>
                  <AcuityBadge acuity={r.acuity} />
                </span>
                <span className={r.waitMin > r.targetMin ? 'hv-row-detail hv-late' : 'hv-row-detail'}>
                  Waiting {fmtMin(r.waitMin)}, target {fmtMin(r.targetMin)}{r.waitMin > r.targetMin ? ' (over)' : ''}
                </span>
                <span className="hv-row-detail">
                  Needs {DEPT_NAMES[r.unit]}{r.isolation !== 'none' ? `, ${r.isolation} isolation` : ''}
                </span>
                <span className="hv-row-detail">
                  Now: {DEPT_NAMES[r.fromDept]}, {r.fromBedId === null ? 'hallway, holds no bed' : bedCode(model, r.fromBedId)}
                </span>
                <span className="hv-row-detail">
                  Suggested: {r.suggestion.bedId === null ? 'keep waiting, no bed yet' : bedCode(model, r.suggestion.bedId)}
                </span>
              </button>
              {r.id === chosen && (
                <Button kind="primary" disabled={!manager} onClick={() => onMove(r.caseId)}>
                  <Icon name="arrow" size={16} />Move patient
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

/** What the person has to know now. In a long list or on a phone it is brought into sight. */
function Notice({ text }: { text: string | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // Newer browsers answer with a promise, which React must not take for a clean-up function.
    void ref.current?.scrollIntoView({ block: 'nearest' });
  }, [text]);
  return text === null ? null : <p className="hv-alert" role="alert" ref={ref}>{text}</p>;
}

function BedButton({ bed, onPick }: { bed: BedChoice; onPick(id: number): void }) {
  return (
    <li>
      <button type="button" className="hv-row" onClick={() => onPick(bed.bedId)}>
        <span className="hv-row-head">
          <strong>{bed.code}</strong>
          {bed.suggested && <span className="hv-tag">Suggested</span>}
        </span>
        <span className="hv-row-detail">{bed.words}</span>
      </button>
    </li>
  );
}

export function MoveList({ model, moves }: { model: HospitalModel; moves: Moves }) {
  const { state, options } = moves;
  const title = options ? `Move ${options.patientCode}` : 'Move patient';
  const allowed = options ? allowedChoices(options, model) : [];
  const beds = new Map(model.beds.map((b) => [b.id, b]));
  const blocked = (options?.beds ?? []).flatMap((b) => {
    const bed = beds.get(b.bedId);
    return bed && b.reasons.length > 0 ? [{ dept: bed.dept, code: bed.code, why: whyNot(b.reasons) }] : [];
  });
  return (
    <Panel title={title} focusKey={options ? `move ${options.caseId}` : 'move'} onClose={moves.cancel} closeLabel="Cancel">
      {state.at === 'loading' && <p className="hv-muted" role="status">Checking which beds can take this patient…</p>}
      {state.at === 'choosing' && <Notice text={state.notice} />}
      {options && (
        <>
          <p>
            From {bedCode(model, options.fromBedId)}
            {options.unit && <>. Needs {DEPT_NAMES[options.unit]}</>}.
          </p>
          {options.kind === 'none' && <p className="hv-alert">{options.why}</p>}
          {options.kind !== 'none' && (
            <>
              <p className="hv-muted">
                {allowed.length === 0 ? 'No bed can take this patient right now.' : 'Click a ringed bed, or choose one here.'}
              </p>
              {allowed[0]?.suggested && (
                <ul className="hv-rows"><BedButton bed={allowed[0]} onPick={moves.pick} /></ul>
              )}
              {byDepartment(allowed.filter((b) => !b.suggested)).map((group) => (
                <section key={group.dept}>
                  <h3>{DEPT_NAMES[group.dept]}</h3>
                  <ul className="hv-rows">
                    {group.beds.map((bed) => <BedButton key={bed.bedId} bed={bed} onPick={moves.pick} />)}
                  </ul>
                </section>
              ))}
              {blocked.length > 0 && (
                <details>
                  <summary>Beds that cannot take this patient ({blocked.length})</summary>
                  {byDepartment(blocked).map((group) => (
                    <section key={group.dept}>
                      <h3>{DEPT_NAMES[group.dept]}</h3>
                      <ul className="hv-plain">
                        {group.beds.map((bed) => (
                          <li key={bed.code} tabIndex={0}>
                            <span>{bed.code}</span>
                            <span className="hv-muted">{bed.why}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </details>
              )}
            </>
          )}
        </>
      )}
    </Panel>
  );
}

/** The last step before anything is sent. It sits beside the chosen bed when that bed is on screen. */
export function ConfirmCard({ model, moves, cardRef }: {
  model: HospitalModel; moves: Moves; cardRef: RefObject<HTMLFormElement | null>;
}) {
  const { state, reason, setReason } = moves;
  usePanelFocus(cardRef, 'confirm');
  if (state.at !== 'confirm' && state.at !== 'sending') return null;
  const { options, bedId } = state;
  const sending = state.at === 'sending';
  const bed = allowedChoices(options, model).find((b) => b.bedId === bedId);
  const from = model.beds.find((b) => b.id === options.fromBedId);
  const written = needsReason(options, bedId);
  const verb = options.kind === 'request' ? (written ? 'Assign instead' : 'Assign') : 'Move';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void moves.send();
  };
  return (
    <form className="hv-confirm" role="dialog" aria-label="Confirm the move" tabIndex={-1} ref={cardRef} onSubmit={submit}>
      <h2>{options.patientCode}</h2>
      <dl className="hv-facts">
        <div><dt>From</dt><dd>{bedCode(model, options.fromBedId)}</dd></div>
        <div><dt>To</dt><dd>{bed ? `${bed.code}, ${DEPT_NAMES[bed.dept]}` : bedCode(model, bedId)}</dd></div>
        <div><dt>Cost</dt><dd>{bed?.words}</dd></div>
      </dl>
      {from && <p className="hv-muted">{oldBedWords(from.dept)}</p>}
      {written && (
        <label className="field">
          Reason (required, 3 to 300 characters)
          <textarea required rows={2} value={reason} disabled={sending} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      {state.at === 'confirm' && <Notice text={state.notice} />}
      <div className="hv-buttons">
        <Button type="submit" kind="primary" disabled={sending || (written && !reasonOk(reason))}>
          <Icon name="check" size={16} />{sending ? 'Moving…' : verb}
        </Button>
        <Button disabled={sending} onClick={moves.back}>Back</Button>
        <Button disabled={sending} onClick={moves.cancel}>Cancel</Button>
      </div>
    </form>
  );
}

// The same words as the Bed queue page.
const POLICY_HELP: Record<Policy, string> = {
  fcfs: 'Longest wait first, in the first allowed bed.',
  priority: 'Highest priority score first, in the best allowed bed.',
  optimiser: 'All waiting patients and free beds are matched together.',
};
const POLICIES = (Object.keys(POLICY_HELP) as Policy[]).map((value) => ({ value, label: POLICY_NAMES[value] }));
const MODES: { value: LiveState['mode']; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'manual', label: 'I approve each bed' },
];

const OPS_TABS: { value: OpsTab; label: string }[] = [{ value: 'triage', label: 'Triage' }, { value: 'beds', label: 'Beds and picture' }];

/**
 * `living` is the switch "People and traffic", which only changes what this browser draws. `focusKey` changes when the
 * panel is asked for again, and `onTake` runs when somebody takes the triage desk.
 */
export function OperationsPanel({ living, onLiving, onClose, tab, onTab, onTake, focusKey }: {
  living: boolean; onLiving(on: boolean): void; onClose(): void; tab: OpsTab; onTab(tab: OpsTab): void; onTake(): void; focusKey: string;
}) {
  const { live, clock } = useLive();
  const manager = isManager(useRole().role);
  const [error, setError] = useState<string | null>(null);
  const locked = !manager || !live;
  const send = (body: ClockBody) => {
    setError(null);
    clock(body).catch((e: unknown) => {
      if (!ofOtherRun(e)) setError(e instanceof Error ? e.message : 'The setting could not be changed.');
    });
  };
  return (
    <Panel title="Operations" focusKey={focusKey} onClose={onClose} className="hv-ops">
      <Tabs label="Operations" value={tab} options={OPS_TABS} panelId="hv-ops-part" onChange={onTab} />
      <TabPart id="hv-ops-part" value="triage" current={tab}><TriagePanel on={tab === 'triage'} onTake={onTake} /></TabPart>
      <TabPart id="hv-ops-part" value="beds" current={tab}>
        {!manager && <p className="hv-muted">Switch the demo role at the top to Bed manager or Clinical lead to change the method and the mode.</p>}
        <section className="hv-setting">
          <h3>Assignment method</h3>
          <Segmented label="Assignment method" value={live?.policy ?? 'priority'} options={POLICIES} disabled={locked} onChange={(policy) => send({ policy })} />
          {live && <p className="hv-muted">{POLICY_HELP[live.policy]}</p>}
        </section>
        <section className="hv-setting">
          <h3>Mode</h3>
          <Segmented label="Mode" value={live?.mode ?? 'manual'} options={MODES} disabled={locked} onChange={(mode) => send({ mode })} />
          {live && (
            <p className="hv-muted">
              {live.mode === 'auto'
                ? 'Placed automatically, so the waiting list usually holds only patients with no allowed bed.'
                : 'Nothing moves until the bed manager or clinical lead approves.'}
            </p>
          )}
        </section>
        {error && <p className="hv-alert" role="alert">{error}</p>}
        <section className="hv-setting">
          <h3>Picture</h3>
          <label className="hv-switch">
            <input type="checkbox" role="switch" checked={living} onChange={(e) => onLiving(e.target.checked)} />
            People and traffic
          </label>
          <p className="hv-muted">People and cars are an illustration. Beds, numbers and queues are the data.</p>
        </section>
      </TabPart>
    </Panel>
  );
}

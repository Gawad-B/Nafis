// The working screen of whoever runs the beds: who is waiting, what the system suggests and why.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentProps, FormEvent, MouseEvent } from 'react';
import type { AuditRow, BlockReason, ClockBody, DecisionBody, LiveState, Policy, RequestView } from '../../shared/types';
import { ApiFailure, api, ofOtherRun } from '../api';
import { DEPT_NAMES, POLICY_NAMES, fmtDateTime, fmtMin, fmtNum } from '../format';
import { useLive } from '../live';
import { ACTOR_NAMES, runsBeds, useRole } from '../role';
import { reasonOk } from '../scene/reason';
import { Gauge } from '../charts';
import { AcuityBadge, Button, Chips, ErrorNote, JumpNav, Page, Panel, Pill, SearchField, Segmented, Table, useRowEntrance } from '../ui';
import { useFits as useTableFits } from '../ui/fit';
import { useApi } from '../useApi';
import { judge } from './core/decide';
import {
  ISOLATION_NAMES, SEX_NAMES, blockWords, blockedLines, costLines, costSummary, filterDecisions, matchWords, overTone, queueKey,
  readableDetail, scoreLines,
} from './core/helpers';
import type { DecisionKind, Part } from './core/helpers';
import { Disconnected, HeldNote, MoreRows, Remote, ShowMore, useBeds, useRestart } from './core/parts';
import { useSteady } from './core/steady';
import './queue.css';

const POLICY_HELP: Record<Policy, string> = {
  fcfs: 'Longest wait first, in the first allowed bed.',
  priority: 'Highest priority score first, in the best allowed bed.',
  optimiser: 'All waiting patients and free beds are matched together.',
};
const POLICIES = (Object.keys(POLICY_HELP) as Policy[]).map((value) => ({ value, label: POLICY_NAMES[value] }));
/** Rows drawn at first and with each "Show more"; hundreds of rows would make every refresh slow. */
const STEP = 50;
const MODES = [{ value: 'auto' as const, label: 'Automatic' }, { value: 'manual' as const, label: 'I approve each bed' }];

/** The bed or place the patient is waiting in, without the department name. */
function useSpot() {
  const beds = useBeds();
  return (r: RequestView) => (r.fromBedId === null ? 'Hallway' : beds(r.fromBedId)?.code ?? '');
}

function useBedName() {
  const beds = useBeds();
  return (id: number) => beds(id)?.code ?? `bed number ${id}`;
}

function Settings() {
  const { live, clock } = useLive();
  const { role } = useRole();
  const [error, setError] = useState<string | null>(null);
  const locked = !runsBeds(role) || !live;
  const send = (body: ClockBody) => {
    setError(null);
    clock(body).catch((e: unknown) => {
      if (!ofOtherRun(e)) setError(e instanceof Error ? e.message : 'The setting could not be changed.');
    });
  };
  return (
    <section className="panel settings" aria-label="How beds are chosen">
      <div className="toolbar">
        <div className="field">
          Method
          <Segmented label="Method" value={live?.policy ?? 'priority'} options={POLICIES} disabled={locked} onChange={(policy) => send({ policy })} />
        </div>
        <div className="field">
          Mode
          <Segmented label="Mode" value={live?.mode ?? 'manual'} options={MODES} disabled={locked} onChange={(mode) => send({ mode })} />
        </div>
      </div>
      <p className="note">
        {!live ? 'Waiting for the current settings.' : (
          <>
            {POLICY_HELP[live.policy]}{' '}
            {live.mode === 'auto'
              ? 'Placed automatically, so this list usually holds only patients with no allowed bed.'
              : 'Nothing moves until the bed manager or clinical lead approves.'}
          </>
        )}
        {!runsBeds(role) && ' Only the bed manager or clinical lead can change these.'}
      </p>
      {error && <ErrorNote message={error} />}
    </section>
  );
}

function List({ rows, shown, selected, onSelect, onMore, body }: {
  rows: RequestView[]; shown: number; selected: number | null; onSelect(r: RequestView): void; onMore(next: number): void;
  body: ComponentProps<'tbody'>;
}) {
  const spot = useSpot();
  const bedName = useBedName();
  const entrance = useRowEntrance();
  const fits = useTableFits();
  if (rows.length === 0) return <p className="empty" tabIndex={-1}>Nobody is waiting for a bed.</p>;
  return (
    <>
      <div className="table-box" ref={fits}>
        <table className="compact queue-list">
          <thead>
            <tr>
              {['Patient', 'Needs', 'Now in', 'Waiting so far', 'Suggestion'].map((h) => <th key={h} scope="col">{h}</th>)}
            </tr>
          </thead>
          <tbody {...body}>
            {rows.slice(0, shown).map((r) => (
              <tr key={r.id} ref={entrance} className={r.id === selected ? 'clickable selected' : 'clickable'} onClick={() => onSelect(r)}>
                <td>
                  <button type="button" className="pick" data-request={r.id} aria-pressed={r.id === selected} onClick={() => onSelect(r)}>
                    {r.patientCode}<span className="sr-only">, show details</span>
                  </button>
                  <span className="sub"><AcuityBadge acuity={r.acuity} /></span>
                </td>
                <td>
                  {DEPT_NAMES[r.unit]}
                  {r.isolation !== 'none' && <span className="sub">{r.isolation === 'airborne' ? 'Airborne' : 'Contact'} isolation</span>}
                </td>
                <td>
                  {DEPT_NAMES[r.fromDept]}
                  <span className="sub">{spot(r)}</span>
                </td>
                <td className="nowrap">
                  {fmtMin(r.waitMin)}
                  <Target waitMin={r.waitMin} targetMin={r.targetMin} />
                </td>
                <td className="nowrap">{r.suggestion.bedId === null ? <span className="muted">Keep waiting</span> : <strong>{bedName(r.suggestion.bedId)}</strong>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">A wait over its target is amber, and red from twice the target.</p>
      <ShowMore shown={shown} total={rows.length} step={STEP} onMore={onMore} />
    </>
  );
}

/** Under a wait: its target, or that it is over it. Red from twice the target, which the icon and hidden words say too. */
function Target({ waitMin, targetMin }: { waitMin: number; targetMin: number }) {
  const tone = overTone(waitMin, targetMin);
  if (tone === null) return <span className="sub">target {fmtMin(targetMin)}</span>;
  return (
    <span className="sub">
      <Pill tone={tone} icon={tone === 'bad' ? 'alert' : 'clock'}>
        over {fmtMin(targetMin)}
        {tone === 'bad' && <span className="sr-only">, at least twice the target</span>}
      </Pill>
    </span>
  );
}

function Parts({ title, note, parts, total }: { title: string; note: string; parts: Part[]; total: number }) {
  return (
    <div>
      <h3>{title}</h3>
      <p className="note">{note}</p>
      <table className="compact">
        <thead className="sr-only">
          <tr><th scope="col">Part</th><th scope="col">Reason</th><th scope="col">Points</th></tr>
        </thead>
        <tbody>
          {parts.map((p) => (
            <tr key={p.label}>
              <th scope="row">{p.label}</th>
              <td>{p.why}</td>
              <td className="num">{fmtNum(p.points, 1)}</td>
            </tr>
          ))}
          <tr>
            <th scope="row"><strong>Total</strong></th>
            <td />
            <td className="num"><strong>{fmtNum(total, 1)}</strong></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

interface Failure { message: string; reasons?: BlockReason[] }

/** The page's one gate for decisions: never more than one under way, whichever patient is shown. */
interface Gate {
  shut: boolean;
  /** Goes on every button that decides. Stops a press that must not count, and the page then says why. */
  guard(e: MouseEvent): void;
  /** Called with the patient whose decision is being sent, and with null when it was not taken. */
  saving(code: string | null): void;
}

function Actions({ request, gate, onDone, onStale, onNote }: {
  request: RequestView; gate: Gate; onDone(message: string): void; onStale(): void;
  /** For what went wrong after the user has moved on to another patient. */
  onNote(message: string): void;
}) {
  const { role } = useRole();
  const beds = useBeds();
  const bedName = useBedName();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState('');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<Failure | null>(null);
  const alert = useRef<HTMLDivElement>(null);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const manager = runsBeds(role);
  const { bedId, alternatives } = request.suggestion;
  // The list refreshes under the form, so a chosen bed may have been taken since.
  const pick = alternatives.find((a) => String(a.bedId) === chosen);

  // The list is loaded again after a refusal. When that takes away the button that was pressed, the focus goes
  // to the reason instead of being lost.
  useEffect(() => {
    if (document.activeElement === document.body) alert.current?.focus({ preventScroll: true });
  }, [bedId, alternatives.length]);

  const send = async (body: DecisionBody) => {
    gate.saving(request.patientCode);
    setFailure(null);
    try {
      await api.post<LiveState>(`/api/requests/${request.id}/decision`, body);
      onDone(`${request.patientCode} was assigned to ${bedName(body.bedId)}.`);
      return;
    } catch (e) {
      if (ofOtherRun(e)) {
        // The top bar shows the server's words, and this list goes with the old run.
        gate.saving(null);
        return;
      }
      const status = e instanceof ApiFailure ? e.status : 0;
      const reasons = e instanceof ApiFailure ? e.reasons : undefined;
      const message = status === 0
        ? `The server did not answer, so it is not known whether ${request.patientCode} was assigned to ${bedName(body.bedId)}. The list is being loaded again: check it before you decide again.`
        : e instanceof Error ? e.message : 'The bed could not be assigned.';
      if (here.current) setFailure({ message, reasons });
      else onNote(`${request.patientCode}: ${message}`);
      gate.saving(null);
      onStale();
    }
  };
  const override = (e: FormEvent) => {
    e.preventDefault();
    if (pick && reasonOk(reason)) void send({ action: 'override', bedId: pick.bedId, reason: reason.trim() });
  };

  return (
    <div className="detail">
      {!manager && <p className="note">Only the bed manager or clinical lead can assign beds. Switch the demo role at the top to Bed manager or Clinical lead.</p>}
      <div className="actions">
        {bedId !== null && (
          <Button kind="primary" disabled={!manager} aria-disabled={gate.shut} onClickCapture={gate.guard} onClick={() => void send({ action: 'accept', bedId })}>
            Assign {bedName(bedId)}
          </Button>
        )}
        {alternatives.length > 0 && (
          <Button disabled={!manager} aria-expanded={open} onClick={() => setOpen(!open)}>Choose another bed</Button>
        )}
      </div>
      {open && manager && alternatives.length > 0 && (
        <form className="choose" onSubmit={override}>
          <label className="field">
            Bed
            <select required value={pick ? chosen : ''} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Select a bed</option>
              {alternatives.map((a) => {
                const dept = beds(a.bedId)?.dept;
                return (
                  <option key={a.bedId} value={a.bedId}>
                    {bedName(a.bedId)}{dept ? `, ${DEPT_NAMES[dept]}` : ''} (cost {fmtNum(a.cost.total, 1)})
                  </option>
                );
              })}
            </select>
          </label>
          {pick && <p className="note">This bed: {costSummary(pick.cost)}.</p>}
          <label className="field">
            Reason for choosing a different bed (required, 3 to 300 characters)
            <textarea required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div>
            <Button type="submit" kind="primary" aria-disabled={gate.shut || !pick || !reasonOk(reason)} onClickCapture={gate.guard}>
              {pick ? `Assign ${bedName(pick.bedId)} instead` : 'Assign the chosen bed'}
            </Button>
          </div>
        </form>
      )}
      {failure && (
        <div role="alert" className="error-note" ref={alert} tabIndex={-1}>
          <div>
            <p>{failure.message}</p>
            {failure.reasons && (
              <ul>{failure.reasons.map((r) => <li key={r}>The bed is {blockWords(r)}.</li>)}</ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Detail({ request, onShow, onLeave, ...actions }: ComponentProps<typeof Actions> & {
  /** Called when this patient's details are on the page. */
  onShow(): void;
  /** Called just before this patient's details go, while the page still knows where the focus is. */
  onLeave(): void;
}) {
  useLayoutEffect(() => {
    onShow();
    return onLeave;
  }, [onShow, onLeave]);
  const beds = useBeds();
  const bedName = useBedName();
  const spot = useSpot();
  const { suggestion } = request;
  const { bedId, cost, alternatives, blocked, score } = suggestion;
  const dept = bedId === null ? undefined : beds(bedId)?.dept;
  const lines = blockedLines(blocked);
  return (
    <div className="detail steps">
      {/* First the suggestion and its buttons: whatever has to be explained below, they stay on the first screen. */}
      <p className="lead">
        {bedId === null
          ? <strong>Suggestion: keep waiting.</strong>
          : <><strong>Suggested bed: {bedName(bedId)}</strong>{dept ? ` in ${DEPT_NAMES[dept]}` : ''}.</>}
      </p>
      <Actions request={request} {...actions} />
      {bedId === null && (
        <div>
          <h3>Why there is no bed</h3>
          {lines.length > 0 ? (
            <>
              <ul>{lines.map((l) => <li key={l}>{l}</li>)}</ul>
              <p className="note">One bed can be ruled out for more than one reason.</p>
            </>
          ) : <p>Free beds that suit this patient are going to patients ahead in the order, or waiting for a better bed costs less.</p>}
        </div>
      )}
      <dl className="facts">
        <dt>Patient</dt><dd>{SEX_NAMES[request.sex]}, {request.age} years</dd>
        <dt>Triage</dt><dd><AcuityBadge acuity={request.acuity} /></dd>
        <dt>Diagnosis code</dt><dd>{request.diagnosis ?? 'Not recorded'}</dd>
        <dt>Needs</dt><dd>{DEPT_NAMES[request.unit]}</dd>
        <dt>Isolation</dt><dd>{ISOLATION_NAMES[request.isolation]}</dd>
        <dt>Now in</dt><dd>{DEPT_NAMES[request.fromDept]}, <span className="nowrap">{spot(request)}</span></dd>
        <dt>Waiting so far</dt><dd>{fmtMin(request.waitMin)} (target {fmtMin(request.targetMin)})</dd>
      </dl>
      <Gauge value={Math.round(score.total)} max={100} label="Priority score" />
      <Parts
        title="How the score is made up"
        note={suggestion.policy === 'fcfs'
          ? 'Out of 100. The current method orders patients by waiting time and does not use this score.'
          : 'Out of 100. A higher score is placed sooner.'}
        parts={scoreLines(request, score, request.waitMin, request.targetMin)}
        total={score.total}
      />
      {cost && (
        <Parts title="Cost of the suggested bed" note="Penalty points. Lower is better." parts={costLines(cost)} total={cost.total} />
      )}
      {alternatives.length > 0 && (
        <div>
          <h3>Other allowed beds</h3>
          <ul>
            {alternatives.map((a) => (
              <li key={a.bedId}><strong>{bedName(a.bedId)}</strong>: cost {fmtNum(a.cost.total, 1)}, {costSummary(a.cost)}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * The whole queue in four figures; every wait here is the wait so far of somebody still waiting. How many wait is the
 * live count, as in the menu: the list follows a moment later.
 */
function Summary({ rows }: { rows: RequestView[] | null }) {
  const { live } = useLive();
  const over = rows?.filter((r) => r.waitMin > r.targetMin).length;
  const offered = rows?.filter((r) => r.suggestion.bedId !== null).length;
  const longest = rows?.length ? rows.reduce((max, r) => Math.max(max, r.waitMin), 0) : undefined;
  const nobody = rows?.length === 0;
  const figures = [
    ['Waiting for a bed', fmtNum(live?.kpis.pending ?? rows?.length), 'Right now'],
    ['Past their target wait', fmtNum(over), 'By triage level'],
    ['Longest wait so far', nobody ? 'None' : fmtMin(longest), nobody ? 'Nobody is waiting' : 'Still waiting'],
    ['A bed suggested now', fmtNum(offered), nobody ? 'Nobody needs one' : 'The rest keep waiting for now'],
  ];
  return (
    <section className="panel queue-figures" aria-label="The queue in four figures">
      <dl>
        {figures.map(([label, value, detail]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd><strong>{value}</strong> <span>{detail}</span></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const KINDS: { value: DecisionKind | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'assign', label: 'As suggested' },
  { value: 'override', label: 'Changed the suggestion' },
  { value: 'transfer', label: 'Moved by hand' },
];
const DECISION_STEP = 12;

function Decisions({ changed }: { changed: string }) {
  const [shown, setShown] = useState(DECISION_STEP);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<DecisionKind | 'all'>('all');
  const state = useApi<AuditRow[]>('/api/audit?limit=200', 10_000);
  const { reload } = state;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else reload();
  }, [changed, reload]);
  const search = (words: string) => {
    setQuery(words);
    setShown(DECISION_STEP);
  };
  // A search for a patient of the old run would hide the new one's decisions.
  useRestart(() => {
    search('');
    setKind('all');
  });
  const filtered = kind !== 'all' || query.trim() !== '';
  return (
    <Panel
      title="Recent decisions" id="decisions"
      note="Who placed which patient, and the written reason when the suggestion was not followed. Search and filters cover the decisions among the newest 200 entries of the audit log."
    >
      <Remote state={state}>
        {(rows) => {
          const decisions = filterDecisions(rows, kind, query);
          return (
            <div className="flow stack decisions">
              {filtered && (
                <p className="decisions-filtered">
                  Filtered: {KINDS.find((k) => k.value === kind)?.label}{query.trim() && `, search "${query.trim()}"`}.
                </p>
              )}
              <Table<AuditRow>
                rows={decisions.slice(0, shown)}
                keyOf={(r) => r.id}
                empty={filtered ? 'No decision matches the search and filter.' : 'No beds have been assigned recently.'}
                columns={[
                  { key: 'at', label: 'Time', render: (r) => fmtDateTime(r.at) },
                  { key: 'actor', label: 'Decided by', render: (r) => ACTOR_NAMES[r.actor] ?? r.actor },
                  { key: 'action', label: 'Decision', render: (r) => (r.action === 'override' ? <Pill tone="warning">Changed the suggestion</Pill>
                    : r.action === 'transfer' ? <Pill tone="neutral" icon="arrow">Moved by hand</Pill>
                      : <Pill tone="neutral" icon="check">As suggested</Pill>) },
                  { key: 'detail', label: 'Details', render: (r) => readableDetail(r.detail) },
                ]}
              />
              <div className="decision-bar">
                <SearchField label="Search decisions" value={query} onChange={search} placeholder="Patient, bed, reason" />
                <Chips label="Decision" value={kind} options={KINDS} onChange={(k) => { setKind(k); setShown(DECISION_STEP); }} />
                <MoreRows shown={shown} total={decisions.length} step={DECISION_STEP} onMore={setShown} />
                {/* Said aloud only while searching or filtering, not with every new decision of the day. */}
                <span className="sr-only" role="status">{filtered ? matchWords(decisions.length) : ''}</span>
              </div>
            </div>
          );
        }}
      </Remote>
    </Panel>
  );
}

/** Keeps the explanation in view while the list scrolls, but only if all of it fits on the screen. */
function useFits() {
  const [fits, setFits] = useState(false);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    const check = () => {
      const bar = document.querySelector<HTMLElement>('.topbar')?.offsetHeight ?? 0;
      setFits(node.offsetHeight + bar + 24 <= window.innerHeight);
    };
    observer.current = new ResizeObserver(check);
    observer.current.observe(node);
    // The body changes size with the window.
    observer.current.observe(document.body);
  }, []);
  return { ref, fits };
}

/** The heading of the details, so that a screen reader says which patient is shown now. */
function focusHeading(panel: HTMLElement | null) {
  const heading = panel?.querySelector('h2');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

export default function Queue() {
  const { live } = useLive();
  /** Goes up with each decision: an answer asked for after it always replaces the rows, held or not. */
  const turn = useRef(0);
  const state = useApi<RequestView[], number>('/api/requests', 3000, { mark: () => turn.current });
  const [selected, setSelected] = useState<{ id: number; code: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shown, setShown] = useState(STEP);
  const side = useFits();
  const panel = useRef<HTMLDivElement | null>(null);
  const split = useRef<HTMLDivElement | null>(null);
  /** Row of the selection, so its neighbour can take over when it leaves the list. */
  const position = useRef(0);
  /** The patient of the last decision: has a bed, and leaves the list with the next answer. */
  const [assigned, setAssigned] = useState<number | null>(null);
  /** The patient whose decision is being sent. The ref is there for a second press before the next render. */
  const [saving, setSaving] = useState<string | null>(null);
  const sending = useRef<string | null>(null);
  /** When the patient on screen appeared by itself, or null when the user opened it. */
  const appeared = useRef<number | null>(null);
  const opened = useRef(false);
  /** Counts restarts. The ref is ahead of what is drawn for a moment, and in that moment the old patient is still on screen. */
  const restarts = useRef(0);
  const [drawn, setDrawn] = useState(0);
  /** Set after a decision: the focus belongs on the next patient once the new list is here... */
  const refocus = useRef(false);
  /** ...but only if it was still in the decision panel when the decided patient left. */
  const inPanel = useRef(false);
  const onShow = useCallback(() => {
    appeared.current = opened.current ? null : performance.now();
    opened.current = false;
  }, []);
  const onLeave = useCallback(() => {
    inPanel.current = panel.current?.contains(document.activeElement) ?? false;
  }, []);

  // A change in the live figures means the list is out of date, so do not wait for the timer.
  const changed = `${live?.kpis.pending}|${live?.mode}|${live?.policy}`;
  const last = useRef(changed);
  const { reload, data } = state;
  useEffect(() => {
    if (last.current === changed) return;
    last.current = changed;
    reload();
  }, [changed, reload]);

  const steady = useSteady(data, state.mark, queueKey);
  const rows = steady.data;

  useEffect(() => {
    if (!rows) return;
    const at = rows.findIndex((r) => r.id === selected?.id);
    if (at >= 0) {
      position.current = at;
      // Gone from the list: after "Start again" the same number belongs to a patient who waits once more.
      if (assigned !== null && selected?.id !== assigned && !rows.some((r) => r.id === assigned)) setAssigned(null);
      if (refocus.current && selected?.id !== assigned) {
        refocus.current = false;
        if (!inPanel.current) return;
        inPanel.current = false;
        const button = split.current?.querySelector<HTMLButtonElement>(`[data-request="${selected?.id}"]`);
        (button ?? split.current?.querySelector<HTMLButtonElement>('.pick'))?.focus();
      } else if (!refocus.current && inPanel.current) {
        // Somebody else decided this patient while the focus was in the panel, and took it away with the patient.
        inPanel.current = false;
        if (document.activeElement === document.body) focusHeading(panel.current);
      }
      return;
    }
    if (rows.length === 0) {
      if (inPanel.current) split.current?.querySelector<HTMLElement>('.empty')?.focus();
      inPanel.current = false;
      refocus.current = false;
      return;
    }
    const next = rows[Math.min(position.current, rows.length - 1)];
    // After an assignment the message about it is already on screen.
    if (selected && selected.id !== assigned) {
      setNotice(`${selected.code} is no longer waiting. Showing ${next.patientCode}.`);
    }
    setSelected({ id: next.id, code: next.patientCode });
  }, [rows, selected, assigned]);

  const select = (r: RequestView) => {
    opened.current = r.id !== selected?.id;
    setNotice(null);
    setSelected({ id: r.id, code: r.patientCode });
    // In one column the details sit below the list.
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest' }));
  };
  const save = (code: string | null) => {
    sending.current = code;
    setSaving(code);
  };
  const done = (id: number, message: string) => {
    save(null);
    setAssigned(id);
    refocus.current = true;
    setNotice(message);
    stale();
  };
  const stale = () => {
    turn.current += 1;
    reload();
  };

  useRestart(() => {
    restarts.current += 1;
    setDrawn(restarts.current);
    setSelected(null);
    setNotice(null);
    setAssigned(null);
    refocus.current = false;
    position.current = 0;
  });

  const request = rows?.find((r) => r.id === selected?.id);
  const placed = request !== undefined && request.id === assigned;
  const gate: Gate = {
    shut: saving !== null || placed,
    saving: save,
    guard: (e) => {
      if (restarts.current !== drawn) {
        // The write would carry the new run with the old patient's number, which may be somebody else now.
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const shownMs = appeared.current === null ? null : e.timeStamp - appeared.current;
      const verdict = judge(e.detail, sending.current !== null || placed, shownMs);
      if (verdict === 'go') return;
      e.preventDefault();
      e.stopPropagation();
      if (verdict === 'busy' && sending.current !== null) setNotice(`The decision for ${sending.current} is still being saved. Press again when it is done.`);
      if (verdict === 'early' && request) {
        const ignored = `The extra click was not counted: ${request.patientCode} is shown now.`;
        setNotice((now) => (now?.endsWith(ignored) ? now : [now, ignored].filter(Boolean).join(' ')));
      }
    },
  };
  const waiting = live?.kpis.pending ?? data?.length;
  return (
    <Page
      title="Bed queue" asOf={live?.nowIso} intro="Patients waiting for a bed, in the order the system will deal with them."
      actions={<JumpNav label="On this page" items={[{ id: 'queue', label: 'Waiting', count: waiting }, { id: 'decisions', label: 'Recent decisions' }]} />}
    >
      <Disconnected />
      <Settings />
      <Summary rows={data} />
      <div className="queue-split" ref={split}>
        <Panel title="Waiting for a bed" id="queue" note="Select a patient to see why this bed." tag="generated">
          <HeldNote show={steady.behind} />
          <Remote state={{ ...state, data: rows }} height={300}>
            {(list) => (
              <div className="flow detail">
                <List rows={list} shown={shown} selected={selected?.id ?? null} onSelect={select} onMore={setShown} body={steady.holders} />
              </div>
            )}
          </Remote>
        </Panel>
        <div ref={panel} className={side.fits ? 'sticky' : undefined}>
          <div ref={side.ref}>
            {/* Always in the page, so a screen reader hears what is put into it. Here it does not move the rows. */}
            <div role="status" className={notice ? 'notice beside' : 'sr-only'}>{notice}</div>
            <Panel title={request ? `${request.patientCode}: why this bed` : 'Why this bed'}>
              {request ? (
                <Detail key={request.id} request={request} gate={gate} onDone={(message) => done(request.id, message)} onStale={stale} onNote={setNotice} onShow={onShow} onLeave={onLeave} />
              ) : (
                <p className="empty">
                  {selected ? `${selected.code} is no longer waiting for a bed.` : 'When a patient is waiting, the reasons appear here.'}
                </p>
              )}
            </Panel>
          </div>
        </div>
      </div>
      <Decisions changed={changed} />
    </Page>
  );
}

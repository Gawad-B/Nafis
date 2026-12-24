// The triage desk. The person chooses a level first; only then is the AI's second reading opened. Afterwards the page
// tells what became of the real patient.
import type { Acuity, TriageLine } from '../../shared/types';
import { fmtTime } from '../format';
import { useLive } from '../live';
import { ACTOR_NAMES, useRole } from '../role';
import { Link } from '../router';
import { AcuityBadge, Button, ErrorNote, Icon, Page, Panel, Pill, Segmented, Table, Tip } from '../ui';
import type { IconName } from '../ui';
import { plural } from './core/helpers';
import { Disconnected, Remote } from './core/parts';
import { Case, ReadOnlyCase, Result } from './triage/desk';
import { aiSaid, answerWord, clockWords, dutyWords, raisedWords, waitWords } from './triage/turn';
import type { Turn } from './triage/turn';
import { keptFor, useDesk } from './triage/useDesk';
import type { Kept } from './triage/useDesk';

// ---------- Your record in this run ----------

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
      <div className="stack"><Table
        key={count}
        rows={[line('First choice', (k) => k.first), line('After the second reading', (k) => k.final), line('The real nurse', (k) => k.nurse!)]}
        keyOf={(r) => r.name}
        empty=""
        columns={[
          { key: 'name', label: 'Who', render: (r) => r.name },
          { key: 'found', label: 'Critical patients recognised', num: true, render: (r) => <><Cell label="Critical patients recognised" />{r.found}</> },
          { key: 'over', label: 'Others at level 1 or 2', num: true, render: (r) => <><Cell label="Others at level 1 or 2" />{r.over}</> },
        ]}
      /></div>
      <p className="note">Critical means intensive care or death. The <Link to="/practice">Practice page</Link> has more critical patients in less time.</p>
    </Panel>
  );
}

// ---------- Who is working ----------

function Card({ kind, icon, title, who, does, status, active }: {
  kind: 'nurse' | 'ai'; icon: IconName; title: string; who: string; does: string; status: string; active: boolean;
}) {
  return (
    <section className={`turn turn-${kind}${active ? ' active' : ''}`} aria-label={title}>
      <h2><Icon name={icon} />{title}</h2>
      <p><strong>{who}</strong></p>
      <p className="note">{does}</p>
      <p><Pill tone="neutral" icon={active ? 'arrow' : 'clock'}>{status}</Pill></p>
    </section>
  );
}

function Who({ turn, mine }: { turn: Turn; mine: boolean }) {
  return (
    <div className="who-strip">
      <Card
        kind="nurse" icon={mine ? 'patient' : 'staff'} title={turn.nurse.title} who={turn.nurse.who}
        does="Chooses the level first, 1 to 5. 1 is most urgent." status={turn.nurse.status} active={turn.nurse.active}
      />
      <p className="then"><Icon name="arrow" />then</p>
      {/* The AI is marked as speaking, never as deciding. */}
      <Card
        kind="ai" icon="ai" title="AI" who="A computer model"
        does="Can only argue for more urgency. It never sets a level." status={turn.ai.status} active={turn.ai.speaking}
      />
      <p className="last-word"><Icon name="check" />{turn.lastWord}</p>
      <p className="sr-only" aria-live="polite">{turn.spoken}</p>
    </div>
  );
}

// ---------- Latest patients ----------

/** The label is read on a phone, where the head of the table is gone. */
const Cell = ({ label }: { label: string }) => <span className="cell-label">{label}: </span>;

function Latest({ lines }: { lines: TriageLine[] }) {
  return (
    <Panel title="Latest patients: who did what" note="The last 8 finished triages, newest first.">
      <div className="stack latest">
        <Table
          rows={lines}
          keyOf={(l) => l.caseId}
          rowClass={(l) => (raisedWords(l) ? 'ai-raised' : undefined)}
          empty="No patient has finished triage yet. They appear here as the clock runs."
          columns={[
            { key: 'at', label: 'Time', render: (l) => fmtTime(l.at) },
            { key: 'code', label: 'Patient', render: (l) => <Link to={`/patients?id=${l.caseId}`}>{l.code}</Link> },
            { key: 'nurse', label: 'Chose first', render: (l) => <><Cell label="Chose first" /><AcuityBadge acuity={l.nurseLevel} /><span className="sub">{ACTOR_NAMES[l.nurseBy] ?? l.nurseBy}</span></> },
            {
              key: 'ai', label: 'AI said', render: (l) => {
                const raised = raisedWords(l);
                return <><Cell label="AI said" />{aiSaid(l)}{raised && <span className="sub"><span className="mark mark-ai">{raised}</span></span>}</>;
              },
            },
            {
              key: 'final', label: 'Final decision', render: (l) => (
                <>
                  <Cell label="Final decision" /><AcuityBadge acuity={l.finalLevel} />
                  <span className="sub">{ACTOR_NAMES[l.finalBy] ?? l.finalBy}{l.answer && `, ${answerWord(l.answer)}`}</span>
                </>
              ),
            },
          ]}
        />
      </div>
    </Panel>
  );
}

// ---------- The page ----------

export default function Triage() {
  const { live } = useLive();
  const { role, setRole } = useRole();
  const desk = useDesk();
  const { state, triage, canTriage, manual, queue, current, finished, left, turn, busy, sending, error, setDesk } = desk;

  const raised = triage?.raised.length ?? 0;
  const raisedNow = `${plural(raised, 'patient')} in the hospital ${raised === 1 ? 'was' : 'were'} made more urgent by an accepted warning.`;

  return (
    <Page
      title="Triage"
      intro="Every patient is triaged here first. The nurse chooses a level, then the AI gives a second reading. The last word is never the AI’s. With nobody at the desk, the nurse is simulated."
    >
      <Disconnected />
      {triage && (
        <div className="who-is">
          <Who turn={turn} mine={manual && canTriage} />
          <div className="desk-bar">
            <p>
              {manual ? clockWords(triage, live?.running ?? false) : dutyWords(triage.ai, triage.accept)}
            </p>
            {canTriage ? (
              <>
                {manual && (
                  <Segmented
                    label="Does the clock wait for you?" value={triage.hold ? 'wait' : 'run'} disabled={busy}
                    options={[{ value: 'wait', label: 'Clock waits' }, { value: 'run', label: 'Clock runs' }]}
                    onChange={(v) => void setDesk({ mode: 'manual', hold: v === 'wait' })}
                  />
                )}
                <Button kind={manual ? 'plain' : 'primary'} aria-disabled={busy} onClick={() => void setDesk({ mode: manual ? 'auto' : 'manual' })}>
                  {manual ? 'Hand back to the duty nurse' : 'Take the desk'}
                </Button>
              </>
            ) : <Button kind="primary" onClick={() => setRole('triage_nurse')}>Switch role to Triage nurse</Button>}
          </div>
        </div>
      )}
      {error && <ErrorNote message={error} />}

      <Remote state={state} height={360}>
        {(data) => (
          <>
          {/* In automatic mode the news is what was decided, not an empty desk. */}
          {!manual && <Latest lines={data.latest} />}
          {!manual && queue.length === 0 ? (
            <Panel title="At the desk">
              <p className="empty">
                Nobody is waiting for triage. The duty nurse triages each patient in a moment.{canTriage && ' Take the desk to decide yourself.'}
                {raised > 0 && ` ${raisedNow}`}{live && !live.running && ' The clock is paused.'}
              </p>
            </Panel>
          ) : (
          <div className="desk">
            <Panel
              title="At the desk"
              note={queue.length === 0 ? 'Nobody is waiting for triage.' : `${plural(queue.length, 'patient')}, longest wait first.`}
              tip="Real visits to emergency departments, from the United States survey NHAMCS. Names and hospitals are not in the data."
            >
              {queue.length === 0
                ? <p className="empty">{raised > 0 ? raisedNow : 'New patients come as the clock runs.'}</p>
                : (
                  <ul className="desk-list">
                    {queue.map((p) => (
                      <li key={p.caseId}>
                        <button type="button" aria-current={!finished && p === current ? 'true' : undefined} onClick={() => desk.choose(p.caseId)}>
                          <strong>{p.code}</strong>
                          <span>{p.complaints[0] ?? 'Reason not recorded'}</span>
                          <span className="sub">{fmtTime(p.arrivedAt)}, {waitWords(p, manual && !triage?.hold)}</span>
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
                  <Result {...finished} left={left} onNext={desk.next} />
                ) : !current ? (
                  <p className="empty">
                    Nobody is at the desk. The next patient appears here.{' '}
                    {live && !live.running && 'The clock is paused.'}
                  </p>
                ) : manual && canTriage ? (
                  <Case
                    key={current.caseId} patient={current} run={desk.run} ai={triage?.ai ?? 0} role={role} busy={busy} sending={sending === 'level'}
                    onLevel={(level) => void desk.sendLevel(current, level)}
                    onAnswer={(accept, reason, senior) => void desk.sendAnswer(current, accept, reason, senior)}
                  />
                ) : (
                  <ReadOnlyCase patient={current} ai={triage?.ai ?? 0} manual={manual} />
                )}
              </div>
            </Panel>
          </div>
          )}
          {manual && <Latest lines={data.latest} />}
          </>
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

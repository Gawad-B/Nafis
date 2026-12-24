// Every patient who has arrived, with a side panel for one patient.
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { DeptCode, Paged, PatientDetail, PatientSummary } from '../../shared/types';
import { ACUITY_NAMES, DEPT_NAMES, fmtDateTime, fmtMin, fmtNum, fmtPct } from '../format';
import { useLive } from '../live';
import { ACTOR_NAMES } from '../role';
import { navigate, useRoute } from '../router';
import { AcuityBadge, Button, Chips, DataTag, Drawer, Page, Panel, Pill, TabPanel, Table, Tabs, Tip } from '../ui';
import { useApi } from '../useApi';
import { describeDiagnosis } from './core/diagnosis';
import { ISOLATION_NAMES, SEX_NAMES, STATUS_NAMES, STATUS_TONES, methodName, plural } from './core/helpers';
import { Disconnected, HeldNote, Remote, useRestart } from './core/parts';
import { useSteady } from './core/steady';
import { OUTCOMES } from './triage/parts';
import './patients.css';

const PAGE = 25;
type Filter = 'all' | PatientSummary['status'];
const FILTERS = (['all', 'waiting', 'in_ed', 'boarding', 'inpatient', 'discharged', 'left_ed'] as const)
  .map((value) => ({ value, label: value === 'all' ? 'All' : STATUS_NAMES[value] }));

type Triage = 'all' | '1' | '2' | '3' | '4' | '5';
const TRIAGE: { value: Triage; label: string }[] = [
  { value: 'all', label: 'All' },
  ...([1, 2, 3, 4, 5] as const).map((n) => ({ value: `${n}` as Triage, label: `${n} ${ACUITY_NAMES[n]}` })),
];
/** The departments that can hold a patient. */
type Location = 'all' | DeptCode;
const LOCATIONS: { value: Location; label: string }[] = [
  { value: 'all', label: 'All' },
  ...(['ER', 'ICU', 'SDU', 'MED', 'SUR', 'PSY', 'ISO'] as const).map((d) => ({ value: d, label: DEPT_NAMES[d] })),
];

const place = (p: PatientSummary) => (p.dept ? `${DEPT_NAMES[p.dept]}${p.bedCode ? `, ${p.bedCode}` : ''}` : 'No bed');
const ESTIMATED = 'Estimated: not recorded in the source.';

function measured(value: number | null, unit: string, digits = 0) {
  return value === null ? 'Not recorded' : `${fmtNum(value, digits)}${unit}`;
}

const StatusPill = ({ status }: { status: PatientSummary['status'] }) => (
  <Pill tone={STATUS_TONES[status]} icon={status === 'inpatient' ? 'bed' : undefined}>{STATUS_NAMES[status]}</Pill>
);

const categoryCode = (code: string) => code.slice(0, 3).toUpperCase();

/** What a diagnosis code stands for, as far as its first three characters say. Spans only: it sits in a Tip too. */
function DiagnosisWords({ code }: { code: string }) {
  const { category, chapter } = describeDiagnosis(code);
  return (
    <>
      {category && <span className="sub">Category {categoryCode(code)}: {category}</span>}
      <span className="sub">Chapter: {chapter}</span>
      <span className="sub">
        <DataTag kind="derived" />{' '}
        {category
          ? 'The title is that of the three-character category, not of the full code.'
          : 'No category title is held for this code, so the chapter describes it.'}
      </span>
    </>
  );
}

/** One part of the record, under the tag that says where its values come from. */
function Part({ title, tag, note, children }: { title: string; tag: 'real' | 'derived' | 'generated'; note: string; children: ReactNode }) {
  return (
    <section>
      <div className="part-head">
        <h3>{title}</h3>
        <DataTag kind={tag} />
      </div>
      <p className="note">{note}</p>
      {children}
    </section>
  );
}

const chooser = (who: string): string => (ACTOR_NAMES[who] ? `The ${ACTOR_NAMES[who].toLowerCase()}` : who);
const CALM: Record<string, string> = {
  quiet: 'The AI had no warning.', unsure: 'The AI was not sure, which is no reason for a warning.', unreadable: 'The AI could not read this patient.',
};

/** The triage step by step: who said what, in the order in which it happened, and what became of the patient. */
function TriageStory({ t }: { t: NonNullable<PatientDetail['triage']> }) {
  const { ai } = t;
  return (
    <Part title="Triage in this hospital" tag="generated" note="The nurse chooses first, then the AI may argue for more urgency. The AI never decides.">
      <ol className="stays">
        <li>
          <strong>{chooser(t.nurseBy)} chose level {t.nurseLevel}</strong>
          <span className="sub">{fmtDateTime(t.nurseAt)}</span>
        </li>
        <li>
          {ai === null ? 'The AI was off or silent.' : ai.level === null ? CALM[ai.state] : (
            <>
              <strong>The AI {t.answer === null ? 'agreed: level' : 'argued for level'} {ai.level}</strong>
              {ai.reasons.map((r) => <span className="sub" key={r}>{r}</span>)}
            </>
          )}
          {ai?.risk != null && <span className="sub">Estimated chance of intensive care or death: {ai.risk < 0.01 ? 'under 1%' : fmtPct(ai.risk)}</span>}
        </li>
        <li>
          <strong>Level {t.finalLevel} is in force</strong>
          <span className="sub">
            {t.answer === 'accepted' ? `${chooser(t.finalBy)} accepted the warning.` : t.answer === 'rejected' ? `${chooser(t.finalBy)} turned the warning down.`
              : t.answer === 'unanswered' ? 'Nobody answered the warning in time.' : 'There was nothing to answer.'}
            {t.reason && ` Reason: “${t.reason}”.`}{t.senior && t.finalBy !== 'clinical_lead' && ' A senior nurse or doctor agreed.'}
          </span>
        </li>
        {t.truth && (
          <li>
            <strong>The real patient {OUTCOMES[t.truth.outcome]}</strong>
            {t.truth.critical && <span className="sub over">Critical. {t.finalLevel <= 2 ? 'The level in force shows it.' : 'The level in force does not show it.'}</span>}
          </li>
        )}
      </ol>
    </Part>
  );
}

function Detail({ p }: { p: PatientDetail }) {
  const v = p.vitals;
  return (
    <>
      <p className="where"><StatusPill status={p.status} /> <span>{place(p)}</span></p>
      <Part title="Visit" tag="real" note="Taken from a public record of one real emergency visit.">
        <dl className="facts">
          <dt>Age</dt><dd>{p.age} years</dd>
          <dt>Sex</dt><dd>{SEX_NAMES[p.sex]}</dd>
          <dt>{p.triage ? 'Triage level of the real nurse' : 'Triage'}</dt>
          <dd>
            {p.triage?.truth?.nurseLevel ? <AcuityBadge acuity={p.triage.truth.nurseLevel} /> : <AcuityBadge acuity={p.triage ? p.triage.nurseLevel : p.acuity} />}
            {p.acuityImputed && <span className="sub">{ESTIMATED}</span>}
          </dd>
          <dt>Diagnosis code</dt>
          <dd>
            {p.diagnosis ?? (p.acuity === null ? 'Held back until the triage is done' : 'Not recorded')}
            {p.diagnosis && <DiagnosisWords code={p.diagnosis} />}
          </dd>
          <dt>Wait for a bed in the source hospital’s emergency department</dt><dd>{p.realBoardedMin === null ? 'Not recorded' : fmtMin(p.realBoardedMin)}</dd>
          <dt>Length of stay</dt>
          <dd>
            {measured(p.losDays, ' days', 1)}
            {p.losImputed && p.losDays !== null && <span className="sub">{ESTIMATED}</span>}
          </dd>
        </dl>
      </Part>
      <Part title="Vital signs on arrival" tag="real" note="From the same record.">
        <dl className="facts">
          <dt>Temperature</dt><dd>{measured(v.tempC, ' degrees Celsius', 1)}</dd>
          <dt>Pulse</dt><dd>{measured(v.pulse, ' beats per minute')}</dd>
          <dt>Breathing rate</dt><dd>{measured(v.resp, ' breaths per minute')}</dd>
          <dt>Blood pressure</dt>
          <dd>{v.sbp === null || v.dbp === null ? 'Not recorded' : `${v.sbp} over ${v.dbp} millimetres of mercury`}</dd>
          <dt>Oxygen saturation</dt><dd>{measured(v.spo2, '%')}</dd>
        </dl>
      </Part>
      {p.triage && <TriageStory t={p.triage} />}
      <Part title="Isolation" tag="derived" note="Set by a stated rule from the diagnosis code.">
        <p>{ISOLATION_NAMES[p.isolation]}</p>
      </Part>
      <Part title="Stay in this hospital" tag="generated" note="Times, beds and waits come from the simulation.">
        <dl className="facts">
          <dt>Arrived (simulated date)</dt><dd>{fmtDateTime(p.arrivedAt)}</dd>
          <dt>Wait to see a care provider</dt>
          <dd>
            {p.providerWaitMin === null ? 'Not seen yet' : fmtMin(p.providerWaitMin)}
            {p.waitImputed && <span className="sub">The source record had no waiting time, so a typical one was used.</span>}
          </dd>
        </dl>
        {p.stays.length === 0 ? <p className="empty">No bed so far.</p> : (
          <ol className="stays">
            {p.stays.map((s) => (
              <li key={`${s.bedCode}-${s.from}`}>
                <strong>{s.bedCode}</strong>, {DEPT_NAMES[s.dept]}
                <span className="sub">{fmtDateTime(s.from)} to {s.to ? fmtDateTime(s.to) : 'now'}</span>
                {s.transfer ? (
                  <span className="sub">Moved by hand. Reason: {s.reason ?? 'none recorded'}</span>
                ) : (
                  <>
                    <span className="sub">{s.waitMin === null ? '' : `Waited ${fmtMin(s.waitMin)}. `}{methodName(s.method)}.</span>
                    {s.override && <span className="sub over">Suggestion changed. Reason: {s.reason ?? 'none recorded'}</span>}
                  </>
                )}
              </li>
            ))}
          </ol>
        )}
      </Part>
    </>
  );
}

function PatientDrawer({ id }: { id: string | null }) {
  const valid = id !== null && /^\d+$/.test(id);
  const state = useApi<PatientDetail>(valid ? `/api/patients/${id}` : null, 5000);
  const patient = state.data;
  return (
    <Drawer open={id !== null} title={patient ? `Patient ${patient.code}` : 'Patient'} onClose={() => navigate('/patients')}>
      {valid
        ? <Remote state={state}>{(p) => <Detail p={p} />}</Remote>
        : <p className="empty">There is no patient at this address.</p>}
    </Drawer>
  );
}

/** What a reader would see change in the list. */
const listKey = ({ rows, total }: Paged<PatientSummary>) =>
  `${total};${rows.map((p) => `${p.id}:${p.status}:${p.dept}:${p.bedCode}`).join()}`;

export default function Patients() {
  const { params } = useRoute();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [triage, setTriage] = useState<Triage>('all');
  const [location, setLocation] = useState<Location>('all');
  const { live } = useLive();
  const box = useRef<HTMLInputElement>(null);
  const filtering = filter !== 'all' || triage !== 'all' || location !== 'all' || search !== '' || query !== '';
  const clear = () => {
    setFilter('all'); setTriage('all'); setLocation('all'); setSearch(''); setQuery(''); setOffset(0);
    // The button goes with the filters, so the focus is handed to the search field.
    box.current?.focus();
  };

  // Ask the server only once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = search.trim();
      if (next === query) return;
      setQuery(next);
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, query]);

  const wanted = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if (filter !== 'all') wanted.set('status', filter);
  if (triage !== 'all') wanted.set('acuity', triage);
  if (location !== 'all') wanted.set('dept', location);
  if (query) wanted.set('q', query);
  // Another page of the same list keeps the old rows until it is here; another tab or search never does.
  const state = useApi<Paged<PatientSummary>, number>(`/api/patients?${wanted}`, 5000, { keep: `${filter} ${triage} ${location} ${query}`, mark: () => offset });
  const steady = useSteady(state.data, state.mark, listKey);
  useRestart(() => {
    setOffset(0);
    if (params.get('id') !== null) navigate('/patients');
  });
  /** The first row on screen, which is not `offset` while the next page is on its way. */
  const from = steady.mark ?? offset;

  return (
    <Page title="Patients" asOf={live?.nowIso} intro="Everyone who has arrived at the hospital. Select a row for the full record.">
      <Disconnected />
      <Tabs label="Status" value={filter} options={FILTERS} panelId="patient-list" onChange={(value) => { setFilter(value); setOffset(0); }} />
      <div className="toolbar">
        <label className="field">
          Patient code or diagnosis code starts with
          <input ref={box} type="search" value={search} maxLength={20} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {filtering && <Button onClick={clear}>Clear filters</Button>}
      </div>
      <div className="patient-filters">
        <Chips label="Triage level" value={triage} options={TRIAGE} onChange={(value) => { setTriage(value); setOffset(0); }} />
        <Chips label="Location now" value={location} options={LOCATIONS} onChange={(value) => { setLocation(value); setOffset(0); }} />
      </div>
      <TabPanel id="patient-list" value={filter}>
      <Panel
        title="Patient list"
        tag="generated"
        note="Patient details come from real records; where they are now is simulated."
      >
        {filtering && (
          // The tabs and chips are not all on paper, so the printout says what was left out.
          <p className="note on-paper">
            Filtered list. Status: {filter === 'all' ? 'all' : STATUS_NAMES[filter]}. Triage level: {triage === 'all' ? 'all' : triage}.
            {' '}Location now: {location === 'all' ? 'all' : DEPT_NAMES[location]}.{query && ` Code starts with: ${query}.`}
          </p>
        )}
        <HeldNote show={steady.behind} />
        <Remote state={{ ...state, data: steady.data }} height={480}>
          {({ rows, total }) => (
            <div className={state.stale ? 'flow detail patient-list stale' : 'flow detail patient-list'} aria-busy={state.stale && state.loading}>
              <Table<PatientSummary>
                body={steady.holders}
                rows={rows}
                keyOf={(p) => p.id}
                onRow={(p) => navigate(`/patients?id=${p.id}`)}
                empty={filtering ? 'No patient matches this search.' : 'No patient has arrived yet.'}
                columns={[
                  { key: 'code', label: 'Patient', render: (p) => <strong className="nowrap">{p.code}</strong> },
                  { key: 'age', label: 'Age', num: true, render: (p) => p.age },
                  { key: 'sex', label: 'Sex', render: (p) => SEX_NAMES[p.sex] },
                  { key: 'triage', label: 'Triage', render: (p) => <AcuityBadge acuity={p.acuity} /> },
                  {
                    key: 'diagnosis', label: 'Diagnosis code', render: (p) => (p.diagnosis === null ? 'Not recorded' : (
                      <span className="nowrap">
                        {p.diagnosis}{' '}
                        <Tip label={`diagnosis code ${p.diagnosis} of patient ${p.code}`}><DiagnosisWords code={p.diagnosis} /></Tip>
                      </span>
                    )),
                  },
                  {
                    key: 'arrived', label: 'Arrived', render: (p) => {
                      const [date, time] = fmtDateTime(p.arrivedAt).split(', ');
                      return <span className="nowrap">{date}<span className="sub">{time}</span></span>;
                    },
                  },
                  { key: 'status', label: 'Status', render: (p) => <StatusPill status={p.status} /> },
                  { key: 'place', label: 'Where', render: place },
                ]}
              />
              <div className="pager">
                <Button aria-disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous page</Button>
                <Button aria-disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next page</Button>
                <span className="muted" role="status">
                  {total === 0 || rows.length === 0 ? plural(total, 'patient') : `${fmtNum(from + 1)} to ${fmtNum(from + rows.length)} of ${plural(total, 'patient')}`}
                </span>
              </div>
            </div>
          )}
        </Remote>
      </Panel>
      </TabPanel>
      <PatientDrawer id={params.get('id')} />
    </Page>
  );
}

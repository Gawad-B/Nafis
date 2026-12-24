// Department layout: where departments sit now, and where three search methods would put them.
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { DeptCode, LayoutMethod, LayoutReport, LayoutResult, TriagePaths, ZoneReport } from '../../shared/types';
import { api } from '../api';
import { LineChart } from '../charts';
import { DEPT_NAMES, fmtNum, fmtPct } from '../format';
import { Button, Chips, Disclosure, ErrorNote, Loading, Page, Panel, SearchField, Segmented, Stat, Table } from '../ui';
import { useApi } from '../useApi';
import { Disconnected, MoreRows } from './core/parts';
import { FloorPlan } from './analysis/FloorPlan';
import { convergence, movedFrom, savedShare, topFlows } from './analysis/helpers';
import { Status } from './analysis/parts';
import { averageMetres, COLUMNS_NOTE, metresChange, metresToBed, planSentence, walkingSentence } from './analysis/triage';
import type { MetresRow, PatientGroup } from './analysis/triage';
import './layout.css';

const METHODS: Record<LayoutMethod, { name: string; meaning: string; colour: string }> = {
  local_search: { name: 'Swap search', meaning: 'Swaps two departments whenever that helps, then starts again from a random plan.', colour: '#257de0' },
  annealing: { name: 'Simulated annealing', meaning: 'Also accepts some worse swaps at first, less often as it goes on.', colour: '#f47230' },
  genetic: { name: 'Genetic algorithm', meaning: 'Keeps a set of plans, mixes the better ones and changes them a little.', colour: '#008a17' },
};
const ALL = Object.keys(METHODS) as LayoutMethod[];

// With the filter above them five rows end a little below the floor plan beside them.
const FIRST_FLOWS = 5;

const percent = (share: number) => fmtPct(share, 1);

const GROUPS: { key: PatientGroup; label: string; tile: 'blue' | 'peach' | 'lavender' }[] = [
  { key: 'patients', label: 'Average metres to the first bed, all patients', tile: 'blue' },
  { key: 'urgent', label: 'Average metres to the first bed, level 1 or 2', tile: 'peach' },
  { key: 'raised', label: 'Average metres to the first bed, raised by the AI', tile: 'lavender' },
];

/** The way from the emergency department to the first inpatient bed of the triaged patients. */
function TriageWay({ report, proposed }: { report: LayoutReport; proposed?: LayoutResult }) {
  const paths = useApi<TriagePaths>('/api/analytics/triage-paths', 30_000);
  const rows = paths.data ? metresToBed(paths.data.rows, report.current.layout, report.distances) : [];
  const after = proposed && paths.data ? metresToBed(paths.data.rows, proposed.layout, report.distances) : null;
  const [before, planned] = [averageMetres(rows, 'patients'), after && averageMetres(after, 'patients')];
  const afterOf = new Map(after?.map((r) => [r.dept, r.metres]));

  return (
    <Panel
      title="From the triage desk to the bed"
      note="First inpatient bed of the patients triaged in the last 28 full virtual days and today. Metres are estimated walking metres from the emergency department; averages count each patient once."
      tag="generated"
    >
      <Status {...paths} />
      {paths.data && (rows.length === 0 ? <p className="empty">No triaged patient has had an inpatient bed yet.</p> : (
        <>
          <div className="stats">
            {GROUPS.map((g) => {
              const now = averageMetres(rows, g.key);
              const next = after ? averageMetres(after, g.key) : null;
              return (
                <Stat
                  key={g.key} label={g.label} value={now === null ? '–' : `${fmtNum(now)} m`} icon="building" tile={g.tile}
                  change={now !== null && next !== null ? metresChange(now, next) : undefined}
                  detail={now === null ? 'No such patient yet' : next === null ? 'Plan in use now' : `${fmtNum(next)} m in the proposed plan`}
                />
              );
            })}
          </div>
          <Table
            columns={[
              { key: 'dept', label: 'Department', render: (r: MetresRow) => DEPT_NAMES[r.dept] },
              { key: 'patients', label: 'Patients', num: true, render: (r) => fmtNum(r.patients) },
              { key: 'urgent', label: 'Level 1 or 2', num: true, render: (r) => fmtNum(r.urgent) },
              { key: 'raised', label: 'Raised by the AI', num: true, render: (r) => fmtNum(r.raised) },
              { key: 'metres', label: 'Metres now', num: true, render: (r) => fmtNum(r.metres) },
              ...(after ? [{ key: 'after', label: 'Metres in the proposed plan', num: true, render: (r: MetresRow) => fmtNum(afterOf.get(r.dept)) }] : []),
            ]}
            rows={rows}
            keyOf={(r) => r.dept}
            empty="No departments."
          />
          <p className="note">{COLUMNS_NOTE}</p>
          {proposed && before !== null && planned !== null && <p>{planSentence(before, planned, savedShare(report.current.cost, proposed.cost))}</p>}
          <p>{walkingSentence(rows)}</p>
        </>
      ))}
    </Panel>
  );
}

export default function Layout() {
  const layout = useApi<LayoutReport>('/api/layout');
  const zoneData = useApi<ZoneReport>('/api/zones');
  const [choice, setChoice] = useState<LayoutMethod | 'all'>('all');
  const [seed, setSeed] = useState('1');
  const [results, setResults] = useState<LayoutResult[]>([]);
  const [shown, setShown] = useState<LayoutMethod>('local_search');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [flowRows, setFlowRows] = useState(FIRST_FLOWS);
  const [dept, setDept] = useState<DeptCode | 'all'>('all');
  const [query, setQuery] = useState('');
  const report = layout.data;
  const zones = new Map(zoneData.data?.rows.map((r) => [r.dept, r.zone]));
  const selected = results.find((r) => r.method === shown) ?? results[0];
  const search = convergence(results);
  const busiest = report && topFlows(report, 1)[0];
  const moved = report && selected ? movedFrom(report.current.layout, selected.layout) : null;
  // The filter looks at every flow, not only at the rows shown.
  const words = query.trim().toLowerCase();
  const matching = report ? topFlows(report, report.flows.length).filter((f) => (
    (dept === 'all' || f.a === dept || f.b === dept)
    && `${DEPT_NAMES[f.a]} and ${DEPT_NAMES[f.b]}`.toLowerCase().includes(words)
  )) : [];
  const rows = matching.slice(0, flowRows);
  const filtered = dept !== 'all' || words !== '';
  const departments = report
    ? [...new Set(report.flows.flatMap((f) => [f.a, f.b]))].sort((a, b) => DEPT_NAMES[a].localeCompare(DEPT_NAMES[b]))
    : [];

  const run = async (e: FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const found: LayoutResult[] = [];
      for (const method of choice === 'all' ? ALL : [choice]) {
        found.push(await api.post<LayoutResult>('/api/layout/optimise', { method, seed: Number(seed) }, false));
      }
      setResults(found);
      setShown(found.reduce((a, b) => (b.cost < a.cost ? b : a)).method);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The search could not be run.');
    }
    setRunning(false);
  };

  return (
    <Page
      title="Layout"
      intro="The aim is to make the daily walking between departments, trips times walking metres, as small as possible, while emergency and reception stay on the ground floor."
    >
      <div className="page analysis">
        <Disconnected />
        <Status {...layout} />
        {zoneData.error && <Status {...zoneData} />}
        {report && (
          <>
            <div className="stats">
              <Stat label="Walking now, metres a day" value={fmtNum(report.current.cost)} icon="building" tile="blue" detail="Trips times walking metres" />
              {busiest && (
                <Stat
                  label="Busiest flow, trips a day" value={fmtNum(busiest.trips)} icon="layout" tile="lavender"
                  detail={`${DEPT_NAMES[busiest.a]} and ${DEPT_NAMES[busiest.b]}`}
                />
              )}
              {selected && moved ? (
                <>
                  <Stat
                    label="Proposed plan, metres a day" value={fmtNum(selected.cost)} icon="check" tile="mint"
                    change={{ text: `${selected.cost <= report.current.cost ? '−' : '+'}${percent(Math.abs(savedShare(report.current.cost, selected.cost)))}`, tone: selected.cost < report.current.cost ? 'good' : 'neutral' }}
                    detail={METHODS[selected.method].name}
                  />
                  <Stat label="Departments moved" value={fmtNum(moved.size)} icon="arrow" tile="peach" detail={`of ${fmtNum(report.current.layout.length)} in the proposed plan`} />
                </>
              ) : (
                <Stat label="Departments placed" value={fmtNum(report.current.layout.length)} icon="zones" tile="peach" detail="Three wings on each of four floors" />
              )}
            </div>

            <div className="grid-2 plans">
              <Panel title="Where departments are now" note="Colour and word show each department’s risk zone, from the Zones page.">
                <FloorPlan caption="Current floor plan" layout={report.current.layout} zones={zones} />
              </Panel>
              <Panel
                title="Busiest flows"
                note="Trips a day by patients, staff, samples and drugs, made up for this exercise. Distances are estimated walking metres, including stairs or lifts."
                tag="generated"
              >
                <div className="flow-filter no-print">
                  <Chips<DeptCode | 'all'>
                    label="Department" value={dept}
                    options={[{ value: 'all', label: 'All' }, ...departments.map((d) => ({ value: d, label: DEPT_NAMES[d] }))]}
                    onChange={(d) => { setDept(d); setFlowRows(FIRST_FLOWS); }}
                  />
                  <SearchField label="Search flows" value={query} onChange={(q) => { setQuery(q); setFlowRows(FIRST_FLOWS); }} placeholder="Department name" />
                  <MoreRows shown={flowRows} total={matching.length} step={10} onMore={setFlowRows} spoken />
                </div>
                {filtered && (
                  <p className="print-only">
                    This list is filtered{dept !== 'all' && ` to flows of ${DEPT_NAMES[dept]}`}{words && ` by the search “${query.trim()}”`}:
                    {' '}{fmtNum(matching.length)} of {fmtNum(report.flows.length)} flows match, and {fmtNum(rows.length)} are shown.
                  </p>
                )}
                <Table
                  columns={[
                    { key: 'pair', label: 'Between', render: (f: ReturnType<typeof topFlows>[number]) => `${DEPT_NAMES[f.a]} and ${DEPT_NAMES[f.b]}` },
                    { key: 'trips', label: 'Trips a day', num: true, render: (f) => fmtNum(f.trips) },
                    { key: 'metres', label: 'Metres apart', num: true, render: (f) => fmtNum(f.metres) },
                    { key: 'total', label: 'Metres a day', num: true, render: (f) => fmtNum(f.total) },
                  ]}
                  rows={rows}
                  keyOf={(f) => `${f.a}-${f.b}`}
                  empty={filtered ? 'No flow matches this filter.' : 'No flows are recorded.'}
                />
              </Panel>
            </div>

            <TriageWay report={report} proposed={selected} />

            <Panel
              title="Search for a better plan"
              note="This is a planning study. It proposes a plan and changes nothing: moving departments in the live hospital is not offered."
            >
              <form className="toolbar no-print" onSubmit={run}>
                <label className="field">
                  Method
                  <select value={choice} onChange={(e) => setChoice(e.target.value as LayoutMethod | 'all')}>
                    <option value="all">All three methods</option>
                    {ALL.map((m) => <option key={m} value={m}>{METHODS[m].name}</option>)}
                  </select>
                </label>
                <label className="field">
                  Random seed
                  <input type="number" required min="0" step="1" value={seed} onChange={(e) => setSeed(e.target.value)} />
                </label>
                <Button kind="primary" type="submit" disabled={running}>Run search</Button>
              </form>
              <Disclosure summary="How the three search methods work" note="Swap search, simulated annealing and the genetic algorithm">
                <ul className="prose">
                  {ALL.map((m) => <li key={m}><strong>{METHODS[m].name}:</strong> {METHODS[m].meaning}</li>)}
                </ul>
              </Disclosure>
              {running && <Loading label="Searching…" />}
              {error && <ErrorNote message={error} />}
              {results.length === 0 && !running && <p className="muted">No search has been run yet.</p>}
              {results.length > 0 && (
                <Table
                  columns={[
                    { key: 'method', label: 'Method', render: (r: LayoutResult) => METHODS[r.method].name },
                    { key: 'cost', label: 'Cost (metres a day)', num: true, render: (r) => fmtNum(r.cost) },
                    { key: 'saved', label: 'Saved against now', num: true, render: (r) => percent(savedShare(report.current.cost, r.cost)) },
                    { key: 'ms', label: 'Search time', num: true, render: (r) => `${fmtNum(r.ms)} ms` },
                  ]}
                  rows={results}
                  keyOf={(r) => r.method}
                  empty="No results."
                />
              )}
            </Panel>

            {selected && (
              <>
                <Panel
                  title="Before and after"
                  note={`${METHODS[selected.method].name}: ${fmtNum(report.current.cost)} to ${fmtNum(selected.cost)} metres a day, ${percent(savedShare(report.current.cost, selected.cost))} saved. Moved departments have a dark border.`}
                  actions={results.length > 1 && (
                    <div className="no-print">
                      <Segmented<LayoutMethod> label="Plan shown" value={selected.method} options={results.map((r) => ({ value: r.method, label: METHODS[r.method].name }))} onChange={setShown} />
                    </div>
                  )}
                >
                  <div className="grid-2 plans">
                    <div>
                      <h3>Before</h3>
                      <FloorPlan caption="Current floor plan" layout={report.current.layout} zones={zones} />
                    </div>
                    {/* Keyed on the method: only the proposed plan changes when another is chosen. */}
                    <div key={selected.method} className="steps">
                      <h3>After</h3>
                      <FloorPlan caption="Proposed floor plan" layout={selected.layout} zones={zones} moved={moved ?? undefined} />
                    </div>
                  </div>
                </Panel>
                <Panel title="How the search improved" note="Best cost found after a number of plans were checked. The bottom axis is stretched at the start: each step is about twice the one before. The cost axis does not start at zero.">
                  <LineChart
                    key={results.map((r) => `${r.method}${r.cost}`).join()}
                    label="Best cost against number of plans checked"
                    legendOnly
                    fromData
                    series={search.lines.map((l) => ({ key: l.method, name: METHODS[l.method].name, colour: METHODS[l.method].colour, points: l.points }))}
                    xFormat={(x) => fmtNum(search.steps[x])}
                    yFormat={(y) => fmtNum(y)}
                  />
                </Panel>
              </>
            )}
          </>
        )}
      </div>
    </Page>
  );
}

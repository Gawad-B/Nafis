// Where the numbers come from and how the system works, in one page a reader can check.
import { useState } from 'react';
import { TARGET_WAIT_MIN, UNIT_OPTIONS } from '../../core/units';
import type { Acuity, AuditRow, DataSourceInfo, UnitCode } from '../../shared/types';
import { DEPT_NAMES, fmtDateTime, fmtMin, fmtNum } from '../format';
import { ACTOR_NAMES } from '../role';
import { AcuityBadge, DataTag, Disclosure, Page, Panel, Stat, Table, Tabs } from '../ui';
import { useApi } from '../useApi';
import { DatabaseSchema } from './analysis/DatabaseSchema';
import { readableDates } from './analysis/helpers';
import { StarSchema } from './analysis/StarSchema';
import { Status } from './analysis/parts';
import { TriageMethod } from './analysis/TriageMethod';
import { Disconnected } from './core/parts';
import './datamethod.css';

const COSTS = [
  { what: 'A bed outside the patient’s own unit', points: '30' },
  { what: 'An airborne isolation room used by a patient who does not need it', points: '25' },
  { what: 'A single room used without need', points: '8' },
  { what: 'Distance from where the patient is now', points: '0.1 per metre' },
  { what: 'Leaving the patient waiting (optimiser only)', points: '20 + priority score' },
];

const RULES = [
  'The bed is free and clean.',
  'The bed is in a ward that may take the patient’s unit (table below).',
  'A patient with an airborne infection gets a negative-pressure isolation room; with a contact infection, a single room.',
  'A shared room holds one sex at a time.',
  'The ward does not get more patients than the nurses on shift may look after.',
];

const SCORE_PARTS = [
  { part: 'Urgency', weight: '50', how: 'Urgency is 1, 0.75, 0.5, 0.25 or 0 for triage levels 1 to 5. The level is the one in force after triage, which the nurse, not the AI, has set.' },
  { part: 'Waiting', weight: '35', how: 'Waiting is the time waited divided by the target time, at most 1.' },
  { part: 'Context', weight: '15', how: 'Context is 1 when moving the patient would free an intensive care bed someone is waiting for, 0.5 for airborne isolation, otherwise 0.' },
];

const METHODS = [
  ['First come, first served', 'the longest-waiting patient takes the first allowed bed, their own unit first.'],
  ['Priority score', 'the patient with the highest score takes the cheapest allowed bed.'],
  ['Optimiser', 'all waiting patients and free beds are decided together.'],
];

const OPTIMISER_STEPS = [
  'It draws every allowed pairing of a waiting patient and a free bed, each with its bed cost.',
  'Each patient may also keep waiting, which costs more the higher their priority score.',
  'No ward can receive more patients than its nurses can still take on.',
  'It then picks the set of choices with the lowest total cost, a standard method called minimum-cost flow.',
  'An empty shared room offers one bed per round, so the next round knows the sex of the room, and rounds repeat until nobody else can be placed.',
];

const TOOLS = [
  ['TypeScript', 'One programming language for the simulation, the server and the screens.'],
  ['PostgreSQL 17 (run in Docker)', 'The database, including the warehouse.'],
  ['Three.js', 'Draws the 3D hospital in the browser.'],
  ['React', 'The dashboard screens.'],
  ['Fastify', 'The server that answers the screens.'],
  ['Vite and Vitest', 'Build the web pages and run the automated tests.'],
];

const NOT_USED = [
  ['Revit', 'In the reference video it supplied an existing building model. Here the building is drawn from the rooms and beds in PostgreSQL. Revit also does not run on Linux.'],
  ['Higgsfield', 'It makes pictures and films in advance, which cannot change with live data.'],
  ['Blender', 'It is made for detailed shapes such as cars. Rooms and beds are simple enough to build in Three.js.'],
];

const KINDS = [
  { kind: 'real', label: 'Real data sources', icon: 'data', tile: 'blue', detail: 'From a public dataset' },
  { kind: 'derived', label: 'Derived sources', icon: 'quality', tile: 'lavender', detail: 'Worked out from real data by a stated rule' },
  { kind: 'generated', label: 'Generated sources', icon: 'simulation', tile: 'peach', detail: 'Made up for this project' },
] as const;
const KIND_ORDER: string[] = KINDS.map((k) => k.kind);
type Part = 'sources' | 'method' | 'triage' | 'database' | 'system' | 'audit';
const PARTS: { value: Part; label: string }[] = [
  { value: 'sources', label: 'Data' },
  { value: 'method', label: 'Bed choice' },
  { value: 'triage', label: 'AI triage' },
  { value: 'database', label: 'Database' },
  { value: 'system', label: 'Warehouse' },
  { value: 'audit', label: 'Audit log' },
];
const UNITS = Object.keys(UNIT_OPTIONS) as UnitCode[];
const LEVELS: Acuity[] = [1, 2, 3, 4, 5];

function NamedList({ items }: { items: string[][] }) {
  return (
    <ul className="prose">
      {items.map(([name, text]) => <li key={name}><strong>{name}:</strong> {text}</li>)}
    </ul>
  );
}

export default function DataMethod() {
  const sources = useApi<DataSourceInfo[]>('/api/sources');
  const audit = useApi<AuditRow[]>('/api/audit?limit=50', 15_000);
  const [part, setPart] = useState<Part>('sources');
  // All parts stay in the page, so that printing gives the whole of it; showing one again replays its entrance.
  const tab = (value: Part) => ({ className: 'page steps part', hidden: part !== value });

  return (
    <Page title="Data and method" intro="What is real, what was worked out or made up, how patients are triaged and beds are chosen, and what the results cannot tell you.">
      <Disconnected />
      <Tabs<Part> label="Part of the page" value={part} options={PARTS} onChange={setPart} panelId="method" />
      <div className="page analysis" id="method" role="tabpanel" aria-labelledby={`method-tab-${part}`}>
        <div {...tab('sources')}>
          {sources.data && (
            <div className="stats">
              {KINDS.map((k) => (
                <Stat key={k.kind} label={k.label} value={fmtNum(sources.data!.filter((s) => s.kind === k.kind).length)} icon={k.icon} tile={k.tile} detail={k.detail} />
              ))}
            </div>
          )}
          <Panel
            title="Data sources"
            note={<><DataTag kind="real" /> from a public dataset. <DataTag kind="derived" /> worked out from real data by a stated rule. <DataTag kind="generated" /> made up for this project.</>}
          >
            <Status {...sources} />
            {sources.data && (
              <div className="sources">
              <Table
                columns={[
                  {
                    key: 'name', label: 'Data',
                    render: (s: DataSourceInfo) => (s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.name}</a> : s.name),
                  },
                  { key: 'kind', label: 'Kind', render: (s) => <DataTag kind={s.kind} /> },
                  { key: 'rows', label: 'Rows', num: true, render: (s) => fmtNum(s.rows) },
                  { key: 'note', label: 'What it is', render: (s) => readableDates(s.note) },
                ]}
                rows={[...sources.data].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))}
                keyOf={(s) => s.name}
                empty="No sources are recorded. Seed the database first."
              />
              </div>
            )}
          </Panel>

          <Disclosure
            summary={<h2>Provenance and limits</h2>}
            note="This is a virtual hospital: inside are the limits of these figures, the terms of the CDC data and the short forms used in the table."
          >
            <h3>Limits</h3>
            <ul className="prose">
              <li>The visits come from many US hospitals, so this is a virtual hospital, not a real one.</li>
              <li>Every patient comes through the emergency department: there are no planned admissions.</li>
              <li>Patients under 16 are left out.</li>
              <li>The simulation shows how the software behaves. It does not show a clinical benefit.</li>
              <li>There are no transfers to other hospitals. A real hospital would send some patients elsewhere instead of letting them wait a day.</li>
              <li>Building, staff, equipment, cleaning time and nurse ratios are assumptions.</li>
              <li>The roles, such as bed manager and clinical lead, are a demo switch, not a login.</li>
            </ul>
            <h3>Terms of the CDC data</h3>
            <p className="prose">
              The US Centers for Disease Control and Prevention (CDC) allows these records to be used for statistical analysis only, with no
              attempt to identify anyone. No names are invented for patients or staff: they appear only as codes such as P-00001.
            </p>
            <p className="prose">
              Short forms in the table: CDC, US Centers for Disease Control and Prevention; MIMIC, a public intensive care dataset
              from a Boston hospital; ODbL, Open Database Licence; EU MDR, European Union Medical Device Regulation; KPI, key
              performance indicator.
            </p>
          </Disclosure>
        </div>

        <div {...tab('method')}>
          <Panel title="How a bed is chosen" note="The bed manager or clinical lead accepts the suggestion or overrides it with a written reason. In automatic mode suggestions are applied by the system.">
            <h3>Hard rules, never broken by any method or person</h3>
            <ol className="step-cards">
              {RULES.map((rule) => <li key={rule}>{rule}</li>)}
            </ol>
            <Table
              columns={[
                { key: 'unit', label: 'Patient needs', render: (u: UnitCode) => DEPT_NAMES[u] },
                { key: 'wards', label: 'Wards allowed, own unit first', render: (u) => UNIT_OPTIONS[u].map((d) => DEPT_NAMES[d]).join(', ') },
              ]}
              rows={UNITS}
              keyOf={(u) => u}
              empty="No units."
            />
            <h3>Priority score, 0 to 100</h3>
            <p className="formula">Score = 50 × urgency + 35 × waiting + 15 × context.</p>
            <Table
              columns={[
                { key: 'part', label: 'Part', render: (p: (typeof SCORE_PARTS)[number]) => p.part },
                { key: 'weight', label: 'Weight', num: true, render: (p) => p.weight },
                { key: 'how', label: 'How it is worked out', render: (p) => p.how },
              ]}
              rows={SCORE_PARTS}
              keyOf={(p) => p.part}
              empty="No parts."
            />
            <h3>Target waits</h3>
            <Table
              columns={[
                { key: 'level', label: 'Triage level', render: (l: Acuity) => <AcuityBadge acuity={l} /> },
                { key: 'target', label: 'Target wait', num: true, render: (l) => fmtMin(TARGET_WAIT_MIN[l]) },
              ]}
              rows={LEVELS}
              keyOf={(l) => l}
              empty="No triage levels."
            />
            <h3>Bed cost, in points (lower is better)</h3>
            <Table
              columns={[
                { key: 'what', label: 'Added for', render: (c: (typeof COSTS)[number]) => c.what },
                { key: 'points', label: 'Points', num: true, render: (c) => c.points },
              ]}
              rows={COSTS}
              keyOf={(c) => c.what}
              empty="No costs."
            />
            <h3>The three methods</h3>
            <ol className="step-cards">
              {METHODS.map(([name, text]) => <li key={name}><strong>{name}:</strong> {text}</li>)}
            </ol>
            <h3>The optimiser in five sentences</h3>
            <ol className="step-cards">
              {OPTIMISER_STEPS.map((step) => <li key={step}>{step}</li>)}
            </ol>
          </Panel>

        </div>

        <div {...tab('triage')}>
          <TriageMethod />
        </div>

        <div {...tab('database')}>
          <DatabaseSchema />
        </div>

        <div {...tab('system')}>
          <Panel
            title="Data warehouse (star schema)"
            note="A warehouse is a copy of the data arranged for analysis. Fact tables (heavier border) hold events and counts; dimension tables describe them."
          >
            <StarSchema />
          </Panel>

          <Panel title="Tools used">
            <NamedList items={TOOLS} />
          </Panel>

          <Disclosure
            summary={<h2>Provenance and limits</h2>}
            note="This is a virtual hospital: inside are the tools from the reference videos that were not used to build it, and why."
          >
            <h3>Tools from the reference videos that were not used</h3>
            <NamedList items={NOT_USED} />
          </Disclosure>
        </div>

        <div {...tab('audit')}>
          <Panel title="Audit log" note="The last 50 recorded actions, newest first. Times are virtual hospital time.">
            <Status {...audit} />
            {audit.data && (
              <div className="stack audit">
                <Table
                  columns={[
                    { key: 'at', label: 'Time', render: (a: AuditRow) => fmtDateTime(a.at) },
                    { key: 'actor', label: 'Who', render: (a) => ACTOR_NAMES[a.actor] ?? a.actor },
                    { key: 'action', label: 'Action', render: (a) => a.action },
                    { key: 'entity', label: 'On', render: (a) => a.entity },
                    { key: 'detail', label: 'Detail', render: (a) => readableDates(a.detail) },
                  ]}
                  rows={audit.data}
                  keyOf={(a) => a.id}
                  empty="Nothing has been recorded yet."
                />
              </div>
            )}
          </Panel>
        </div>
      </div>
    </Page>
  );
}

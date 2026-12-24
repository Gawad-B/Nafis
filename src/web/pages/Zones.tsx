// Risk zones: every room on a plan, then the course formula R = sum(weight x score), with a what-if on one department.
import { useState } from 'react';
import type { ReactNode } from 'react';
import { buildHospital } from '../../core/building';
import { zoneReport } from '../../core/zones';
import type { DeptCode, HospitalResponse, LiveState, RiskFactor, TriagePaths, ZoneReport, ZoneRow } from '../../shared/types';
import { Donut } from '../charts';
import { DEPT_NAMES, fmtNum, fmtPct } from '../format';
import { useLive } from '../live';
import { Link } from '../router';
import { TRANSITION_RULE, ZONE_KEYS, ZONE_NAMES, ZONE_RULES, roomsNow } from '../scene/zoneFacts';
import type { ZoneKey } from '../scene/zoneFacts';
import { Button, Icon, Page, Panel, Table, ZoneBadge } from '../ui';
import { useApi } from '../useApi';
import { ZonePlan } from './analysis/ZonePlan';
import { Status } from './analysis/parts';
import { COLUMNS_NOTE, inEdSentence, patientsByZone } from './analysis/triage';
import type { ZoneGroup } from './analysis/triage';
import { plural } from './core/helpers';
import { Disconnected } from './core/parts';
import './zones.css';

const FACTORS: Record<RiskFactor, { name: string; meaning: string }> = {
  infection: { name: 'Infection', meaning: 'Chance of catching or passing on an infection there.' },
  air: { name: 'Air', meaning: 'Need for controlled air flow and air pressure.' },
  access: { name: 'Access', meaning: 'Need to control who may enter.' },
  equipment: { name: 'Equipment', meaning: 'Hazard or value of the equipment.' },
  training: { name: 'Training', meaning: 'Special training staff need to work there.' },
};
const KEYS = Object.keys(FACTORS) as RiskFactor[];
const model = buildHospital();
// Corridors and lifts have no zone and stay neutral.
const AREA_COLOURS = Object.fromEntries(ZONE_KEYS.map((key) => [ZONE_NAMES[key], `var(--zone-${key})`]));

/** How a place of each entry is written on the plan. */
const PLAN_MARKS: Record<ZoneKey, string> = {
  green: 'On the plan: G',
  yellow: 'On the plan: Y',
  red: 'On the plan: R',
  dynamic: 'On the plan: D/Y or D/R, with the zone it has now',
  transition: 'On the plan: a slate strip; the arrow points to the higher risk',
};

/** The course's score bands: below 2.50 green, below 4.00 yellow, else red (core/zones.ts). */
const BANDS = { green: 'below 2.50', yellow: 'from 2.50 to below 4.00', red: '4.00 or more' } as const;

/** The five entries: how much of the building each is, and a button that keeps only its places bright. */
function ZoneKeys({ report, hospital, live, only, onOnly }: {
  report: ZoneReport; hospital: HospitalResponse; live: LiveState | null; only: ZoneKey | null; onOnly(key: ZoneKey | null): void;
}) {
  const rooms = [...roomsNow(hospital, live).values()];
  const redNow = rooms.filter((r) => r.room.dynamic && r.zone === 'red').length;
  return (
    <div className="zone-keys" role="group" aria-label="Show one kind of zone">
      {ZONE_KEYS.map((key) => {
        const area = report.area.find((a) => a.label === ZONE_NAMES[key]);
        const count = key === 'transition' ? hospital.transitions.length : rooms.filter((r) => r.key === key).length;
        return (
          <button key={key} type="button" aria-pressed={only === key} onClick={() => onOnly(only === key ? null : key)}>
            <span className="zone-key-name"><i className={`swatch zone-${key}`} aria-hidden="true" />{ZONE_NAMES[key]}</span>
            <strong>{plural(count, key === 'transition' ? 'passage' : 'room')}</strong>
            {area && <span>{fmtNum(area.m2)} m², {fmtPct(area.share)} of the floor area</span>}
            {key === 'dynamic' && <span>{redNow === 0 ? 'None is red now' : `${fmtNum(redNow)} red now`}</span>}
            <span>{PLAN_MARKS[key]}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The way a person or a trolley takes towards the higher risk, as in the course. */
function Way() {
  const zone = (key: 'green' | 'yellow' | 'red') => (
    <li className={`way-${key}`}>
      <span className="zone-key-name"><i className={`swatch zone-${key}`} aria-hidden="true" />{ZONE_NAMES[key]}</span>
      <p className="zone-band">Total {BANDS[key]}</p>
      <p>{ZONE_RULES[key].who}. {ZONE_RULES[key].air}. {ZONE_RULES[key].cleaning}.</p>
    </li>
  );
  const passage = (place: string) => (
    <li className="way-transition">
      <span className="zone-key-name"><i className="swatch zone-transition" aria-hidden="true" />{ZONE_NAMES.transition}</span>
      <p>{place}. {TRANSITION_RULE}.</p>
    </li>
  );
  return <ol className="zone-way">{zone('green')}{passage('Screening point')}{zone('yellow')}{passage('Anteroom')}{zone('red')}</ol>;
}

/** Where the triage room is, and into which zones the triaged patients went. */
function TriageZones({ report, hospital, live }: { report: ZoneReport; hospital: HospitalResponse | null; live: LiveState | null }) {
  const paths = useApi<TriagePaths>('/api/analytics/triage-paths', 30_000);
  const room = hospital?.model.rooms.find((r) => r.type === 'triage');
  const now = hospital && room ? roomsNow(hospital, live).get(room.id) : undefined;

  return (
    <Panel title="AI triage and the zones" note="The patients triaged in the last 28 full virtual days and today." tag="generated">
      {room && now && <p>The triage room is {room.code}, in {DEPT_NAMES[room.dept]}. It is now in this zone: <ZoneBadge zone={now.zone} /></p>}
      <Status {...paths} />
      {paths.data && (paths.data.patients === 0 ? <p className="empty">No triage has been finished yet.</p> : (
        <>
          <Table
            caption="Zone of the department where each patient went: the first inpatient bed, or the emergency department only"
            columns={[
              { key: 'zone', label: 'Zone', render: (g: ZoneGroup) => <ZoneBadge zone={g.zone} /> },
              { key: 'where', label: 'Departments', render: (g) => g.where },
              { key: 'patients', label: 'Patients', num: true, render: (g) => fmtNum(g.patients) },
              { key: 'urgent', label: 'Level 1 or 2', num: true, render: (g) => fmtNum(g.urgent) },
              { key: 'raised', label: 'Raised by the AI', num: true, render: (g) => fmtNum(g.raised) },
            ]}
            rows={patientsByZone(paths.data, report.rows)}
            keyOf={(g) => g.key}
            empty="No triaged patient has left the emergency department yet."
          />
          <p className="note">{COLUMNS_NOTE}</p>
          <p>{inEdSentence(paths.data.inEd)}</p>
        </>
      ))}
      <p>The AI changes who goes first, not which zone a room is in, and it does not decide about isolation.</p>
    </Panel>
  );
}

function flipText(row: ZoneRow): string {
  const f = row.flip;
  if (!f) return 'No change of a single factor moves it to another zone.';
  return `${FACTORS[f.factor].name} from ${f.from} to ${f.to} would make it ${f.zone}.`;
}

type Changes = Partial<Record<RiskFactor, number>>;

/** The scores of one department, tried out. Zone, total and flip are recalculated by the function the server uses. */
function WhatIf({ report, saved, row, changes, onPick, onChange }: {
  report: ZoneReport;
  saved: ZoneRow;
  /** The same department with the tried scores. */
  row: ZoneRow;
  /** Only the scores that differ from the saved ones. */
  changes: Changes;
  onPick(dept: DeptCode): void;
  onChange(changes: Changes): void;
}) {
  const unchanged = Object.keys(changes).length === 0;
  const move = (k: RiskFactor, value: number) => {
    const next = { ...changes, [k]: value };
    if (value === saved.scores[k]) delete next[k];
    onChange(next);
  };

  return (
    <div className="no-print">
      <Panel title="What if the scores were different?" note="Move a score and the zone is recalculated. Nothing is saved.">
        <div className="toolbar">
          <label className="field">
            Department
            <select value={saved.dept} onChange={(e) => onPick(e.target.value as DeptCode)}>
              {report.rows.map((r) => <option key={r.dept} value={r.dept}>{DEPT_NAMES[r.dept]}</option>)}
            </select>
          </label>
          <Button onClick={() => onChange({})} aria-disabled={unchanged}>Reset scores</Button>
        </div>
        <div className="sliders">
          {KEYS.map((k) => (
            <label key={k} style={{ display: 'contents' }}>
              <span>{FACTORS[k].name}</span>
              <input type="range" min="1" max="5" step="1" value={row.scores[k]} onChange={(e) => move(k, Number(e.target.value))} />
              <strong>{row.scores[k]}</strong>
            </label>
          ))}
        </div>
        <div className="what-if" aria-live="polite">
          <p className="answer">
            Total {fmtNum(row.total, 2)}: <ZoneBadge zone={row.zone} />
            {row.zone !== saved.zone && <> (saved scores: {fmtNum(saved.total, 2)}, {saved.zone})</>}
          </p>
          <p>Biggest contributor: {FACTORS[row.top].name} (weight times score).</p>
          <p>Smallest change that flips the zone: {flipText(row)}</p>
        </div>
      </Panel>
    </div>
  );
}

/** A saved figure, with the tried one under it where the two differ. */
const tried = (saved: ReactNode, trial: ReactNode) => (
  <>{saved}{trial !== null && <div className="note no-print">trial {trial}</div>}</>
);

/** The departments, one of them chosen, and beside them what its zone would be with other scores. */
function Scores({ report }: { report: ZoneReport }) {
  const [trial, setTrial] = useState<{ dept: DeptCode; changes: Changes }>({ dept: report.rows[0].dept, changes: {} });
  const saved = report.rows.find((r) => r.dept === trial.dept) ?? report.rows[0];
  const all = Object.fromEntries(report.rows.map((r) => [r.dept, r === saved ? { ...r.scores, ...trial.changes } : r.scores])) as Record<DeptCode, Record<RiskFactor, number>>;
  const row = zoneReport(model, all).rows.find((r) => r.dept === saved.dept)!;
  const changed = Object.keys(trial.changes).length > 0;
  const chosen = (r: ZoneRow) => changed && r.dept === saved.dept;
  // Another department starts from its saved scores; the same one keeps what was tried.
  const pick = (dept: DeptCode) => { if (dept !== saved.dept) setTrial({ dept, changes: {} }); };

  return (
    <div className="zone-scores">
      <Panel
        title="Scores by department"
        tag="generated"
        note={<>The score puts a department in a zone. Its public and office rooms are green whatever the score. Highest total first; the five scores are made up for this exercise: no data source has them. <span className="no-print">Press a row, or Enter on it, to try other scores for that department.</span></>}
      >
        <Table
          columns={[
            {
              key: 'dept', label: 'Department',
              render: (r: ZoneRow) => <>{DEPT_NAMES[r.dept]}{chosen(r) && <div className="note no-print">Scores changed for the trial</div>}</>,
            },
            ...KEYS.map((k) => ({
              key: k, label: FACTORS[k].name, num: true,
              render: (r: ZoneRow) => tried(r.scores[k], chosen(r) && k in trial.changes ? row.scores[k] : null),
            })),
            { key: 'total', label: 'Total', num: true, render: (r: ZoneRow) => tried(<strong>{fmtNum(r.total, 2)}</strong>, chosen(r) ? fmtNum(row.total, 2) : null) },
            { key: 'zone', label: 'Zone', render: (r: ZoneRow) => <ZoneBadge zone={r.zone} /> },
            { key: 'top', label: 'Biggest contributor', render: (r: ZoneRow) => FACTORS[r.top].name },
          ]}
          rows={report.rows}
          keyOf={(r) => r.dept}
          selected={saved.dept}
          onRow={(r) => pick(r.dept)}
          empty="No departments."
        />
      </Panel>
      <WhatIf report={report} saved={saved} row={row} changes={trial.changes} onPick={pick} onChange={(changes) => setTrial({ dept: saved.dept, changes })} />
    </div>
  );
}

export default function Zones() {
  const zones = useApi<ZoneReport>('/api/zones');
  const { hospital, live } = useLive();
  const [only, setOnly] = useState<ZoneKey | null>(null);
  const report = zones.data;
  const rows = report ? [...report.rows].sort((a, b) => b.total - a.total) : [];
  const sorted = report && { ...report, rows };

  return (
    <Page
      title="Zones"
      intro="Which risk zone every room is in now, and how the departments are scored."
      asOf={live?.nowIso}
      actions={<Link className="btn" to="/?mode=zones"><Icon name="building" size={16} />Show in 3D</Link>}
    >
      <div className="page analysis">
        <Disconnected />
        <Status {...zones} />
        {report && sorted && rows.length > 0 && (
          <>
            {hospital && (
              <>
                <ZoneKeys report={report} hospital={hospital} live={live} only={only} onOnly={setOnly} />
                <Panel
                  title="Every room by zone"
                  note="Each room shows its own code and the letter of its zone. Striped rooms are dynamic: they turn red while a patient in them needs isolation, and yellow again afterwards. Slate strips are transitions; the arrow points to the higher risk."
                  tag="generated"
                >
                  <ZonePlan hospital={hospital} live={live} only={only} />
                </Panel>
              </>
            )}

            <Panel title="From green to red" note="What each zone asks for, in the order one passes through them. A department’s total score puts it in a zone.">
              <Way />
            </Panel>

            <TriageZones report={report} hospital={hospital} live={live} />

            <Scores report={sorted} />

            <div className="grid-2">
              <Panel title="How the total is worked out" note="Each score (1 low, 5 high) is multiplied by its weight, and the five results are added.">
                <Table
                  columns={[
                    { key: 'factor', label: 'Factor', render: (k: RiskFactor) => <>{FACTORS[k].name}<div className="note">{FACTORS[k].meaning}</div></> },
                    { key: 'weight', label: 'Weight', num: true, render: (k: RiskFactor) => fmtPct(report.weights[k]) },
                  ]}
                  rows={KEYS}
                  keyOf={(k) => k}
                  empty="No factors."
                />
              </Panel>
              <Panel
                title="Floor area by zone"
                note="Reception, office, meeting, waiting and day rooms count as green in any department. Dynamic rooms are counted on their own, not as yellow."
                tag="generated"
              >
                <Donut
                  label="Floor area by zone"
                  centre={{ value: `${fmtNum(report.area.reduce((sum, a) => sum + a.m2, 0))} m²`, label: 'floor area' }}
                  format={(v) => `${fmtNum(v)} m²`}
                  parts={report.area.map((a) => ({
                    key: a.label, label: a.label, value: a.m2, colour: AREA_COLOURS[a.label] ?? 'var(--line-strong)',
                  }))}
                />
              </Panel>
            </div>
          </>
        )}
      </div>
    </Page>
  );
}

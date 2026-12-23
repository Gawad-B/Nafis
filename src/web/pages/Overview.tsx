// How the hospital is now, and whether it is getting better or worse.
import { useEffect, useState } from 'react';
import type { DeptLive, GapRow, LiveState, OccupancyPoint, UnitCode, UtilisationRow, WaitStats } from '../../shared/types';
import { Donut, LineChart } from '../charts';
import { BED_STATUS, DEPT_NAMES, UNIT_COLOURS, fmtMin, fmtNum, fmtPct } from '../format';
import { useLive } from '../live';
import { Link } from '../router';
import { Icon, Loading, Page, Panel, Pill, Stat, TabPanel, TabPart, Table, Tabs } from '../ui';
import { useApi } from '../useApi';
import {
  WEEK_MIN_DAYS, agedWords, calendarDays, fmtMeasure, gapWords, groupUtilisation, hourNumber, hourlyOccupancy, notMeasured,
  plural, shortDay, shortHour, targetState, targetWords, trendTone, trendVerdict, weekTrend,
} from './core/helpers';
import { BREACH_RULE, BREACH_TONE } from './core/breach';
import { Disconnected, Remote } from './core/parts';
import type { Remoted } from './core/parts';
import './overview.css';

const REFRESH = 30_000;
const UNITS: UnitCode[] = ['ICU', 'SDU', 'MED', 'SUR', 'PSY', 'ISO'];
const SEGMENTS = ['occupied', 'cleaning', 'available'] as const;
const segmentName = (s: (typeof SEGMENTS)[number]) => (s === 'available' ? 'Free' : BED_STATUS[s].label);

/** Bed waits with the live figures of the moment they were asked for: near the answer, but not the same moment. */
type Waited = Remoted<WaitStats> & { mark: LiveState | null };

/** Shortest pause between two answers when the live queue keeps changing: each one costs the server a refresh. */
const FOLLOW_MS = 5000;

/**
 * Bed waits come slower than the live figures. Each answer remembers its own moment, and when the live queue
 * has moved away from it, it is asked for again without waiting for the timer.
 */
function useWaits(): Waited {
  const { live } = useLive();
  const state = useApi<WaitStats, LiveState | null>(live ? '/api/analytics/waits' : null, REFRESH, { mark: () => live });
  const { mark, reload } = state;
  const moved = live !== null && mark !== null && live.kpis.pending !== mark.kpis.pending;
  useEffect(() => {
    if (!moved) return;
    const timer = setTimeout(reload, FOLLOW_MS);
    return () => clearTimeout(timer);
  }, [moved, mark, reload]);
  return state;
}

/** The sum over the inpatient wards, once the building and the live figures are both here. */
function useWards() {
  const { live, hospital } = useLive();
  const inpatient = new Set(hospital?.model.departments.filter((d) => d.kind === 'inpatient').map((d) => d.code));
  const wards = live?.departments.filter((d) => inpatient.has(d.code)) ?? [];
  const total = (pick: (d: DeptLive) => number) => (wards.length ? wards.reduce((sum, d) => sum + pick(d), 0) : undefined);
  return { wards, total };
}

/** Explains empty beds beside a full queue: in this mode nothing moves by itself. */
function ApprovalNotice({ pending: n = 0 }: { pending: number | undefined }) {
  const { live } = useLive();
  if (live?.mode !== 'manual' || n === 0) return null;
  return (
    <p className="approval">
      <Icon name="alert" size={18} />
      <span>
        <strong>{plural(n, 'patient is', 'patients are')} waiting and nobody gets a bed until it is approved</strong>:
        {' '}the hospital is set to approve each bed by hand.
      </span>
      <Link to="/queue">Open the bed queue</Link>
    </p>
  );
}

/**
 * How many wait, and the longest wait, are live, as in the menu. The rest comes with `waits`, which is a little older and
 * says so when it counted another number. `now` is the live state of the moment `waits` was asked for.
 */
function Figures({ waits, now, occupancy }: {
  waits: WaitStats | null; now: LiveState | null; occupancy: OccupancyPoint[] | null;
}) {
  const { live } = useLive();
  const { total } = useWards();
  const k = live?.kpis;
  const q = now?.kpis;
  const still = waits?.stillWaiting;
  const n = k?.pending;
  const history = occupancy ? hourlyOccupancy(occupancy) : undefined;
  const beds = `${fmtNum(total((d) => d.occupied))} of ${fmtNum(total((d) => d.beds))} beds now`;
  const uncounted = still && still.n > 0 ? `${fmtNum(still.n)} still waiting${agedWords(still.n, n)}` : null;
  const means = waits && now ? calendarDays(waits.daily, now.nowIso, 14).map((d) => d.row?.meanMin ?? null) : undefined;
  return (
    <div className="stats tight ov-figures">
      <Stat
        label="Inpatient beds occupied" icon="bed" value={fmtPct(k?.occupancy)}
        detail={beds}
        tip={`${beds}. Line: last 7 days.`}
        trend={history}
      />
      <Stat
        label="Patients waiting for a bed" icon="queue" value={fmtNum(n)}
        detail={targetWords(still, n)}
      />
      <Stat
        label="Longest wait so far" icon="clock"
        value={n === 0 ? 'None' : fmtMin(k?.longestWaitMin)}
        detail={n === 0 ? 'Nobody is waiting for a bed' : 'Still waiting'}
        tip={n === 0 ? undefined : 'A patient who is still waiting'}
      />
      <Stat
        label="Mean wait, placed in the last 24 h" icon="check" value={fmtMin(q?.meanWait24hMin)}
        detail={uncounted ? `${uncounted}, not counted` : 'Ended in the last 24 h'}
        tip={uncounted
          ? `Not counted: ${uncounted}, ${fmtMin(still?.meanMin)} so far on average`
          : 'Waits that ended in the last 24 hours'}
        trend={means}
      />
      <Stat
        label="Ventilators in use" icon="equipment"
        value={`${fmtNum(k?.ventilatorsInUse)} of ${fmtNum(k?.ventilatorsTotal)}`} detail="Breathing machines"
      />
    </div>
  );
}

const TREND_WORDS = { better: 'Getting better', worse: 'Getting worse', same: 'About the same', unclear: 'Not clear yet' } as const;

function Trend({ waits }: { waits: Waited }) {
  const { mark } = waits;
  return (
    <section className="panel trend" aria-label="This week against last week">
      <Remote state={waits} height={44}>
        {(stats) => mark && <WeekAgainstWeek stats={stats} today={mark.nowIso} />}
      </Remote>
    </section>
  );
}

function WeekAgainstWeek({ stats, today }: { stats: WaitStats; today: string }) {
  const { live } = useLive();
  const trend = weekTrend(stats.daily, today);
  const still = stats.stillWaiting;
  const aged = agedWords(still.n, live?.kpis.pending);
  const verdict = trend.kind === 'compared' ? trendVerdict(trend, still) : null;
  const tone = trend.kind === 'compared' && verdict ? trendTone(verdict, trend) : 'neutral';
  return (
    <div className="trend-row">
      {verdict
        ? <Pill tone={tone} icon={verdict === 'unclear' ? 'clock' : 'arrow'}>{TREND_WORDS[verdict]}</Pill>
        : <Pill tone="neutral">No comparison yet</Pill>}
      <div>
        <p>
          {trend.kind === 'compared' ? (
            <>
              Patients placed in the last 7 full days had waited <strong>{fmtMin(trend.recent)}</strong> on average for
              a bed, against <strong>{fmtMin(trend.before)}</strong> for those placed in the 7 days before.
            </>
          ) : (
            <>
              Comparing this week with last week needs patients placed on at least {WEEK_MIN_DAYS} of the 7 days in
              each. So far: {plural(trend.recentDays, 'day')} in the last 7 full days, {plural(trend.beforeDays, 'day')} in
              the 7 before.
            </>
          )}
        </p>
        {tone === 'bad' && <p>Red: this week’s wait is at least twice last week’s.</p>}
        {trend.kind === 'compared' && verdict === 'unclear' && (
          <p>
            {plural(still.n, 'patient')} still waiting{aged} {still.n === 1 ? 'has' : 'have'} already
            waited <strong>{fmtMin(still.meanMin)}</strong> on average, longer than the {fmtMin(trend.recent)} of those placed this
            week, so this is not yet an improvement.
          </p>
        )}
        <p className="note">
          Daily figures are the patients placed that day.
          {still.n > 0 && verdict !== 'unclear' && (
            <>
              {' '}{plural(still.n, 'patient')} still waiting{aged} {still.n === 1 ? 'is' : 'are'} not in them; their wait so far
              is {fmtMin(still.meanMin)} on average.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

function BedsNow() {
  const { total } = useWards();
  const beds = total((d) => d.beds);
  return (
    <Panel title="Inpatient beds now" note="Every ward bed by its state." tag="generated">
      {beds === undefined ? <div style={{ minHeight: 180 }}><Loading /></div> : (
        <Donut
          label="Inpatient beds by state"
          parts={SEGMENTS.map((s) => ({ key: s, label: segmentName(s), value: total((d) => d[s]) ?? 0, colour: BED_STATUS[s].light }))}
          centre={{ value: fmtNum(beds), label: 'ward beds' }}
          format={(v) => fmtNum(v)}
        />
      )}
    </Panel>
  );
}

function Emergency() {
  const { live } = useLive();
  const er = live?.departments.find((d) => d.code === 'ER');
  return (
    <Panel title="Emergency department now" note="Where emergency patients are while they wait." tag="generated">
      {!live ? <div style={{ minHeight: 180 }}><Loading /></div> : (
        <div className="stats pairs">
          <Stat label="In the waiting room" icon="patient" value={fmtNum(live.ed.waiting)} detail="Not yet seen" />
          <Stat label="In treatment bays" icon="bed" value={fmtNum(live.ed.inBays)} detail={er ? `of ${fmtNum(er.beds)} bays` : undefined} />
          <Stat label="In the hallway" icon="alert" value={fmtNum(live.ed.hallway)} detail="No bay free" />
          {/* The engine keeps an admitted patient in the bay or hallway until a ward bed is assigned. */}
          <Stat
            label="Waiting for a ward bed" icon="queue" value={fmtNum(live.ed.boarding)}
            detail={`Of the ${fmtNum(live.ed.inBays + live.ed.hallway)} in bays and the hallway`}
            link={{ to: '/queue', label: 'Open the bed queue' }}
          />
        </div>
      )}
    </Panel>
  );
}

function Wards() {
  const { live } = useLive();
  const { wards } = useWards();
  return (
    <Panel title="Wards now" id="wards" note="Which wards are full, being cleaned or have patients waiting for them." tag="generated">
      {!live ? <div style={{ minHeight: 260 }}><Loading /></div> : (
        <>
          <div className="keys">
            {SEGMENTS.map((s) => (
              <span key={s}><i className="swatch" style={{ background: BED_STATUS[s].light }} />{segmentName(s)}</span>
            ))}
          </div>
          <div className="wards">
            <Table<DeptLive>
              rows={wards}
              keyOf={(d) => d.code}
              empty="There are no wards with beds."
              columns={[
                { key: 'dept', label: 'Ward', render: (d) => DEPT_NAMES[d.code] },
                {
                  key: 'bar', label: 'Beds', render: (d) => (
                    <div className="bed-bar" aria-hidden="true">
                      {SEGMENTS.map((s) => d[s] > 0 && <i key={s} style={{ width: `${(d[s] / d.beds) * 100}%`, background: BED_STATUS[s].light }} />)}
                    </div>
                  ),
                },
                { key: 'occupied', label: 'Occupied', num: true, render: (d) => `${d.occupied} of ${d.beds}` },
                { key: 'cleaning', label: 'Cleaning', num: true, render: (d) => d.cleaning },
                { key: 'free', label: 'Free', num: true, render: (d) => d.available },
                { key: 'nurses', label: 'Nurses can cover', num: true, render: (d) => `${d.nurseCapacity} patients` },
                { key: 'waiting', label: 'Waiting for it', num: true, render: (d) => (d.pending > 0 ? <strong>{fmtNum(d.pending)}</strong> : 0) },
              ]}
            />
          </div>
        </>
      )}
    </Panel>
  );
}

const WARD_TABS = UNITS.map((u) => ({ value: u, label: DEPT_NAMES[u] }));

/** Both charts over time under one head. The ward choice belongs to the first; both stay on screen and on paper. */
function Trends({ occupancy, waits }: { occupancy: Remoted<OccupancyPoint[]>; waits: Waited }) {
  const [unit, setUnit] = useState<UnitCode>('MED');
  return (
    <section className="ov-trends" aria-labelledby="trends-title">
      <div className="trends-bar">
        <h2 id="trends-title">Trends</h2>
        <span className="note">Ward, for occupied beds by hour</span>
        <Tabs label="Ward for occupied beds by hour" value={unit} options={WARD_TABS} onChange={(u: UnitCode) => setUnit(u)} panelId="ward-occupancy" />
      </div>
      <Occupancy state={occupancy} unit={unit} />
      <Waits state={waits} />
    </section>
  );
}

function Occupancy({ state, unit }: { state: Remoted<OccupancyPoint[]>; unit: UnitCode }) {
  return (
    <Panel title="Occupied beds by hour, last 7 days" note={`One ward at a time, against the number of beds it has. Shown: ${DEPT_NAMES[unit]}.`} tag="generated">
      <TabPanel id="ward-occupancy" value={unit}>
        <Remote state={state} height={260}>
          {(data) => {
            const points = data.filter((p) => p.dept === unit);
            const beds = points.at(-1)?.beds;
            return (
              <LineChart
                label={`Occupied beds by hour, ${DEPT_NAMES[unit]}`}
                series={[{ key: unit, name: 'Occupied', colour: UNIT_COLOURS[unit], points: points.map((p) => ({ x: hourNumber(p.hour), y: p.occupied })) }]}
                xFormat={shortHour}
                xTickFormat={(hour) => shortDay(hour / 24)}
                dayLength={24}
                yFormat={(y) => fmtNum(y)}
                yMax={beds}
                target={beds === undefined ? undefined : { value: beds, label: 'Beds:' }}
              />
            );
          }}
        </Remote>
      </TabPanel>
    </Panel>
  );
}

function Waits({ state }: { state: Waited }) {
  const { live } = useLive();
  const { mark } = state;
  return (
    <Panel
      title="Daily wait for a bed"
      note="Patients placed each day, from the emergency department or another ward: their mean wait, and the wait that 9 in 10 of them stayed under. A gap is a day on which nobody was placed."
      tag="generated"
    >
      <Remote state={state} height={260}>
        {(data) => {
          const days = mark ? calendarDays(data.daily, mark.nowIso) : [];
          const long = data.daily.some((d) => d.p90Min >= 2880);
          return (
            <>
              <LineChart
                label="Daily bed wait of placed patients"
                series={[
                  { key: 'mean', name: 'Mean', colour: '#257de0', points: days.map((d) => ({ x: d.day, y: d.row?.meanMin ?? null })) },
                  { key: 'p90', name: '90th percentile', colour: '#f47230', points: days.map((d) => ({ x: d.day, y: d.row?.p90Min ?? null })) },
                ]}
                xFormat={shortDay}
                dayLength={1}
                yFormat={fmtMin}
                yTickFormat={(min) => (long ? `${fmtNum(min / 1440)} d` : `${fmtNum(min / 60, min % 60 ? 1 : 0)} h`)}
                yUnit={long ? 1440 : 60}
              />
              {data.stillWaiting.n > 0 && (
                <p className="note">
                  Still waiting{agedWords(data.stillWaiting.n, live?.kpis.pending)} and so not drawn: {plural(data.stillWaiting.n, 'patient')}, on
                  average {fmtMin(data.stillWaiting.meanMin)} so far, the longest {fmtMin(data.stillWaiting.longestMin)}.
                </p>
              )}
            </>
          );
        }}
      </Remote>
    </Panel>
  );
}

/** What the two numbers count, by group. */
const COUNTED: Record<string, string> = { Beds: 'beds', Nurses: 'patients', Equipment: 'devices', Imaging: 'minutes' };

function Resources() {
  const state = useApi<UtilisationRow[]>('/api/analytics/utilisation', REFRESH);
  // Opens on the nurses: the ward beds are already in "Wards now".
  const [tab, setTab] = useState('Nurses');
  return (
    <Panel title="Resource use now" note="Beds and devices in use, patients against what nurses can cover, and scanner minutes used in the last 24 hours. Ward beds are in Wards now." tag="generated">
      <Remote state={state} height={260}>
        {(data) => {
          if (data.length === 0) return <p className="empty">No resource figures yet.</p>;
          const groups = groupUtilisation(data);
          const current = groups.some((g) => g.group === tab) ? tab : groups[0].group;
          return (
            <div className="ov-resources">
              <Tabs<string> label="Resource" value={current} options={groups.map((g) => ({ value: g.group, label: g.group }))} onChange={setTab} panelId="resource" />
              {groups.map((g) => (
                <TabPart key={g.group} id="resource" value={g.group} current={current}>
                  {/* The tab names the part on screen; on paper the heading does. */}
                  <h3>{g.group}</h3>
                  <ul>
                    {g.rows.map((r) => (
                      <li key={r.resource}>
                        <div className="resource-line"><span>{r.resource}</span><strong>{fmtPct(r.ratio)}</strong></div>
                        <div className="bed-bar meter" aria-hidden="true"><i style={{ width: `${Math.min(1, r.ratio) * 100}%` }} /></div>
                        <span className="sub">{fmtNum(r.used)} of {fmtNum(r.capacity)} {COUNTED[g.group]}</span>
                      </li>
                    ))}
                  </ul>
                </TabPart>
              ))}
            </div>
          );
        }}
      </Remote>
    </Panel>
  );
}

const TARGET_WORDS = { met: 'Met', missed: 'Not met', severe: 'Far from target' } as const;

function Gaps() {
  const state = useApi<GapRow[]>('/api/analytics/gaps', REFRESH);
  return (
    <Panel
      title="Where we are against the targets"
      note="Gap analysis. Current covers the last 7 days: a mean for a waiting time, a share for a percentage. Bed waits include patients still waiting, with their wait so far."
      tag="generated"
    >
      <Remote state={state} height={220}>
        {(data) => (
          <div className="stack targets">
            <Table<GapRow>
              rows={data}
              keyOf={(r) => r.indicator}
              empty="No targets are recorded."
              columns={[
                { key: 'indicator', label: 'Measure', render: (r) => r.indicator },
                { key: 'current', label: 'Current', num: true, render: (r) => (r.current === null ? <span className="muted">{notMeasured(r.indicator)}</span> : fmtMeasure(r.current, r.unit)) },
                { key: 'target', label: 'Target', num: true, render: (r) => `${r.lowerIsBetter ? 'At most' : 'At least'} ${fmtMeasure(r.target, r.unit)}` },
                { key: 'gap', label: 'Gap', num: true, render: (r) => (r.current === null ? '–' : gapWords(r)) },
                {
                  key: 'met', label: 'Target met', render: (r) => {
                    const state = targetState(r);
                    return state === null
                      ? <Pill tone="neutral">Not measured</Pill>
                      : <Pill tone={BREACH_TONE[state]}>{TARGET_WORDS[state]}</Pill>;
                  },
                },
              ]}
            />
          </div>
        )}
      </Remote>
      <p className="note">{BREACH_RULE}</p>
    </Panel>
  );
}

export default function Overview() {
  const { live } = useLive();
  const waits = useWaits();
  const occupancy = useApi<OccupancyPoint[]>('/api/analytics/occupancy?days=7', REFRESH);
  // When the bed waits cannot be had, the live figures go on alone rather than stand still with the last answer.
  const current = waits.error === null && waits.mark !== null;
  const stats = current ? waits.data : null;
  return (
    <Page title="Overview" asOf={live?.nowIso} intro="How the hospital is doing now, and whether it is getting better or worse.">
      <Disconnected />
      <ApprovalNotice pending={live?.kpis.pending} />
      <Figures waits={stats} now={current ? waits.mark : live} occupancy={occupancy.data} />
      <Trend waits={waits} />
      <div className="grid-2">
        <BedsNow />
        <Emergency />
      </div>
      <Wards />
      <Trends occupancy={occupancy} waits={waits} />
      <Resources />
      <Gaps />
    </Page>
  );
}

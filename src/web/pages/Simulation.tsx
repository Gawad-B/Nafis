// The evaluation: do the two smarter methods shorten urgent patients' waits, on identical patients?
import { useEffect, useRef, useState } from 'react';
import { BASE_ARRIVALS_PER_DAY } from '../../core/cases';
import { pairedDiff } from '../../core/experiment';
import type { ExperimentResult, PolicyResult, RunMetrics } from '../../shared/types';
import { IntervalChart } from '../charts';
import { timeTicks } from '../charts/frame';
import { POLICY_COLOURS, POLICY_NAMES, fmtDateTime, fmtNum, fmtPct } from '../format';
import { Button, Disclosure, ErrorNote, Icon, Page, Panel, Stat, TabPart, Table, Tabs } from '../ui';
import type { Column } from '../ui';
import { useApi } from '../useApi';
import { useRole } from '../role';
import { WholeHospital } from './ai/WholeHospital';
import { DotPlot } from './analysis/DotPlot';
import { JobProgress, RunForm } from './analysis/RunForm';
import type { Job } from './analysis/RunForm';
import {
  averageSentence, axisDiff, axisWait, demandSet, diffSentence, fmtDiff, fmtWait, isPlanned, lowerIn, openingResult,
  ownRunSentence, rivalSentence, shortVerdict, simplerSentence, unplacedSentence, verdict,
} from './analysis/helpers';
import { Status } from './analysis/parts';
import { Disconnected } from './core/parts';
import './simulation.css';

interface Measure {
  key: keyof RunMetrics;
  name: string;
  meaning: string;
  better: 'Lower' | 'Higher' | 'Neither';
  format(v: number): string;
}

const percent = (v: number) => fmtPct(v, 1);
const count = (v: number) => fmtNum(v, 0);

const MEASURES: Measure[] = [
  { key: 'urgentWaitMin', name: 'Urgent wait (main measure)', meaning: 'Average time from bed request to bed, for the two most urgent triage levels (1 and 2). Those still waiting count with their wait so far.', better: 'Lower', format: fmtWait },
  { key: 'meanWaitMin', name: 'Average wait, including patients still waiting', meaning: 'The same time over all patients. A patient never placed counts with the wait so far.', better: 'Lower', format: fmtWait },
  { key: 'p90WaitMin', name: '90th percentile wait, including patients still waiting', meaning: 'Nine in ten patients had waited no longer than this.', better: 'Lower', format: fmtWait },
  { key: 'over4hShare', name: 'Waited over 4 hours', meaning: 'Share of patients whose wait passed 4 hours.', better: 'Lower', format: percent },
  { key: 'dpmo', name: 'DPMO', meaning: 'Defects per million opportunities: waits over 4 hours per million patients.', better: 'Lower', format: count },
  { key: 'sigmaLevel', name: 'Sigma level', meaning: 'A quality score from 0 to 6 worked out from the DPMO.', better: 'Higher', format: (v) => fmtNum(v, 2) },
  { key: 'offUnitShare', name: 'Off-unit placements', meaning: 'Share of placements in a ward other than the patient’s own.', better: 'Lower', format: percent },
  { key: 'occupancy', name: 'Bed occupancy', meaning: 'Share of inpatient bed time in use. High use saves money but leaves less room.', better: 'Neither', format: percent },
  { key: 'nurseUtilisation', name: 'Nurse utilisation', meaning: 'Occupied bed time against what the nurses on duty may look after.', better: 'Neither', format: percent },
  { key: 'ventilatorUtilisation', name: 'Ventilator utilisation', meaning: 'Share of ventilator (breathing machine) time in use.', better: 'Neither', format: percent },
  { key: 'placed', name: 'Patients placed', meaning: 'Patients who got a bed before the run ended, per run.', better: 'Higher', format: count },
  { key: 'stillWaiting', name: 'Still waiting', meaning: 'Patients without a bed when the run ended, per run.', better: 'Lower', format: (v) => fmtNum(v, 1) },
];

/** A figure and half the width of its 95% interval, in two columns that line up down the table. */
function PlusMinus({ name, value, half }: { name: string; value: string; half: string }) {
  return (
    <span className="pm">
      {/* The column head names the method; on a narrow screen there are no columns, and this does. */}
      <span className="pm-name">{name}</span>
      <span>{value}</span>
      <span className="pm-half">± {half}</span>
    </span>
  );
}

function measureColumns(results: PolicyResult[]): Column<Measure>[] {
  return [
    { key: 'name', label: 'Measure', render: (m) => <><strong>{m.name}</strong><div className="note">{m.meaning}</div></> },
    { key: 'better', label: 'Better', render: (m) => (m.better === 'Neither' ? 'No single direction' : m.better) },
    ...results.map((r) => ({
      key: r.policy,
      label: POLICY_NAMES[r.policy],
      num: true,
      render: (m: Measure) => <PlusMinus name={POLICY_NAMES[r.policy]} value={m.format(r.mean[m.key])} half={m.format(r.ci[m.key])} />,
    })),
  ];
}

const demandText = (demand: number) => `${Math.round(demand * 100)}%`;
const describe = ({ config: c }: ExperimentResult) =>
  `${c.replicates} replicates of ${c.days} days, demand ${demandText(c.demand)}, seed ${c.seed}`;

const WITH = { fcfs: 'first come, first served', priority: 'the priority score', optimiser: 'the optimiser' } as const;
const TILES = { fcfs: 'peach', priority: 'blue', optimiser: 'mint' } as const;
const CHANGE_TONES = { shorter: 'good', longer: 'bad', unclear: 'neutral' } as const;
const VERDICTS = { shorter: 'Shorter', longer: 'Longer', unclear: 'No clear difference' } as const;
/** A figure that does not break in two when its card is narrow. */
const whole = (text: string) => text.replaceAll(' ', '\u00a0');
// Short enough to be read in full beside a chart on a phone.
const CHART_NAMES = { ...POLICY_NAMES, fcfs: 'First come' };

/** One card per method: its urgent wait and, against first come, first served, the paired difference. */
function KeyFigures({ results }: { results: PolicyResult[] }) {
  return (
    <div className="stats">
      {results.map((r) => {
        const d = r.urgentDiff;
        return (
          <Stat
            key={r.policy}
            label={`Urgent wait, ${POLICY_NAMES[r.policy].toLowerCase()}`}
            value={fmtWait(r.mean.urgentWaitMin)}
            icon="clock"
            tile={TILES[r.policy]}
            change={d ? { text: fmtDiff(d.mean), tone: CHANGE_TONES[verdict(d)] } : undefined}
            detail={d
              ? `${VERDICTS[verdict(d)]}. 95% interval of the difference: ${whole(fmtDiff(d.lo))} to ${whole(fmtDiff(d.hi))}`
              : `The method to beat. 95% interval ${whole(fmtWait(Math.max(0, r.mean.urgentWaitMin - r.ci.urgentWaitMin)))} to ${whole(fmtWait(r.mean.urgentWaitMin + r.ci.urgentWaitMin))}`}
          />
        );
      })}
    </div>
  );
}

function Answer({ result, set }: { result: ExperimentResult; set: ExperimentResult[] }) {
  const { config, results } = result;
  const priority = results.find((r) => r.policy === 'priority');
  const optimiser = results.find((r) => r.policy === 'optimiser');
  const average = averageSentence(results);
  const simpler = simplerSentence(results);
  const own = ownRunSentence(config);
  return (
    <>
      {own && <p className="still"><Icon name="alert" size={16} /><span>{own}</span></p>}
      <KeyFigures results={results} />
      <div className="sim-strip">
        <Disclosure summary={shortVerdict(results, config.replicates)} note="In full">
          <ul className="answer-list">
            {results.filter((r) => r.urgentDiff).map((r) => (
              <li key={r.policy}>{diffSentence(POLICY_NAMES[r.policy], r.urgentDiff!, config.replicates)}</li>
            ))}
            {priority && optimiser && (
              <li>
                {diffSentence(
                  'Optimiser against priority score', pairedDiff(optimiser.urgentByReplicate, priority.urgentByReplicate),
                  config.replicates, 'the priority score',
                )}{' '}
                {rivalSentence(set)}{simpler && ` ${simpler}`}
              </li>
            )}
            {average && <li>{average}</li>}
          </ul>
        </Disclosure>
      </div>
      <p className="note">{unplacedSentence(results, (r) => WITH[r.policy])}</p>
    </>
  );
}

const PARTS = [
  { value: 'wait', label: 'Waiting time' },
  { value: 'demand', label: 'Demand levels' },
  { value: 'measures', label: 'All measures' },
  { value: 'tested', label: 'How it was tested' },
] as const;
type PartKey = (typeof PARTS)[number]['value'];

/** The detail of one result under four tabs. All four stay in the page, so all of it prints. */
function Result({ result, set, tab }: { result: ExperimentResult; set: ExperimentResult[]; tab: PartKey }) {
  const { config, results } = result;
  const fcfs = results.find((r) => r.policy === 'fcfs');
  const others = results.filter((r) => r.policy !== 'fcfs' && r.urgentDiff !== null);
  return (
    <div className="sim-parts">
      <TabPart id="sim-part" value="wait" current={tab}>
        <Panel
          title="Difference in urgent waiting time"
          note="Each method minus first come, first served, on the same patients. Left of the zero line means shorter waits. Patients still waiting count with their wait so far."
          tag="generated"
        >
          <IntervalChart
            label="Paired difference in urgent waiting time against first come, first served"
            zeroLine
            format={fmtDiff}
            ticksFor={timeTicks}
            tickFormat={axisDiff}
            rows={others.map((r) => ({ key: r.policy, label: CHART_NAMES[r.policy], colour: POLICY_COLOURS[r.policy], ...r.urgentDiff! }))}
          />
          <p className="note">
            A 95% confidence interval (the line) is the range that would hold the true average difference in about 95 of 100 such experiments.
            If it crosses zero, the experiment cannot tell the two methods apart.
          </p>
        </Panel>

        <Panel title="Urgent waiting time per method" note="Average over replicates, with 95% confidence intervals. Patients still waiting count with their wait so far." tag="generated">
          <IntervalChart
            label="Urgent waiting time per method"
            zeroLine
            format={fmtWait}
            ticksFor={timeTicks}
            tickFormat={axisWait}
            rows={results.map((r) => ({
              key: r.policy, label: CHART_NAMES[r.policy], colour: POLICY_COLOURS[r.policy], mean: r.mean.urgentWaitMin,
              lo: Math.max(0, r.mean.urgentWaitMin - r.ci.urgentWaitMin), hi: r.mean.urgentWaitMin + r.ci.urgentWaitMin,
            }))}
          />
        </Panel>

        <Panel title="Spread over the replicates" note={`Urgent waiting time in each of the ${config.replicates} replicates, patients still waiting counted with their wait so far. The upright mark is the average.`} tag="generated">
          <DotPlot
            label="Urgent waiting time in each replicate, per method"
            rows={results.map((r) => ({ key: r.policy, label: CHART_NAMES[r.policy], colour: POLICY_COLOURS[r.policy], values: r.urgentByReplicate }))}
          />
          {fcfs && others.map((r) => (
            <p key={r.policy}>
              {POLICY_NAMES[r.policy]} gave a shorter urgent wait than first come, first served in{' '}
              {lowerIn(r.urgentByReplicate, fcfs.urgentByReplicate)} of {config.replicates} replicates.
            </p>
          ))}
        </Panel>
      </TabPart>

      <TabPart id="sim-part" value="demand" current={tab}>
        <DemandCompare set={set} chosen={result} />
      </TabPart>

      <TabPart id="sim-part" value="measures" current={tab}>
        <Panel title="All measures" note={`Average over replicates. The number after ± is half the width of the 95% confidence interval. ${unplacedSentence(results, (r) => WITH[r.policy])}`} tag="generated">
          <div className="sim-compare sim-measures">
            <Table columns={measureColumns(results)} rows={MEASURES} keyOf={(m) => m.key} empty="No measures." />
          </div>
        </Panel>
      </TabPart>

      <TabPart id="sim-part" value="tested" current={tab}>
        <div className="grid-2">
          <Panel title="How it was tested">
            <ul className="prose">
              <li>Same patients: all three methods got the same arrivals and the same nurse rosters.</li>
              <li>Replicates: the test was repeated {config.replicates} times, each time with different random patients.</li>
              <li>Days: each run covered {config.days} virtual days; the first {config.warmupDays} (warm-up, while the empty hospital fills) are not counted.</li>
              <li>Demand: {demandText(config.demand)} of the normal {BASE_ARRIVALS_PER_DAY} emergency arrivals a day.</li>
              <li>
                Main measure{isPlanned(config) && ', fixed before the runs'}: average wait for a bed of the most urgent patients (triage 1 and 2).
              </li>
              {isPlanned(config) && (
                <li>
                  Seen by then: one short trial (4 replicates) and the first 35 days of the live hospital. No rule, weight or bed count was
                  changed after them.
                </li>
              )}
            </ul>
          </Panel>

          <Panel title="Limits">
            <ul className="prose">
              <li>The hospital is virtual and its patients come from many US hospitals. No real hospital is described.</li>
              <li>Building, staff, equipment, cleaning time and nurse ratios are assumptions. Other values would give other waiting times.</li>
              <li>There are no planned admissions, no patients under 16 and no transfers to other hospitals.</li>
              <li>Waits are strongly skewed and their intervals wide. The sigma level assumes a bell-shaped spread, so it is only a guide.</li>
              <li>The result shows how the software behaves. It makes no claim of a clinical benefit.</li>
            </ul>
          </Panel>
        </div>
      </TabPart>
    </div>
  );
}

function DemandCompare({ set, chosen }: { set: ExperimentResult[]; chosen: ExperimentResult }) {
  const cell = (r: PolicyResult) => (
    <>
      <PlusMinus name={POLICY_NAMES[r.policy]} value={fmtWait(r.mean.urgentWaitMin)} half={fmtWait(r.ci.urgentWaitMin)} />
      {r.urgentDiff && (
        <>
          <div className="note">{whole(fmtDiff(r.urgentDiff.mean))}</div>
          <div className="note">({whole(fmtDiff(r.urgentDiff.lo))} to {whole(fmtDiff(r.urgentDiff.hi))})</div>
        </>
      )}
      <div className="note">{fmtNum(r.mean.stillWaiting, 1)} still waiting</div>
    </>
  );
  return (
    <Panel
      title="Demand levels compared"
      note="Urgent waiting time, ± half the width of its 95% confidence interval, and below it the difference from first come, first served with its 95% interval. Patients still waiting count with their wait so far; their number per run is under each figure."
      tag="generated"
    >
      {set.length < 2 ? (
        <p className="muted">
          There is one demand level for these settings. Run {chosen.config.replicates} replicates of {chosen.config.days} days with{' '}
          {chosen.config.warmupDays} warm-up days and seed {chosen.config.seed} at another demand level to compare.
        </p>
      ) : (
        <div className="sim-compare">
          <Table
            columns={[
              { key: 'demand', label: 'Demand', render: (e: ExperimentResult) => `${demandText(e.config.demand)} demand` },
              ...chosen.results.map((p) => ({
                key: p.policy,
                label: POLICY_NAMES[p.policy],
                num: true,
                render: (e: ExperimentResult) => {
                  const r = e.results.find((x) => x.policy === p.policy);
                  return r ? cell(r) : '–';
                },
              })),
            ]}
            rows={set}
            keyOf={(e) => e.id}
            empty="No results."
          />
        </div>
      )}
    </Panel>
  );
}

const SUBJECTS = [
  { value: 'beds', label: 'Choosing beds' },
  { value: 'triage', label: 'AI triage' },
] as const;

const INTROS = {
  beds: 'Does choosing beds by urgency, or for everyone at once, shorten the wait of the most urgent patients compared with first come, first served?',
  triage: 'Does a second reading by the AI at triage help the patients of the whole hospital?',
} as const;

export default function Simulation() {
  const { role } = useRole();
  const [subject, setSubject] = useState<(typeof SUBJECTS)[number]['value']>('beds');
  const list = useApi<ExperimentResult[]>('/api/experiments');
  const job = useApi<Job>('/api/experiments/job', 2000);
  const [picked, setPicked] = useState<number | null>(null);
  const [tab, setTab] = useState<PartKey>('wait');
  const [form, setForm] = useState(false);
  const results = list.data ?? [];
  // Unless one was picked: the planned study, so a later run of the reader's own does not take over the page.
  const chosen = results.find((r) => r.id === picked) ?? openingResult(results);
  const set = chosen ? demandSet(results, chosen) : [];
  const finished = job.data?.resultId ?? null;
  const reload = list.reload;

  // A job that finishes while the page is open stored a new result: fetch the list again and show that one.
  const seen = useRef<number | null | undefined>(undefined);
  const jobKnown = job.data !== null;
  useEffect(() => {
    if (!jobKnown) return;
    if (seen.current !== undefined && finished !== null && finished !== seen.current) {
      setPicked(finished);
      reload();
    }
    seen.current = finished;
  }, [jobKnown, finished, reload]);

  return (
    <Page
      title="Simulation"
      intro={INTROS[subject]}
      actions={subject === 'beds' ? <Button className="no-print" onClick={() => setForm(true)}>Run a new experiment</Button> : undefined}
    >
      <Tabs label="What is compared" value={subject} options={[...SUBJECTS]} onChange={setSubject} panelId="sim" />
      <div className="page analysis">
        <Disconnected />
        {/* Outside both parts and always in the page, so that the start of a run is announced in either. */}
        <div role="status" className={job.data?.running ? 'sim-job no-print' : 'sr-only'}>
          {job.data?.running && <><strong>Bed experiment running.</strong> <JobProgress job={job.data} /></>}
        </div>
        {job.data && !job.data.running && job.data.error && <div className="no-print"><ErrorNote message={`Choosing beds: ${job.data.error}`} /></div>}
        <div className="sim-parts">
          <TabPart id="sim" value="beds" current={subject}>
            <Status {...list} />
            {list.data && !chosen && (
              <Panel title="No result yet">
                <p>No experiment has been stored. Run one with the button “Run a new experiment” at the top of the page; the suggested settings are 30 replicates of 42 days at normal demand.</p>
              </Panel>
            )}
            {chosen && (
              <>
                <Panel
                  title="Answer"
                  note={`${describe(chosen)}. Run on ${fmtDateTime(chosen.createdAt)} (UTC).`}
                  tag="generated"
                  actions={
                    <label className="field no-print">
                      Result shown
                      <select value={chosen.id} onChange={(e) => setPicked(Number(e.target.value))}>
                        {results.map((r) => (
                          <option key={r.id} value={r.id}>
                            Demand {demandText(r.config.demand)}, {r.config.replicates} × {r.config.days} days, seed {r.config.seed} (no. {r.id})
                          </option>
                        ))}
                      </select>
                    </label>
                  }
                >
                  {/* Keyed on the choice, not the panel: the select keeps its focus. */}
                  <div key={chosen.id} className="page steps">
                    <Answer result={chosen} set={set} />
                  </div>
                </Panel>
                <Tabs label="Detail of the result" value={tab} options={[...PARTS]} onChange={setTab} panelId="sim-part" />
                <div key={chosen.id}>
                  <Result result={chosen} set={set} tab={tab} />
                </div>
              </>
            )}
          </TabPart>
          <TabPart id="sim" value="triage" current={subject}>
            <p>The same patients, beds and nurses, and only triage differs. It matters for the bed queue: the level decides who gets the next bed, but adds none.</p>
            <WholeHospital lead={role === 'clinical_lead'} />
          </TabPart>
        </div>
        {job.error && <Status {...job} />}
        <RunForm job={job.data} open={form} onClose={() => setForm(false)} onStarted={job.reload} />
      </div>
    </Page>
  );
}

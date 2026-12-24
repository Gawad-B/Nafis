// Six Sigma view of the two waits and of the triage level: defects, sigma level, control chart, Pareto and a DMAIC table.
import { useState } from 'react';
import type { QualityReport, TriageQuality } from '../../shared/types';
import { ControlChart, Gauge, ParetoChart } from '../charts';
import { timeTicks } from '../charts/frame';
import { fmtNum, fmtPct } from '../format';
import { useLive } from '../live';
import { Icon, Page, Panel, Stat, TabPanel, Table, Tabs } from '../ui';
import { useApi } from '../useApi';
import { dayNumber, shortDay } from './core/helpers';
import { Disconnected } from './core/parts';
import { axisWait, causeName, controlSentence, dmaic, fmtWait, PROCESS_STEPS } from './analysis/helpers';
import { Status } from './analysis/parts';
import { TriageQualityView } from './analysis/TriageQualityView';
import './quality.css';

type Process = QualityReport['process'];

type Tab = Process | 'triage';

const OPTIONS: { value: Tab; label: string }[] = [
  { value: 'provider_wait', label: 'Arrival to first provider' },
  { value: 'bed_wait', label: 'Bed request to bed' },
  { value: 'triage', label: 'AI triage' },
];

const day = (label: string) => shortDay(dayNumber(label));

/** Every figure is from the report. A count from the live stream would be of another moment and could contradict it. */
function Report({ report }: { report: QualityReport }) {
  const bed = report.process === 'bed_wait';
  return (
    <>
      <p className="lead note">
        <strong>{report.title}.</strong> The last 28 full virtual days and today so far. The time runs from {PROCESS_STEPS[report.process]};
        a wait over {fmtWait(report.uslMin)} is a defect.
      </p>

      <p className="still">
        <Icon name="clock" size={16} />
        <span>
          Patients still waiting are counted with their wait so far. <strong>{fmtNum(report.stillWaiting)}</strong> of them are already past
          the limit and are among the defects.
          {' '}The average and spread include every patient waiting {bed ? 'for a bed' : 'to be seen'}.
        </span>
      </p>

      <div className="stats tiles">
        <Stat
          label="Average wait" value={fmtWait(report.mean)} icon="clock" tile="blue"
          detail={`Spread ${fmtWait(report.sd)}`}
          tip={<>
            The average is the sum of the waits divided by their number. Standard deviation (typical distance from the average)
            {' '}{fmtWait(report.sd)}: the square root of the sum of (wait − average)² divided by (number of waits − 1). Line: daily averages.
          </>}
          trend={report.chart.map((p) => p.value)}
        />
        <Stat
          label="Defects" value={fmtNum(report.defects)} icon="alert" tile="peach" detail={`of ${fmtNum(report.units)} waits`}
          tip={<>{fmtNum(report.defects)} of {fmtNum(report.units)} waits were over the limit. A defect is a wait over {fmtWait(report.uslMin)}.</>}
        />
        <Stat
          label="DPMO" value={fmtNum(report.dpmo)} icon="quality" tile="lavender" detail="Defects per million"
          tip="Defects per million opportunities. DPMO = defects ÷ (waits × opportunities for a defect in each) × 1,000,000. Here each wait is one opportunity."
        />
        <Stat
          label="Sigma level" value={fmtNum(report.sigmaLevel, 2)} icon="check" tile="mint" detail="0 to 6, higher is better"
          tip="0 to 6; higher means fewer defects. Sigma level = z + 1.5, kept within 0 to 6. z is the point of the standard normal curve with a share of 1 − DPMO ÷ 1,000,000 below it; 1.5 is the usual shift."
        />
        <Stat
          label="Cpk" value={fmtNum(report.cpk, 2)} icon="data" tile="blue" detail="1.33 or more is good"
          tip="Capability index: room below the limit; 1.33 or more is good. Cpk = (limit − average) ÷ (3 × standard deviation), against the upper limit only. It is 0 when there is no spread to measure."
        />
      </div>

      <Panel
        title="Daily average wait (control chart)"
        note={`${bed
          ? 'Each bed request, from the emergency department or a ward, is on the day it was made; one still waiting counts with its wait so far. Requests made today, or more than 28 days ago and still open, count in the figures but are not on the chart.'
          : 'Full days only; today is left out. Patients still waiting are in the day’s average with their wait so far.'} The limits are three standard deviations from the centre line, estimated from the day-to-day changes; the lower limit is cut off at 0, because a wait cannot be negative. The limits show the usual variation, not the target.`}
      >
        <ControlChart
          label={`Daily average wait, ${report.title}`}
          points={report.chart.map((p) => ({ label: day(p.label), value: p.value, out: p.outOfControl }))}
          centre={report.centre}
          ucl={report.ucl}
          lcl={report.lcl}
          format={fmtWait}
          ticksFor={timeTicks}
          tickFormat={axisWait}
        />
        <p className="prose">{controlSentence(report.chart, report.centre, day)}</p>
      </Panel>

      <div className="grid-2">
        <Panel
          title="Where the defects are (Pareto chart)"
          note={`Defects grouped by ${bed ? 'the unit the patient needed' : 'the time of day the patient arrived'}, largest first, with the running total.`}
        >
          {report.pareto.length === 0 ? (
            <p className="muted">There are no defects in this window.</p>
          ) : (
            <ParetoChart
              label={`Defects by group, ${report.title}`}
              format={(v) => fmtNum(v)}
              // The note above says these are arrival times, and the short form fits a phone.
              rows={report.pareto.map((p) => ({ ...p, cause: causeName(report.process, p.cause).replace(/^Arrived /, '') }))}
            />
          )}
        </Panel>

        <Panel title="Waits within the limit" note="The yield: the share of waits that were not defects.">
          {/* Read with the ring: which wait, of which days, so it cannot be taken for the other process. */}
          <p className="cohort">{report.title}, last 28 full days and today{bed && ', and older requests still open'}:</p>
          <Gauge value={report.units - report.defects} max={report.units} label={`waits within ${fmtWait(report.uslMin)} (a yield of ${fmtPct(report.yield)})`} />
          <h3>Limits of these figures</h3>
          <ul className="prose">
            <li>Waiting times are skewed: most are short and a few are very long, so the average and standard deviation describe no typical patient.</li>
            <li>Sigma level and Cpk assume a bell-shaped spread. Treat the sigma level as a guide only.</li>
            <li>The hospital is virtual. These figures describe the software, not a real hospital.</li>
          </ul>
        </Panel>
      </div>

      <Panel title="DMAIC summary" note="The five Six Sigma steps: define, measure, analyse, improve, control.">
        <Table
          columns={[
            { key: 'step', label: 'Step', render: (r: { step: string; text: string }) => <strong>{r.step}</strong> },
            { key: 'text', label: 'What the data says', render: (r) => r.text },
          ]}
          rows={dmaic(report)}
          keyOf={(r) => r.step}
          empty="No summary."
        />
      </Panel>
    </>
  );
}

export default function Quality() {
  const [tab, setTab] = useState<Tab>('provider_wait');
  const now = useLive().live?.nowIso ?? null;
  // Asked for once the virtual time is known, so that every report has its moment.
  const quality = useApi<QualityReport, string | null>(now && tab !== 'triage' ? `/api/analytics/quality?process=${tab}` : null, 30_000, { mark: () => now });
  const triage = useApi<TriageQuality, string | null>(now && tab === 'triage' ? '/api/analytics/triage-quality' : null, 30_000, { mark: () => now });
  const report = quality.data;
  // The moment of the report shown, not of the running clock. It stays while another report is fetched.
  const [asOf, setAsOf] = useState(now);
  const moment = (tab === 'triage' ? triage.mark : quality.mark) ?? asOf ?? now;
  if (moment !== asOf) setAsOf(moment);

  return (
    <Page
      title="Quality"
      tag="generated"
      asOf={moment ?? undefined}
      intro={tab === 'triage'
        ? 'How often the triage level is wrong, whether that is stable from day to day, and why critical patients are still overlooked.'
        : 'How often a wait is too long, whether it is stable from day to day, and where the late cases come from.'}
    >
      <Disconnected />
      <Tabs<Tab> label="Process" value={tab} options={OPTIONS} onChange={setTab} panelId="quality" />
      <div className="analysis">
        <TabPanel id="quality" value={tab}>
          {tab === 'triage' ? (
            <>
              <Status {...triage} />
              {triage.data && <TriageQualityView report={triage.data} />}
            </>
          ) : (
            <>
              <Status {...quality} />
              {report && (report.units === 0 ? <p className="empty">No waits have been measured in the last 28 virtual days.</p> : <Report report={report} />)}
            </>
          )}
        </TabPanel>
      </div>
    </Page>
  );
}

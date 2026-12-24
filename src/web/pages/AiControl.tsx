// Who controls the AI at triage: how much it may do, whether it still works, what it is worth, and who changed what.
import { useState } from 'react';
import evaluation from '../../core/triage/evaluation.json';
import type { LiveState, LogCheck, Tally, TriageRecord } from '../../shared/types';
import { BarChart, IntervalChart, LineChart } from '../charts';
import { fmtDateTime, fmtNum, fmtPct } from '../format';
import { useLive } from '../live';
import { ACTOR_NAMES, useRole } from '../role';
import { Link } from '../router';
import { Icon, Page, Panel, Stat, TabPart, Table, Tabs } from '../ui';
import { useApi } from '../useApi';
import { AcceptSlider, FAULTS, FaultSelect, Ladder, Silenced } from './ai/controls';
import { WholeHospital } from './ai/WholeHospital';
import { hourNumber, plural, shortDay, shortHour } from './core/helpers';
import { Disconnected, Remote } from './core/parts';
import './ai/ai.css';

// ---------- Control ----------

function Authority({ triage, lead }: { triage: NonNullable<LiveState['triage']>; lead: boolean }) {
  return (
    <Panel
      title="How much may the AI do?"
      note="Authority can be taken away at any time, by a person or by the watch. Only a person gives it back, one step at a time."
    >
      <Silenced triage={triage} />
      <Ladder triage={triage} lead={lead} />
    </Panel>
  );
}

function Watch({ r, triage, lead }: { r: TriageRecord; triage: NonNullable<LiveState['triage']>; lead: boolean }) {
  const { points, expected, limit, window } = r.watch;
  const last = points.at(-1);
  return (
    <Panel
      title="Does it still work?" tag="derived"
      note={`The watch counts how often the AI warns. It needs no outcome, so a fault shows in a day or two and not after months.`}
      tip={`A control chart, as on the Quality page. In the test on real visits the AI warned about ${fmtPct(expected, 1)} of patients. Above ${fmtPct(limit, 1)} of the last ${window} patients, at no warning at all, or at impossible values, the watch takes the AI's voice away. A healthy AI is silenced for nothing about once a year.`}
    >
      {last === undefined
        ? <p className="empty">The chart begins after {window} patients under the present authority.</p>
        : (
          <LineChart
            label="Share of patients about whom the AI warns"
            series={[
              { key: 'share', name: 'Warned', colour: '#0e7478', points: points.map((p) => ({ x: hourNumber(p.at), y: p.share })) },
              { key: 'usual', name: 'Usual', colour: '#82909c', points: points.map((p) => ({ x: hourNumber(p.at), y: expected })) },
            ]}
            xFormat={shortHour} xTickFormat={(h) => shortDay(h / 24)} dayLength={24}
            yFormat={(y) => fmtPct(y, 1)} yTickFormat={(y) => fmtPct(y)} yMax={Math.max(0.22, ...points.map((p) => p.share))}
            target={{ value: limit, label: 'Limit' }}
          />
        )}
      <div className="choose">
        <h3>Break it on purpose</h3>
        <p className="note">The nurses still see the true values. Only what the AI receives is wrong. Let the clock run and see how long the watch needs.</p>
        <FaultSelect triage={triage} lead={lead} />
      </div>
    </Panel>
  );
}

const missed = (t: Tally) => (t.critical === 0 ? 0 : t.missed / t.critical);
const over = (t: Tally) => (t.patients === t.critical ? 0 : t.overcalled / (t.patients - t.critical));

function SoFar({ r, triage, lead }: { r: TriageRecord; triage: NonNullable<LiveState['triage']>; lead: boolean }) {
  const w = r.warnings;
  return (
    <Panel
      title="What has it changed in this hospital?" tag="derived"
      note={`${fmtNum(r.nurse.patients)} patients with a real nurse level so far, ${fmtNum(r.nurse.critical)} of them critical: intensive care or death.`}
    >
      <div className="stats">
        <Stat label="Critical patients overlooked by the nurse alone" value={fmtPct(missed(r.nurse), 1)} detail={`${r.nurse.missed} of ${r.nurse.critical}`} icon="patient" tile="peach" />
        <Stat label="Overlooked after the second reading" value={fmtPct(missed(r.final), 1)} detail={`${r.final.missed} of ${r.final.critical}`} icon="ai" tile="mint" />
        <Stat label="Others called urgent, nurse alone" value={fmtPct(over(r.nurse), 1)} detail={`${fmtNum(r.nurse.overcalled)} patients`} icon="patient" tile="peach" />
        <Stat label="Others called urgent after the second reading" value={fmtPct(over(r.final), 1)} detail={`${fmtNum(r.final.overcalled)} patients`} icon="ai" tile="blue" />
      </div>
      <p>
        {plural(w.shown, 'warning')}: {fmtNum(w.accepted)} accepted ({w.criticalAccepted} of these patients were critical), {fmtNum(w.rejected)} turned down
        ({w.criticalRejected} critical){w.unanswered > 0 && `, ${fmtNum(w.unanswered)} not answered in time`}.
      </p>
      <div className="choose">
        <AcceptSlider triage={triage} lead={lead} />
      </div>
    </Panel>
  );
}

// ---------- The test on real visits ----------

const pct = (v: number) => fmtPct(v);
const interval = ({ value, lo, hi }: { value: number; lo: number; hi: number }) => ({ mean: value, lo, hi });

function RealTest() {
  const e = evaluation;
  const { nurse, withAi, nurseCount, caught } = e.missed;
  return (
    <>
      <Panel
        title="Critical patients overlooked" tag="real"
        note={`${fmtNum(e.triaged.visits)} real adult visits with a real nurse level, ${e.triaged.critical} critical, in United States hospitals. “With the AI” means that every warning was accepted. Lines are 95% intervals.`}
      >
        <IntervalChart
          label="Share of critical patients who got level 3 to 5" zeroLine format={(v) => fmtPct(v, 1)} tickFormat={pct}
          rows={[
            { key: 'nurse', label: 'Real nurse alone', colour: '#c2622d', ...interval(nurse) },
            { key: 'ai', label: 'With the AI', colour: '#0e7478', ...interval(withAi) },
          ]}
        />
        <p>
          The real nurses gave {nurseCount} of {e.triaged.critical} critical patients level 3, 4 or 5. The AI would have warned about {caught} of them. The price: others called urgent rise
          from {fmtPct(e.overcalled.nurse.value, 1)} to {fmtPct(e.overcalled.withAi.value, 1)}.
        </p>
        <p className="note">Every patient was read by a version of the AI that never saw that patient’s hospital. {plural(e.warnings.count, 'warning')} in this group: {e.warnings.critical} critical and {e.warnings.admitted} other patients who needed a ward bed.</p>
      </Panel>
      <div className="grid-2">
        <Panel title="Telling critical patients from others" tag="real" note="Area under the curve: 0.5 is a coin, 1 is perfect. With 95% intervals.">
          <IntervalChart
            label="Area under the curve" format={(v) => fmtNum(v, 2)}
            rows={[
              { key: 'ai', label: 'The AI', colour: '#0e7478', ...interval(e.auc.ai) },
              { key: 'nurse', label: 'Real nurse', colour: '#c2622d', ...interval(e.auc.nurse) },
              { key: 'ews', label: 'Warning score', colour: '#5a6672', ...interval(e.auc.earlyWarningScore) },
            ]}
          />
        </Panel>
        <Panel title="More warnings catch more patients" tag="real" note="Overlooked critical patients caught, by the share of level 3 to 5 patients that may be warned about.">
          <BarChart
            label="Overlooked critical patients caught" format={pct} max={1}
            rows={e.tradeOff.filter((t) => [0.02, 0.05, 0.1, 0.2, 0.3].includes(t.share)).map((t) => ({ key: `${t.share}`, label: `Warn about ${pct(t.share)}`, value: t.caught, detail: plural(t.warnings, 'warning') }))}
          />
          <p className="note">The AI warns about {fmtPct(e.warnings.shareOfLow, 1)} here. More would wear the nurses out.</p>
        </Panel>
        <Panel title="Is it fair?" tag="real" note="Critical patients overlooked in each group, by the nurse and with all warnings accepted.">
          <Table
            rows={e.byGroup}
            keyOf={(g) => g.group}
            empty=""
            columns={[
              { key: 'group', label: 'Group', render: (g) => g.group },
              { key: 'nurse', label: 'Nurse alone', num: true, render: (g) => `${g.nurseMissed} of ${g.critical}` },
              { key: 'ai', label: 'With the AI', num: true, render: (g) => `${g.withAiMissed} of ${g.critical}` },
              { key: 'less', label: 'Change', num: true, render: (g) => `${fmtNum(((g.withAiMissed - g.nurseMissed) / g.critical) * 100)} points` },
            ]}
          />
          <p className="note">It helps every group. The groups are small, so differences between them are not proven.</p>
        </Panel>
        <Panel title="Does its estimate mean what it says?" tag="real" note="Ten groups by estimated chance. Where the two agree, the estimate can be trusted.">
          <Table
            rows={e.calibration.map((c, i) => ({ ...c, i }))}
            keyOf={(c) => c.i}
            empty=""
            columns={[
              { key: 'i', label: 'Group', render: (c) => (c.i === 0 ? 'Lowest tenth' : c.i === 9 ? 'Highest tenth' : `${c.i + 1}`) },
              { key: 'e', label: 'Estimated', num: true, render: (c) => fmtPct(c.expected, 1) },
              { key: 'h', label: 'Happened', num: true, render: (c) => fmtPct(c.happened, 1) },
            ]}
          />
        </Panel>
      </div>
      <Panel title="What this test cannot say">
        <ul className="prose">
          <li>The visits are from the United States. Before real use anywhere else the AI would have to be tested on local patients.</li>
          <li>The survey records neither consciousness nor oxygen therapy, which nurses see at once.</li>
          <li>A single dangerous value is only a note, not a warning. That rule was chosen after looking at results of this test, so the test is a little kind to it.</li>
          <li>“Critical” means intensive care or death. A patient can be urgent for other reasons.</li>
          <li>It is a study project. Nobody should be treated with it.</li>
        </ul>
      </Panel>
    </>
  );
}

// ---------- The log ----------

/** The log keeps short code words; here they are said in full. */
function logWords(detail: string): string {
  const [, what, , to] = /^(triage desk|fault): (\S+) -> (.+)$/.exec(detail) ?? [];
  if (what === 'triage desk') return to === 'manual' ? 'A person took the triage desk' : 'The desk went back to the duty nurse';
  if (what === 'fault') return to === 'none' ? 'Fault switched off' : `Fault switched on: ${FAULTS.find((f) => f.value === to)?.label.replace(/^The AI/, 'the AI') ?? to}`;
  return detail.replace('->', 'to');
}

function Log({ r }: { r: TriageRecord }) {
  const check = useApi<LogCheck>('/api/audit/check', 15_000);
  return (
    <Panel title="Who changed what" tag="generated" note="Every decision and change is written to a log whose rows are sealed one to the next.">
      <Remote state={check}>
        {(c) => (
          <p className={c.brokenAt === null ? 'seal good' : 'seal bad'} role="status">
            <Icon name={c.brokenAt === null ? 'check' : 'alert'} />
            <span>{c.brokenAt === null
              ? <><strong>The log is whole.</strong> All {fmtNum(c.rows)} rows fit together. Last seal: <code>{c.lastSeal?.slice(0, 16)}</code></>
              : <><strong>The log was changed afterwards.</strong> The first row that does not fit is number {fmtNum(c.brokenAt)}.</>}</span>
          </p>
        )}
      </Remote>
      <Table
        rows={r.changes.map((c, i) => ({ ...c, i }))}
        keyOf={(c) => `${c.at} ${c.i}`}
        empty="Nobody has changed anything about the AI in this run."
        columns={[
          { key: 'at', label: 'When', render: (c) => <span className="nowrap">{fmtDateTime(c.at)}</span> },
          { key: 'who', label: 'Who', render: (c) => ACTOR_NAMES[c.actor] ?? c.actor },
          { key: 'what', label: 'What', render: (c) => logWords(c.detail) },
        ]}
      />
    </Panel>
  );
}

// ---------- The page ----------

const PARTS = [
  { value: 'control', label: 'Control' },
  { value: 'test', label: 'Test on real visits' },
  { value: 'hospital', label: 'Effect on the hospital' },
  { value: 'log', label: 'Log' },
] as const;

export default function AiControl() {
  const { live } = useLive();
  const { role } = useRole();
  const [tab, setTab] = useState<(typeof PARTS)[number]['value']>('control');
  const record = useApi<TriageRecord>('/api/ai', 5000);
  const lead = role === 'clinical_lead';
  const triage = live?.triage;
  return (
    <Page title="AI control" asOf={live?.nowIso} intro={<>The AI at <Link to="/triage">triage</Link> gives a second reading. Here people decide how much it may do, and see whether it earns it.</>}>
      <Disconnected />
      <Tabs label="AI control" value={tab} options={[...PARTS]} panelId="ai-part" onChange={setTab} />
      <div className="sim-parts">
        <TabPart id="ai-part" value="control" current={tab}>
          {triage && <Authority triage={triage} lead={lead} />}
          <Remote state={record} height={400}>
            {(r) => (triage ? (
              <>
                <Watch r={r} triage={triage} lead={lead} />
                <SoFar r={r} triage={triage} lead={lead} />
              </>
            ) : <p className="empty">This hospital has no triage desk.</p>)}
          </Remote>
        </TabPart>
        <TabPart id="ai-part" value="test" current={tab}><RealTest /></TabPart>
        <TabPart id="ai-part" value="hospital" current={tab}><WholeHospital lead={lead} /></TabPart>
        <TabPart id="ai-part" value="log" current={tab}>
          <Remote state={record}>{(r) => <Log r={r} />}</Remote>
        </TabPart>
      </div>
    </Page>
  );
}

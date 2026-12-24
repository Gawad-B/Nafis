// Six Sigma view of the triage level: the nurse alone against the final level.
import type { TriageQuality, TriageSide } from '../../../shared/types';
import { ControlChart, ParetoChart } from '../../charts';
import { fmtNum, fmtPct } from '../../format';
import { Panel, Stat, Table } from '../../ui';
import { dayNumber, shortDay } from '../core/helpers';
import { CAUSE_NAMES, changeSentence, ofShare, shareSentence, sideFigures, triageDmaic } from './triage';

const day = (label: string) => shortDay(dayNumber(label));

function Side({ name, side, critical, others, ai }: {
  name: string; side: TriageSide; critical: number; others: number; ai?: boolean;
}) {
  const tile = ai ? 'lavender' : 'blue';
  return (
    <>
      <Stat
        label={`Critical patients overlooked, ${name}`} value={critical > 0 ? fmtNum(side.missed) : '–'} icon="alert" tile={tile}
        detail={<>{ofShare(side.missed, critical)}<br />{sideFigures(side.missedDpmo, side.missedSigma, critical)}</>}
      />
      <Stat
        label={`Others given level 1 or 2, ${name}`} value={others > 0 ? fmtNum(side.overcalled) : '–'} icon="clock" tile={tile}
        detail={<>{ofShare(side.overcalled, others)}<br />{sideFigures(side.overcalledDpmo, side.overcalledSigma, others)}</>}
      />
    </>
  );
}

/** Why there are fewer patients here than on the Zones page. */
const LEFT_OUT = 'Patients for whom no real nurse wrote a level down, and patients who were dead on arrival, are left out.';

export function TriageQualityView({ report }: { report: TriageQuality }) {
  if (report.patients === 0) {
    return <p className="empty">No triage that can be judged has been finished in the last 28 virtual days. {LEFT_OUT}</p>;
  }
  const others = report.patients - report.critical;
  return (
    <>
      <p className="lead note">
        <strong>Is the triage level right?</strong> {fmtNum(report.patients)} finished triages of the last 28 full virtual days and today.
        {' '}{LEFT_OUT} Patients among them who turned out critical: {fmtNum(report.critical)}. A defect is a wrong level: a critical patient
        at level 3 to 5, or another patient at level 1 or 2. DPMO is the number of defects per million patients of that group.
        Sigma level: 0 to 6, higher means fewer defects.
      </p>

      <div className="stats">
        <Side name="nurse alone" side={report.nurse} critical={report.critical} others={others} />
        <Side name="final level" side={report.final} critical={report.critical} others={others} ai />
      </div>
      <p className="answer">{changeSentence(report)}</p>

      <Panel
        title="Daily share of wrong levels (control chart)"
        note="The final level was too low or too high. Full days only; today is left out. The control limits show the usual variation, not a target."
      >
        {report.chart.length > 0 && (
          <ControlChart
            label="Daily share of wrong triage levels"
            points={report.chart.map((p) => ({ label: day(p.label), value: p.value, out: p.outOfControl }))}
            centre={report.centre}
            ucl={report.ucl}
            lcl={report.lcl}
            format={(v) => fmtPct(v)}
            // A tick of 2.5% must not read 3%.
            tickFormat={(v) => fmtPct(v, Number.isInteger(Number((v * 100).toFixed(6))) ? 0 : 1)}
          />
        )}
        <p className="prose">{shareSentence(report.chart, report.centre, day)}</p>
      </Panel>

      <div className="grid-2">
        <Panel
          title="Why critical patients were still overlooked (Pareto chart)"
          note="Critical patients whose final level was 3 to 5, by what the AI did, largest first, with the running total. “Turned down” and “Not answered” are warnings of the AI; “Unreadable” means that too little was measured for the AI."
        >
          {report.critical === 0 ? (
            <p className="muted">There is no critical patient in this window.</p>
          ) : report.pareto.length === 0 ? (
            <p className="muted">No critical patient was overlooked in this window.</p>
          ) : (
            <ParetoChart
              label="Overlooked critical patients by cause"
              format={(v) => fmtNum(v)}
              rows={report.pareto.map((p) => ({ cause: CAUSE_NAMES[p.cause], count: p.count, cumulative: p.cumulative }))}
            />
          )}
        </Panel>
        <Panel title="Limits of these figures">
          <ul className="prose">
            <li>Critical means intensive care or death. That is only known afterwards, not at the triage desk.</li>
            <li>There are few critical patients, so their shares jump with one patient more or less.</li>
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
          rows={triageDmaic(report)}
          keyOf={(r) => r.step}
          empty="No summary."
        />
      </Panel>
    </>
  );
}

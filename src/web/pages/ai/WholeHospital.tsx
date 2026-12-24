// The same patients in the same hospital, with the nurse alone and with the AI: does a better triage level help anybody?
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ExperimentJob, StoredStudy, StudyArm, StudyConfig, StudyMetrics, StudyResult } from '../../../shared/types';
import { api } from '../../api';
import { IntervalChart } from '../../charts';
import { timeTicks } from '../../charts/frame';
import { fmtNum, fmtPct } from '../../format';
import { Button, DataTag, Disclosure, ErrorNote, Panel, Stat, Table } from '../../ui';
import type { Column } from '../../ui';
import { useApi } from '../../useApi';
import { axisDiff, fmtDiff, fmtWait, verdict } from '../analysis/helpers';
import '../analysis/analysis.css';
import { Remote } from '../core/parts';
import '../simulation.css';

const ARMS: Record<StudyArm, string> = {
  nurse: 'Nurse alone', accept5: '5% accepted', accept50: 'Half accepted', accept100: 'All accepted',
};
const COLOURS: Record<StudyArm, string> = { nurse: '#c2622d', accept5: '#8fbfc0', accept50: '#3f9699', accept100: '#0b6064' };

interface Measure { key: keyof StudyMetrics; name: string; meaning: string; format(v: number): string }
const share = (v: number) => fmtPct(v, 1);
const MEASURES: Measure[] = [
  { key: 'missedShare', name: 'Critical patients overlooked', meaning: 'Intensive care or death, and level 3 to 5.', format: share },
  { key: 'overcalledShare', name: 'Others given level 1 or 2', meaning: 'Not critical, and level 1 or 2 in the end.', format: share },
  { key: 'doctorCaughtMin', name: 'To the doctor: caught by the AI', meaning: 'Overlooked by the nurse, and the AI warns. The same people in every column.', format: fmtWait },
  { key: 'doctorCriticalMin', name: 'To the doctor: all critical patients', meaning: 'From the door to a treatment room.', format: fmtWait },
  { key: 'doctorOthersMin', name: 'To the doctor: everybody else', meaning: 'What the others pay for it.', format: fmtWait },
  { key: 'bedCaughtMin', name: 'To a bed: caught by the AI', meaning: 'From the bed request to the bed.', format: fmtWait },
  { key: 'bedCriticalRestMin', name: 'To a bed: the other critical patients', meaning: 'They queue for the same intensive care beds.', format: fmtWait },
  { key: 'bedCriticalMin', name: 'To a bed: all critical patients', meaning: 'Both groups together.', format: fmtWait },
  { key: 'warningsPerDay', name: 'Warnings to answer a day', meaning: 'Work for the nurses.', format: (v) => fmtNum(v, 1) },
];

const columns = (results: StudyResult[]): Column<Measure>[] => [
  { key: 'name', label: 'Measure', render: (m) => <><strong>{m.name}</strong><div className="note">{m.meaning}</div></> },
  ...results.map((r) => ({
    key: r.arm, label: ARMS[r.arm], num: true,
    render: (m: Measure) => (
      <span className="pm"><span className="pm-name">{ARMS[r.arm]}</span><span>{m.format(r.mean[m.key])}</span><span className="pm-half">± {m.format(r.ci[m.key])}</span></span>
    ),
  })),
];

const MOVES = { shorter: 'shorter', longer: 'longer', unclear: 'not clearly different' } as const;

function Findings({ study: { results, config }, smaller }: { study: StoredStudy; smaller: StoredStudy | undefined }) {
  const nurse = results.find((r) => r.arm === 'nurse')!;
  const all = results.find((r) => r.arm === 'accept100')!;
  const few = results.find((r) => r.arm === 'accept5')!;
  const d = all.diff!;
  const wait = (key: 'doctorCaughtMin' | 'bedCaughtMin' | 'bedCriticalRestMin' | 'bedCriticalMin') => (
    <><strong>{MOVES[verdict(d[key])]}</strong> ({fmtWait(nurse.mean[key])} to {fmtWait(all.mean[key])}; difference {fmtDiff(d[key].lo)} to {fmtDiff(d[key].hi)})</>
  );
  return (
    <ul className="prose">
      <li>If every warning is accepted, overlooked critical patients fall from {share(nurse.mean.missedShare)} to {share(all.mean.missedShare)}. At 5%, the share found in a study of X-ray readers, they stay at {share(few.mean.missedShare)}.</li>
      <li>For the patients whom the AI catches, the way to the doctor is {wait('doctorCaughtMin')}, and the wait for a bed is {wait('bedCaughtMin')}.</li>
      <li>For the other critical patients the wait for a bed is {wait('bedCriticalRestMin')}. Intensive care is full, so whoever moves up moves somebody else down.</li>
      <li>Over all critical patients the wait for a bed is {wait('bedCriticalMin')}. Better triage decides who comes first. It does not make beds: that is the work of the bed queue.</li>
      <li className="muted">{config.replicates} hospitals of {config.days} days, the first {config.warmupDays} not counted. {smaller && `The first run had ${smaller.config.replicates}, too few to see the last point clearly. `}The rows on the two groups of critical patients were added after the first run, to explain its result.</li>
    </ul>
  );
}

/** A difference of two shares, in percentage points. */
const points = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v) * 100, 1)} points`;
const TONES = { shorter: 'good', longer: 'bad', unclear: 'neutral' } as const;
const TIME_WORDS = { shorter: 'Shorter', longer: 'Longer', unclear: 'No clear difference' } as const;
const SHARE_WORDS = { shorter: 'Fewer', longer: 'More', unclear: 'No clear difference' } as const;
/** Good and bad news get the same card, so neither is easier to miss. */
const KEY_FIGURES = [
  { key: 'missedShare', label: 'Critical patients overlooked', icon: 'patient', tile: 'peach', format: share, diff: points, words: SHARE_WORDS },
  { key: 'doctorCaughtMin', label: 'Way to the doctor, patients the AI caught', icon: 'clock', tile: 'lavender', format: fmtWait, diff: fmtDiff, words: TIME_WORDS },
  { key: 'bedCaughtMin', label: 'Wait for a bed, patients the AI caught', icon: 'bed', tile: 'lavender', format: fmtWait, diff: fmtDiff, words: TIME_WORDS },
  { key: 'bedCriticalMin', label: 'Wait for a bed, all critical patients', icon: 'bed', tile: 'peach', format: fmtWait, diff: fmtDiff, words: TIME_WORDS },
] as const;

function KeyFigures({ study: { results } }: { study: StoredStudy }) {
  const nurse = results.find((r) => r.arm === 'nurse')!;
  const all = results.find((r) => r.arm === 'accept100')!;
  return (
    <>
      <p className="note">Every warning accepted, compared with the nurse alone. <DataTag kind="generated" /></p>
      <div className="stats">
        {KEY_FIGURES.map((f) => {
          const d = all.diff![f.key];
          const kind = verdict(d);
          return (
            <Stat
              key={f.key}
              label={f.label}
              value={f.format(all.mean[f.key])}
              icon={f.icon}
              tile={f.tile}
              change={{ text: f.diff(d.mean), tone: TONES[kind] }}
              detail={`${f.words[kind]}. Nurse alone: ${f.format(nurse.mean[f.key])}. 95% interval of the difference: ${f.diff(d.lo)} to ${f.diff(d.hi)}`}
            />
          );
        })}
      </div>
    </>
  );
}

function RunStudy({ lead, job, onStarted }: { lead: boolean; job: ExperimentJob | null; onStarted(): void }) {
  const [replicates, setReplicates] = useState('40');
  const [seed, setSeed] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const config: StudyConfig = { replicates: Number(replicates), days: 42, warmupDays: 14, demand: 1, seed: Number(seed) };
    setError(null);
    try {
      await api.post('/api/ai/studies', config);
      onStarted();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The study could not be started.');
    }
  };
  if (job?.running) return <p className="sim-job"><progress value={job.done} max={job.total || 1} aria-label="Progress of the triage study" /> <strong>Triage study running.</strong> {job.done} of {job.total} runs finished</p>;
  return (
    <form className="toolbar" onSubmit={submit}>
      <label className="field">Hospitals (2 to 200)<input type="number" required min={2} max={200} value={replicates} onChange={(e) => setReplicates(e.target.value)} /></label>
      <label className="field">Random seed<input type="number" required min={0} value={seed} onChange={(e) => setSeed(e.target.value)} /></label>
      <Button type="submit" aria-disabled={!lead}>Run it again</Button>
      {!lead && <span className="note">Only the clinical lead can start a study.</span>}
      {(error ?? job?.error) && <ErrorNote message={(error ?? job?.error)!} />}
    </form>
  );
}

export function WholeHospital({ lead }: { lead: boolean }) {
  const studies = useApi<StoredStudy[]>('/api/ai/studies');
  const [busy, setBusy] = useState(false);
  const job = useApi<ExperimentJob>('/api/ai/studies/job', busy ? 700 : 15_000);
  const [chosen, setChosen] = useState<number | null>(null);
  const running = job.data?.running ?? false;
  const resultId = job.data?.resultId ?? null;
  const was = useRef(false);
  const { reload } = studies;
  useEffect(() => {
    setBusy(running);
    if (was.current && !running) {
      reload();
      setChosen(resultId); // the study that was just run, although a larger one may be stored
    }
    was.current = running;
  }, [running, resultId, reload]);
  return (
    <Remote state={studies} height={400}>
      {(list) => {
        const study = list.find((s) => s.id === chosen) ?? [...list].sort((a, b) => b.config.replicates - a.config.replicates)[0];
        const run = <RunStudy lead={lead} job={job.data} onStarted={() => { setBusy(true); job.reload(); }} />;
        if (!study) return <Panel title="Does better triage help the hospital?"><p className="empty">No study has been run yet.</p>{run}</Panel>;
        const others = study.results.filter((r) => r.diff !== null);
        const rows = (key: keyof StudyMetrics) => others.map((r) => ({ key: r.arm, label: ARMS[r.arm], colour: COLOURS[r.arm], ...r.diff![key] }));
        return (
          <>
            <KeyFigures study={study} />
            <Panel title="Does better triage help the hospital?" tag="generated" note="Real patients in a simulated hospital: the same arrivals, beds and nurses each time, and only the triage differs.">
              <Findings study={study} smaller={list.find((s) => s.config.seed === study.config.seed && s.config.replicates < study.config.replicates && s.id < study.id)} />
            </Panel>
            <div className="grid-2">
              <Panel title="Bed wait of patients the AI caught" tag="generated" note="Difference to the nurse alone. Left of zero is shorter.">
                <IntervalChart label="Difference in bed wait of the patients caught" zeroLine format={fmtDiff} ticksFor={timeTicks} tickFormat={axisDiff} rows={rows('bedCaughtMin')} />
              </Panel>
              <Panel title="Bed wait of the other critical patients" tag="generated" note="Difference to the nurse alone. Left of zero is shorter.">
                <IntervalChart label="Difference in bed wait of the other critical patients" zeroLine format={fmtDiff} ticksFor={timeTicks} tickFormat={axisDiff} rows={rows('bedCriticalRestMin')} />
              </Panel>
            </div>
            <Panel title="All measures" tag="generated" note="Average over the hospitals. The number after ± is half the width of the 95% interval.">
              <div className="sim-compare"><Table columns={columns(study.results)} rows={MEASURES} keyOf={(m) => m.key} empty="" /></div>
            </Panel>
            <Disclosure summary="Run the study again" note={`Shown: study ${study.id}, ${study.config.replicates} hospitals, seed ${study.config.seed}`}>
              {list.length > 1 && (
                <label className="field">
                  Stored studies
                  <select value={study.id} onChange={(e) => setChosen(Number(e.target.value))}>
                    {list.map((s) => <option key={s.id} value={s.id}>Study {s.id}: {s.config.replicates} hospitals, seed {s.config.seed}</option>)}
                  </select>
                </label>
              )}
              {run}
            </Disclosure>
          </>
        );
      }}
    </Remote>
  );
}

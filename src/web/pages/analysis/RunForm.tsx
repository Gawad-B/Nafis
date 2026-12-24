// Starts a new experiment on the server. The limits here are the ones the server enforces.
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { ExperimentConfig } from '../../../shared/types';
import { api } from '../../api';
import { runsBeds, useRole } from '../../role';
import { Button, Drawer, ErrorNote } from '../../ui';

export interface Job { running: boolean; done: number; total: number; error: string | null; resultId: number | null }

const FIELDS = [
  { key: 'replicates', label: 'Replicates', min: 2, max: 40 },
  { key: 'days', label: 'Days per run', min: 21, max: 60 },
  { key: 'warmupDays', label: 'Warm-up days', min: 7, max: 21 },
  { key: 'seed', label: 'Random seed', min: 0, max: undefined },
] as const;

/** How far the running experiment has come. */
export function JobProgress({ job }: { job: Job }) {
  return (
    <>
      <progress value={job.done} max={job.total || 1} aria-label="Experiment progress" />{' '}
      {job.done} of {job.total} runs finished
    </>
  );
}

/** The form in a drawer. It stays mounted while the drawer is closed, so what was typed is kept. */
export function RunForm({ job, open, onClose, onStarted }: { job: Job | null; open: boolean; onClose(): void; onStarted(): void }) {
  const { role } = useRole();
  const [values, setValues] = useState({ replicates: '30', days: '42', warmupDays: '14', seed: '1' });
  const [demand, setDemand] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const running = job?.running ?? false;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const config: ExperimentConfig = {
      replicates: Number(values.replicates), days: Number(values.days),
      warmupDays: Number(values.warmupDays), demand, seed: Number(values.seed),
    };
    if (config.warmupDays >= config.days) return setError('Warm-up days must be fewer than days per run.');
    setError(null);
    setSending(true);
    try {
      await api.post('/api/experiments', config);
      onStarted();
      // The progress is on the page.
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The experiment could not be started.');
    }
    setSending(false);
  };

  return (
    <Drawer open={open} title="Run a new experiment" onClose={onClose}>
      <p className="note">It runs on the server, usually in under a minute. The result is stored.</p>
      <form className="toolbar run-form" onSubmit={submit}>
        {FIELDS.map((f) => (
          <label key={f.key} className="field">
            {f.max === undefined ? f.label : `${f.label} (${f.min} to ${f.max})`}
            <input
              type="number" required step="1" min={f.min} max={f.max} value={values[f.key]}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          </label>
        ))}
        <label className="field">
          Demand (patient arrivals)
          <select value={demand} onChange={(e) => setDemand(Number(e.target.value))}>
            <option value={0.85}>85% of normal</option>
            <option value={1}>100%, normal</option>
            <option value={1.15}>115% of normal</option>
          </select>
        </label>
        <Button kind="primary" type="submit" disabled={!runsBeds(role) || running || sending}>
          Run experiment
        </Button>
      </form>
      {!runsBeds(role) && <p className="note">Switch the demo role in the top bar to Bed manager or Clinical lead to run an experiment.</p>}
      {running && job && <div><JobProgress job={job} /></div>}
      {error && <ErrorNote message={error} />}
      {!running && job?.error && <ErrorNote message={job.error} />}
    </Drawer>
  );
}

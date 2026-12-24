import { describe, expect, it } from 'vitest';
import { TRIAGE_REPLICATES, firstRun, runStandardExperiments, runTriageStudyOnce, type FirstRunSteps } from '../src/etl/first-run';
import type { ExperimentConfig } from '../src/shared/types';
import { isPlanned } from '../src/web/pages/analysis/helpers';

function steps(over: Partial<FirstRunSteps> = {}) {
  const done: string[] = [];
  const all: FirstRunSteps = {
    migrate: async () => void done.push('migrate'),
    hasHospital: async () => false,
    missingFiles: () => [],
    seed: async () => void done.push('seed'),
    log: () => {},
    ...over,
  };
  return { done, run: () => firstRun(all) };
}

describe('first run', () => {
  it('migrates, then seeds an empty database', async () => {
    const s = steps();
    await s.run();
    expect(s.done).toEqual(['migrate', 'seed']);
  });

  it('never seeds over a saved hospital', async () => {
    const s = steps({ hasHospital: async () => true });
    await s.run();
    expect(s.done).toEqual(['migrate']);
  });

  it('does not seed when it cannot tell whether a hospital is saved', async () => {
    const s = steps({ hasHospital: async () => Promise.reject(new Error('timeout')) });
    await expect(s.run()).rejects.toThrow('timeout');
    expect(s.done).toEqual(['migrate']);
  });

  it('does not seed when the migrations fail', async () => {
    const s = steps({ migrate: async () => Promise.reject(new Error('no database')) });
    await expect(s.run()).rejects.toThrow('no database');
    expect(s.done).toEqual([]);
  });

  it('names a missing data file and where to read about it', async () => {
    const s = steps({ missingFiles: () => ['data/raw/nhamcs/ed2022.zip'] });
    await expect(s.run()).rejects.toThrow(/data\/raw\/nhamcs\/ed2022\.zip.*data\/README\.md/);
    expect(s.done).toEqual(['migrate']);
  });
});

describe('the study of triage at the first start', () => {
  const start = async (largest: () => Promise<number>, run: () => Promise<void> = async () => {}) => {
    let ran = 0;
    const log: string[] = [];
    await runTriageStudyOnce(new AbortController().signal, {
      largest, run: () => { ran++; return run(); }, log: (text) => log.push(text),
    });
    return { ran, log };
  };

  it('runs when none of the full size is stored, and only then', async () => {
    expect((await start(async () => 0)).ran).toBe(1);
    expect((await start(async () => 40)).ran).toBe(1);
    expect((await start(async () => TRIAGE_REPLICATES)).ran).toBe(0);
  });

  it('does not stop the server when it fails', async () => {
    const { log } = await start(async () => 0, async () => Promise.reject(new Error('broken')));
    expect(log.at(-1)).toContain('broken');
    expect((await start(async () => Promise.reject(new Error('no database')))).ran).toBe(0);
  });
});

describe('standard experiments', () => {
  const planned = (demand: number): ExperimentConfig => ({ replicates: 30, days: 42, warmupDays: 14, seed: 412, demand });
  const start = (saved: ExperimentConfig[], fail?: number, stop = new AbortController()) => {
    const ran: number[] = [];
    const log: string[] = [];
    const finished = runStandardExperiments(stop.signal, {
      saved: async () => saved,
      run: async (demand) => {
        ran.push(demand);
        if (demand === fail) throw new Error('broken');
      },
      log: (text) => void log.push(text),
    });
    return { ran, log, finished };
  };

  it('runs 0.85, 1.15 and 1 when none is saved, all of them planned runs', async () => {
    const e = start([]);
    await e.finished;
    expect(e.ran).toEqual([0.85, 1.15, 1]);
    expect(e.ran.every((demand) => isPlanned(planned(demand)))).toBe(true);
  });

  it('runs only those not saved yet, in the same order', async () => {
    const e = start([planned(1)]);
    await e.finished;
    expect(e.ran).toEqual([0.85, 1.15]);
  });

  it('runs none when all three are saved', async () => {
    const e = start([planned(1), planned(0.85), planned(1.15)]);
    await e.finished;
    expect(e.ran).toEqual([]);
  });

  it('looks again before each one: somebody may have run it meanwhile', async () => {
    const saved: ExperimentConfig[] = [];
    const ran: number[] = [];
    await runStandardExperiments(new AbortController().signal, {
      saved: async () => [...saved],
      run: async (demand) => {
        ran.push(demand);
        saved.push(planned(demand), planned(1.15));
      },
      log: () => {},
    });
    expect(ran).toEqual([0.85, 1]);
  });

  it('does not count a run of the user\'s own', async () => {
    const own = [{ replicates: 5 }, { days: 30 }, { warmupDays: 7 }, { seed: 1 }].map((o) => ({ ...planned(1), ...o }));
    expect(own.some(isPlanned)).toBe(false);
    const e = start([...own, planned(0.9)]);
    await e.finished;
    expect(e.ran).toEqual([0.85, 1.15, 1]);
  });

  it('logs a failure without throwing', async () => {
    const e = start([], 0.85);
    await expect(e.finished).resolves.toBeUndefined();
    expect(e.log.join(' ')).toContain('broken');
  });

  it('runs none after a stop', async () => {
    const stop = new AbortController();
    stop.abort();
    const e = start([], undefined, stop);
    await e.finished;
    expect(e.ran).toEqual([]);
  });
});

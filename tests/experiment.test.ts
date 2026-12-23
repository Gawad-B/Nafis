import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { BASE_ARRIVALS_PER_DAY, generateCases, type PreparedVisit } from '../src/core/cases';
import { HospitalEngine } from '../src/core/engine';
import { halfWidth, pairedDiff, runExperiment, tQuantile95 } from '../src/core/experiment';
import { VENTILATOR_COUNT } from '../src/core/resources';
import { deriveSeed, makeRng } from '../src/core/rng';
import { makeRoster } from '../src/core/roster';
import type { EngineEvent, ExperimentConfig, Policy } from '../src/shared/types';

/** Synthetic emergency visits: 13% admitted, stays that fill about 95 of the 111 beds at normal demand. */
function syntheticVisits(n: number): PreparedVisit[] {
  const rng = makeRng(99);
  return Array.from({ length: n }, (_, i) => {
    const admitted = rng.next() < 0.13;
    const lovMin = 120 + rng.int(360);
    return {
      id: i + 1, weekday: rng.int(7), arrivalMinute: rng.int(1440), waitMin: rng.int(90), lovMin,
      boardedMin: admitted ? rng.int(120) : 0, losDays: admitted ? 1 + Math.round(rng.exp(4.6)) : 0,
      acuity: rng.pick<1 | 2 | 3 | 4 | 5>([1, 2, 2, 3, 3, 3, 4, 4, 5]), age: 16 + rng.int(75), sex: rng.pick<'F' | 'M'>(['F', 'M']),
      admitted, admitUnit: admitted ? rng.pick([1, 2, 3, 4, 6, 6, 6, 6]) : null,
      diagnosis: rng.pick(['I21', 'J18', 'K35', 'S72', 'E11', 'N39', 'R07', 'J10', 'A41', 'A15']),
      ventilator: admitted && rng.next() < 0.1, weight: 1 + rng.int(3),
      imputed: { wait: false, lov: false, boarded: false, los: false, acuity: false },
    };
  });
}

const visits = syntheticVisits(3000);
const icuShare = 0.388;
const small: ExperimentConfig = { replicates: 3, days: 10, warmupDays: 3, demand: 1.15, seed: 4 };
const run = (config: ExperimentConfig) => runExperiment({ config, visits, icuShare });

const model = buildHospital();
function replicate(config: ExperimentConfig, r: number, policy: Policy) {
  const seed = deriveSeed(config.seed, `rep${r}`);
  const perDay = BASE_ARRIVALS_PER_DAY * config.demand;
  const cases = generateCases(visits, { days: config.days, perDay, seed, icuShare }).map((g) => g.case);
  const roster = makeRoster({ days: config.days, seed, model });
  return { cases, engine: new HospitalEngine(model, cases, roster, { policy, mode: 'auto', cleaningMinutes: 60 }) };
}

describe('statistics', () => {
  it('uses Student t', () => {
    expect(tQuantile95(9)).toBe(2.262);
    expect(tQuantile95(60)).toBeCloseTo(2.0, 2);
    // 1..10: mean 5.5, sd 3.0277, half-width 2.262 * sd / sqrt(10).
    expect(halfWidth([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBeCloseTo(2.1658, 3);
    expect(halfWidth([7])).toBe(0);
  });
  it('gives no difference for a method against itself', () => {
    expect(pairedDiff([3, 9, 4], [3, 9, 4])).toEqual({ mean: 0, lo: 0, hi: 0 });
  });
});

describe('experiment', () => {
  const progress: [number, number][] = [];
  const results = runExperiment({ config: small, visits, icuShare, onProgress: (d, t) => progress.push([d, t]) });

  it('is deterministic and reports progress after every run', () => {
    expect(run(small)).toEqual(results);
    expect(progress).toEqual(Array.from({ length: 9 }, (_, i) => [i + 1, 9]));
  });

  it('compares the methods on the same cases', () => {
    const [fcfs, priority, optimiser] = results;
    expect(results.map((r) => r.policy)).toEqual(['fcfs', 'priority', 'optimiser']);
    expect(fcfs.urgentDiff).toBeNull();
    for (const other of [priority, optimiser]) {
      expect(other.urgentDiff).toEqual(pairedDiff(other.urgentByReplicate, fcfs.urgentByReplicate));
      // The same patients asked for a bed, whatever the method.
      expect(other.mean.placed + other.mean.stillWaiting).toBeCloseTo(fcfs.mean.placed + fcfs.mean.stillWaiting, 9);
    }
  });

  it('matches a minute-by-minute sample of the same run', () => {
    const config: ExperimentConfig = { replicates: 1, days: 8, warmupDays: 2, demand: 1.3, seed: 12 };
    const from = config.warmupDays * 1440;
    const to = config.days * 1440;
    const inpatient = model.departments.filter((d) => d.kind === 'inpatient');
    const beds = new Set(model.beds.filter((b) => inpatient.some((d) => d.code === b.dept)).map((b) => b.id));

    for (const result of run(config)) {
      const { engine } = replicate(config, 0, result.policy);
      const events: EngineEvent[] = [];
      let occupied = 0;
      let allowed = 0;
      let ventilated = 0;
      for (let m = 0; m < to; m++) {
        events.push(...engine.advanceTo(m));
        if (m < from) continue;
        occupied += engine.bedStates().filter((b) => b.status === 'occupied' && beds.has(b.bedId)).length;
        allowed += inpatient.reduce((sum, d) => sum + engine.nurses(d.code) * d.nurseRatio!, 0);
        ventilated += engine.ventilatorsInUse();
      }

      const stillOpen = new Set(engine.pending().map((r) => r.id));
      const assigns = events.flatMap((e) => (e.kind === 'assign' ? [e] : []));
      const waits = events.flatMap((e) => {
        if (e.kind !== 'request' || e.request.fromDept !== 'ER' || e.t < from) return [];
        const placed = assigns.find((a) => a.requestId === e.request.id);
        expect(placed === undefined).toBe(stillOpen.has(e.request.id));
        return [{ wait: placed ? placed.waitMin : to - e.t, urgent: e.request.acuity <= 2, placed: !!placed }];
      });
      const average = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
      const inWindow = assigns.filter((a) => a.t >= from);
      const m = result.mean;
      expect(m.occupancy).toBeCloseTo(occupied / (beds.size * (to - from)), 10);
      expect(m.nurseUtilisation).toBeCloseTo(occupied / allowed, 10);
      expect(m.ventilatorUtilisation).toBeCloseTo(ventilated / (VENTILATOR_COUNT * (to - from)), 10);
      expect(m.ventilatorUtilisation).toBeGreaterThan(0);
      expect(m.meanWaitMin).toBeCloseTo(average(waits.map((w) => w.wait)), 10);
      expect(m.urgentWaitMin).toBeCloseTo(average(waits.filter((w) => w.urgent).map((w) => w.wait)), 10);
      expect(m.over4hShare).toBeCloseTo(waits.filter((w) => w.wait > 240).length / waits.length, 10);
      expect(m.offUnitShare).toBeCloseTo(inWindow.filter((a) => a.offUnit).length / inWindow.length, 10);
      expect(m.placed).toBe(waits.filter((w) => w.placed).length);
      expect(m.stillWaiting).toBe(waits.filter((w) => !w.placed).length);
      expect(result.ci.meanWaitMin).toBe(0);
    }
  });

  it('rejects a bad configuration', () => {
    const bad: Partial<ExperimentConfig>[] = [
      { replicates: 0 }, { replicates: 101 }, { days: 6 }, { days: 7.5 }, { warmupDays: 10 }, { demand: 1.6 }, { seed: 0.5 },
    ];
    for (const patch of bad) expect(() => run({ ...small, ...patch })).toThrow();
  });

  it('reports the time of one six-week replicate', () => {
    const config: ExperimentConfig = { replicates: 1, days: 42, warmupDays: 14, demand: 1, seed: 1 };
    for (const demand of [1, 1.15]) {
      for (const policy of ['fcfs', 'priority', 'optimiser'] as const) {
        const start = performance.now();
        const { engine } = replicate({ ...config, demand }, 0, policy);
        const events = engine.advanceTo(42 * 1440 - 1);
        const occupied = engine.bedStates().filter((b) => b.status === 'occupied' && b.bedId > 28).length;
        console.log(`demand ${demand} ${policy}: ${(performance.now() - start).toFixed(0)} ms, ${occupied} occupied at the end, ${engine.pending().length} waiting, ${events.length} events`);
      }
      const start = performance.now();
      const res = run({ ...config, demand });
      console.log(`one replicate, all methods: ${(performance.now() - start).toFixed(0)} ms; occupancy ${res.map((r) => r.mean.occupancy.toFixed(2))}`);
    }
  }, 60000);
});

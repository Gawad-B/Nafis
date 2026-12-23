import { describe, expect, it } from 'vitest';
import { timeTicks } from '../src/web/charts/frame';
import type { ExperimentResult, PolicyResult, QualityReport } from '../src/shared/types';
import { buildHospital } from '../src/core/building';
import { DEPT_RISK, zoneReport } from '../src/core/zones';
import {
  anteroomRuns, roomReason, isPlanned, openingResult, ownRunSentence, rivalSentence, simplerSentence, unplacedSentence, averageSentence, axisWait, readableDates, causeName, controlSentence, convergence, demandSet, diffSentence, dmaic, fmtDiff, fmtWait, lowerIn, movedFrom,
  placeTowards, savedShare, slotName, verdict,
} from '../src/web/pages/analysis/helpers';
import type { Direction } from '../src/web/pages/analysis/helpers';

describe('simulation wording', () => {
  it('keeps small and negative differences readable', () => {
    expect(fmtWait(4.9)).toBe('5 min');
    expect(fmtWait(-75)).toBe('−1 h 15 min');
    expect(fmtWait(-0.01)).toBe('0 min');
    expect(fmtDiff(12)).toBe('+12 min');
  });

  it('says plainly when the interval includes zero', () => {
    const unclear = { mean: -3, lo: -8, hi: 2 };
    expect(verdict(unclear)).toBe('unclear');
    expect(diffSentence('Optimiser', unclear, 30)).toContain('no clear difference');
    expect(diffSentence('Optimiser', unclear, 30)).toContain('includes zero');
  });

  it('states direction and interval when it does not', () => {
    const better = diffSentence('Priority score', { mean: -12, lo: -20, hi: -4 }, 30);
    expect(better).toContain('12 min less');
    expect(better).toContain('95% interval 4 min to 20 min less');
    expect(verdict({ mean: 12, lo: 4, hi: 20 })).toBe('longer');
  });

  it('uses clock-length ticks on time axes', () => {
    expect(timeTicks(0, 2400)).toEqual([0, 720, 1440, 2160, 2880]);
    expect(timeTicks(0, 70)).toEqual([0, 15, 30, 45, 60, 75]);
    expect(axisWait(960)).toBe('16 h');
  });

  it('claims an unchanged average only when the intervals overlap', () => {
    const run = (policy: 'fcfs' | 'optimiser', meanWaitMin: number) => ({
      policy, mean: { meanWaitMin }, ci: { meanWaitMin: 5 },
      urgentDiff: policy === 'fcfs' ? null : { mean: -30, lo: -40, hi: -20 },
    }) as PolicyResult;
    expect(averageSentence([run('fcfs', 100), run('optimiser', 104)])).toContain('do not create beds');
    expect(averageSentence([run('fcfs', 100), run('optimiser', 140)])).toBeNull();
  });

  it('rewrites raw times in database notes', () => {
    expect(readableDates('up to 2026-04-05T08:00:00.')).toBe('up to Sun 5 Apr 2026, 08:00.');
  });

  const method = (policy: 'fcfs' | 'priority' | 'optimiser', urgent: number[], urgentWaitMin: number) => ({
    policy, urgentByReplicate: urgent, mean: { urgentWaitMin, stillWaiting: 1.25 },
    urgentDiff: policy === 'fcfs' ? null : { mean: urgentWaitMin - 500, lo: urgentWaitMin - 550, hi: urgentWaitMin - 450 },
  }) as PolicyResult;
  const level = (demand: number, priority: number[], optimiser: number[]) => ({
    config: { demand }, results: [method('priority', priority, 200), method('optimiser', optimiser, 190)],
  }) as ExperimentResult;

  it('calls the second comparison weak, and names no winner unless it wins at every demand', () => {
    const clear = level(1, [200, 210, 220], [180, 191, 200]);
    const even = level(1.15, [200, 210, 220], [210, 200, 221]);
    expect(rivalSentence([clear])).toContain('weak evidence');
    expect(rivalSentence([clear])).not.toContain('consistent winner');
    expect(rivalSentence([clear, even])).toContain(
      'no consistent winner: at 100% demand the optimiser was better; at 115% demand there is no clear difference',
    );
  });

  it('says the priority rules get nearly all the benefit only when the gap is small', () => {
    expect(simplerSentence([method('priority', [], 200), method('optimiser', [], 180)])).toContain('nearly all');
    expect(simplerSentence([method('priority', [], 200), method('optimiser', [], 100)])).toBeNull();
    expect(simplerSentence([method('priority', [], 600), method('optimiser', [], 590)])).toBeNull();
  });

  it('counts the patients never placed, per method', () => {
    expect(unplacedSentence([method('fcfs', [], 500), method('priority', [], 200)], (r) => r.policy))
      .toContain('1.3 with fcfs and 1.3 with priority');
  });

  it('counts paired wins', () => {
    expect(lowerIn([1, 5, 3], [2, 4, 4])).toBe(2);
  });

  it('opens with the planned study, whatever was run after it', () => {
    const run = (id: number, config: object) =>
      ({ id, config: { replicates: 30, days: 42, warmupDays: 14, demand: 1, seed: 412, ...config } }) as ExperimentResult;
    const all = [run(5, { replicates: 4, seed: 1 }), run(4, { seed: 7 }), run(3, { demand: 1.15 }), run(2, {}), run(1, {})];
    expect(openingResult(all)?.id).toBe(2);
    expect(openingResult(all.slice(0, 3))?.id).toBe(5);
    expect(openingResult([])).toBeUndefined();
    expect(isPlanned(all[2].config)).toBe(true);
    expect(ownRunSentence(all[2].config)).toBeNull();
    expect(ownRunSentence(all[1].config)).toBe('A run of your own: 30 replicates. It is not the planned study.');
    expect(ownRunSentence(all[0].config)).toContain('unreliable');
  });

  it('compares demand only between otherwise equal settings, newest first', () => {
    const run = (id: number, demand: number, seed = 1) =>
      ({ id, config: { replicates: 30, days: 42, warmupDays: 14, demand, seed } }) as ExperimentResult;
    const all = [run(5, 1.15), run(4, 0.85, 2), run(3, 1), run(2, 1.15), run(1, 0.85)];
    expect(demandSet(all, all[2]).map((r) => r.id)).toEqual([1, 3, 5]);
  });
});

describe('layout', () => {
  it('names slots and finds moved departments', () => {
    expect(slotName(0)).toBe('Ground floor, west wing');
    expect(slotName(11)).toBe('Floor 3, east wing');
    expect([...movedFrom(['ER', 'RAD', 'OPD'], ['ER', 'OPD', 'RAD'])]).toEqual([['RAD', 1], ['OPD', 2]]);
    expect(savedShare(200, 150)).toBe(0.25);
  });

  it('carries the best cost forward on a stretched axis', () => {
    const { steps, lines } = convergence([{
      method: 'annealing', layout: [], cost: 80, ms: 0,
      convergence: [{ evaluations: 0, best: 100 }, { evaluations: 15, best: 90 }, { evaluations: 40, best: 80 }],
    }]);
    expect(steps).toEqual([0, 10, 20, 50]);
    expect(lines[0].points.map((p) => p.y)).toEqual([100, 100, 90, 80]);
  });
});

describe('quality', () => {
  const report: QualityReport = {
    process: 'bed_wait', title: 'Bed', uslMin: 240, stillWaiting: 3, units: 100, defects: 8, dpmo: 80000, yield: 0.92, sigmaLevel: 2.9,
    mean: 100, sd: 200, cpk: 0.23, centre: 100, ucl: 200, lcl: 0,
    chart: [{ label: 'a', value: 90, outOfControl: false }, { label: 'b', value: 300, outOfControl: true }],
    pareto: [{ cause: 'ICU', count: 5, cumulative: 0.625 }],
  };

  it('names causes and days out of control', () => {
    expect(causeName('bed_wait', 'ICU')).toBe('Intensive care');
    expect(causeName('provider_wait', '06-12')).toBe('Arrived 06:00 to 12:00');
    expect(controlSentence(report.chart, 100, (l) => l)).toContain('b (5 h, above)');
    expect(controlSentence([], 100, (l) => l)).toContain('No day is outside');
  });

  it('builds five DMAIC sentences from the numbers', () => {
    const rows = dmaic(report);
    expect(rows.map((r) => r.step)).toEqual(['Define', 'Measure', 'Analyse', 'Improve', 'Control']);
    expect(rows[1].text).toContain('8 of 100');
    expect(dmaic({ ...report, units: 3507, defects: 548 })[1].text).toContain('548 of 3,507');
    expect(rows[2].text).toContain('Intensive care');
    expect(dmaic({ ...report, defects: 0, pareto: [] })[3].text).toContain('nothing to fix');
  });
});

describe('zone plan', () => {
  const model = buildHospital();
  const report = zoneReport(model, DEPT_RISK);
  const zoneOf = (code: string) => report.rooms.find((r) => r.roomId === model.rooms.find((m) => m.code === code)!.id)!;

  it('says why a room is in its zone', () => {
    const reception = zoneOf('OPD-N1');
    expect(roomReason({ room: reception, zone: 'green', key: 'green', because: null }, 'OPD', { score: 2.6, zone: 'yellow' }))
      .toBe('Green zone: public and office rooms are green whatever their department scores.');
    expect(roomReason({ room: zoneOf('ICU-N1'), zone: 'red', key: 'red', because: null }, 'ICU', { score: 4.8, zone: 'red' }))
      .toBe('Red zone: Intensive care scores 4.80 out of 5.');
    expect(roomReason({ room: zoneOf('ER-N4'), zone: 'red', key: 'dynamic', because: 'airborne' }, 'ER', { score: 3.8, zone: 'yellow' }))
      .toBe('Dynamic, now red: a patient needs airborne isolation.');
  });

  it('writes the word once across neighbouring anterooms and loses none of them', () => {
    const icu = report.transitions.filter((t) => t.dept === 'ICU');
    expect(anteroomRuns(icu).map((r) => [r.x, r.w])).toEqual([[0, 24], [0, 16]]);
    const all = report.transitions.filter((t) => t.kind === 'anteroom');
    const width = (list: { w: number }[]) => list.reduce((sum, t) => sum + t.w, 0);
    const depts = [...new Set(all.map((t) => t.dept))];
    expect(width(depts.flatMap((d) => anteroomRuns(all.filter((t) => t.dept === d))))).toBeCloseTo(width(all));
  });
});

describe('placeTowards', () => {
  const box = (x: number, z: number, w: number, d: number) => ({ left: x * 10, right: (x + w) * 10, top: z * 10, bottom: (z + d) * 10 });
  // Two rooms above and below a corridor, an anteroom in the first one, a screening point at the far end.
  const plan = [box(0, 0, 5, 9), box(5, 0, 5, 9), box(0, 13, 5, 9), box(5, 13, 5, 9), box(0, 7, 5, 2), box(9, 9, 1, 4)];
  const walk = (at: number, ...ways: Direction[]) => ways.map((way) => (at = placeTowards(plan, at, way)));

  it('goes to the room below, and by the anteroom where there is one', () => {
    expect(walk(0, 'down', 'down', 'up', 'up')).toEqual([4, 2, 4, 0]);
    expect(walk(1, 'down', 'down', 'up', 'up')).toEqual([5, 3, 5, 1]);
  });
  it('goes along a row and stays at its end', () => {
    expect(walk(0, 'right', 'right', 'left', 'left')).toEqual([1, 1, 0, 0]);
    expect(walk(2, 'down', 'right')).toEqual([2, 3]);
  });
});

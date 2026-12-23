import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { DecisionError, HospitalEngine } from '../src/core/engine';
import { mmc } from '../src/core/queueing';
import { makeRng } from '../src/core/rng';
import { makeRoster, nursesOn } from '../src/core/roster';
import type { CareCase, EngineConfig, EngineEvent, Policy } from '../src/shared/types';
import { flatRoster, randomCases, tinyModel, violations } from './helpers';

const config = (policy: Policy = 'priority', patch: Partial<EngineConfig> = {}): EngineConfig =>
  ({ policy, mode: 'auto', cleaningMinutes: 60, ...patch });
const METHODS = ['fcfs', 'priority', 'optimiser'] as const;
const hospital = buildHospital();
const DAY = 1440;
const END = 80 * DAY;

/** A MED patient admitted at once, unless patched. */
function admit(id: number, arrivalMin: number, patch: Partial<CareCase> = {}): CareCase {
  return {
    id, arrivalMin, roomedMin: arrivalMin, edEndMin: arrivalMin, acuity: 3, sex: 'F', age: 40,
    isolation: 'none', needsVentilator: false, phases: [{ unit: 'MED', minutes: 500 }], ...patch,
  };
}

const assigns = (events: EngineEvent[]) => events.filter((e) => e.kind === 'assign');

// Whole hospitals for weeks: seconds on a quiet machine, more on a busy one.
describe('long random runs', { timeout: 60_000 }, () => {
  const cases = randomCases(11, 1500, 20);
  const roster = makeRoster({ days: 90, seed: 5, model: hospital });

  for (const policy of METHODS) {
    it(`${policy}: keeps every rule and loses nobody`, () => {
      const engine = new HospitalEngine(hospital, cases, roster, config(policy));
      const events = engine.advanceTo(END);
      expect(violations(hospital, cases, roster, events).slice(0, 5)).toEqual([]);
      const count = (kind: EngineEvent['kind']) => events.filter((e) => e.kind === kind).length;
      const present = cases.length - count('ed_leave') - count('discharge');
      expect(count('ed_arrive')).toBe(cases.length);
      const ed = engine.ed();
      const inBeds = engine.bedStates().filter((b) => b.status === 'occupied').length;
      expect(present).toBe(inBeds + ed.hallway + ed.waiting);
      expect(count('request')).toBeGreaterThan(count('assign') / 2);
      expect(engine.ended).toBe(present === 0);
    });
  }

  it('never transfers by itself, and gives the events it gave before transfers existed', () => {
    // Digests of the event streams of the engine as it was when the evaluation was run.
    const before = { fcfs: '82e73825779ca3ae', priority: 'b2c7aebea21616c2', optimiser: 'c3cf866bffd28891' };
    for (const policy of METHODS) {
      const events = new HospitalEngine(hospital, cases, roster, config(policy)).advanceTo(END);
      expect(createHash('sha256').update(JSON.stringify(events)).digest('hex').slice(0, 16)).toBe(before[policy]);
    }
  });

  it('is deterministic, also when advanced in small steps', () => {
    const whole = new HospitalEngine(hospital, cases, roster, config('optimiser')).advanceTo(20 * DAY);
    const engine = new HospitalEngine(hospital, cases, roster, config('optimiser'));
    const stepped: EngineEvent[] = [];
    for (let t = 0; t < 20 * DAY; t += 7) stepped.push(...engine.advanceTo(t));
    stepped.push(...engine.advanceTo(20 * DAY));
    expect(stepped).toEqual(whole);
  });

  for (const policy of METHODS) {
    it(`${policy}: continues identically from a JSON snapshot`, () => {
      const engine = new HospitalEngine(hospital, cases, roster, config(policy));
      engine.advanceTo(9 * DAY + 123);
      const saved = JSON.parse(JSON.stringify(engine.snapshot()));
      const copy = HospitalEngine.restore(hospital, cases, roster, saved);
      expect(copy.bedStates()).toEqual(engine.bedStates());
      expect(copy.ed()).toEqual(engine.ed());
      expect(copy.advanceTo(END)).toEqual(engine.advanceTo(END));
    });
  }

  it('runs six weeks of a full-size hospital quickly', () => {
    // About 121 arrivals and 15 admissions a day.
    const units = ['MED', 'MED', 'SUR', 'SDU', 'SUR'] as const;
    const busy = randomCases(3, 5082, 1440 / 121).map((c) =>
      ({ ...c, phases: c.id % 8 === 1 ? [{ unit: units[c.id % 5], minutes: 8000 }] : [] }));
    for (const policy of METHODS) {
      const start = performance.now();
      new HospitalEngine(hospital, busy, roster, config(policy)).advanceTo(42 * DAY);
      const ms = performance.now() - start;
      console.log(`${policy} 42 days: ${ms.toFixed(0)} ms`);
      expect(ms).toBeLessThan(2000);
    }
  });
});

describe('care path', () => {
  const model = tinyModel([
    { dept: 'ER', type: 'bay', beds: 1 },
    { dept: 'ICU', type: 'icu', beds: 1 },
    { dept: 'SDU', type: 'ward', beds: 1 },
  ]);
  const roster = flatRoster(model, 1);
  const icu = admit(1, 0, { needsVentilator: true, phases: [{ unit: 'ICU', minutes: 100 }, { unit: 'SDU', minutes: 200 }] });

  it('times the second phase from its request and cleans the bed left behind', () => {
    const blocker = admit(2, 0, { phases: [{ unit: 'SDU', minutes: 150 }] });
    const engine = new HospitalEngine(model, [blocker, icu], roster, config());
    engine.advanceTo(100);
    expect(engine.ventilatorsInUse()).toBe(1);
    // SDU frees at 150, is clean at 210; the discharge stays at 100 + 200.
    const events = engine.advanceTo(1000);
    expect(assigns(events)[0]).toMatchObject({ t: 210, caseId: 1, waitMin: 110, fromBedId: 2 });
    expect(events).toContainEqual({ t: 210, kind: 'cleaning', bedId: 2, untilMin: 270 });
    expect(events).toContainEqual({ t: 300, kind: 'discharge', caseId: 1, bedId: 3 });
    expect(engine.ended).toBe(true);
  });

  it('discharges from the held bed if the second phase ends first', () => {
    const blocker = admit(2, 0, { phases: [{ unit: 'SDU', minutes: 900 }] });
    const engine = new HospitalEngine(model, [blocker, icu], roster, config());
    const events = engine.advanceTo(400);
    expect(events).toContainEqual({ t: 300, kind: 'discharge', caseId: 1, bedId: 2 });
    expect(engine.pending()).toEqual([]);
    expect(engine.ventilatorsInUse()).toBe(0);
  });
});

describe('emergency department', () => {
  const model = tinyModel([{ dept: 'ER', type: 'bay', beds: 1 }, { dept: 'MED', type: 'single', beds: 1 }]);
  const roster = flatRoster(model, 1);
  const home = (id: number, at: number, patch: Partial<CareCase> = {}) =>
    admit(id, at, { phases: [], edEndMin: at + 100, ...patch });

  it('gives a freed bay to the most urgent patient in the hallway', () => {
    const cases = [home(1, 0), home(2, 1, { edEndMin: 500 }), home(3, 2, { acuity: 1, edEndMin: 500 }), home(4, 3, { edEndMin: 50 })];
    const engine = new HospitalEngine(model, cases, roster, config());
    const first = engine.advanceTo(10);
    expect(first).toContainEqual({ t: 1, kind: 'ed_roomed', caseId: 2, bedId: null });
    expect(engine.ed()).toEqual({ waiting: 0, inBays: 1, hallway: 3, boarding: 0 });
    const later = engine.advanceTo(100);
    // Case 4 went home from the hallway, so never gets the bay.
    expect(later).toContainEqual({ t: 50, kind: 'ed_leave', caseId: 4, bedId: null });
    expect(later.slice(-2)).toEqual([
      { t: 100, kind: 'ed_leave', caseId: 1, bedId: 1 },
      { t: 100, kind: 'ed_roomed', caseId: 3, bedId: 1 },
    ]);
  });

  it('lets a boarding patient take a bay from the hallway and remembers it on the request', () => {
    const blocker = admit(1, 0, { phases: [{ unit: 'MED', minutes: 1000 }] });
    const cases = [blocker, home(2, 10), admit(3, 20, { phases: [{ unit: 'MED', minutes: 100 }] })];
    const engine = new HospitalEngine(model, cases, roster, config());
    engine.advanceTo(20);
    expect(engine.pending()[0]).toMatchObject({ caseId: 3, fromBedId: null });
    expect(engine.ed()).toEqual({ waiting: 0, inBays: 1, hallway: 1, boarding: 1 });
    engine.advanceTo(110);
    expect(engine.pending()[0]).toMatchObject({ caseId: 3, fromBedId: 1 });
  });

  it('rooms a patient before an earlier request time, and a placed patient frees the bay at once', () => {
    const engine = new HospitalEngine(model, [admit(1, 0, { roomedMin: 30, edEndMin: 5 }), home(2, 40)], roster, config());
    const events = engine.advanceTo(40);
    expect(events.map((e) => [e.t, e.kind])).toEqual(
      [[0, 'ed_arrive'], [30, 'ed_roomed'], [30, 'request'], [30, 'assign'], [40, 'ed_arrive'], [40, 'ed_roomed']],
    );
  });
});

describe('manual mode', () => {
  const model = tinyModel([
    { dept: 'ER', type: 'bay', beds: 2 },
    { dept: 'MED', type: 'single', beds: 1 },
    { dept: 'SUR', type: 'single', beds: 1 },
    { dept: 'PSY', type: 'ward', beds: 1 },
  ]);
  const roster = flatRoster(model, 1);
  const cases = [admit(1, 0), admit(2, 0)];
  const start = () => {
    const engine = new HospitalEngine(model, cases, roster, config('priority', { mode: 'manual' }));
    expect(assigns(engine.advanceTo(10))).toEqual([]);
    return engine;
  };

  it('accepts a suggestion and an override', () => {
    const engine = start();
    const [first] = engine.suggestions();
    const accepted = engine.decide({ requestId: first.requestId, bedId: first.bedId!, decidedBy: 'ann', override: false, reason: null });
    expect(accepted[0]).toMatchObject({ kind: 'assign', method: 'priority', decidedBy: 'ann', waitMin: 10 });
    const overridden = engine.decide({ requestId: 2, bedId: 4, decidedBy: 'ann', override: true, reason: 'closer' });
    expect(overridden[0]).toMatchObject({ kind: 'assign', method: 'manual', override: true, reason: 'closer', offUnit: true });
    expect(engine.pending()).toEqual([]);
  });

  it('rejects a move that breaks a rule and changes nothing', () => {
    const engine = start();
    const before = engine.snapshot();
    expect(engine.check(1, 5)).toEqual(['unit_not_allowed']);
    expect(() => engine.decide({ requestId: 1, bedId: 5, decidedBy: 'ann', override: true, reason: 'x' })).toThrow(DecisionError);
    expect(() => engine.decide({ requestId: 99, bedId: 3, decidedBy: 'ann', override: false, reason: null })).toThrow(DecisionError);
    expect(engine.snapshot()).toEqual(before);
  });

  it('places at once when switched to auto and rejects a bad setting', () => {
    const engine = start();
    expect(assigns(engine.setConfig({ mode: 'auto' }))).toHaveLength(2);
    expect(() => engine.setConfig({ cleaningMinutes: -1 })).toThrow();
    expect(engine.config.cleaningMinutes).toBe(60);
  });
});

describe('transfer', () => {
  // Beds: 1-2 bays; 3-4 shared medical ward, 5 medical single; 6 surgical; 7-8 intensive care; 9 step-down.
  const model = tinyModel([
    { dept: 'ER', type: 'bay', beds: 2 },
    { dept: 'MED', type: 'ward', beds: 2 },
    { dept: 'MED', type: 'single', beds: 1 },
    { dept: 'SUR', type: 'single', beds: 1 },
    { dept: 'ICU', type: 'icu', beds: 1 },
    { dept: 'ICU', type: 'icu', beds: 1 },
    { dept: 'SDU', type: 'ward', beds: 1 },
  ]);
  const roster = flatRoster(model, 1);
  const icu = admit(2, 0, { needsVentilator: true, phases: [{ unit: 'ICU', minutes: 300 }, { unit: 'SDU', minutes: 200 }] });
  const move = { decidedBy: 'ann', reason: 'needs a quiet room' };
  const start = (cases: CareCase[], patch: Partial<EngineConfig> = {}) =>
    new HospitalEngine(model, cases, roster, config('priority', patch));

  it('moves a settled patient inside the department, cleans the old bed and keeps the end of the stay', () => {
    const engine = start([admit(1, 0)]);
    engine.advanceTo(100);
    expect(engine.moveCheck(1, 5)).toEqual([]);
    expect(engine.transfer({ caseId: 1, bedId: 5, ...move })).toEqual([
      { t: 100, kind: 'transfer', caseId: 1, unit: 'MED', bedId: 5, fromBedId: 3, offUnit: false, ...move },
      { t: 100, kind: 'cleaning', bedId: 3, untilMin: 160 },
    ]);
    expect(engine.bedStates().filter((b) => b.status !== 'available').map((b) => [b.bedId, b.status, b.caseId]))
      .toEqual([[3, 'cleaning', null], [5, 'occupied', 1]]);
    expect(engine.advanceTo(2000)).toEqual([
      { t: 160, kind: 'bed_ready', bedId: 3 },
      { t: 500, kind: 'discharge', caseId: 1, bedId: 5 },
      { t: 500, kind: 'cleaning', bedId: 5, untilMin: 560 },
      { t: 560, kind: 'bed_ready', bedId: 5 },
    ]);
  });

  it('marks a move off the unit', () => {
    const engine = start([admit(1, 0)]);
    engine.advanceTo(100);
    expect(engine.transfer({ caseId: 1, bedId: 6, ...move })[0]).toMatchObject({ kind: 'transfer', unit: 'MED', offUnit: true });
  });

  it('leaves the phase, the ventilator and the next request as they were', () => {
    const engine = start([icu]);
    engine.advanceTo(100);
    engine.transfer({ caseId: 2, bedId: 8, ...move });
    expect(engine.ventilatorsInUse()).toBe(1);
    const next = engine.advanceTo(300);
    expect(next).toContainEqual(expect.objectContaining({ t: 300, kind: 'request' }));
    expect(assigns(next)[0]).toMatchObject({ t: 300, fromBedId: 8, bedId: 9, waitMin: 0 });
    expect(engine.ventilatorsInUse()).toBe(0);
  });

  it('continues identically from a snapshot, before and after a transfer', () => {
    const cases = [admit(1, 0), icu, admit(3, 50)];
    const engine = start(cases);
    engine.advanceTo(100);
    const copy = HospitalEngine.restore(model, cases, roster, JSON.parse(JSON.stringify(engine.snapshot())));
    const d = { caseId: 1, bedId: 5, ...move };
    expect(copy.transfer(d)).toEqual(engine.transfer(d));
    const again = HospitalEngine.restore(model, cases, roster, JSON.parse(JSON.stringify(engine.snapshot())));
    expect(again.moveOptions(1)).toEqual(engine.moveOptions(1));
    expect(again.advanceTo(3000)).toEqual(engine.advanceTo(3000));
  });

  it('refuses a move that breaks a rule and changes nothing', () => {
    const engine = start([admit(1, 0), admit(2, 0, { sex: 'M' })]);
    engine.advanceTo(100);
    const before = engine.snapshot();
    const attempt = (caseId: number, bedId: number) => () => engine.transfer({ caseId, bedId, ...move });
    expect(engine.moveCheck(2, 4)).toEqual(['sex_mismatch']);
    for (const bedId of [1, 3, 4, 7]) expect(attempt(2, bedId)).toThrow(DecisionError);
    expect(attempt(99, 4)).toThrow(DecisionError);
    expect(engine.snapshot()).toEqual(before);
  });

  it('lists every other inpatient bed for a settled patient', () => {
    const engine = start([admit(1, 0)]);
    engine.advanceTo(100);
    const options = engine.moveOptions(1);
    expect(options).toMatchObject({ caseId: 1, kind: 'transfer', requestId: null, fromBedId: 3, unit: 'MED', suggestedBedId: null, why: null });
    expect(options.beds.map((b) => b.bedId)).toEqual([4, 5, 6, 7, 8, 9]);
    for (const b of options.beds) {
      expect(b.reasons).toEqual(engine.moveCheck(1, b.bedId));
      expect(b.cost === null).toBe(b.reasons.length > 0);
    }
    expect(options.beds.find((b) => b.bedId === 4)!.cost).toEqual({ offUnit: 0, aiir: 0, single: 0, distance: 0, total: 0 });
  });

  it('agrees with the queue for a waiting patient, who is no transfer', () => {
    const engine = start([admit(1, 0), icu], { mode: 'manual' });
    engine.advanceTo(10);
    const [request] = engine.pending();
    const options = engine.moveOptions(1);
    expect(options).toMatchObject({ kind: 'request', requestId: request.id, fromBedId: 1, unit: 'MED', why: null });
    expect(options.suggestedBedId).toBe(engine.suggestions().find((s) => s.requestId === request.id)!.bedId);
    for (const b of options.beds) expect(b.reasons).toEqual(engine.check(request.id, b.bedId));
    expect(() => engine.transfer({ caseId: 1, bedId: 3, ...move })).toThrow(DecisionError);

    // Waiting for the second phase in an intensive-care bed is waiting too.
    engine.decide({ requestId: 2, bedId: 7, decidedBy: 'ann', override: false, reason: null });
    engine.advanceTo(400);
    expect(engine.moveOptions(2)).toMatchObject({ kind: 'request', fromBedId: 7, unit: 'SDU' });
  });

  it('says why a patient without a bed or a request cannot be moved', () => {
    const later = (id: number, patch: Partial<CareCase>) => admit(id, 0, { edEndMin: 500, ...patch });
    const engine = start([later(1, { roomedMin: 90 }), later(2, {}), later(3, {}), later(4, {})]);
    engine.advanceTo(10);
    const why = (id: number) => {
      const o = engine.moveOptions(id);
      expect(o).toMatchObject({ kind: 'none', requestId: null, suggestedBedId: null, beds: [] });
      expect(() => engine.transfer({ caseId: id, bedId: 3, ...move })).toThrow(DecisionError);
      return o.why;
    };
    expect(why(1)).toContain('waiting room');
    expect(why(2)).toContain('emergency bay');
    expect(why(4)).toContain('hallway');
    expect(engine.isHere(4)).toBe(true);
    expect(engine.isHere(5)).toBe(false);
  });

  it('asks for suggestions once per state', () => {
    const engine = start([admit(1, 0), admit(2, 0)], { mode: 'manual' });
    engine.advanceTo(10);
    const first = engine.suggestions();
    expect(engine.suggestions()).toBe(first);
    engine.decide({ requestId: 1, bedId: first.find((s) => s.requestId === 1)!.bedId!, decidedBy: 'ann', override: false, reason: null });
    expect(engine.suggestions().map((s) => s.requestId)).toEqual([2]);
    engine.advanceTo(20);
    expect(engine.suggestions()[0].score.wait).toBeGreaterThan(first[1].score.wait);
    const optimised = engine.setConfig({ policy: 'optimiser' });
    expect(optimised).toEqual([]);
    expect(engine.suggestions()[0].policy).toBe('optimiser');
  });

  it('keeps every rule through hundreds of random transfers in a busy hospital', { timeout: 60_000 }, () => {
    const cases = randomCases(21, 900, 25);
    const staff = makeRoster({ days: 90, seed: 5, model: hospital });
    const engine = new HospitalEngine(hospital, cases, staff, config('priority'));
    const rng = makeRng(9);
    const room = new Map(hospital.rooms.map((r) => [r.id, r]));
    const bedOf = new Map(hospital.beds.map((b) => [b.id, b]));
    const events: EngineEvent[] = [];
    let moved = 0;
    for (let t = DAY; t < 16 * DAY; t += 45) {
      events.push(...engine.advanceTo(t));
      const settled = engine.bedStates().filter((b) => b.caseId !== null && bedOf.get(b.bedId)!.dept !== 'ER')
        .map((b) => engine.moveOptions(b.caseId!)).filter((o) => o.kind === 'transfer');
      if (settled.length === 0) continue;
      const choice = rng.pick(settled);
      const allowed = choice.beds.filter((b) => b.reasons.length === 0);
      if (allowed.length === 0) continue;
      const { bedId } = rng.pick(allowed);
      const full = new Map(hospital.departments.map((d) => [d.code, engine.bedStates().filter((b) =>
        b.status === 'occupied' && bedOf.get(b.bedId)!.dept === d.code).length]));
      events.push(...engine.transfer({ caseId: choice.caseId, bedId, ...move }));
      moved++;

      const c = engine.caseById(choice.caseId);
      const bed = bedOf.get(bedId)!;
      const mates = engine.bedStates().filter((b) => b.caseId !== null && b.bedId !== bedId && bedOf.get(b.bedId)!.roomId === bed.roomId);
      expect(mates.every((b) => engine.caseById(b.caseId!).sex === c.sex)).toBe(true);
      if (c.isolation === 'airborne') expect(room.get(bed.roomId)!.type).toBe('aiir');
      if (c.isolation === 'contact') expect(hospital.beds.filter((b) => b.roomId === bed.roomId)).toHaveLength(1);
      const inside = bedOf.get(choice.fromBedId!)!.dept === bed.dept;
      const ratio = hospital.departments.find((d) => d.code === bed.dept)!.nurseRatio!;
      if (!inside) expect(full.get(bed.dept)! + 1).toBeLessThanOrEqual(nursesOn(staff, bed.dept, t) * ratio);
    }
    events.push(...engine.advanceTo(END));
    expect(moved).toBeGreaterThan(200);
    // Nobody is lost, and everybody leaves from the bed they were in last.
    expect(engine.ended).toBe(true);
    const last = new Map<number, number>();
    for (const e of events) {
      if (e.kind === 'assign' || e.kind === 'transfer') {
        if (e.fromBedId !== null && e.kind === 'transfer') expect(last.get(e.caseId)).toBe(e.fromBedId);
        last.set(e.caseId, e.bedId);
      } else if (e.kind === 'discharge') expect(last.get(e.caseId)).toBe(e.bedId);
    }
    expect(events.filter((e) => e.kind === 'discharge')).toHaveLength(cases.filter((c) => c.phases.length > 0).length);
  });
});

describe('queueing check', () => {
  it('mean bed wait matches M/M/c', () => {
    const c = 5;
    const lambda = 0.004;
    const mu = 0.001;
    const model = tinyModel([
      { dept: 'ER', type: 'bay', beds: 3 },
      ...Array.from({ length: c }, () => ({ dept: 'MED' as const, type: 'single' as const, beds: 1 })),
    ], 1000);
    const roster = flatRoster(model, 1);
    let total = 0;
    let count = 0;
    for (const seed of [1, 2, 3, 4]) {
      const rng = makeRng(seed);
      let t = 0;
      const cases = Array.from({ length: 20000 }, (_, i) => {
        t += rng.exp(1 / lambda);
        return admit(i + 1, Math.round(t), { phases: [{ unit: 'MED', minutes: Math.round(rng.exp(1 / mu)) }] });
      });
      const engine = new HospitalEngine(model, cases, roster, config('fcfs', { cleaningMinutes: 0 }));
      for (const e of assigns(engine.advanceTo(Math.round(t)))) {
        if (e.kind === 'assign') { total += e.waitMin; count++; }
      }
    }
    const expected = mmc(lambda, mu, c).wq;
    console.log(`M/M/c wait: simulated ${(total / count).toFixed(1)}, formula ${expected.toFixed(1)}`);
    expect(Math.abs(total / count - expected) / expected).toBeLessThan(0.1);
  });
});

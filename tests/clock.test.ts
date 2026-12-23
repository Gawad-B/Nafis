import { afterEach, describe, expect, it, vi } from 'vitest';
import { HospitalEngine } from '../src/core/engine';
import { RevisionError } from '../src/db/apply-events';
import { BusyError } from '../src/db/start';
import { LIVE_START_MIN } from '../src/etl/generate';
import { LiveHospital, type LiveStore, type Saved } from '../src/server/live-hospital';
import type { CareCase, EngineConfig, EngineEvent } from '../src/shared/types';
import { flatRoster, tinyModel } from './helpers';

// Beds 1 and 2 are emergency bays, 3 and 4 are medical beds, 5 is in mental health.
const model = tinyModel([
  { dept: 'ER', type: 'bay', beds: 2 },
  { dept: 'MED', type: 'ward', beds: 2 },
  { dept: 'PSY', type: 'ward', beds: 1 },
]);
const roster = flatRoster(model, 5);
const admitted = (id: number, arrivalMin: number): CareCase => ({
  id, arrivalMin, roomedMin: arrivalMin + 1, edEndMin: arrivalMin + 5, acuity: 2, sex: 'F', age: 50,
  isolation: 'none', needsVentilator: false, phases: [{ unit: 'MED', minutes: 100 }],
});

/** A store in memory that can be told to fail. */
function setup(mode: EngineConfig['mode'] = 'auto', cases = [admitted(1, 2), admitted(2, 3000)]) {
  const config: EngineConfig = { policy: 'priority', mode, cleaningMinutes: 10 };
  const first: Saved = {
    model, cases, roster, revision: 'r0',
    snapshot: new HospitalEngine(model, cases, roster, config).snapshot(),
    recent: { waits: [], admissions: [], discharges: [] },
  };
  const db = { saved: first, failSave: false, failLoad: false, events: [] as EngineEvent[], audit: [] as string[], saves: 0 };
  const store: LiveStore = {
    async save(events, snapshot, audit, revision) {
      await Promise.resolve();
      if (db.failSave) throw new Error('disk full');
      if (revision !== db.saved.revision) throw new RevisionError();
      db.saves++;
      db.events.push(...events);
      db.audit.push(...audit.map((a) => a.detail));
      db.saved = { ...db.saved, snapshot, revision: `r${db.saves}` };
      return db.saved.revision;
    },
    async load() {
      if (db.failLoad) throw new Error('no connection');
      return structuredClone(db.saved);
    },
  };
  return { db, store, hospital: new LiveHospital(store, structuredClone(first)) };
}

afterEach(() => vi.restoreAllMocks());
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('LiveHospital clock', () => {
  it('starts running at 10 minutes a second and writes each tick before showing it', async () => {
    const { db, hospital } = setup();
    expect(hospital.state()).toMatchObject({ running: true, speed: 10, nowMin: 0 });
    await hospital.tick();
    expect(db.saved.snapshot.nowMin).toBe(10);
    expect(hospital.state().nowMin).toBe(10);
    expect(db.events.map((e) => e.kind)).toContain('assign');
    expect(hospital.state().kpis).toMatchObject({ admissions24h: 1, meanWait24hMin: 0 });
  });

  it('runs writes one after another in the order asked', async () => {
    const { db, hospital } = setup();
    const tick = hospital.tick();
    const pause = hospital.clock({ running: false, speed: 60, policy: 'fcfs' });
    await Promise.all([tick, pause]);
    expect(db.saves).toBe(2);
    expect(db.audit).toEqual(['policy: priority -> fcfs']);
    expect(hospital.state()).toMatchObject({ nowMin: 10, running: false, speed: 60, policy: 'fcfs' });
    await hospital.tick();
    expect(hospital.state().nowMin).toBe(10);
  });

  it('goes back to the saved state and pauses when a write fails', async () => {
    quiet();
    const { db, hospital } = setup();
    await hospital.tick();
    db.failSave = true;
    await expect(hospital.tick()).rejects.toMatchObject({ status: 503 });
    expect(hospital.state()).toMatchObject({ nowMin: 10, running: false });
    await expect(hospital.clock({ mode: 'manual' })).rejects.toMatchObject({ status: 503 });
    expect(hospital.state().mode).toBe('auto');
    db.failSave = false;
    await hospital.clock({ running: true });
    await hospital.tick();
    expect(hospital.state().nowMin).toBe(20);
  });

  it('refuses changes until the database can be read again', async () => {
    quiet();
    const { db, hospital } = setup();
    db.failSave = db.failLoad = true;
    await expect(hospital.tick()).rejects.toMatchObject({ status: 503 });
    expect(hospital.state()).toMatchObject({ nowMin: 0, running: false });
    await expect(hospital.clock({ running: true })).rejects.toMatchObject({ status: 503 });
    db.failSave = db.failLoad = false;
    await hospital.clock({ running: true });
    expect(hospital.state().running).toBe(true);
  });

  it('takes over what another program saved, and waits for a person to press play', async () => {
    const log = quiet();
    const { db, hospital } = setup('manual');
    await hospital.tick();
    // A reseed: other patients, another time, another revision.
    const cases = [admitted(7, 4000), admitted(8, 9000)];
    const reseeded = new HospitalEngine(model, cases, roster, { policy: 'fcfs', mode: 'auto', cleaningMinutes: 10 });
    reseeded.advanceTo(4500);
    db.saved = { ...db.saved, cases, snapshot: reseeded.snapshot(), revision: 'reseeded' };
    db.events.length = 0;

    await expect(hospital.tick()).rejects.toMatchObject({ status: 409 });
    expect(log).toHaveBeenCalled();
    expect(db).toMatchObject({ saves: 1, events: [], saved: { revision: 'reseeded', snapshot: { nowMin: 4500 } } });
    expect(hospital.state()).toMatchObject({ nowMin: 4500, running: false, policy: 'fcfs' });
    await hospital.tick();
    expect(hospital.state().nowMin).toBe(4500);

    await expect(hospital.moves(1)).rejects.toMatchObject({ status: 404 });
    await hospital.clock({ running: true, mode: 'manual' });
    await hospital.tick();
    expect(db.saved.snapshot.nowMin).toBe(4510);
  });

  it.each([1, 7, 10, 30, 60])('ends exactly at the first midnight after the last arrival at speed %i, with patients still in bed', async (speed) => {
    const long = { ...admitted(2, 1500), phases: [{ unit: 'MED' as const, minutes: 9000 }] };
    const { db, hospital } = setup('auto', [admitted(1, 2), long]);
    await hospital.clock({ speed });
    while (hospital.state().nowMin + speed < 2880) await hospital.tick();
    expect(hospital.state()).toMatchObject({ ended: false, running: true, restartsAt: null });
    await hospital.tick();
    expect(hospital.state()).toMatchObject({ ended: true, running: false, nowMin: 2880 });
    expect(hospital.state().restartsAt).not.toBeNull();
    expect(hospital.state().beds.some((b) => b.caseId === 2)).toBe(true);
    await hospital.clock({ running: true });
    await hospital.tick();
    expect(hospital.state()).toMatchObject({ running: false, nowMin: 2880 });
    expect(db.saved.snapshot.nowMin).toBe(2880);
  });

  it('gives somebody who comes at midnight the day that begins then', async () => {
    const { hospital } = setup('auto', [admitted(1, 1440)]);
    await hospital.clock({ speed: 60 });
    for (let i = 0; i < 60; i++) await hospital.tick();
    expect(hospital.state()).toMatchObject({ ended: true, nowMin: 2880 });
  });

  it('counts a hospital that was saved past that midnight as ended', () => {
    const { db, store } = setup();
    const engine = new HospitalEngine(model, db.saved.cases, roster, { policy: 'priority', mode: 'auto', cleaningMinutes: 10 });
    engine.advanceTo(4319);
    const load = () => new LiveHospital(store, structuredClone({ ...db.saved, snapshot: engine.snapshot() })).state();
    expect(load()).toMatchObject({ ended: false, running: true });
    engine.advanceTo(5000);
    expect(load()).toMatchObject({ ended: true, running: false, nowMin: 5000, restartsAt: expect.any(Number) });
  });

  it('leaves the end of the simulation itself as it was: experiments run until the last patient has left', () => {
    const engine = new HospitalEngine(model, [admitted(1, 2)], roster, { policy: 'priority', mode: 'auto', cleaningMinutes: 10 });
    engine.advanceTo(60);
    expect(engine.ended).toBe(false);
    engine.advanceTo(120);
    expect(engine.ended).toBe(true);
  });
});

describe('LiveHospital decisions', () => {
  async function waiting() {
    const s = setup('manual');
    await s.hospital.tick();
    const [request] = await s.hospital.requests();
    return { ...s, request, bedId: request.suggestion.bedId! };
  }

  it('accepts the suggested bed and records who decided', async () => {
    const { db, hospital, request, bedId } = await waiting();
    expect(request).toMatchObject({ waitMin: 3, targetMin: 120 });
    const live = await hospital.decide(request.id, { action: 'accept', bedId });
    expect(live.beds.find((b) => b.bedId === bedId)!.status).toBe('occupied');
    expect(db.events.at(-1)).toMatchObject({ kind: 'assign', decidedBy: 'bed_manager', override: false });
    expect(live.kpis.pending).toBe(0);
  });

  it('refuses a stale accept, a missing reason, a forbidden bed and a request that is gone', async () => {
    const { db, hospital, request, bedId } = await waiting();
    const saves = db.saves;
    const other = bedId === 3 ? 4 : 3;
    await expect(hospital.decide(request.id, { action: 'accept', bedId: other }))
      .rejects.toMatchObject({ status: 409, message: 'The suggestion has changed.' });
    await expect(hospital.decide(request.id, { action: 'override', bedId: other, reason: '   ' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(hospital.decide(request.id, { action: 'override', bedId: 5, reason: 'closer to family' }))
      .rejects.toMatchObject({ status: 409, reasons: ['unit_not_allowed'] });
    await expect(hospital.decide(99, { action: 'accept', bedId })).rejects.toMatchObject({ status: 404 });
    expect(db.saves).toBe(saves);
    await hospital.decide(request.id, { action: 'override', bedId: other, reason: 'closer to family' });
    expect(db.events.at(-1)).toMatchObject({ method: 'manual', override: true, reason: 'closer to family' });
  });

  it('does not place anyone when the write fails', async () => {
    quiet();
    const { db, hospital, request, bedId } = await waiting();
    db.failSave = true;
    await expect(hospital.decide(request.id, { action: 'accept', bedId })).rejects.toMatchObject({ status: 503 });
    expect(hospital.state().kpis.pending).toBe(1);
    expect(hospital.state().beds.find((b) => b.bedId === bedId)!.status).toBe('available');
  });
});

describe('LiveHospital transfers', () => {
  const reason = 'closer to the nurses';
  /** Patient 1 is settled in bed 3, patient 2 waits for a bed, patient 3 is not in the hospital yet. */
  async function settled() {
    const s = setup('auto', [admitted(1, 2), admitted(2, 11), admitted(3, 5000)]);
    await s.hospital.tick();
    await s.hospital.clock({ mode: 'manual' });
    await s.hospital.tick();
    return { ...s, saves: s.db.saves };
  }

  it('moves the patient, saves it and says who did it', async () => {
    const { db, hospital } = await settled();
    expect(await hospital.moves(1)).toMatchObject({ kind: 'transfer', fromBedId: 3 });
    const live = await hospital.transfer(1, { bedId: 4, reason: `  ${reason} ` });
    expect(live.beds.find((b) => b.bedId === 4)).toMatchObject({ status: 'occupied', caseId: 1 });
    expect(live.beds.find((b) => b.bedId === 3)).toMatchObject({ status: 'cleaning' });
    expect(db.events.slice(-2)).toMatchObject([
      { kind: 'transfer', caseId: 1, bedId: 4, fromBedId: 3, decidedBy: 'bed_manager', reason }, { kind: 'cleaning', bedId: 3 },
    ]);
    // Nobody waited for this bed and nobody was admitted.
    expect(live.kpis).toMatchObject({ admissions24h: 1, meanWait24hMin: 0 });
  });

  it('refuses everything it should before the engine is touched', async () => {
    const { db, hospital, saves } = await settled();
    const refused = (id: number, bedId: number, text: string, error: object) =>
      expect(hospital.transfer(id, { bedId, reason: text })).rejects.toMatchObject(error);
    for (const bad of ['  a ', 'x'.repeat(301), 'half \ud800 pair', 'nul \u0000 byte']) await refused(1, 4, bad, { status: 400 });
    await refused(3, 4, reason, { status: 404 });
    await refused(1, 99, reason, { status: 404 });
    await refused(1, 5, reason, { status: 409, reasons: ['unit_not_allowed'] });
    await refused(1, 3, reason, { status: 409, reasons: ['bed_unavailable'] });
    await refused(2, 4, reason, { status: 409, message: 'This patient is waiting for a bed. Decide on the bed request instead.' });
    expect(db.saves).toBe(saves);
    expect(hospital.state().running).toBe(true);
    // The limit counts what is stored, so spaces around a long reason are fine.
    await hospital.transfer(1, { bedId: 4, reason: ` ${'\u{1F6CF}'.repeat(300)} ` });
    expect(db.saves).toBe(saves + 1);
  });

  it('refuses a stored override reason that PostgreSQL cannot hold', async () => {
    const { hospital } = await settled();
    const [request] = await hospital.requests();
    await expect(hospital.decide(request.id, { action: 'override', bedId: 4, reason: 'nul \u0000 byte' })).rejects.toMatchObject({ status: 400 });
    expect(hospital.state().running).toBe(true);
  });

  it('leaves the patient where they are when the write fails', async () => {
    quiet();
    const { db, hospital } = await settled();
    db.failSave = true;
    await expect(hospital.transfer(1, { bedId: 4, reason })).rejects.toMatchObject({ status: 503 });
    expect(hospital.state()).toMatchObject({ running: false });
    expect(hospital.state().beds.find((b) => b.bedId === 3)).toMatchObject({ status: 'occupied', caseId: 1 });
    expect(hospital.state().beds.find((b) => b.bedId === 4)!.status).toBe('available');
  });
});

describe('LiveHospital starting again', () => {
  const START = LIVE_START_MIN;
  const reason = 'closer to the nurses';
  /** Two are settled in beds 3 and 4 at the start; the data ends at the midnight after the third has come, a day and a half later. */
  const cases = [
    { ...admitted(1, START - 60), phases: [{ unit: 'MED' as const, minutes: 1500 }] },
    { ...admitted(2, START - 60), phases: [{ unit: 'PSY' as const, minutes: 1500 }] }, admitted(3, START + 2000),
  ];
  const END = 60;

  function world() {
    vi.useFakeTimers();
    const { db, store } = setup('auto', cases);
    const seeded = new HospitalEngine(model, cases, roster, { policy: 'priority', mode: 'auto', cleaningMinutes: 10 });
    seeded.advanceTo(START);
    const snapshot = seeded.snapshot();
    db.saved = { ...db.saved, snapshot, revision: 'seeded' };
    /** What the next resets do instead of working, and how long each takes. */
    const plan = { fail: [] as ('busy' | 'disk full' | 'lost')[], ms: 0, asked: 0, resets: 0 };
    store.reset = async (audit, _giveUpMs, revision) => {
      plan.asked++;
      if (plan.ms > 0) await new Promise((resolve) => setTimeout(resolve, plan.ms));
      const fail = plan.fail.shift();
      if (fail === 'busy') throw new BusyError('busy');
      if (fail === 'disk full') throw new Error('disk full');
      if (revision !== undefined && revision !== db.saved.revision) throw new RevisionError();
      plan.resets++;
      db.audit.push(...audit.map((a) => `${a.actor}: ${a.detail}`));
      db.saved = { ...db.saved, snapshot, revision: `reset ${plan.resets}` };
      if (fail === 'lost') throw new Error('Connection terminated unexpectedly');
      return structuredClone(db.saved);
    };
    const server = (restartAfterMs = 20_000) => new LiveHospital(store, structuredClone(db.saved), { restartAfterMs });
    return { db, store, plan, server };
  }
  /** Runs the clock until the data has ended. */
  async function toTheEnd(hospital: LiveHospital): Promise<void> {
    await hospital.clock({ speed: 60, running: true });
    for (let i = 0; i < END && !hospital.state().ended; i++) await hospital.tick();
    expect(hospital.state()).toMatchObject({ ended: true, running: false, speed: 60 });
  }
  const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
  const started = { ended: false, running: true, restartsAt: null };
  afterEach(() => vi.useRealTimers());

  it('refuses every write that was made for the hospital before', async () => {
    const { db, plan, server } = world();
    const hospital = server();
    plan.ms = 1000;
    const { run } = hospital.state();
    const reset = hospital.reset();
    const refused = { status: 409, message: 'The hospital was started again. Nothing was changed.' };
    const queued = [hospital.clock({ mode: 'manual', running: false, speed: 1 }), hospital.transfer(1, { bedId: 4, reason })];
    const checks = queued.map((write) => expect(write).rejects.toMatchObject(refused));
    await seconds(0.5);
    checks.push(expect(hospital.decide(1, { action: 'accept', bedId: 3 })).rejects.toMatchObject(refused));
    checks.push(expect(hospital.clock({ policy: 'fcfs' })).rejects.toMatchObject(refused));
    await seconds(1);
    await Promise.all([reset, ...checks]);
    expect(hospital.state().run).not.toBe(run);
    expect(db.saves).toBe(0);
    expect(hospital.state()).toMatchObject({ nowMin: START, mode: 'auto', policy: 'priority', running: true, speed: 10 });
    expect((await hospital.transfer(1, { bedId: 4, reason })).beds.find((b) => b.bedId === 4)).toMatchObject({ caseId: 1 });
  });

  it('lets them through when the reset failed', async () => {
    quiet();
    const { plan, server } = world();
    const hospital = server();
    plan.fail = ['busy'];
    const { run } = hospital.state();
    const reset = expect(hospital.reset()).rejects.toMatchObject({ status: 503 });
    const pause = hospital.clock({ running: false });
    await seconds(1);
    await reset;
    expect(await pause).toMatchObject({ running: false, nowMin: START });
    expect(hospital.state().run).toBe(run);
  });

  it('refuses a write made before another program put a new hospital there', async () => {
    quiet();
    const { db, server } = world();
    const hospital = server();
    db.saved = { ...db.saved, revision: 'reseeded' };
    const tick = expect(hospital.tick()).rejects.toMatchObject({ status: 409 });
    await expect(hospital.transfer(1, { bedId: 4, reason })).rejects
      .toMatchObject({ status: 409, message: 'The hospital was loaded again from the database. Nothing was changed.' });
    await tick;
    expect(db.saves).toBe(0);
  });

  it('refuses a write or a reset that names another run, also one that is in the queue already', async () => {
    const { db, plan, server } = world();
    const [hospital, other] = [server(), server()];
    const run = hospital.state().run!;
    expect(other.state().run).not.toBe(run);
    expect(await hospital.clock({ speed: 30 }, run)).toMatchObject({ speed: 30, run });
    plan.ms = 1000;
    const refused = { status: 409, message: 'The hospital was started again. Nothing was changed.' };
    const first = hospital.reset(run);
    const queued = expect(hospital.clock({ speed: 1 }, run)).rejects.toMatchObject(refused);
    // Two presses for the same run are one restart; one for a run that is over must not join it.
    const second = hospital.reset(run);
    const stale = expect(hospital.reset('a run before')).rejects.toMatchObject({ status: 409 });
    await seconds(1);
    await Promise.all([first, second, queued, stale]);
    expect(plan.resets).toBe(1);
    await expect(hospital.reset(run)).rejects.toMatchObject(refused);
    await expect(hospital.transfer(1, { bedId: 4, reason }, run)).rejects.toMatchObject(refused);
    await expect(hospital.decide(1, { action: 'accept', bedId: 3 }, run)).rejects.toMatchObject(refused);
    expect(plan.resets).toBe(1);
    expect(db.saves).toBe(0);
    expect(hospital.state()).toMatchObject({ nowMin: START, speed: 30 });
  });

  it('keeps the run when the same hospital is loaded again after a fault, and shows what is saved', async () => {
    quiet();
    const { db, server } = world();
    const hospital = server();
    const { run, beds, nowMin } = hospital.state();
    const shown: ReturnType<LiveHospital['state']>[] = [];
    hospital.onChange(() => shown.push(hospital.state()));
    db.failSave = db.failLoad = true;
    await expect(hospital.transfer(1, { bedId: 4, reason }, run)).rejects.toMatchObject({ status: 503 });
    // Nobody was ever shown the move that is not in the database.
    expect(shown.length).toBeGreaterThan(0);
    for (const state of shown) expect(state).toMatchObject({ run, beds, nowMin, running: false });
    db.failSave = db.failLoad = false;
    expect(await hospital.clock({ running: true }, run)).toMatchObject({ run, beds, nowMin, running: true });
    // Another program put another hospital there: a new run, shown as it is saved.
    db.saved = { ...db.saved, revision: 'reseeded' };
    await expect(hospital.tick()).rejects.toMatchObject({ status: 409 });
    expect(hospital.state().run).not.toBe(run);
    await expect(hospital.reset(run)).rejects
      .toMatchObject({ status: 409, message: 'The hospital was loaded again from the database. Nothing was changed.' });
  });

  it('gives up after ten seconds behind a write that is stuck, and does not reset later', async () => {
    quiet();
    const { store, plan, server } = world();
    const hospital = server();
    const save = store.save;
    let release = (): void => {};
    store.save = async (...args) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return save(...args);
    };
    const tick = hospital.tick();
    const reset = expect(hospital.reset()).rejects.toMatchObject({
      status: 503, message: 'Another program is using the database, so the hospital was not started again. Nothing has changed.',
    });
    await seconds(10);
    await reset;
    release();
    await tick;
    await seconds(1);
    expect(plan.asked).toBe(0);
    expect(hospital.state()).toMatchObject({ nowMin: START + 10, running: true });
  });

  it('looks in the database when the answer to the commit is lost', async () => {
    quiet();
    const { db, plan, server } = world();
    const hospital = server();
    await hospital.tick();
    plan.fail = ['lost', 'disk full', 'lost'];
    const again = async () => {
      const answer = hospital.reset().then((live) => ({ live }), (error: unknown) => ({ error }));
      await seconds(1);
      return answer;
    };
    expect(await again()).toMatchObject({ live: { nowMin: START, running: true } });
    await hospital.tick();
    // Not done, and known not to be.
    const before = hospital.state();
    expect(await again()).toMatchObject({ error: {
      status: 503, message: 'The database could not be written, so the hospital was not started again. Nothing has changed.',
    } });
    expect(hospital.state()).toBe(before);
    // Done, but nobody can tell yet.
    db.failLoad = true;
    expect(await again()).toMatchObject({ error: {
      status: 503,
      message: 'The database cannot be reached, so it is not known whether the hospital was started again. The clock is paused.',
    } });
    expect(hospital.state()).toMatchObject({ running: false });
    db.failLoad = false;
    await expect(hospital.clock({ running: true })).rejects.toMatchObject({ status: 409 });
    expect(hospital.state()).toMatchObject({ nowMin: START, running: false });
    expect(await hospital.clock({ running: true })).toMatchObject({ running: true });
  });

  it('happens by itself 20 seconds after the end, and the clock runs on', async () => {
    const { db, plan, server } = world();
    const hospital = server();
    expect(hospital.state().restartsAt).toBeNull();
    const shown: (number | null | undefined)[] = [];
    await toTheEnd(hospital);
    const { restartsAt, nowIso } = hospital.state();
    expect(restartsAt).toBe(Date.now() + 20_000);
    hospital.onChange(() => shown.push(hospital.state().restartsAt));
    hospital.start();
    await seconds(19);
    expect(shown).toEqual([]);
    expect(plan.asked).toBe(0);
    await seconds(1.5);
    expect(hospital.state()).toMatchObject({ ...started, nowMin: START, speed: 60 });
    expect(db.audit.at(-1)).toBe(`system: clock: ${nowIso} -> 2026-04-05T08:00:00 (automatic, the data had ended)`);
    await seconds(2);
    expect(hospital.state()).toMatchObject({ ...started, nowMin: START + 120 });
    expect(plan.asked).toBe(1);
    await hospital.stop();
  });

  it('counts down in a server that starts with an ended hospital, for as long as it is told', async () => {
    const { server } = world();
    await toTheEnd(server());
    const second = server(3000);
    expect(second.state()).toMatchObject({ ended: true, running: false, restartsAt: Date.now() + 3000 });
    second.start();
    await seconds(3.5);
    expect(second.state()).toMatchObject({ ...started, nowMin: START });
    await second.stop();
  });

  it('happens once when the button is pressed during the countdown or during the restart', async () => {
    const { plan, server } = world();
    const hospital = server();
    await toTheEnd(hospital);
    hospital.start();
    await seconds(10);
    await hospital.reset();
    await seconds(15);
    expect(plan.asked).toBe(1);
    expect(hospital.state()).toMatchObject(started);

    await toTheEnd(hospital);
    plan.ms = 2000;
    await seconds(21);
    expect(plan.asked).toBe(2);
    const pressed = hospital.reset();
    await seconds(3);
    expect(await pressed).toMatchObject({ ...started, nowMin: START });
    expect(plan.asked).toBe(2);
    await hospital.stop();
  });

  it('tries again 20 seconds after a failure, with one line in the log', async () => {
    const log = quiet();
    const { db, plan, server } = world();
    const hospital = server();
    await toTheEnd(hospital);
    const before = hospital.state();
    hospital.start();
    plan.fail = ['busy', 'disk full', 'lost'];
    await seconds(20.5);
    expect(hospital.state()).toEqual({ ...before, restartsAt: before.restartsAt! + 20_000 });
    expect(log.mock.calls).toEqual([['could not start the hospital again: busy']]);
    await seconds(20);
    expect(hospital.state()).toEqual({ ...before, restartsAt: before.restartsAt! + 40_000 });
    expect(log).toHaveBeenCalledTimes(2);
    // Done this time, but neither the answer nor the database can be had until the next try.
    db.failLoad = true;
    await seconds(20);
    expect(hospital.state()).toMatchObject({ ended: true, running: false, restartsAt: before.restartsAt! + 60_000 });
    db.failLoad = false;
    await seconds(20);
    expect(hospital.state()).toMatchObject({ ...started, nowMin: START });
    expect(plan).toMatchObject({ asked: 3, resets: 1 });
    await hospital.stop();
  });

  it('happens once for two servers', async () => {
    const { plan, server } = world();
    const first = server();
    await toTheEnd(first);
    const second = server(20_500);
    first.start();
    second.start();
    await seconds(20.2);
    expect(first.state()).toMatchObject({ ...started, nowMin: START });
    await seconds(1);
    expect(plan).toMatchObject({ asked: 2, resets: 1 });
    // The second one shows it, and waits for a person: two clocks cannot run one hospital.
    expect(second.state()).toMatchObject({ ended: false, running: false, restartsAt: null });
    await seconds(30);
    expect(first.state().running).toBe(true);
    expect(plan.resets).toBe(1);
    await Promise.all([first.stop(), second.stop()]);
  });

  it('is cancelled when the server stops', async () => {
    const { plan, server } = world();
    const hospital = server();
    await toTheEnd(hospital);
    hospital.start();
    await seconds(10);
    await hospital.stop();
    await seconds(60);
    await hospital.tick();
    expect(plan.asked).toBe(0);
  });
});

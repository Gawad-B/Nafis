// The running hospital: one engine, one virtual clock and every write to it.
// The rule of this file: what users are shown is always what the database holds.
import { randomUUID } from 'node:crypto';
import { HospitalEngine, TriageError } from '../core/engine';
import { reasonLabel } from '../core/triage/facts';
import { SENIOR_GAP, WATCH_ACTOR } from '../core/triage/desk';
import { VENTILATOR_COUNT } from '../core/resources';
import { minToIso } from '../core/time';
import { TARGET_WAIT_MIN } from '../core/units';
import { RevisionError } from '../db/apply-events';
import { BusyError, isBusy } from '../db/start';
import { LIVE_START_MIN } from '../etl/generate';
import type {
  AiSettingsBody, AnswerBody, AuthorityBody, BedLive, CareCase, DeskBody, ClockBody, DecisionBody, DeptLive, EngineEvent, EngineSnapshot, HospitalModel,
  LiveState, LevelBody, MoveOptions, NurseRoster, PendingRequest, Role, Suggestion, TransferBody, TriagePatient, TriageStep,
  TriageTruth,
} from '../shared/types';
import { HttpError, writtenReason } from './http';

/** What happened in the last 24 virtual hours, for the headline numbers. */
export interface Recent {
  waits: { t: number; waitMin: number }[];
  admissions: number[];
  discharges: number[];
  /** Why the watch silenced the AI; null once a person has changed its authority again. */
  silenced?: string | null;
}
/** The whole hospital as the database holds it: a reseed may change the patients and the roster too. */
export interface Saved {
  model: HospitalModel; cases: CareCase[]; roster: NurseRoster;
  snapshot: EngineSnapshot; recent: Recent;
  /** Changes with every save, so a save by another program is noticed. */
  revision: string;
}
export interface AuditEntry { at: string; actor: Exclude<Role, 'viewer'> | 'system'; action: string; detail: string }

/** Persistence, passed in so that tests can use a fake one. */
export interface LiveStore {
  /**
   * One transaction: all of it is written or none of it. Returns the new revision, or throws RevisionError when
   * `revision` is no longer the saved one.
   */
  save(events: EngineEvent[], snapshot: EngineSnapshot, audit: AuditEntry[], revision: string): Promise<string>;
  load(): Promise<Saved>;
  /**
   * One transaction: back to the hospital as it was seeded. An error that `isBusy` knows says that other programs did not
   * let go of it within `giveUpMs`. With a `revision` it throws RevisionError when that is no longer the saved one.
   * Optional only for the fake stores of tests that never start again.
   */
  reset?(audit: AuditEntry[], giveUpMs: number, revision?: string): Promise<Saved>;
}

export interface Queued extends PendingRequest { waitMin: number; targetMin: number; suggestion: Suggestion }

const DAY = 1440;
// The website waits for the answer, so a reset gives up sooner than the seed. Waiting for its turn counts too.
const RESET_GIVE_UP_MS = 10_000;
const OTHER_PROGRAM = 'Another program changed the hospital. It was loaded again and the clock is paused.';
/** How long an ended hospital stays on show before it starts again by itself. */
export const RESTART_AFTER_MS = 20_000;

export class LiveHospital {
  private readonly store: LiveStore;
  private engine!: HospitalEngine;
  /** The minute the live hospital ends: the first midnight after the last arrival. */
  private endMin = 0;
  private recent!: Recent;
  private saved: Saved;
  /** Memory could not be re-read after a failed write: reload before touching anything. */
  private stale = false;
  private running = true;
  private speed = 10;
  /** A choice of the person at the triage desk; it is not saved. */
  private hold = true;
  private live!: LiveState;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  private resetting: Promise<LiveState> | null = null;
  private stopped = false;
  private currentRun: string = randomUUID();
  /** How the present run began: by a reset, or by loading what somebody else had written. */
  private startedAgain = false;
  private readonly restartAfterMs: number;
  private restartsAt: number | null = null;
  private listeners = new Set<() => void>();

  constructor(store: LiveStore, saved: Saved, { restartAfterMs = RESTART_AFTER_MS } = {}) {
    this.store = store;
    this.saved = saved;
    this.restartAfterMs = restartAfterMs;
    this.adopt(saved);
    this.publish();
  }

  start(): void {
    this.stopped = false;
    this.timer ??= setInterval(() => void this.tick().catch(() => {}), 1000);
  }

  /** Stops the clock and the countdown, and waits for the write that is running. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.queue;
  }

  get model(): HospitalModel {
    return this.saved.model;
  }

  state(): LiveState {
    return this.live;
  }

  /**
   * A rule of the live hospital only. The engine's own end, for experiments, is when the last patient has left: the
   * weeks until then bring nobody new to place.
   */
  private get ended(): boolean {
    return this.engine.nowMin >= this.endMin;
  }

  /**
   * Another value means another hospital: it was started again, or loaded again after somebody else had written it.
   * Whatever was worked out or asked for in one run does not hold in the next. A write may name the run it is meant for.
   */
  get run(): string {
    return this.currentRun;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * One real second: `speed` virtual minutes, or a look at the countdown of an ended hospital. A slow database skips
   * ticks instead of piling them up.
   */
  async tick(): Promise<void> {
    const due = !this.stopped && this.restartsAt !== null && Date.now() >= this.restartsAt;
    if (!(this.running || due) || this.ticking) return;
    this.ticking = true;
    try {
      if (due) await this.startAgain(true);
      else await this.enqueue(async () => {
        // A pause may have been queued in front of this tick.
        if (this.running && !this.holding) await this.commit(() => this.advance());
      });
    } finally {
      this.ticking = false;
    }
  }

  // ---------- triage ----------

  /** Patients who have no final level yet, without anything that the nurse may not see. The database adds the codes. */
  triageQueue(): Promise<Omit<TriagePatient, 'code'>[]> {
    return this.enqueue(async () => {
      const manual = this.engine.config.triage?.mode === 'manual';
      const now = this.engine.nowMin;
      return this.engine.triageQueue().flatMap((turn) => {
        const c = this.engine.caseById(turn.caseId);
        if (!c.triage) return [];
        const { facts } = c.triage;
        return [{
          caseId: c.id, age: c.age, sex: c.sex, ambulance: facts.ambulance,
          arrivedAt: minToIso(turn.arrivalMin), waitedMin: now - turn.arrivalMin,
          dutyNurseInMin: manual ? Math.max(0, turn.dutyNurseMin - now) : null,
          complaints: facts.reasons.map(reasonLabel), conditions: facts.conditions,
          vitals: {
            resp: facts.resp, spo2: facts.spo2, sbp: facts.sbp, pulse: facts.pulse, temp: facts.temp, pain: facts.pain,
          },
          nurseLevel: turn.nurseLevel, nurseBy: turn.nurseBy, warning: turn.reading?.level != null ? turn.reading : null, alarm: turn.alarm,
        }];
      });
    });
  }

  commitLevel(caseId: number, { level }: LevelBody, actor: AuditEntry['actor'], run?: string): Promise<TriageStep> {
    return this.triageStep(caseId, () => this.engine.commitLevel(caseId, level, actor), run);
  }

  answerWarning(caseId: number, body: AnswerBody, actor: AuditEntry['actor'], run?: string): Promise<TriageStep> {
    return this.triageStep(caseId, () => {
      const turn = this.engine.triageQueue().find((t) => t.caseId === caseId);
      // The clinical lead is the senior that a wide gap asks for.
      const ownSenior = actor === 'clinical_lead' && turn?.nurseLevel != null && turn.reading?.level != null
        && turn.nurseLevel - turn.reading.level >= SENIOR_GAP;
      return this.engine.answerWarning(caseId, {
        accept: body.accept, by: actor, reason: body.accept ? null : writtenReason(body.reason),
        senior: ownSenior || (body.senior ?? false),
      });
    }, run);
  }

  /** Who sits at the desk: a person or the duty nurse. `hold`: does the clock wait for that person? */
  setDesk({ mode, hold = this.hold }: DeskBody, actor: AuditEntry['actor'], run?: string): Promise<LiveState> {
    return this.change(async () => {
      const before = this.engine.config.triage?.mode;
      this.hold = hold;
      if (before === mode) {
        this.publish();
        return this.live;
      }
      await this.commit(() => this.engine.setTriage({ mode }), [this.entry(actor, 'set_triage', `triage desk: ${before} -> ${mode}`)]);
      return this.live;
    }, run);
  }

  setAiSettings(body: AiSettingsBody, run?: string): Promise<LiveState> {
    return this.change(async () => {
      const before = this.engine.config.triage;
      const keys = (['accept', 'fault'] as const).filter((k) => body[k] !== undefined && body[k] !== before?.[k]);
      if (keys.length === 0) return this.live;
      const audit = keys.map((k) => this.entry('clinical_lead', `set_${k}`, `${k}: ${before?.[k] ?? 'none'} -> ${body[k] ?? 'none'}`));
      await this.commit(() => this.engine.setTriage(Object.fromEntries(keys.map((k) => [k, body[k]]))), audit);
      return this.live;
    }, run);
  }

  setAuthority(body: AuthorityBody, run?: string): Promise<LiveState> {
    return this.change(async () => {
      const reason = writtenReason(body.reason);
      await this.commit(() => this.engine.setAuthority(body.to, 'clinical_lead', reason));
      return this.live;
    }, run);
  }

  /** What is known of a real patient after the decision. */
  truth(caseId: number): TriageTruth | null {
    const c = this.engine.caseById(caseId);
    if (!c.triage) return null;
    return { nurseLevel: c.triage.nurseKnown ? c.acuity : null, outcome: c.triage.outcome, critical: c.triage.critical };
  }

  private entry(actor: AuditEntry['actor'], action: string, detail: string): AuditEntry {
    return { at: minToIso(this.engine.nowMin), actor, action, detail };
  }

  private triageStep(caseId: number, act: () => EngineEvent[], run?: string): Promise<TriageStep> {
    return this.change(async () => {
      if (!this.engine.isHere(caseId)) throw new HttpError(404, 'That patient is not in the hospital.');
      let events: EngineEvent[] = [];
      await this.commit(() => (events = act()));
      for (const e of events) {
        if (e.kind !== 'triage' || e.caseId !== caseId) continue;
        // A silent AI stays silent, also about patients who are done.
        const note = e.note.ai?.shown ? e.note : { ...e.note, ai: null };
        return { done: true, note, truth: this.truth(caseId) };
      }
      return { done: false, warning: this.engine.triageQueue().find((t) => t.caseId === caseId)!.reading! };
    }, run);
  }

  // ---------- clock and beds ----------

  /** Somebody sits at the triage desk and a patient waits for them: the clock stands still until they have decided. */
  private get holding(): boolean {
    return this.hold && this.engine.config.triage?.mode === 'manual' && (this.engine.ed().atTriage ?? 0) > 0;
  }

  private advance(): EngineEvent[] {
    const until = Math.min(this.engine.nowMin + this.speed, this.endMin);
    if (this.engine.config.triage?.mode !== 'manual' || !this.hold) return this.engine.advanceTo(until);
    const events: EngineEvent[] = [];
    // Minute by minute, so that it stops in the minute in which a patient comes to the desk.
    while (this.engine.nowMin < until && !this.holding) events.push(...this.engine.advanceTo(this.engine.nowMin + 1));
    return events;
  }

  clock(body: ClockBody, run?: string, actor: AuditEntry['actor'] = 'bed_manager'): Promise<LiveState> {
    return this.change(async () => {
      const config = this.engine.config;
      const changes = (['mode', 'policy'] as const).filter((k) => body[k] !== undefined && body[k] !== config[k]);
      if (changes.length > 0) {
        const at = minToIso(this.engine.nowMin);
        const audit = changes.map((k) => ({ at, actor, action: `set_${k}`, detail: `${k}: ${config[k]} -> ${body[k]}` }));
        const patch = Object.fromEntries(changes.map((k) => [k, body[k]]));
        await this.commit(() => this.engine.setConfig(patch), audit);
      }
      this.speed = body.speed ?? this.speed;
      this.running = (body.running ?? this.running) && !this.ended;
      this.publish();
      return this.live;
    }, run);
  }

  decide(requestId: number, body: DecisionBody, run?: string, actor: AuditEntry['actor'] = 'bed_manager'): Promise<LiveState> {
    return this.change(async () => {
      const suggestion = this.engine.suggestions().find((s) => s.requestId === requestId);
      if (!suggestion) throw new HttpError(404, 'That request is no longer waiting.');
      const override = body.action === 'override';
      if (!override && suggestion.bedId !== body.bedId) throw new HttpError(409, 'The suggestion has changed.');
      const reason = override ? writtenReason(body.reason) : null;
      if (!this.model.beds.some((b) => b.id === body.bedId)) throw new HttpError(404, 'There is no such bed.');
      // Hard rules hold for people too.
      const reasons = this.engine.check(requestId, body.bedId);
      if (reasons.length > 0) throw new HttpError(409, 'That bed is not allowed for this patient.', reasons);
      await this.commit(() =>
        this.engine.decide({ requestId, bedId: body.bedId, decidedBy: actor, override, reason }));
      return this.live;
    }, run);
  }

  /** Where a patient may go right now. */
  moves(caseId: number): Promise<Omit<MoveOptions, 'patientCode'>> {
    return this.enqueue(async () => {
      if (!this.engine.isHere(caseId)) throw new HttpError(404, 'That patient is not in the hospital.');
      return this.engine.moveOptions(caseId);
    });
  }

  transfer(caseId: number, body: TransferBody, run?: string, actor: AuditEntry['actor'] = 'bed_manager'): Promise<LiveState> {
    return this.change(async () => {
      const reason = writtenReason(body.reason);
      if (!this.engine.isHere(caseId)) throw new HttpError(404, 'That patient is not in the hospital.');
      if (!this.model.beds.some((b) => b.id === body.bedId)) throw new HttpError(404, 'There is no such bed.');
      const { kind, why } = this.engine.moveOptions(caseId);
      if (kind === 'request') throw new HttpError(409, 'This patient is waiting for a bed. Decide on the bed request instead.');
      if (kind === 'none') throw new HttpError(409, why!);
      const reasons = this.engine.moveCheck(caseId, body.bedId);
      if (reasons.length > 0) throw new HttpError(409, 'That bed is not allowed for this patient.', reasons);
      await this.commit(() => this.engine.transfer({ caseId, bedId: body.bedId, decidedBy: actor, reason }));
      return this.live;
    }, run);
  }

  /** Starts the hospital again and lets the clock run. A second call while one is under way waits for the same one. */
  async reset(run?: string, actor: AuditEntry['actor'] = 'bed_manager'): Promise<LiveState> {
    // Here as well as in the queue: this one may join a restart that is already under way.
    this.expectRun(run);
    return this.startAgain(false, run, actor);
  }

  /** Waiting requests with their suggestions, in decision order. */
  requests(): Promise<Queued[]> {
    return this.enqueue(async () => {
      const pending = new Map(this.engine.pending().map((r) => [r.id, r]));
      return this.engine.suggestions().map((suggestion) => {
        const r = pending.get(suggestion.requestId)!;
        return { ...r, waitMin: this.engine.nowMin - r.requestedMin, targetMin: TARGET_WAIT_MIN[r.acuity], suggestion };
      });
    });
  }

  // ---------- internals ----------

  private startAgain(automatic: boolean, run?: string, actor: AuditEntry['actor'] = 'system'): Promise<LiveState> {
    this.resetting ??= this.takeTurn(async (giveUpMs) => {
      this.expectRun(run);
      return this.resetNow(automatic, giveUpMs, actor);
    })
      .catch((e: unknown) => {
        console.error(`could not start the hospital again: ${describe(e)}`);
        if (this.ended) {
          // A new countdown.
          this.restartsAt = null;
          this.publish();
        }
        if (e instanceof HttpError) throw e;
        throw new HttpError(503, isBusy(e)
          ? 'Another program is using the database, so the hospital was not started again. Nothing has changed.'
          : 'The database could not be written, so the hospital was not started again. Nothing has changed.');
      })
      .finally(() => {
        this.resetting = null;
      });
    return this.resetting;
  }

  /** Waits for its turn, but not longer than a reset may take: the write in front may be stuck behind another program. */
  private takeTurn<T>(job: (leftMs: number) => Promise<T>): Promise<T> {
    const until = Date.now() + RESET_GIVE_UP_MS;
    return new Promise((resolve, reject) => {
      let tooLate = false;
      const timer = setTimeout(() => {
        tooLate = true;
        reject(new BusyError('the write in front did not finish'));
      }, RESET_GIVE_UP_MS);
      this.enqueue(async () => {
        clearTimeout(timer);
        if (!tooLate) resolve(await job(until - Date.now()));
      }).catch((e: unknown) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  private async resetNow(automatic: boolean, giveUpMs: number, actor: AuditEntry['actor']): Promise<LiveState> {
    // While it waited for its turn the hospital may have been loaded again, or the server told to stop.
    if (automatic && (this.stopped || !this.ended)) {
      // Still at the start: that was the try before this one, whose answer never came. Its clock was to run.
      if (!this.stopped && this.engine.nowMin === LIVE_START_MIN) {
        this.running = true;
        this.publish();
      }
      return this.live;
    }
    const [from, to] = [this.engine.nowMin, LIVE_START_MIN].map(minToIso);
    const audit: AuditEntry = {
      at: to, actor, action: 'reset',
      detail: `clock: ${from} -> ${to}${automatic ? ' (automatic, the data had ended)' : ''}`,
    };
    let saved: Saved;
    try {
      // A person means whatever hospital there is. The countdown means this one: a second server may have been faster.
      saved = await this.store.reset!([audit], giveUpMs, automatic ? this.saved.revision : undefined);
    } catch (e) {
      if (isBusy(e)) throw e;
      if (e instanceof RevisionError) {
        this.running = false;
        await this.reload();
        return this.live;
      }
      // The answer to the commit may have been lost, so only the database knows whether it was done.
      saved = await this.store.load().catch(() => {
        this.stale = true;
        this.running = false;
        this.publish();
        throw new HttpError(503,
          'The database cannot be reached, so it is not known whether the hospital was started again. The clock is paused.');
      });
      if (saved.revision === this.saved.revision) throw e;
      if (saved.snapshot.nowMin !== LIVE_START_MIN) {
        this.running = false;
        this.adopt(saved);
        this.publish();
        throw new HttpError(409, OTHER_PROGRAM);
      }
    }
    this.adopt(saved, true);
    this.running = true;
    this.publish();
    return this.live;
  }

  /** A write is meant for the hospital that its sender saw, so it does not reach the one that came after it. */
  private change<T>(job: () => Promise<T>, run = this.run): Promise<T> {
    return this.enqueue(async () => {
      this.expectRun(run);
      return job();
    });
  }

  private expectRun(run: string | undefined): void {
    if (run === undefined || run === this.run) return;
    throw new HttpError(409, this.startedAgain
      ? 'The hospital was started again. Nothing was changed.'
      : 'The hospital was loaded again from the database. Nothing was changed.');
  }

  /** Runs jobs one after another, so no two of them ever see or change the engine at once. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      if (this.stale) await this.reload();
      return job();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  /** Changes the engine, writes the change, and only then shows it. */
  private async commit(change: () => EngineEvent[], audit: AuditEntry[] = []): Promise<void> {
    try {
      const events = change();
      const snapshot = this.engine.snapshot();
      const revision = await this.store.save(events, snapshot, audit, this.saved.revision);
      this.recent = remember(this.recent, events, snapshot.nowMin, this.model);
      this.saved = { ...this.saved, snapshot, recent: this.recent, revision };
    } catch (e) {
      // Refused before anything changed.
      if (e instanceof TriageError) throw new HttpError(409, e.message);
      if (e instanceof HttpError) throw e;
      console.error('could not save the hospital:', e);
      // The engine and the database differ now: take what the database holds and wait for a person to press play.
      this.running = false;
      await this.reload().catch(() => {});
      this.publish();
      if (e instanceof RevisionError && !this.stale) {
        throw new HttpError(409, OTHER_PROGRAM);
      }
      throw new HttpError(503, 'The database could not be written, so the clock is paused.');
    }
    this.publish();
  }

  /** Reads the database again: it may or may not have taken the failed write. */
  private async reload(): Promise<void> {
    let saved: Saved;
    try {
      saved = await this.store.load();
      this.stale = false;
    } catch {
      this.stale = true;
      this.adopt(this.saved);
      throw new HttpError(503, 'The database cannot be reached, so the clock is paused.');
    }
    this.adopt(saved);
    this.publish();
  }

  /** Takes over what the database holds. */
  private adopt(saved: Saved, startedAgain = false): void {
    if (saved.revision !== this.saved.revision) {
      this.currentRun = randomUUID();
      this.startedAgain = startedAgain;
    }
    this.saved = saved;
    const { model, cases, roster, snapshot, recent } = saved;
    this.engine = HospitalEngine.restore(model, cases, roster, snapshot);
    this.recent = recent;
    this.endMin = (Math.floor(cases.reduce((last, c) => Math.max(last, c.arrivalMin), 0) / DAY) + 1) * DAY;
  }

  private publish(): void {
    if (this.ended) this.running = false;
    this.restartsAt = this.ended ? this.restartsAt ?? Date.now() + this.restartAfterMs : null;
    this.live = this.build();
    for (const listener of this.listeners) listener();
  }

  private build(): LiveState {
    const { engine, model } = this;
    const now = engine.nowMin;
    const pending = engine.pending();
    const waitingCases = new Set(pending.map((r) => r.caseId));
    const beds: BedLive[] = engine.bedStates().map((b) => {
      const c = b.caseId === null ? null : engine.caseById(b.caseId);
      return {
        ...b, acuity: c === null ? null : engine.level(c.id), isolation: c?.isolation ?? null, sex: c?.sex ?? null,
        boarding: b.caseId !== null && waitingCases.has(b.caseId),
      };
    });
    const bedState = new Map(beds.map((b) => [b.bedId, b.status]));

    const departments: DeptLive[] = [];
    let inpatientBeds = 0;
    let inpatientOccupied = 0;
    for (const d of model.departments) {
      const own = model.beds.filter((b) => b.dept === d.code);
      if (own.length === 0) continue;
      const count = (status: BedLive['status']): number => own.filter((b) => bedState.get(b.id) === status).length;
      const occupied = count('occupied');
      const nurses = engine.nurses(d.code);
      departments.push({
        code: d.code, beds: own.length, occupied, cleaning: count('cleaning'), available: count('available'),
        nurses, nurseCapacity: nurses * (d.nurseRatio ?? 0),
        pending: pending.filter((r) => r.unit === d.code).length,
      });
      if (d.kind === 'inpatient') {
        inpatientBeds += own.length;
        inpatientOccupied += occupied;
      }
    }

    const { waits, admissions, discharges } = this.recent;
    const config = engine.config;
    return {
      nowIso: minToIso(now), nowMin: now, running: this.running, speed: this.speed,
      mode: config.mode, policy: config.policy, ended: this.ended, restartsAt: this.restartsAt, run: this.run,
      beds, departments, ed: engine.ed(),
      ...(config.triage ? {
        triage: { ...config.triage, hold: this.hold, holding: this.holding, raised: engine.raised(), silencedByWatch: this.recent.silenced ?? null },
      } : {}),
      kpis: {
        occupancy: inpatientBeds > 0 ? inpatientOccupied / inpatientBeds : 0,
        pending: pending.length,
        longestWaitMin: Math.max(0, ...pending.map((r) => now - r.requestedMin)),
        meanWait24hMin: waits.length > 0 ? waits.reduce((sum, w) => sum + w.waitMin, 0) / waits.length : null,
        ventilatorsInUse: engine.ventilatorsInUse(), ventilatorsTotal: VENTILATOR_COUNT,
        admissions24h: admissions.length, discharges24h: discharges.length,
      },
    };
  }
}

/** Message only, on one line. A refused connection can have just a code. */
function describe(e: unknown): string {
  return e instanceof Error ? e.message || (e as NodeJS.ErrnoException).code || e.name : String(e);
}

/** Adds the new events and drops what is older than 24 virtual hours. A new object, so saved copies stay. */
function remember(recent: Recent, events: EngineEvent[], now: number, model: HospitalModel): Recent {
  const inpatient = new Set(model.departments.filter((d) => d.kind === 'inpatient').map((d) => d.code));
  const wardBeds = new Set(model.beds.filter((b) => inpatient.has(b.dept)).map((b) => b.id));
  const waits = [...recent.waits];
  const admissions = [...recent.admissions];
  const discharges = [...recent.discharges];
  let { silenced } = recent;
  for (const e of events) {
    if (e.kind === 'ai') silenced = e.by === WATCH_ACTOR ? e.reason : null;
    else if (e.kind === 'assign') {
      waits.push({ t: e.t, waitMin: e.waitMin });
      // Coming from a ward bed is the next care phase, not a second admission.
      if (e.fromBedId === null || !wardBeds.has(e.fromBedId)) admissions.push(e.t);
    } else if (e.kind === 'discharge') discharges.push(e.t);
  }
  const fresh = (t: number): boolean => t > now - DAY;
  return { waits: waits.filter((w) => fresh(w.t)), admissions: admissions.filter(fresh), discharges: discharges.filter(fresh), ...(silenced === undefined ? {} : { silenced }) };
}

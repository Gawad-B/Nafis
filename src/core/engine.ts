// The hospital as a deterministic event simulation (design section 6). No I/O, no clock, no randomness:
// the same cases, roster and decisions always give the same events.
import type {
  BedState, BlockReason, CareCase, DeptCode, EngineConfig, EngineEvent, EngineSnapshot, HospitalModel,
  MoveOptions, NurseRoster, PendingRequest, Sex, Suggestion,
} from '../shared/types';
import { plan, suggest } from './assign/index';
import { bedCost, checkBed, indexModel, type AssignContext, type ModelIndex } from './assign/rules';
import { nursesOn } from './roster';
import { homeUnit } from './units';

export class DecisionError extends Error {
  reasons: BlockReason[];
  constructor(message: string, reasons: BlockReason[]) {
    super(message);
    this.name = 'DecisionError';
    this.reasons = reasons;
  }
}

// Events in the same minute run in this order: beds are freed before new patients compete for them.
const ORDER = { stayEnd: 0, edLeave: 0, bedReady: 1, shift: 2, arrive: 3, room: 4, edEnd: 5 } as const;

/** A future event. `id` is a case id, or a bed id for bedReady. */
interface Timer { t: number; kind: keyof typeof ORDER; id: number }

const before = (a: Timer, b: Timer): boolean => (a.t - b.t || ORDER[a.kind] - ORDER[b.kind] || a.id - b.id) < 0;

// A binary heap: the next event is always at the front.
function push(heap: Timer[], item: Timer): void {
  let i = heap.push(item) - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (!before(item, heap[parent])) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = item;
}

function pop(heap: Timer[]): Timer {
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length > 0) {
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && before(heap[child + 1], heap[child])) child++;
      if (!before(heap[child], last)) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
  }
  return top;
}

/** A patient who has arrived and not yet left. */
interface Patient {
  caseId: number;
  roomed: boolean;
  /** Emergency bay held, if any. */
  bayId: number | null;
  /** Inpatient bed held, if any, and the care phase it was given for. */
  bedId: number | null;
  bedPhase: number;
  /** Care phase of the latest bed request or stay. */
  phase: number;
  requestId: number | null;
}

interface SavedState {
  patients: Patient[];
  pending: PendingRequest[];
  beds: BedState[];
  heap: Timer[];
  nextRequestId: number;
  nextArrival: number;
}

const POLICIES = ['fcfs', 'priority', 'optimiser'];
const MODES = ['auto', 'manual'];

function validate(config: EngineConfig): EngineConfig {
  if (!POLICIES.includes(config.policy)) throw new Error(`unknown policy ${config.policy}`);
  if (!MODES.includes(config.mode)) throw new Error(`unknown mode ${config.mode}`);
  if (!Number.isInteger(config.cleaningMinutes) || config.cleaningMinutes < 0) {
    throw new Error('cleaningMinutes must be a whole number, 0 or more');
  }
  return { policy: config.policy, mode: config.mode, cleaningMinutes: config.cleaningMinutes };
}

export class HospitalEngine {
  private readonly model: HospitalModel;
  private readonly index: ModelIndex;
  private readonly roster: NurseRoster;
  private readonly cases: Map<number, CareCase>;
  private readonly arrivals: CareCase[];
  private readonly bayIds: number[];
  private cfg: EngineConfig;
  private now = 0;
  private beds = new Map<number, BedState>();
  private occupantSex = new Map<number, Sex>();
  private patients = new Map<number, Patient>();
  private requests = new Map<number, PendingRequest>();
  private heap: Timer[] = [];
  private nextRequestId = 1;
  private nextArrival = 0;
  /** Something changed that could allow a new assignment. */
  private dirty = false;
  private out: EngineEvent[] = [];
  private suggested: Suggestion[] | null = null;

  constructor(model: HospitalModel, cases: CareCase[], roster: NurseRoster, config: EngineConfig) {
    this.model = model;
    this.index = indexModel(model);
    this.roster = roster;
    this.cfg = validate(config);
    this.cases = new Map(cases.map((c) => [c.id, c]));
    this.arrivals = [...cases].sort((a, b) => a.arrivalMin - b.arrivalMin || a.id - b.id);
    this.bayIds = model.departments
      .filter((d) => d.kind === 'emergency')
      .flatMap((d) => this.index.deptBeds.get(d.code) ?? [])
      .sort((a, b) => a - b);
    for (const bedId of this.index.beds.keys()) {
      this.beds.set(bedId, { bedId, status: 'available', caseId: null, sinceMin: 0, cleaningUntilMin: null });
    }
    this.scheduleArrival();
    // Shifts change at 06:00, 14:00 and 22:00.
    push(this.heap, { t: 360, kind: 'shift', id: 0 });
  }

  static restore(model: HospitalModel, cases: CareCase[], roster: NurseRoster, snapshot: EngineSnapshot): HospitalEngine {
    const engine = new HospitalEngine(model, cases, roster, snapshot.config);
    const data = structuredClone(snapshot.data) as SavedState;
    engine.now = snapshot.nowMin;
    engine.patients = new Map(data.patients.map((p) => [p.caseId, p]));
    engine.requests = new Map(data.pending.map((r) => [r.id, r]));
    engine.beds = new Map(data.beds.map((b) => [b.bedId, b]));
    for (const b of data.beds) {
      if (b.status === 'occupied') engine.occupantSex.set(b.bedId, engine.caseById(b.caseId!).sex);
    }
    engine.heap = data.heap;
    engine.nextRequestId = data.nextRequestId;
    engine.nextArrival = data.nextArrival;
    return engine;
  }

  snapshot(): EngineSnapshot {
    const data: SavedState = {
      patients: [...this.patients.values()],
      pending: [...this.requests.values()],
      beds: [...this.beds.values()],
      heap: this.heap,
      nextRequestId: this.nextRequestId,
      nextArrival: this.nextArrival,
    };
    return { version: 1, nowMin: this.now, config: { ...this.cfg }, data: structuredClone(data) };
  }

  get nowMin(): number {
    return this.now;
  }

  get config(): EngineConfig {
    return { ...this.cfg };
  }

  /** The timeline has run out: every case has arrived and every one of them has left. */
  get ended(): boolean {
    return this.nextArrival >= this.arrivals.length && this.patients.size === 0;
  }

  setConfig(patch: Partial<EngineConfig>): EngineEvent[] {
    const next = validate({ ...this.cfg, ...patch });
    if (next.mode !== this.cfg.mode || next.policy !== this.cfg.policy) this.dirty = true;
    this.cfg = next;
    return this.run(this.now);
  }

  advanceTo(min: number): EngineEvent[] {
    if (!Number.isFinite(min)) throw new Error('advanceTo needs a finite minute');
    return this.run(Math.floor(min));
  }

  pending(): PendingRequest[] {
    return [...this.requests.values()].sort((a, b) => a.id - b.id).map((r) => ({ ...r }));
  }

  /** Worked out once per state: the queue, every decision and every patient's options ask for it. */
  suggestions(): Suggestion[] {
    return (this.suggested ??= suggest(this.context(), this.cfg.policy));
  }

  check(requestId: number, bedId: number): BlockReason[] {
    return checkBed(this.context(), this.request(requestId), bedId);
  }

  decide(d: { requestId: number; bedId: number; decidedBy: string; override: boolean; reason: string | null }): EngineEvent[] {
    const req = this.request(d.requestId);
    const reasons = this.check(d.requestId, d.bedId);
    if (reasons.length > 0) throw new DecisionError(`bed ${d.bedId} is not allowed: ${reasons.join(', ')}`, reasons);
    this.assign(req, d.bedId, d.override ? 'manual' : this.cfg.policy, d.decidedBy, d.override, d.reason);
    return this.run(this.now);
  }

  /** Arrived and not yet left. */
  isHere(caseId: number): boolean {
    return this.patients.has(caseId);
  }

  /** The rules a move by hand would break: the queue's own check for a waiting patient, a transfer for a settled one. */
  moveCheck(caseId: number, bedId: number): BlockReason[] {
    const patient = this.present(caseId);
    if (patient.requestId !== null) return this.check(patient.requestId, bedId);
    return checkBed(this.context(), this.settled(patient), bedId, true);
  }

  moveOptions(caseId: number): Omit<MoveOptions, 'patientCode'> {
    const patient = this.present(caseId);
    const why = whyNotMovable(patient);
    if (why !== null) {
      return { caseId, kind: 'none', requestId: null, fromBedId: patient.bayId, unit: null, suggestedBedId: null, why, beds: [] };
    }
    const waiting = patient.requestId === null ? null : this.request(patient.requestId);
    const req = waiting ?? this.settled(patient);
    const ctx = this.context();
    const beds: MoveOptions['beds'] = [];
    for (const { id, dept } of this.index.beds.values()) {
      if (this.index.kind.get(dept) !== 'inpatient' || id === req.fromBedId) continue;
      const reasons = checkBed(ctx, req, id, waiting === null);
      beds.push({ bedId: id, reasons, cost: reasons.length === 0 ? bedCost(ctx, req, id) : null });
    }
    const suggestion = waiting && this.suggestions().find((s) => s.requestId === waiting.id);
    return {
      caseId, kind: waiting ? 'request' : 'transfer', requestId: waiting?.id ?? null, fromBedId: req.fromBedId,
      unit: req.unit, suggestedBedId: suggestion?.bedId ?? null, why: null, beds,
    };
  }

  /** Moves a settled patient to another bed. The care phase and its end time stay as they are. */
  transfer(d: { caseId: number; bedId: number; decidedBy: string; reason: string }): EngineEvent[] {
    const patient = this.present(d.caseId);
    const { unit, fromBedId } = this.settled(patient);
    const reasons = this.moveCheck(d.caseId, d.bedId);
    if (reasons.length > 0) throw new DecisionError(`bed ${d.bedId} is not allowed: ${reasons.join(', ')}`, reasons);
    this.out.push({
      t: this.now, kind: 'transfer', caseId: d.caseId, unit, bedId: d.bedId, fromBedId: fromBedId!,
      offUnit: this.index.beds.get(d.bedId)!.dept !== unit, decidedBy: d.decidedBy, reason: d.reason,
    });
    patient.bedId = d.bedId;
    this.setBed(d.bedId, 'occupied', d.caseId);
    this.startCleaning(fromBedId!);
    return this.run(this.now);
  }

  bedStates(): BedState[] {
    return [...this.beds.values()].map((b) => ({ ...b }));
  }

  ed(): { waiting: number; inBays: number; hallway: number; boarding: number } {
    const patients = [...this.patients.values()];
    return {
      waiting: patients.filter((p) => !p.roomed).length,
      inBays: patients.filter((p) => p.bayId !== null).length,
      hallway: patients.filter(inHallway).length,
      boarding: [...this.requests.values()].filter((r) => this.index.kind.get(r.fromDept) === 'emergency').length,
    };
  }

  caseById(id: number): CareCase {
    const found = this.cases.get(id);
    if (!found) throw new Error(`unknown case ${id}`);
    return found;
  }

  nurses(dept: DeptCode): number {
    return nursesOn(this.roster, dept, this.now);
  }

  ventilatorsInUse(): number {
    return [...this.patients.values()]
      .filter((p) => p.bedId !== null && p.bedPhase === 0 && this.caseById(p.caseId).needsVentilator).length;
  }

  // ---------- internals ----------

  private request(id: number): PendingRequest {
    const req = this.requests.get(id);
    if (!req) throw new DecisionError(`no pending request ${id}`, []);
    return req;
  }

  private present(caseId: number): Patient {
    const patient = this.patients.get(caseId);
    if (!patient) throw new DecisionError(`case ${caseId} is not in the hospital`, []);
    return patient;
  }

  /** A settled patient in the shape the rules read: their current care phase asks for the unit. */
  private settled(patient: Patient): PendingRequest {
    const why = patient.requestId !== null ? 'The patient is waiting for a bed.' : whyNotMovable(patient);
    if (why !== null) throw new DecisionError(why, []);
    const c = this.caseById(patient.caseId);
    return {
      id: 0, caseId: c.id, requestedMin: this.now, unit: homeUnit(c.phases[patient.bedPhase].unit, c.isolation),
      isolation: c.isolation, sex: c.sex, acuity: c.acuity,
      fromBedId: patient.bedId, fromDept: this.index.beds.get(patient.bedId!)!.dept,
    };
  }

  private context(): AssignContext {
    const nurseCapacity = new Map<DeptCode, number>();
    for (const d of this.model.departments) {
      if (d.kind === 'inpatient') nurseCapacity.set(d.code, this.nurses(d.code) * (d.nurseRatio ?? 0));
    }
    return {
      nowMin: this.now, model: this.model, index: this.index, beds: this.beds,
      occupantSex: this.occupantSex, nurseCapacity, pending: this.pending(),
    };
  }

  /** Handles every event up to `until`, planning once when a minute is complete. */
  private run(until: number): EngineEvent[] {
    this.suggested = null;
    for (;;) {
      const next = this.heap[0];
      if (this.dirty && (!next || next.t > this.now)) {
        this.plan();
        continue;
      }
      if (!next || next.t > until) break;
      this.now = next.t;
      this.handle(pop(this.heap));
    }
    this.now = Math.max(this.now, until);
    const events = this.out;
    this.out = [];
    return events;
  }

  private plan(): void {
    this.dirty = false;
    if (this.cfg.mode !== 'auto' || this.requests.size === 0) return;
    // Cheap exit: a full hospital has nothing to decide.
    const hasFreeBed = [...this.beds.values()].some(
      (b) => b.status === 'available' && this.index.kind.get(this.index.beds.get(b.bedId)!.dept) === 'inpatient',
    );
    if (!hasFreeBed) return;
    for (const { req, bedId } of plan(this.context(), this.cfg.policy)) {
      // The live request, not the planned copy: its bay may have changed during this loop.
      if (bedId !== null) this.assign(this.requests.get(req.id)!, bedId, this.cfg.policy, 'system', false, null);
    }
  }

  private handle({ kind, id }: Timer): void {
    if (kind === 'shift') {
      this.dirty = true;
      push(this.heap, { t: this.now + 480, kind: 'shift', id: 0 });
    } else if (kind === 'bedReady') {
      this.setBed(id, 'available', null);
      this.out.push({ t: this.now, kind: 'bed_ready', bedId: id });
      this.dirty = true;
    } else if (kind === 'arrive') {
      this.arrive(id);
    } else {
      // A patient who already left (discharged while waiting) has no patient record.
      const patient = this.patients.get(id);
      if (!patient) return;
      if (kind === 'room') this.room(patient);
      else if (kind === 'edLeave') this.leaveEd(patient);
      else if (kind === 'edEnd') this.endEd(patient);
      else this.endStay(patient);
    }
  }

  private scheduleArrival(): void {
    const next = this.arrivals[this.nextArrival];
    if (next) push(this.heap, { t: next.arrivalMin, kind: 'arrive', id: next.id });
  }

  private arrive(caseId: number): void {
    this.patients.set(caseId, { caseId, roomed: false, bayId: null, bedId: null, bedPhase: 0, phase: 0, requestId: null });
    this.out.push({ t: this.now, kind: 'ed_arrive', caseId });
    push(this.heap, { t: Math.max(this.now, this.caseById(caseId).roomedMin), kind: 'room', id: caseId });
    this.nextArrival++;
    this.scheduleArrival();
  }

  private room(patient: Patient): void {
    const c = this.caseById(patient.caseId);
    patient.roomed = true;
    const bayId = this.bayIds.find((id) => this.beds.get(id)!.status === 'available') ?? null;
    if (bayId !== null) this.takeBay(patient, bayId);
    else this.out.push({ t: this.now, kind: 'ed_roomed', caseId: c.id, bedId: null });
    const t = Math.max(this.now, c.edEndMin);
    // Someone going home frees a bay, so that runs early in its minute; someone due at once runs after rooming.
    const kind = c.phases.length === 0 && t > this.now ? 'edLeave' : 'edEnd';
    push(this.heap, { t, kind, id: c.id });
  }

  private takeBay(patient: Patient, bayId: number): void {
    patient.bayId = bayId;
    this.setBed(bayId, 'occupied', patient.caseId);
    const req = patient.requestId === null ? undefined : this.requests.get(patient.requestId);
    if (req) req.fromBedId = bayId;
    this.out.push({ t: this.now, kind: 'ed_roomed', caseId: patient.caseId, bedId: bayId });
  }

  /** A freed bay goes straight to the most urgent, then longest waiting, patient in the hallway. */
  private releaseBay(bayId: number): void {
    this.setBed(bayId, 'available', null);
    const next = [...this.patients.values()].filter(inHallway).sort((a, b) => {
      const x = this.caseById(a.caseId);
      const y = this.caseById(b.caseId);
      return x.acuity - y.acuity || x.roomedMin - y.roomedMin || x.id - y.id;
    })[0];
    if (next) this.takeBay(next, bayId);
  }

  private endEd(patient: Patient): void {
    if (this.caseById(patient.caseId).phases.length === 0) this.leaveEd(patient);
    else this.requestBed(patient, 0, patient.bayId, 'ER');
  }

  private leaveEd(patient: Patient): void {
    this.out.push({ t: this.now, kind: 'ed_leave', caseId: patient.caseId, bedId: patient.bayId });
    this.patients.delete(patient.caseId);
    if (patient.bayId !== null) this.releaseBay(patient.bayId);
  }

  private requestBed(patient: Patient, phase: number, fromBedId: number | null, fromDept: DeptCode): void {
    const c = this.caseById(patient.caseId);
    const request: PendingRequest = {
      id: this.nextRequestId++, caseId: c.id, requestedMin: this.now,
      unit: homeUnit(c.phases[phase].unit, c.isolation), isolation: c.isolation, sex: c.sex, acuity: c.acuity,
      fromBedId, fromDept,
    };
    patient.phase = phase;
    patient.requestId = request.id;
    this.requests.set(request.id, request);
    this.out.push({ t: this.now, kind: 'request', request: { ...request } });
    // A later phase is timed from its request: recovery goes on while the patient waits.
    if (phase > 0) push(this.heap, { t: this.now + c.phases[phase].minutes, kind: 'stayEnd', id: c.id });
    this.dirty = true;
  }

  private assign(
    req: PendingRequest, bedId: number, method: EngineConfig['policy'] | 'manual',
    decidedBy: string, override: boolean, reason: string | null,
  ): void {
    const patient = this.patients.get(req.caseId)!;
    const from = req.fromBedId;
    const dept = this.index.beds.get(bedId)!.dept;
    this.out.push({
      t: this.now, kind: 'assign', requestId: req.id, caseId: req.caseId, unit: req.unit, bedId, fromBedId: from,
      offUnit: dept !== req.unit, waitMin: this.now - req.requestedMin, method, decidedBy, override, reason,
    });
    this.requests.delete(req.id);
    const fromBay = patient.bayId;
    const fromInpatient = patient.bedId;
    Object.assign(patient, { requestId: null, bayId: null, bedId, bedPhase: patient.phase });
    this.setBed(bedId, 'occupied', req.caseId);
    if (fromBay !== null) this.releaseBay(fromBay);
    if (fromInpatient !== null) this.startCleaning(fromInpatient);
    if (patient.phase === 0) {
      push(this.heap, { t: this.now + this.caseById(req.caseId).phases[0].minutes, kind: 'stayEnd', id: req.caseId });
    }
  }

  private endStay(patient: Patient): void {
    const c = this.caseById(patient.caseId);
    const bedId = patient.bedId!;
    // Still waiting for the next bed when the stay ends: they go home from the one they hold.
    if (patient.requestId === null && patient.phase + 1 < c.phases.length) {
      this.requestBed(patient, patient.phase + 1, bedId, this.index.beds.get(bedId)!.dept);
      return;
    }
    if (patient.requestId !== null) this.requests.delete(patient.requestId);
    this.patients.delete(c.id);
    this.out.push({ t: this.now, kind: 'discharge', caseId: c.id, bedId });
    this.startCleaning(bedId);
  }

  private startCleaning(bedId: number): void {
    const untilMin = this.now + this.cfg.cleaningMinutes;
    this.setBed(bedId, 'cleaning', null, untilMin);
    push(this.heap, { t: untilMin, kind: 'bedReady', id: bedId });
    this.out.push({ t: this.now, kind: 'cleaning', bedId, untilMin });
    // The department has one patient fewer, so its nurses can take another.
    this.dirty = true;
  }

  private setBed(bedId: number, status: BedState['status'], caseId: number | null, cleaningUntilMin: number | null = null): void {
    // A new object each time, so copies handed out earlier never change.
    this.beds.set(bedId, { bedId, status, caseId, sinceMin: this.now, cleaningUntilMin });
    if (caseId === null) this.occupantSex.delete(bedId);
    else this.occupantSex.set(bedId, this.caseById(caseId).sex);
  }
}

/** Why the bed manager has nothing to move; null when the patient waits for a bed or is settled in one. */
function whyNotMovable(p: Patient): string | null {
  if (p.requestId !== null || p.bedId !== null) return null;
  if (!p.roomed) return 'The patient is in the waiting room and has not been seen yet.';
  const place = p.bayId === null ? 'in the emergency hallway' : 'in an emergency bay';
  return `The patient is being treated ${place} and no bed has been requested.`;
}

function inHallway(p: Patient): boolean {
  return p.roomed && p.bayId === null && p.bedId === null;
}

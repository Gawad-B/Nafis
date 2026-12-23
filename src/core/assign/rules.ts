// Hard rules, priority score and bed cost (design section 5). Every method and every human override goes through here.
import type {
  Bed, BedState, BlockReason, CostParts, Department, DeptCode, HospitalModel, PendingRequest, Room, ScoreParts, Sex,
} from '../../shared/types';
import { deptDistance } from '../building';
import { TARGET_WAIT_MIN, UNIT_OPTIONS } from '../units';

export interface ModelIndex {
  beds: Map<number, Bed>;
  rooms: Map<number, Room>;
  /** Bed ids per room id and per department, ascending. */
  roomBeds: Map<number, number[]>;
  deptBeds: Map<DeptCode, number[]>;
  kind: Map<DeptCode, Department['kind']>;
}

export interface AssignContext {
  nowMin: number;
  model: HospitalModel;
  index: ModelIndex;
  beds: Map<number, BedState>;
  /** Sex of the occupant, by bed id. */
  occupantSex: Map<number, Sex>;
  /** Patients each department may hold right now. */
  nurseCapacity: Map<DeptCode, number>;
  pending: PendingRequest[];
  /** Cache of occupied beds per department, filled on first use; occupy() clears it. */
  occupied?: Map<DeptCode, number>;
  /** Cache of feasibleBeds per kind of patient (see alike), filled on first use; occupy() clears it. */
  feasible?: Map<string, number[]>;
}

export function indexModel(model: HospitalModel): ModelIndex {
  const index: ModelIndex = {
    beds: new Map(), rooms: new Map(model.rooms.map((r) => [r.id, r])), roomBeds: new Map(), deptBeds: new Map(),
    kind: new Map(model.departments.map((d) => [d.code, d.kind])),
  };
  for (const bed of [...model.beds].sort((a, b) => a.id - b.id)) {
    index.beds.set(bed.id, bed);
    index.roomBeds.set(bed.roomId, [...(index.roomBeds.get(bed.roomId) ?? []), bed.id]);
    index.deptBeds.set(bed.dept, [...(index.deptBeds.get(bed.dept) ?? []), bed.id]);
  }
  return index;
}

/** Occupied beds of a department. Counted once, because the rules ask for it for every patient and bed. */
export function occupiedIn(ctx: AssignContext, dept: DeptCode): number {
  if (!ctx.occupied) {
    ctx.occupied = new Map();
    for (const bed of ctx.beds.values()) {
      if (bed.status !== 'occupied') continue;
      const code = ctx.index.beds.get(bed.bedId)!.dept;
      ctx.occupied.set(code, (ctx.occupied.get(code) ?? 0) + 1);
    }
  }
  return ctx.occupied.get(dept) ?? 0;
}

/**
 * Every rule the move would break; an empty list means it is allowed. `transfer`: the bed manager moves a settled
 * patient, who may then also change beds inside the department.
 */
export function checkBed(ctx: AssignContext, req: PendingRequest, bedId: number, transfer = false): BlockReason[] {
  const bed = ctx.index.beds.get(bedId);
  if (!bed) return ['bed_unavailable'];
  const room = ctx.index.rooms.get(bed.roomId)!;
  const roomBeds = ctx.index.roomBeds.get(bed.roomId)!;
  const reasons: BlockReason[] = [];

  if (ctx.beds.get(bedId)?.status !== 'available') reasons.push('bed_unavailable');

  // Emergency bays appear in no unit's list, so they can never be assigned.
  const sameInpatientDept = ctx.index.kind.get(req.fromDept) === 'inpatient' && req.fromBedId !== null && bed.dept === req.fromDept;
  if (!UNIT_OPTIONS[req.unit].includes(bed.dept) || (sameInpatientDept && !transfer)) reasons.push('unit_not_allowed');

  if (req.isolation === 'airborne' && room.type !== 'aiir') reasons.push('needs_aiir');
  if (req.isolation === 'contact' && roomBeds.length > 1) reasons.push('needs_single');

  if (roomBeds.some((id) => id !== bedId && ctx.occupantSex.has(id) && ctx.occupantSex.get(id) !== req.sex)) {
    reasons.push('sex_mismatch');
  }

  // Someone who stays in the department adds no patient, so this holds even when it is already over its limit.
  const staysInDept = transfer && sameInpatientDept;
  if (!staysInDept && occupiedIn(ctx, bed.dept) + 1 > (ctx.nurseCapacity.get(bed.dept) ?? 0)) reasons.push('nurse_capacity');
  return reasons;
}

const ACUITY_WEIGHT = { 1: 1, 2: 0.75, 3: 0.5, 4: 0.25, 5: 0 } as const;

/** 0..100: 50 for acuity, 35 for waiting against the target, 15 for context. */
export function scoreRequest(ctx: AssignContext, req: PendingRequest): ScoreParts {
  const acuity = 50 * ACUITY_WEIGHT[req.acuity];
  const wait = 35 * Math.min(1, Math.max(0, ctx.nowMin - req.requestedMin) / TARGET_WAIT_MIN[req.acuity]);
  // Moving this patient would free an ICU bed that somebody is waiting for.
  const blocksIcu = req.fromDept === 'ICU' && ctx.pending.some((p) => p.id !== req.id && p.unit === 'ICU');
  const context = 15 * (blocksIcu ? 1 : req.isolation === 'airborne' ? 0.5 : 0);
  return { acuity, wait, context, total: acuity + wait + context };
}

/** Points for using this bed: lower is better. */
export function bedCost(ctx: AssignContext, req: PendingRequest, bedId: number): CostParts {
  const bed = ctx.index.beds.get(bedId)!;
  const room = ctx.index.rooms.get(bed.roomId)!;
  const isSingle = ctx.index.roomBeds.get(bed.roomId)!.length === 1;
  const offUnit = bed.dept === req.unit ? 0 : 30;
  const aiir = room.type === 'aiir' && req.isolation !== 'airborne' ? 25 : 0;
  const single = isSingle && room.type !== 'aiir' && req.isolation === 'none' && bed.dept !== 'ICU' ? 8 : 0;
  const distance = 0.1 * deptDistance(ctx.model, req.fromDept, bed.dept);
  return { offUnit, aiir, single, distance, total: offUnit + aiir + single + distance };
}

/** Patients with the same key have the same allowed beds, blocked beds and bed costs: only their scores differ. */
export const alike = (r: PendingRequest): string =>
  `${r.unit} ${r.isolation} ${r.sex} ${r.fromDept} ${r.fromBedId === null}`;

/** Available beds that pass every rule: home unit first, then the unit's other departments, then by bed id. */
export function feasibleBeds(ctx: AssignContext, req: PendingRequest): readonly number[] {
  ctx.feasible ??= new Map();
  const known = ctx.feasible.get(alike(req));
  if (known) return known;
  const found: number[] = [];
  for (const dept of UNIT_OPTIONS[req.unit]) {
    for (const id of ctx.index.deptBeds.get(dept) ?? []) {
      if (ctx.beds.get(id)?.status === 'available' && checkBed(ctx, req, id).length === 0) found.push(id);
    }
  }
  ctx.feasible.set(alike(req), found);
  return found;
}

/** A copy that a method may fill in without touching the real hospital. */
export function copyContext(ctx: AssignContext): AssignContext {
  return { ...ctx, beds: new Map(ctx.beds), occupantSex: new Map(ctx.occupantSex), occupied: undefined, feasible: undefined };
}

/** Records a planned move in a copy, so that later placements see it. */
export function occupy(ctx: AssignContext, req: PendingRequest, bedId: number): void {
  const from = req.fromBedId;
  if (from !== null) {
    // An inpatient bed left behind must be cleaned first; a bay is free at once.
    const inpatient = ctx.index.kind.get(req.fromDept) === 'inpatient';
    ctx.beds.set(from, { ...ctx.beds.get(from)!, status: inpatient ? 'cleaning' : 'available', caseId: null });
    ctx.occupantSex.delete(from);
  }
  ctx.beds.set(bedId, { ...ctx.beds.get(bedId)!, status: 'occupied', caseId: req.caseId });
  ctx.occupantSex.set(bedId, req.sex);
  ctx.occupied = undefined;
  ctx.feasible = undefined;
}

/** One method decision, in the order the method made it. bedId null: keep waiting. */
export interface Placement { req: PendingRequest; bedId: number | null }

export type Scores = Map<number, ScoreParts>;

/** Ties always end on the request id, so a run can be repeated exactly. */
export const byWait = (a: PendingRequest, b: PendingRequest): number => a.requestedMin - b.requestedMin || a.id - b.id;
export const byScore = (scores: Scores) => (a: PendingRequest, b: PendingRequest): number =>
  scores.get(b.id)!.total - scores.get(a.id)!.total || byWait(a, b);

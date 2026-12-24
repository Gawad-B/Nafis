// The rules of moving a patient that need no screen: the states of a move, which beds are offered and
// in what words, what is sent to the server, when the picture has gone out of date, and the way a bed
// is rolled from one room to another. Tested in tests/scene.test.ts.
import { BED_SIZE, bedHead } from '../../core/building';
import type {
  BlockReason, DecisionBody, DeptCode, HospitalModel, LiveState, MoveOptions, RequestView, TransferBody,
} from '../../shared/types';
import { blockWords, costSummary } from '../pages/core/helpers';
import { CORRIDOR, bedPosition, coreGaps, slotOfDept } from './geometry';
import { reasonOk } from './reason';

// Kept here as well: the move panel takes it with the other rules of a move.
export { reasonOk };

// ---------- The states of a move ----------

export type MoveState =
  | { at: 'idle' }
  | { at: 'loading'; caseId: number; target: number | null }
  | { at: 'choosing'; options: MoveOptions; notice: string | null }
  | { at: 'confirm'; options: MoveOptions; bedId: number; notice: string | null }
  | { at: 'sending'; options: MoveOptions; bedId: number };

export type MoveEvent =
  | { type: 'begin'; caseId: number }
  | { type: 'loaded'; options: MoveOptions; notice?: string }
  | { type: 'live'; live: LiveState }
  | { type: 'pick'; bedId: number }
  | { type: 'back' }
  | { type: 'send' }
  | { type: 'refused' }
  | { type: 'rejected'; notice: string }
  | { type: 'cancel' }
  | { type: 'done' }
  | { type: 'restarted' };

export const IDLE: MoveState = { at: 'idle' };

export const allowedBed = (options: MoveOptions, bedId: number) =>
  options.beds.find((b) => b.bedId === bedId && b.reasons.length === 0);

/** Every change of a move goes through here. An event that does not fit the state changes nothing. */
export function reduceMove(state: MoveState, event: MoveEvent): MoveState {
  switch (event.type) {
    case 'begin':
      return state.at === 'sending' ? state : { at: 'loading', caseId: event.caseId, target: null };
    case 'loaded': {
      const { options, notice } = event;
      if (state.at === 'idle' || state.at === 'sending') return state;
      if (state.at !== 'loading') return state.options.caseId === options.caseId ? withOptions(state, options, notice) : state;
      if (state.caseId !== options.caseId) return state;
      // A bed dropped on before the options arrived goes straight to the confirm card, or says why it cannot.
      if (state.target === null) return { at: 'choosing', options, notice: notice ?? null };
      return allowedBed(options, state.target)
        ? { at: 'confirm', options, bedId: state.target, notice: notice ?? null }
        : { at: 'choosing', options, notice: notice ?? refusedBed(options, state.target) };
    }
    case 'live':
      return state.at === 'choosing' || state.at === 'confirm' ? withOptions(state, withLive(state.options, event.live)) : state;
    case 'pick': {
      if (state.at === 'loading') return { ...state, target: event.bedId };
      if (state.at !== 'choosing' && state.at !== 'confirm') return state;
      if (allowedBed(state.options, event.bedId)) return { at: 'confirm', options: state.options, bedId: event.bedId, notice: null };
      const notice = refusedBed(state.options, event.bedId, state.at === 'confirm' ? 'The other bed' : undefined);
      return notice === null ? state : { ...state, notice };
    }
    case 'back':
      return state.at === 'confirm' ? { at: 'choosing', options: state.options, notice: null } : state;
    case 'send':
      // Only a confirmed choice can be sent, so a second click finds nothing to send.
      return state.at === 'confirm' ? { at: 'sending', options: state.options, bedId: state.bedId } : state;
    case 'rejected':
      // The server did not accept what was written: the same card stays, with its words.
      return state.at === 'sending' ? { at: 'confirm', options: state.options, bedId: state.bedId, notice: event.notice } : state;
    case 'refused':
      // The options are loaded again for the same patient, and the same bed if it is still allowed.
      return state.at === 'sending' ? { at: 'loading', caseId: state.options.caseId, target: state.bedId } : state;
    case 'cancel':
      return state.at === 'sending' ? state : IDLE;
    case 'done':
    case 'restarted':
      return IDLE;
  }
}

/** Newer options under an open move. A card stays, with what was written in it, for as long as its bed is allowed. */
function withOptions(state: Extract<MoveState, { at: 'choosing' | 'confirm' }>, options: MoveOptions, said?: string): MoveState {
  if (options === state.options && said === undefined) return state;
  const old = state.options;
  // Somebody else moved the patient. A waiting patient who only changed places in the emergency department still waits.
  if (options.fromBedId !== old.fromBedId && (options.kind !== 'request' || options.requestId !== old.requestId)) {
    const place = old.fromBedId === null ? 'the emergency hallway' : 'that bed';
    return { at: 'choosing', options, notice: said ?? `${options.patientCode} is no longer in ${place}.` };
  }
  if (state.at === 'choosing') return { at: 'choosing', options, notice: said ?? state.notice };
  const { bedId } = state;
  if (!allowedBed(options, bedId)) return { at: 'choosing', options, notice: said ?? lostBed(options, bedId) };
  const [before, now] = [needsReason(old, bedId), needsReason(options, bedId)];
  let notice = said ?? state.notice;
  if (now && !before) {
    notice = options.kind === 'request'
      ? 'The suggested bed has changed. To use this bed all the same, write a reason.'
      : `${options.patientCode} is no longer waiting for a bed. To use this bed all the same, write a reason.`;
  } else if (before && !now) notice = 'This is now the suggested bed, so it needs no reason.';
  return { at: 'confirm', options, bedId, notice };
}

/** Why a bed that was chosen a moment ago cannot be had any more. */
function lostBed(options: MoveOptions, bedId: number): string | null {
  const bed = options.beds.find((b) => b.bedId === bedId);
  // Without a list the panel itself says why nobody can be moved.
  if (!bed) return null;
  return bed.reasons.includes('bed_unavailable') ? 'That bed has just been taken.' : `That bed can no longer be used. ${whyNot(bed.reasons)}`;
}

/** The words for a bed that was tapped or dropped on in vain; null for the patient's own bed. */
function refusedBed(options: MoveOptions, bedId: number, which?: string): string | null {
  if (options.kind === 'none' || bedId === options.fromBedId) return null;
  // The list leaves out the emergency bays, which belong to no unit.
  return whyNot(options.beds.find((b) => b.bedId === bedId)?.reasons ?? ['unit_not_allowed'], which);
}

// ---------- What is offered ----------

export interface BedChoice {
  bedId: number;
  dept: DeptCode;
  code: string;
  suggested: boolean;
  /** Points of drawback; less is better. */
  cost: number;
  words: string;
}

/** The beds that can take the patient: the suggested one first, then cheapest first. */
export function allowedChoices(options: MoveOptions, model: HospitalModel): BedChoice[] {
  const beds = new Map(model.beds.map((b) => [b.id, b]));
  return options.beds
    .flatMap((b) => {
      const bed = beds.get(b.bedId);
      if (!bed || !b.cost || b.reasons.length > 0) return [];
      const suggested = b.bedId === options.suggestedBedId;
      return [{ bedId: b.bedId, dept: bed.dept, code: bed.code, suggested, cost: b.cost.total, words: costSummary(b.cost) }];
    })
    .sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.cost - b.cost || a.code.localeCompare(b.code));
}

/** The same beds under their departments, the department with the best bed first. */
export function byDepartment<T extends { dept: DeptCode }>(beds: T[]): { dept: DeptCode; beds: T[] }[] {
  const groups = new Map<DeptCode, T[]>();
  for (const bed of beds) {
    const group = groups.get(bed.dept);
    if (group) group.push(bed);
    else groups.set(bed.dept, [bed]);
  }
  return [...groups].map(([dept, own]) => ({ dept, beds: own }));
}

/** How many allowed beds each floor has, for the floor buttons. */
export function floorCounts(options: MoveOptions, model: HospitalModel, floors: number): number[] {
  const counts = new Array<number>(floors).fill(0);
  const beds = new Map(model.beds.map((b) => [b.id, b]));
  for (const b of options.beds) {
    const bed = beds.get(b.bedId);
    if (bed && b.reasons.length === 0) counts[bedPosition(model, bed).floor] += 1;
  }
  return counts;
}

/** Why a bed cannot take this patient, in the words of the bed queue page. */
export const whyNot = (reasons: BlockReason[], which = 'This bed') => `${which} is ${reasons.map(blockWords).join('; and it is ')}.`;

export const oldBedWords = (dept: DeptCode) =>
  dept === 'ER' ? 'The emergency bay is free at once.' : 'The old bed is then cleaned for 60 minutes.';

// ---------- What is sent ----------

/** Only the suggested bed of a waiting patient needs no written reason. */
export const needsReason = (options: MoveOptions, bedId: number) =>
  !(options.kind === 'request' && bedId === options.suggestedBedId);

export function moveRequest(options: MoveOptions, bedId: number, reason: string):
  { path: string; body: DecisionBody | TransferBody } | null {
  if (options.kind === 'none' || !allowedBed(options, bedId)) return null;
  const written = reason.trim();
  if (needsReason(options, bedId) && !reasonOk(reason)) return null;
  if (options.kind === 'transfer') return { path: `/api/patients/${options.caseId}/transfer`, body: { bedId, reason: written } };
  const body: DecisionBody = needsReason(options, bedId)
    ? { action: 'override', bedId, reason: written }
    : { action: 'accept', bedId };
  return { path: `/api/requests/${options.requestId}/decision`, body };
}

/** What to tell the person when the server says no (or does not answer). */
export function refusalWords(status: number, message: string, reasons?: BlockReason[]): string {
  if (status === 403) return 'Only the bed manager or the clinical lead can move patients. Switch the demo role at the top to Bed manager or Clinical lead.';
  const why = reasons?.length ? ` ${whyNot(reasons)}` : '';
  // Without an answer (0) or after a fault in the server nobody knows whether the move was saved.
  const known = status !== 0 && status < 500;
  const said = /nothing (was|has) changed/i.test(message);
  return `${message}${why}${known && !said ? ' Nothing was changed.' : ''}`;
}

// ---------- When the hospital changes under a move ----------

/** The same options, without the beds that the live state shows as taken. A bed that has become free needs a new answer. */
export function withLive(options: MoveOptions, live: LiveState): MoveOptions {
  const free = new Set(live.beds.filter((b) => b.status === 'available').map((b) => b.bedId));
  const taken = (b: MoveOptions['beds'][number]) => !free.has(b.bedId) && !b.reasons.includes('bed_unavailable');
  if (!options.beds.some(taken)) return options;
  return {
    ...options,
    beds: options.beds.map((b) => (taken(b) ? { ...b, reasons: ['bed_unavailable', ...b.reasons], cost: null } : b)),
  };
}

/** Changes when a bed changes that this move may use, or that holds the patient: only then are new options worth asking for. */
export function bedsKey(options: MoveOptions, live: LiveState): string {
  const own = new Set([options.fromBedId, ...options.beds.map((b) => b.bedId)]);
  return live.beds.filter((b) => own.has(b.bedId) || b.caseId === options.caseId).map((b) => `${b.bedId}${b.status}${b.caseId}${b.boarding}`).join();
}

/** Whether the waiting list says something else than the options. It may be the older one, so it is only a hint to ask again. */
export function listDiffers(options: MoveOptions, requests: RequestView[]): boolean {
  if (options.kind !== 'request') return false;
  return requests.find((r) => r.id === options.requestId)?.suggestion.bedId !== options.suggestedBedId;
}

// ---------- Rolling a bed ----------

export interface Leg {
  floor: number;
  /** Points on the floor, as [x, z]. */
  points: [number, number][];
  /** True when the leg ends in, or starts from, the lift. */
  intoLift: boolean;
  outOfLift: boolean;
}

const corridorZ = (slotZ: number) => slotZ + (CORRIDOR.from + CORRIDOR.to) / 2;

/** Half the diagonal of a bed: the room it needs to turn on the spot. */
const SWEEP = Math.hypot(BED_SIZE.w, BED_SIZE.d) / 2;

/**
 * From a bed out through its room's side of the corridor. The bed turns on the spot at each corner, so the corners lie
 * where there is room for that: clear of what stands by the head wall and of what hangs on the wall opposite.
 */
function wayOut(model: HospitalModel, bedId: number): { floor: number; points: [number, number][] } {
  const bed = model.beds.find((b) => b.id === bedId)!;
  const room = model.rooms.find((r) => r.id === bed.roomId)!;
  const slot = slotOfDept(model, bed.dept);
  const p = bedPosition(model, bed);
  const west = bedHead(bed, room) === 'W';
  const u = (fromHeadWall: number) => slot.x + room.x + (west ? fromHeadWall : room.w - fromHeadWall);
  const v = (fromOuterWall: number) => slot.z + room.z + (room.side === 'N' ? fromOuterWall : room.d - fromOuterWall);
  const rowOf = (b: typeof bed) => (room.side === 'N' ? b.z - room.z : room.z + room.d - b.z);
  // A neighbour on the same wall, nearer the door, has to be passed at its foot before the way bends to the door.
  const passing = model.beds.some((b) => b.roomId === room.id && bedHead(b, room) === bedHead(bed, room) && rowOf(b) > rowOf(bed));
  const aisle = Math.min(Math.max(room.w / 2, passing ? BED_SIZE.w + 0.8 : SWEEP + 1.25), room.w - SWEEP - 0.19);
  const door = u(room.w / 2);
  const corridor = corridorZ(slot.z);
  return {
    floor: p.floor,
    points: [
      [p.x, p.z], [u(aisle), p.z], ...(passing ? [[u(aisle), v(6.2)] as [number, number]] : []),
      [door, v(passing ? room.d - 0.8 : 5.6)], [door, corridor],
    ],
  };
}

/** Along the corridor; on another floor by way of the nearest lift between two wings. */
export function movePath(model: HospitalModel, fromBedId: number, toBedId: number): Leg[] {
  const from = wayOut(model, fromBedId);
  const to = wayOut(model, toBedId);
  const back = [...to.points].reverse();
  if (from.floor === to.floor) {
    return [{ floor: from.floor, points: [...from.points, ...back], intoLift: false, outOfLift: false }];
  }
  const door = from.points[from.points.length - 1];
  const lifts = coreGaps(model).map((g) => g.x + g.w / 2).sort((a, b) => Math.abs(a - door[0]) - Math.abs(b - door[0]));
  const lift: [number, number] = [lifts[0] ?? door[0], door[1]];
  return [
    { floor: from.floor, points: [...from.points, lift], intoLift: true, outOfLift: false },
    { floor: to.floor, points: [lift, ...back], intoLift: false, outOfLift: true },
  ];
}

/** A piece of a leg: straight on, or a turn on the spot. */
export interface Piece {
  x: number;
  z: number;
  dx: number;
  dz: number;
  /** The turn about y it begins with, and how far it turns. */
  turn: number;
  by: number;
  /** In metres; a turn counts as so many metres of rolling. */
  length: number;
}

/** Metres that a quarter turn on the spot takes the time of. */
const QUARTER = 1.5;

/** The way of a leg, piece by piece. A bed goes feet first, except into its new place, where the head goes first. */
export function piecesOf({ points, intoLift }: Leg): Piece[] {
  const runs = points.slice(1).map(([x, z], i) => ({ x: points[i][0], z: points[i][1], dx: x - points[i][0], dz: z - points[i][1] }))
    .filter((r) => Math.hypot(r.dx, r.dz) > 0.01);
  const pieces: Piece[] = [];
  runs.forEach((r, i) => {
    const way = i === runs.length - 1 && !intoLift ? -1 : 1;
    const heading = Math.atan2(r.dx * way, r.dz * way);
    const before = pieces.at(-1);
    let turn = heading;
    if (before) {
      const by = Math.atan2(Math.sin(heading - before.turn - before.by), Math.cos(heading - before.turn - before.by));
      turn = before.turn + before.by;
      if (Math.abs(by) > 0.001) pieces.push({ x: r.x, z: r.z, dx: 0, dz: 0, turn, by, length: (Math.abs(by) / (Math.PI / 2)) * QUARTER });
      turn += by;
    }
    pieces.push({ ...r, turn, by: 0, length: Math.hypot(r.dx, r.dz) });
  });
  return pieces;
}

export const lengthOf = (pieces: Piece[]) => pieces.reduce((sum, p) => sum + p.length, 0);

/** Where a bed is after `share` (0..1) of its way, and how it is turned. Writes into `out`. */
export function alongPath(pieces: Piece[], share: number, out: { x: number; z: number; turn: number }) {
  let left = Math.min(1, Math.max(0, share)) * lengthOf(pieces);
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (left > p.length && i < pieces.length - 1) {
      left -= p.length;
      continue;
    }
    const t = Math.min(1, left / p.length);
    out.x = p.x + p.dx * t;
    out.z = p.z + p.dz * t;
    out.turn = p.turn + p.by * t;
    return;
  }
}

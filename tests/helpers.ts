// Small hand-made hospitals, assignment situations, random cases and the rule checker for the engine tests.
import type { AssignContext } from '../src/core/assign/rules';
import { indexModel } from '../src/core/assign/rules';
import { nursesOn } from '../src/core/roster';
import { makeRng } from '../src/core/rng';
import { UNIT_OPTIONS, homeUnit } from '../src/core/units';
import type {
  Acuity, BedState, CareCase, DeptCode, EngineEvent, HospitalModel, Isolation, NurseRoster,
  PendingRequest, RoomType, Sex, UnitCode,
} from '../src/shared/types';

export interface RoomSpec { dept: DeptCode; type: RoomType; beds: number }

/** One slot per department, side by side on one floor; bed ids run from 1 in the order given. */
export function tinyModel(specs: RoomSpec[], nurseRatio = 100): HospitalModel {
  const model: HospitalModel = { slots: [], departments: [], rooms: [], beds: [] };
  for (const spec of specs) {
    if (!model.departments.some((d) => d.code === spec.dept)) {
      const id = model.slots.length;
      model.slots.push({ id, floor: 0, wing: id, x: 36 * id, z: 0, w: 30, d: 22 });
      const kind = spec.dept === 'ER' ? 'emergency' : 'inpatient';
      model.departments.push({ code: spec.dept, name: spec.dept, kind, slotId: id, nurseRatio });
    }
    const roomId = model.rooms.length + 1;
    const code = `${spec.dept}-${roomId}`;
    model.rooms.push({ id: roomId, dept: spec.dept, code, type: spec.type, side: 'N', x: 0, z: 0, w: 6, d: 9, pressure: 'neutral' });
    for (let i = 0; i < spec.beds; i++) {
      model.beds.push({ id: model.beds.length + 1, code: `${code}-${i + 1}`, roomId, dept: spec.dept, x: i, z: 0 });
    }
  }
  return model;
}

/** A request from an emergency bay (none held) unless told otherwise. */
export function request(id: number, patch: Partial<PendingRequest> = {}): PendingRequest {
  return {
    id, caseId: id, requestedMin: 0, unit: 'MED', isolation: 'none', sex: 'F', acuity: 3,
    fromBedId: null, fromDept: 'ER', ...patch,
  };
}

export function context(
  model: HospitalModel, pending: PendingRequest[],
  o: { nowMin?: number; occupied?: Record<number, Sex>; capacity?: number } = {},
): AssignContext {
  const beds = new Map<number, BedState>(model.beds.map((b) => {
    const taken = o.occupied?.[b.id] !== undefined;
    return [b.id, { bedId: b.id, status: taken ? 'occupied' : 'available', caseId: null, sinceMin: 0, cleaningUntilMin: null }];
  }));
  return {
    nowMin: o.nowMin ?? 0, model, index: indexModel(model), beds, pending,
    occupantSex: new Map(Object.entries(o.occupied ?? {}).map(([id, sex]) => [Number(id), sex])),
    nurseCapacity: new Map(model.departments.map((d) => [d.code, o.capacity ?? 1000])),
  };
}

export function flatRoster(model: HospitalModel, nurses?: number): NurseRoster {
  const base: NurseRoster['base'] = {};
  for (const d of model.departments) {
    const n = nurses ?? Math.ceil(model.beds.filter((b) => b.dept === d.code).length / (d.nurseRatio ?? 1));
    base[d.code] = [n, n, n];
  }
  return { base, overrides: {} };
}

/** Busy random traffic with every unit, isolation need and the two-phase ICU stay. */
export function randomCases(seed: number, count: number, meanGap: number): CareCase[] {
  const rng = makeRng(seed);
  let t = 0;
  const units: UnitCode[] = ['MED', 'MED', 'MED', 'SUR', 'SUR', 'SDU', 'ICU', 'PSY'];
  const isolations: Isolation[] = ['none', 'none', 'none', 'none', 'none', 'none', 'none', 'none', 'contact', 'airborne'];
  return Array.from({ length: count }, (_, i) => {
    t += Math.round(rng.exp(meanGap));
    const roomedMin = t + rng.int(60);
    const unit = rng.pick(units);
    const stay = () => 360 + Math.round(rng.exp(3000));
    let phases: CareCase['phases'] = [];
    if (rng.next() < 0.6) {
      phases = [{ unit, minutes: stay() }];
      if (unit === 'ICU') phases.push({ unit: rng.pick<UnitCode>(['SDU', 'MED', 'SUR']), minutes: stay() });
    }
    return {
      id: i + 1, arrivalMin: t, roomedMin,
      // Sometimes earlier than rooming: the engine must room the patient first.
      edEndMin: t + 10 + rng.int(240),
      acuity: (1 + rng.int(5)) as Acuity, sex: rng.pick<Sex>(['F', 'M']), age: 16 + rng.int(70),
      isolation: rng.pick(isolations), needsVentilator: rng.next() < 0.05, phases,
    };
  });
}

/** Replays an event stream and returns every broken rule; an empty list means the run was legal. */
export function violations(model: HospitalModel, cases: CareCase[], roster: NurseRoster, events: EngineEvent[]): string[] {
  const bad: string[] = [];
  const caseOf = new Map(cases.map((c) => [c.id, c]));
  const bedOf = new Map(model.beds.map((b) => [b.id, b]));
  const roomOf = new Map(model.rooms.map((r) => [r.id, r]));
  const departments = new Map(model.departments.map((d) => [d.code, d]));
  const roomSize = (roomId: number) => model.beds.filter((b) => b.roomId === roomId).length;
  const held = new Map<number, number>(); // bed id -> case id
  const cleaning = new Map<number, number>(); // bed id -> ready at
  const present = new Set<number>();
  const open = new Map<number, { t: number; caseId: number }>();
  let last = 0;

  const free = (bedId: number) => !held.has(bedId) && !cleaning.has(bedId);
  const release = (bedId: number, caseId: number, e: EngineEvent) => {
    if (held.get(bedId) !== caseId) bad.push(`${e.t} ${e.kind}: case ${caseId} does not hold bed ${bedId}`);
    held.delete(bedId);
  };

  for (const e of events) {
    const fail = (why: string) => bad.push(`${e.t} ${e.kind}: ${why}`);
    if (e.t < last) fail('time went backwards');
    last = e.t;
    if (e.kind === 'ed_arrive') {
      if (present.has(e.caseId)) fail('arrived twice');
      present.add(e.caseId);
    } else if (e.kind === 'ed_roomed') {
      if (!present.has(e.caseId)) fail('roomed but not present');
      if (e.bedId !== null) {
        if (!free(e.bedId) || bedOf.get(e.bedId)!.dept !== 'ER') fail(`bay ${e.bedId} not free`);
        held.set(e.bedId, e.caseId);
      }
    } else if (e.kind === 'ed_leave') {
      if (e.bedId !== null) release(e.bedId, e.caseId, e);
      if (caseOf.get(e.caseId)!.phases.length > 0) fail('admitted patient sent home');
      if (!present.delete(e.caseId)) fail('left twice');
    } else if (e.kind === 'request') {
      open.set(e.request.id, { t: e.t, caseId: e.request.caseId });
    } else if (e.kind === 'assign') {
      const c = caseOf.get(e.caseId)!;
      const bed = bedOf.get(e.bedId)!;
      const room = roomOf.get(bed.roomId)!;
      const req = open.get(e.requestId);
      if (!req || req.caseId !== e.caseId) fail('no open request');
      else if (e.waitMin !== e.t - req.t) fail('wrong waitMin');
      open.delete(e.requestId);
      if (!free(e.bedId)) fail(`bed ${e.bedId} is taken or being cleaned`);
      if (!UNIT_OPTIONS[e.unit].includes(bed.dept)) fail(`unit ${e.unit} may not use ${bed.dept}`);
      if (!c.phases.some((p) => homeUnit(p.unit, c.isolation) === e.unit)) fail('wrong unit');
      if (c.isolation === 'airborne' && room.type !== 'aiir') fail('airborne outside aiir');
      if (c.isolation === 'contact' && roomSize(room.id) > 1) fail('contact in shared room');
      for (const [other, id] of held) {
        if (bedOf.get(other)!.roomId === room.id && other !== e.fromBedId && caseOf.get(id)!.sex !== c.sex) fail('mixed room');
      }
      if (e.fromBedId !== null) {
        const from = bedOf.get(e.fromBedId)!;
        if (from.dept === bed.dept) fail('moved within one department');
        // A bay is free at once; an inpatient bed gets its own cleaning event.
        release(e.fromBedId, e.caseId, e);
      }
      const inDept = [...held.keys()].filter((id) => bedOf.get(id)!.dept === bed.dept).length;
      const ratio = departments.get(bed.dept)!.nurseRatio!;
      if (inDept + 1 > nursesOn(roster, bed.dept, e.t) * ratio) fail('nurse capacity');
      held.set(e.bedId, e.caseId);
    } else if (e.kind === 'discharge') {
      release(e.bedId, e.caseId, e);
      if (!present.delete(e.caseId)) fail('left twice');
      for (const [id, req] of open) if (req.caseId === e.caseId) open.delete(id);
    } else if (e.kind === 'cleaning') {
      if (held.has(e.bedId)) fail(`cleaning an occupied bed ${e.bedId}`);
      cleaning.set(e.bedId, e.untilMin);
    } else if (e.kind === 'bed_ready') {
      if (cleaning.get(e.bedId) !== e.t) fail(`bed ${e.bedId} ready at the wrong time`);
      cleaning.delete(e.bedId);
    }
  }
  return bad;
}

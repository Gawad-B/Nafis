import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildHospital, BED_SIZE } from '../src/core/building';
import { DEPT_RISK, zoneReport } from '../src/core/zones';
import { floorY, slotOfDept } from '../src/web/scene/geometry';
import { buildInterior, PLATE } from '../src/web/scene/interiors';
import { makeShapes, Trash } from '../src/web/scene/kit';
import { ANKLE, blankPose, footAt, legTo, poseOf, SHIN, STANCE, STRIDE, THIGH } from '../src/web/scene/life/gait';
import { readFloor } from '../src/web/scene/life/obstacles';
import { applyLive } from '../src/web/scene/life/scenes';
import { makeWorld, stepWorld } from '../src/web/scene/life/sim';
import type { Floorplan, Person, World } from '../src/web/scene/life/sim';
import type { LiveState } from '../src/shared/types';
import type { Rect } from '../src/web/scene/life/grid';

const model = buildHospital();
const report = zoneReport(model, DEPT_RISK);
const red = new Set(report.rooms.filter((r) => r.zone === 'red').map((r) => r.roomId));
const FLOORS = [0, 1, 2, 3];
const plans: Floorplan[] = [];

// The furniture as it is really built; only the pictures (canvas and photos) are stand-ins.
beforeAll(() => {
  const context = new Proxy({}, {
    get: (_, key) => (key === 'getImageData' ? (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => context),
    set: () => true,
  });
  vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
  const trash = new Trash();
  const photo = { diffuse: new THREE.Texture(), normal: new THREE.Texture(), tile: new THREE.Vector2(1, 1), mean: new THREE.Vector3(1, 1, 1) };
  const plant = new THREE.BoxGeometry(0.6, 1.1, 0.6).translate(0, 0.55, 0);
  for (const floor of FLOORS) {
    const interior = buildInterior(
      model, floor, makeShapes(trash), trash, () => new THREE.DataTexture(), { plant: { geometry: plant, material: new THREE.MeshBasicMaterial() } } as never,
      new THREE.Texture(), { get: () => photo } as never, report.transitions,
    );
    plans.push({ floor, redRooms: red, transitions: report.transitions, ...readFloor(interior.group, floorY(floor) + PLATE) });
  }
  vi.unstubAllGlobals();
});

/** Every bed of a floor as a rectangle. */
const beds = (floor: number): Rect[] => model.beds.filter((b) => slotOfDept(model, b.dept).floor === floor).map((b) => {
  const s = slotOfDept(model, b.dept);
  return { x0: s.x + b.x - BED_SIZE.w / 2, x1: s.x + b.x + BED_SIZE.w / 2, z0: s.z + b.z - BED_SIZE.d / 2, z1: s.z + b.z + BED_SIZE.d / 2 };
});
const inside = (r: Rect, x: number, z: number) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1;
/** Metres from a point to a rectangle. */
const off = (r: Rect, x: number, z: number) => Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1));
const world = (floor: number): World => makeWorld(model, plans[floor]);
const seenBy = (w: World) => w.people.filter((p) => !p.hidden);

describe('walking', () => {
  it('takes steps of about 0.7 m with the carrying leg nearly straight', () => {
    expect(STRIDE / 2).toBeCloseTo(0.675, 3);
    const pose = blankPose();
    for (let p = 0; p < STANCE - 0.01; p += 0.02) expect(poseOf('walk', p, 0, 1, pose).kneeL).toBeLessThan(0.75);
    expect(poseOf('walk', STANCE / 2, 0, 1, pose).kneeL).toBeLessThan(0.3);
  });

  it('keeps the standing foot where it is and puts the ankle where it should be', () => {
    // As far as the body goes forward, the foot goes back.
    for (let p = 0; p < 0.55; p += 0.05) {
      expect(footAt(p).ahead + p * STRIDE).toBeCloseTo(footAt(0).ahead, 9);
      if (p > 0.2 && p < 0.35) expect(footAt(p).up).toBe(0);
    }
    const { leg, knee } = legTo(0.89, 0.3, 0.05);
    expect(THIGH * Math.sin(leg) + SHIN * Math.sin(leg - knee)).toBeCloseTo(0.3, 6);
    expect(0.89 - THIGH * Math.cos(leg) - SHIN * Math.cos(leg - knee)).toBeCloseTo(ANKLE + 0.05, 6);
    expect(knee).toBeGreaterThan(0);
  });
});

describe('where people walk', () => {
  it('has a place to go to in every room and beside every bed', { timeout: 60_000 }, () => {
    for (const floor of FLOORS) {
      const places = world(floor).places;
      const rooms = model.rooms.filter((r) => slotOfDept(model, r.dept).floor === floor);
      expect(rooms.filter((r) => !places.some((p) => p.roomId === r.id)).map((r) => r.code)).toEqual([]);
      const ids = model.beds.filter((b) => slotOfDept(model, b.dept).floor === floor).map((b) => b.id);
      expect(ids.filter((id) => !places.some((p) => p.bedId === id))).toEqual([]);
    }
  });

  it('has a reception queue, theatre teams, benches, anteroom hand rubs and lifts', { timeout: 60_000 }, () => {
    const kinds = FLOORS.map((floor) => new Set(world(floor).places.map((p) => p.kind)));
    expect(kinds[0].has('queue')).toBe(true);
    for (const kind of ['theatre', 'table', 'bench', 'rub'] as const) expect(kinds[1].has(kind), kind).toBe(true);
    for (const floor of FLOORS) expect(kinds[floor].has('lift')).toBe(true);
  });

  it('never leads through a wall, a bed or a piece of furniture', { timeout: 120_000 }, () => {
    for (const floor of FLOORS) {
      const w = world(floor);
      const all = [...plans[floor].obstacles, ...beds(floor)];
      // The table's patient is not walked to.
      const goals = w.places.filter((p) => p.kind !== 'table' && p.island === undefined);
      let from = goals[0].at;
      for (let i = 7; i < goals.length; i += 5) {
        const path = w.grid.path(from, goals[i].at);
        expect(path, `floor ${floor} to place ${i}`).not.toBeNull();
        let at = from;
        for (const next of path!) {
          const steps = Math.ceil(Math.hypot(next.x - at.x, next.z - at.z) / 0.05);
          for (let k = 0; k <= steps; k++) {
            const x = at.x + ((next.x - at.x) * k) / Math.max(1, steps);
            const z = at.z + ((next.z - at.z) * k) / Math.max(1, steps);
            expect(all.some((r) => inside(r, x, z)), `at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBe(false);
          }
          at = next;
        }
        from = goals[i].at;
      }
    }
  });
});

describe('the floors', () => {
  it.each(FLOORS)('floor %i: ten minutes with nobody stuck or on top of another, nothing pushed into a wall', { timeout: 120_000 }, (floor) => {
    const w = world(floor);
    const all = [...plans[floor].obstacles, ...beds(floor)];
    const start = seenBy(w).length;
    expect(start).toBeGreaterThanOrEqual(30);
    expect(start).toBeLessThanOrEqual(60);
    const moved = new Map<Person, { x: number; z: number; since: number }>();
    let stacked = 0;
    let longest = 0;
    const bad: string[] = [];
    for (let step = 0; step < 600 * 15; step++) {
      stepWorld(w, 1 / 15);
      for (const p of w.people) {
        const m = moved.get(p) ?? { x: p.x, z: p.z, since: w.time };
        moved.set(p, m);
        if (p.hidden || p.path.length === 0 || Math.hypot(p.x - m.x, p.z - m.z) > 0.3) Object.assign(m, { x: p.x, z: p.z, since: w.time });
        longest = Math.max(longest, w.time - m.since);
        if (p.stop?.place.staffOnly && ['visitor', 'patient', 'sitter'].includes(p.role)) bad.push(`${p.role} in a staff place`);
        const thing = p.thing;
        if (thing && !p.hidden && all.some((r) => off(r, thing.x, thing.z) < 0.3)) bad.push(`${p.role}'s thing at ${thing.x.toFixed(2)}, ${thing.z.toFixed(2)}`);
      }
      if (step % 15) continue;
      const still = w.people.filter((p) => !p.hidden && p.path.length === 0 && p.seated === 0 && p.action !== 'lie' && p.role !== 'sitter');
      for (let i = 0; i < still.length; i++) {
        for (let j = i + 1; j < still.length; j++) {
          if (Math.hypot(still[i].x - still[j].x, still[i].z - still[j].z) < 0.35) stacked++;
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(longest).toBeLessThan(15);
    // Seconds out of the six hundred. Somebody pushing stands behind their thing, which can be next to
    // whoever waits there (at a lift): a moment of that is let through.
    expect(stacked).toBeLessThanOrEqual(5);
  });

  it('plays the same way every time', { timeout: 60_000 }, () => {
    const a = world(2);
    const b = world(2);
    for (let i = 0; i < 900; i++) {
      stepWorld(a, 1 / 30);
      stepWorld(b, 1 / 30);
    }
    expect(a.people.map((p) => [p.x, p.z, p.action])).toEqual(b.people.map((p) => [p.x, p.z, p.action]));
  });
});

describe('the live data', () => {
  const live = (more: Partial<Record<'nurses' | 'waiting', number>>, taken: number[] = []): LiveState => ({
    nowMin: 0,
    departments: model.departments.map((d) => ({ code: d.code, nurses: more.nurses ?? 3 })),
    ed: { waiting: more.waiting ?? 5 },
    beds: model.beds.map((b) => ({ bedId: b.id, status: taken.includes(b.id) ? 'occupied' : 'available' })),
  }) as LiveState;
  const run = (w: World, seconds: number) => {
    for (let i = 0; i < seconds * 10; i++) stepWorld(w, 0.1);
  };
  const nurses = (w: World, dept: string) => seenBy(w).filter((p) => p.role === 'nurse' && p.dept === dept).length;
  const waiting = (w: World) => seenBy(w).filter((p) => p.waiter).length;

  it('shows no more nurses than are on duty, and as many waiting as wait', () => {
    const w = world(0);
    const first = live({ nurses: 2, waiting: 7 });
    applyLive(w, first, null);
    expect(nurses(w, 'ER')).toBeLessThanOrEqual(2);
    expect(waiting(w)).toBe(7);
    applyLive(w, live({ nurses: 1, waiting: 2 }), first);
    run(w, 200);
    expect(nurses(w, 'ER')).toBeLessThanOrEqual(1);
    expect(waiting(w)).toBe(2);
  });

  it('seats one of those who wait at the triage desk while a patient is there, and sends them back after it', { timeout: 60_000 }, () => {
    const w = world(0);
    const state = (atTriage: number, count = 5) => ({ ...live({ waiting: count }), ed: { waiting: count, atTriage } }) as LiveState;
    const atDesk = () => w.people.filter((p) => p.waiter && !p.hidden && p.seated === 1 && p.stop?.place.roomType === 'triage').length;
    const none = state(0);
    applyLive(w, none, null);
    expect(atDesk()).toBe(0);
    const one = state(2);
    applyLive(w, one, none);
    run(w, 120);
    expect(atDesk()).toBe(1);
    expect(waiting(w)).toBe(5);
    const nurse = () => w.people.filter((p) => p.role === 'nurse' && !p.path.length && p.stop?.kept && p.stop.place.roomType === 'triage').length;
    expect(nurse()).toBe(1);
    // The clock waits, and so do they.
    run(w, 120);
    expect([atDesk(), nurse()]).toEqual([1, 1]);
    applyLive(w, none, one);
    run(w, 120);
    expect([atDesk(), nurse()]).toEqual([0, 0]);
    expect(w.people.filter((p) => p.waiter && p.seated === 1 && p.stop?.place.roomType === 'waiting')).toHaveLength(5);
    // Called to the desk, and back again before they got there.
    applyLive(w, one, none);
    run(w, 2);
    applyLive(w, none, one);
    run(w, 150);
    expect(atDesk()).toBe(0);
    expect(waiting(w)).toBe(5);
    // A floor that is opened later shows it at once.
    const other = world(0);
    applyLive(other, one, null);
    expect(other.people.filter((p) => p.waiter && p.seated === 1 && p.stop?.place.roomType === 'triage')).toHaveLength(1);
  });

  it('has somebody bring a new patient and somebody leaving walk out, at most six at once', () => {
    const w = world(2);
    const ids = model.beds.filter((b) => b.dept === 'MED').map((b) => b.id);
    const before = live({}, ids.slice(0, 10));
    applyLive(w, before, null);
    const people = w.people.length;
    applyLive(w, live({}, ids.slice(4, 30)), before);
    const errands = w.people.filter((p) => p.temp && p.role !== 'sitter');
    expect(errands.length).toBeGreaterThan(0);
    expect(errands.length).toBeLessThanOrEqual(6);
    run(w, 300);
    expect(w.people.filter((p) => p.temp)).toHaveLength(0);
    expect(w.people.length).toBe(people);
  });

  it.each(FLOORS)('floor %i: from every bed, isolation too, one walks out by the nearest lift, and somebody new is brought to it', { timeout: 120_000 }, (floor) => {
    const w = world(floor);
    const lifts = w.places.filter((p) => p.kind === 'lift');
    const near = (x: number, z: number) => Math.min(...lifts.map((l) => Math.hypot(l.at.x - x, l.at.z - z)));
    // Alone on the floor, so that it is quick.
    w.people = [];
    for (const place of w.places) place.taken = false;
    const wrong: string[] = [];
    for (const place of w.places.filter((p) => p.bedId !== undefined)) {
      const name = `${place.dept} bed ${place.bedId}`;
      for (const [from, to] of [['occupied', 'cleaning'], ['available', 'occupied']] as const) {
        const state = (status: string) => ({ ...live({ nurses: 0, waiting: 0 }), beds: [{ bedId: place.bedId!, status }] }) as LiveState;
        applyLive(w, state(to), state(from));
        const [who] = w.people;
        if (!who) {
          wrong.push(`${name}: nobody for ${to}`);
          continue;
        }
        const start = { x: who.x, z: who.z };
        let closest = Infinity;
        let last = start;
        let s = 0;
        for (; w.people.length && s < 200; s += 0.1) {
          stepWorld(w, 0.1);
          if (who.hidden) continue;
          last = { x: who.x, z: who.z };
          const body = who.passenger && who.thing ? who.thing : who;
          closest = Math.min(closest, Math.hypot(body.x - place.at.x, body.z - place.at.z));
        }
        if (w.people.length) wrong.push(`${name}: still there after 200 s`);
        if (closest > 2.6) wrong.push(`${name}: only ${closest.toFixed(1)} m near`);
        // Whoever walks to the bed on foot stays; everybody else goes by the lift that is nearest to it.
        const end = to === 'occupied' ? start : last;
        const best = near(end.x, end.z);
        if (best > 1.6) wrong.push(`${name}: ${to} through no lift, ${best.toFixed(1)} m off`);
        const least = Math.min(...lifts.map((l) => Math.hypot(l.at.x - place.at.x, l.at.z - place.at.z)));
        if (Math.hypot(end.x - place.at.x, end.z - place.at.z) > least + 4) wrong.push(`${name}: not the nearest lift`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('keeps a chair for everybody who comes to wait, and nobody stays at the lift', { timeout: 60_000 }, () => {
    for (const seed of [1, 2, 3]) {
      const w = makeWorld(model, plans[0], seed);
      const none = live({ waiting: 0 });
      applyLive(w, none, null);
      const full = live({ waiting: 24 });
      applyLive(w, full, none);
      const chairs = w.people.filter((p) => p.waiter).map((p) => p.queue[0]?.place);
      expect(new Set(chairs).size).toBe(chairs.length);
      run(w, 150);
      const waiters = w.people.filter((p) => p.waiter);
      expect(waiters.length).toBeGreaterThan(15);
      expect(waiters.filter((p) => p.seated < 1 || p.stop?.place.kind !== 'seat')).toHaveLength(0);
      // Called back on the way out: they sit down again rather than starting from the lift.
      applyLive(w, none, full);
      run(w, 3);
      const at = waiters.map((p) => ({ x: p.x, z: p.z }));
      applyLive(w, full, none);
      stepWorld(w, 0.1);
      waiters.forEach((p, i) => { if (!p.hidden) expect(Math.hypot(p.x - at[i].x, p.z - at[i].z)).toBeLessThan(0.6); });
      run(w, 150);
      expect(w.people.filter((p) => p.waiter && p.seated === 1)).toHaveLength(waiters.length);
    }
  });

  it('never shows more nurses than are on duty, neither at a shift change nor on a floor opened after one', { timeout: 60_000 }, () => {
    for (const seen of [true, false]) {
      const w = world(2);
      let last = live({ nurses: 6 });
      applyLive(w, last, null);
      for (const n of [2, 5, 1, 4, 3, 1]) {
        const next = live({ nurses: n });
        applyLive(w, next, seen ? last : null);
        last = next;
        for (let i = 0; i < 300; i++) {
          for (const dept of ['MED', 'SDU', 'ISO']) if (nurses(w, dept) > n) throw new Error(`${nurses(w, dept)} of ${n} nurses in ${dept}, step ${i}`);
          stepWorld(w, 0.1);
        }
      }
    }
  });

  it.each(FLOORS)('floor %i: people and carts give way, and hardly ever touch for longer than half a second', { timeout: 120_000 }, (floor) => {
    const w = world(floor);
    const ids = model.beds.filter((b) => slotOfDept(model, b.dept).floor === floor).map((b) => b.id);
    const states = [live({ waiting: 4 }, ids.filter((_, i) => i % 3)), live({ waiting: 12 }, ids.filter((_, i) => i % 3 !== 1))];
    applyLive(w, states[0], null);
    const touching = new Map<string, number>();
    let long = 0;
    let longest = 0;
    let total = 0;
    for (let k = 0; k < 300 * 30; k++) {
      if (k % 900 === 899) applyLive(w, states[((k + 1) / 900) % 2], states[(k + 1) / 900 % 2 ? 0 : 1]);
      stepWorld(w, 1 / 30);
      if (k % 3) continue;
      const bodies = w.people.filter((p) => !p.hidden && p.action !== 'lie' && p.seated < 1 && !w.people.some((o) => o.passenger === p))
        .flatMap((p) => [p, ...(p.thing ? [p.thing] : [])].map((at, i) => ({ id: p.id, key: `${p.id}/${i}`, at })));
      const now = new Set<string>();
      bodies.forEach((a, i) => bodies.slice(i + 1).forEach((b) => {
        if (a.id === b.id || Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z) >= 0.4) return;
        const key = `${a.key} ${b.key}`;
        now.add(key);
        const s = (touching.get(key) ?? 0) + 0.1;
        touching.set(key, s);
        total += 0.1;
        longest = Math.max(longest, s);
        if (Math.abs(s - 0.6) < 0.01) long++;
      }));
      for (const key of [...touching.keys()]) if (!now.has(key)) touching.delete(key);
    }
    // Of some fifty people in five minutes. Before they gave way: up to 264 s together, 13.5 s the longest.
    expect({ long: long <= 4, longest: longest < 2, total: total < 12 }, `${long} over half a second, longest ${longest.toFixed(1)} s, together ${total.toFixed(1)} s`)
      .toEqual({ long: true, longest: true, total: true });
  });
});

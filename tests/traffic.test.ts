import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { sitePlaces } from '../src/web/scene/site';
import type { Area } from '../src/web/scene/site';
import { makeRoutes, sampleAt } from '../src/web/scene/traffic/roads';
import type { Path, Sample } from '../src/web/scene/traffic/roads';
import { MAX_MOVING, SIZE, TrafficSim } from '../src/web/scene/traffic/sim';
import { BEAM, headSpot, tailSpot } from '../src/web/scene/traffic/lamps';
import { MOST, Walkers, safe } from '../src/web/scene/traffic/walkers';
import { Outside } from '../src/web/scene/traffic/outside';
import type { Vehicle } from '../src/web/scene/traffic/sim';
import type { LiveState } from '../src/shared/types';

const model = buildHospital();
const places = sitePlaces(model);

type Point = [number, number];
function corners(c: Vehicle, grow = 0): Point[] {
  const { length, width } = SIZE[c.kind];
  const l = length / 2 + grow;
  const w = width / 2 + grow;
  const cos = Math.cos(c.a);
  const sin = Math.sin(c.a);
  return [[l, w], [l, -w], [-l, -w], [-l, w]].map(([x, z]) => [c.x + cos * x - sin * z, c.z + sin * x + cos * z]);
}

/** Two convex outlines share some area (separating axes). */
function overlap(a: Point[], b: Point[]): boolean {
  return [a, b].every((shape) => shape.every((p, i) => {
    const q = shape[(i + 1) % shape.length];
    const nx = q[1] - p[1];
    const nz = p[0] - q[0];
    const span = (s: Point[]) => s.map(([x, z]) => x * nx + z * nz);
    const sa = span(a);
    const sb = span(b);
    return Math.max(...sa) > Math.min(...sb) && Math.max(...sb) > Math.min(...sa);
  }));
}

const outline = (r: Area): Point[] => [[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1]];
const inside = (r: Area, x: number, z: number) => x >= r.x0 - 1e-6 && x <= r.x1 + 1e-6 && z >= r.z0 - 1e-6 && z <= r.z1 + 1e-6;

/** What is wrong with where the vehicles are now, if anything. */
function faults(sim: TrafficSim): string[] {
  const out: string[] = [];
  const all = sim.vehicles;
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    const own = corners(c);
    const name = () => `${c.kind} ${c.role} at ${c.x.toFixed(1)},${c.z.toFixed(1)}`;
    for (let j = i + 1; j < all.length; j++) {
      const o = all[j];
      if (Math.abs(o.x - c.x) < 14 && Math.abs(o.z - c.z) < 14 && overlap(own, corners(o))) {
        out.push(`${name()} in ${o.kind} ${o.role} at ${o.x.toFixed(1)},${o.z.toFixed(1)}`);
      }
    }
    if (!c.path) continue;
    for (const thing of places.obstacles) {
      if (thing.x0 < c.x + 8 && thing.x1 > c.x - 8 && overlap(own, outline(thing))) out.push(`${name()} in a thing at ${thing.x0.toFixed(1)},${thing.z0.toFixed(1)}`);
    }
    for (const [x, z] of own) {
      if (!places.drivable.some((r) => inside(r, x, z))) out.push(`${name()} off the road at ${x.toFixed(1)},${z.toFixed(1)}`);
    }
    for (const p of sim.people) if (overlap(own, outline({ x0: p.x - 0.25, x1: p.x + 0.25, z0: p.z - 0.25, z1: p.z + 0.25 }))) out.push(`${name()} ran over somebody`);
  }
  return out;
}

describe('the ways', () => {
  const routes = makeRoutes(places);
  const sample: Sample = { x: 0, z: 0, a: 0, s: 0, v: 0, back: false };

  const check = (path: Path) => {
    let hint = 0;
    let last: Sample | null = null;
    for (let s = 0; s < path.length; s += 0.3) {
      hint = sampleAt(path, s, hint, sample);
      if (last) {
        expect(Math.hypot(sample.x - last.x, sample.z - last.z)).toBeLessThan(0.4);
        // No sharper than a car can turn.
        expect(Math.abs(Math.atan2(Math.sin(sample.a - last.a), Math.cos(sample.a - last.a)))).toBeLessThan(0.3 / 3.5);
      }
      last = { ...sample };
    }
  };

  it('are smooth, every one of them', () => {
    check(routes.through(true));
    check(routes.through(false));
    check(routes.dropOff(140, 5));
    check(routes.ambulance(220, 5));
    places.stalls.x.forEach((_, i) => {
      check(routes.park(140, i));
      check(routes.unpark(i));
    });
  });

  it('keep to the right: eastbound south of the middle line, westbound north of it', () => {
    expect(places.lanes.east).toBeGreaterThan(places.lanes.west);
    const east = routes.through(true).samples;
    expect(east[0].x).toBeLessThan(east[east.length - 1].x);
    expect(east[0].z).toBe(places.lanes.east);
  });
});

describe('traffic', () => {
  it('runs for ten minutes with nothing touching and nobody stuck', () => {
    const sim = new TrafficSim(places);
    const found = new Set<string>();
    const roles = new Set<string>();
    let worst = 0;
    let most = 0;
    for (let n = 1; n <= 600 * 30; n++) {
      // More often than it would happen, so that the ambulance meets the other traffic.
      if (n % (70 * 30) === 0) sim.callAmbulance();
      sim.step(1 / 30);
      for (const c of sim.vehicles) {
        worst = Math.max(worst, c.blocked);
        roles.add(c.role);
      }
      most = Math.max(most, sim.moving);
      if (n % 3 === 0) for (const fault of faults(sim)) if (found.size < 12) found.add(`${(n / 30).toFixed(1)} s: ${fault}`);
    }
    expect([...found]).toEqual([]);
    expect(worst).toBeLessThan(45);
    expect(most).toBeGreaterThan(5);
    expect(most).toBeLessThanOrEqual(MAX_MOVING + 1);
    for (const role of ['through', 'drop', 'park', 'leave', 'ambulance', 'bus']) expect(roles).toContain(role);
  }, 120_000);

  it('stops for somebody on the road and goes on afterwards', () => {
    const sim = new TrafficSim(places);
    sim.run(60);
    sim.people.push({ x: places.ex, z: places.lanes.west }, { x: places.ex, z: places.lanes.east });
    for (let n = 0; n < 40 * 30; n++) sim.step(1 / 30);
    const waiting = sim.vehicles.filter((c) => c.path && c.v === 0 && Math.abs(c.x - places.ex) < 12 && c.z > places.road);
    expect(waiting.length).toBeGreaterThan(0);
    expect(faults(sim)).toEqual([]);
    sim.people.length = 0;
    for (let n = 0; n < 10 * 30; n++) sim.step(1 / 30);
    for (const c of waiting) expect(c.v).toBeGreaterThan(0);
  });

  it('turns the wheels by the distance driven and steers into a turn', () => {
    const sim = new TrafficSim(places);
    sim.run(30);
    const c = sim.vehicles.find((o) => o.role === 'through')!;
    const x = c.x;
    const spin = c.spin;
    sim.step(1 / 30);
    expect(c.spin - spin).toBeCloseTo(Math.abs(c.x - x) / SIZE[c.kind].wheel, 4);
    let steered = 0;
    for (let n = 0; n < 200 * 30; n++) {
      sim.step(1 / 30);
      for (const o of sim.vehicles) steered = Math.max(steered, Math.abs(o.steer));
    }
    expect(steered).toBeGreaterThan(0.3);
  }, 60_000);

  it('keeps a parked car in its stall until it drives off again', () => {
    const sim = new TrafficSim(places);
    const parked = new Set<number>();
    const left = new Set<number>();
    for (let n = 0; n < 900 * 20; n++) {
      sim.step(0.05);
      for (const c of sim.vehicles) {
        if (c.role === 'park') parked.add(c.id);
        if (c.role === 'leave') left.add(c.id);
      }
    }
    expect(parked.size).toBeGreaterThan(3);
    // Cars keep coming and going, and every one that parked is there still, or drove off later.
    expect(left.size).toBeGreaterThan(5);
    for (const id of parked) {
      const c = sim.vehicles.find((o) => o.id === id);
      if (!left.has(id)) expect(c?.stall).toBeGreaterThanOrEqual(0);
    }
  }, 120_000);

  it('sends one ambulance at a time', () => {
    const sim = new TrafficSim(places);
    for (let n = 0; n < 5; n++) sim.callAmbulance();
    sim.run(5);
    sim.callAmbulance();
    sim.run(5);
    expect(sim.vehicles.filter((c) => c.role === 'ambulance')).toHaveLength(1);
  });

  it('is the same run from the same seed', () => {
    const [a, b] = [new TrafficSim(places, 7), new TrafficSim(places, 7)];
    a.run(120);
    b.run(120);
    expect(a.vehicles).toEqual(b.vehicles);
  });
});

it('throws the headlight beam ahead of the nose whatever the heading', () => {
  const car = { x: 3, z: -7, a: 0 };
  for (let a = -Math.PI; a <= Math.PI; a += Math.PI / 12) {
    car.a = a;
    for (const length of [4.1, 5.4, 11]) {
      const along = (p: { x: number; z: number }) => (p.x - car.x) * Math.cos(a) + (p.z - car.z) * Math.sin(a);
      const aside = (p: { x: number; z: number }) => (p.z - car.z) * Math.cos(a) - (p.x - car.x) * Math.sin(a);
      const head = headSpot(car, length);
      expect(along(head) - BEAM.length / 2).toBeGreaterThan(length / 2);
      expect(aside(head)).toBeCloseTo(0);
      expect(along(tailSpot(car, length))).toBeLessThan(-length / 2);
    }
  }
});

describe('people outside', () => {
  const live = () => {
    const sim = new TrafficSim(places, 3);
    return { sim, walkers: new Walkers(sim) };
  };

  it('are never run over, keep coming and going, and cars still get through', () => {
    const { sim, walkers } = live();
    let hits = 0;
    let fewest = Infinity;
    let departed = 0;
    let stretchers = 0;
    let longest = 0;
    const waiting = new Map<number, number>();
    for (let t = 0; t < 900; t += 0.05) {
      if (Math.abs(t - 100) < 0.025) sim.callAmbulance();
      sim.step(0.05);
      walkers.step(0.05);
      departed += sim.vehicles.filter((c) => c.role === 'leave' && c.s === 0).length;
      stretchers = Math.max(stretchers, walkers.stretchers.length);
      fewest = Math.min(fewest, walkers.list.length);
      for (const c of sim.vehicles) {
        if (!c.path) continue;
        const held = c.v < 0.05 ? (waiting.get(c.id) ?? 0) + 0.05 : 0;
        waiting.set(c.id, held);
        longest = Math.max(longest, held);
        if (c.v < 0.3) continue;
        const { length, width } = SIZE[c.kind];
        for (const w of walkers.list) {
          if (w.fade >= 0.5) continue;
          const dx = w.x - c.x;
          const dz = w.z - c.z;
          const along = dx * Math.cos(c.a) + dz * Math.sin(c.a);
          const aside = dz * Math.cos(c.a) - dx * Math.sin(c.a);
          if (Math.abs(along) < length / 2 && Math.abs(aside) < width / 2) hits++;
        }
      }
    }
    expect(hits).toBe(0);
    expect(fewest).toBeGreaterThan(15);
    expect(walkers.list.length).toBeLessThanOrEqual(MOST);
    expect(departed).toBeGreaterThan(2);
    expect(stretchers).toBe(1);
    expect(longest).toBeLessThan(90);
  }, 120_000);

  it('waits for a car that can no longer stop', () => {
    const sim = new TrafficSim(places);
    const crossing = new Walkers(sim).roadCrossing;
    sim.vehicles.length = 0;
    sim.run(30);
    const car = sim.vehicles.find((c) => c.path && c.v > 5)!;
    const ahead = Math.cos(car.a) > 0 ? 1 : -1;
    const at = (x: number) => ({ x0: x - 1, x1: x + 1, z0: car.z - 2, z1: car.z + 2 });
    expect(crossing.x1 - crossing.x0).toBeCloseTo(3.2);
    expect(safe(at(car.x + ahead * 8), sim)).toBe(false);
    expect(safe(at(car.x - ahead * 8), sim)).toBe(true);
    expect(safe(at(car.x + ahead * 90), sim)).toBe(true);
  });

  /** Plays the outside with as many discharges and urgent arrivals as the hospital has at a speed of its clock. */
  function play(speed: number, seed: number, minutes: number, look: (t: number, sim: TrafficSim, walkers: Walkers) => void) {
    const sim = new TrafficSim(places, seed);
    const walkers = new Walkers(sim, seed + 1);
    let home = 0;
    let urgent = 0;
    for (let n = 0; n < minutes * 60 * 30; n++) {
      if (n % 30 === 0) {
        home += (123 * speed) / 1440;
        for (let i = 0; i < Math.min(2, Math.floor(home)); i++) walkers.discharge();
        home %= 1;
        urgent += (25 * speed) / 1440;
        if (urgent >= 1) sim.callAmbulance();
        urgent %= 1;
      }
      sim.step(1 / 30);
      walkers.step(1 / 30);
      look(n / 30, sim, walkers);
    }
    return { sim, walkers };
  }
  const GROUNDS = ['drop', 'park', 'leave'];

  it.each([1, 10, 30, 60].flatMap((speed) => [1, 7].map((seed) => [speed, seed])))(
    'at clock speed %i, seed %i: after an hour cars still come and go, and the crowd has not grown', (speed, seed) => {
      let moved = 0;
      let boarding = 0;
      let longest = 0;
      let most = 0;
      let sum = 0;
      let fewest = Infinity;
      let steps = 0;
      const born = new Map<number, number>();
      const { walkers } = play(speed, seed, 60, (t, sim, w) => {
        boarding = sim.vehicles.some((c) => c.role === 'boarding') ? boarding + 1 / 30 : 0;
        longest = Math.max(longest, boarding);
        if (t > 55 * 60 && sim.vehicles.some((c) => c.path && c.v > 1 && GROUNDS.includes(c.role))) moved++;
        most = Math.max(most, w.list.length);
        fewest = Math.min(fewest, w.inside);
        sum += w.list.length;
        steps++;
        if (steps % 30 === 0) for (const p of w.list) if (!born.has(p.id)) born.set(p.id, t);
      });
      expect(moved).toBeGreaterThan(30 * 30);
      expect(longest).toBeLessThan(150);
      expect(most).toBeLessThanOrEqual(MOST);
      expect(sum / steps).toBeGreaterThan(25);
      expect(sum / steps).toBeLessThan(38);
      expect(fewest).toBeGreaterThanOrEqual(0);
      // Whoever goes away is gone after a while. Only the two pairs who talk by the doors stay.
      expect(walkers.list.filter((p) => 3600 - born.get(p.id)! > 480)).toHaveLength(4);
    }, 60_000);

  it('step aside for each other and never stand inside each other', () => {
    for (const [speed, seed] of [[10, 3], [60, 4]]) {
      const touching = new Map<string, number>();
      let longest = 0;
      play(speed, seed, 20, (_, __, { list }) => {
        const now = new Set<string>();
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const [a, b] = [list[i], list[j]];
            if (a.fade >= 0.5 || b.fade >= 0.5 || Math.hypot(a.x - b.x, a.z - b.z) >= 0.4) continue;
            const pair = `${a.id} ${b.id}`;
            now.add(pair);
            touching.set(pair, (touching.get(pair) ?? 0) + 1 / 30);
            longest = Math.max(longest, touching.get(pair)!);
          }
        }
        for (const pair of touching.keys()) if (!now.has(pair)) touching.delete(pair);
      });
      expect(longest).toBeLessThan(0.5);
    }
  }, 60_000);

  it('leave a car where it is when nobody comes to drive it', () => {
    const { sim, walkers } = live();
    let car: Vehicle | undefined;
    for (let n = 0; n < 300 * 30 && !car; n++) {
      sim.step(1 / 30);
      walkers.step(1 / 30);
      car = sim.vehicles.find((c) => c.role === 'boarding');
    }
    for (let i = walkers.list.length - 1; i >= 0; i--) {
      const { end } = walkers.list[i];
      if (end.do === 'vanish' && end.car === car) walkers.list.splice(i, 1);
    }
    walkers.step(1 / 30);
    expect(car).toMatchObject({ role: 'still', path: null });
    expect(car!.stall).toBeGreaterThanOrEqual(0);
  });

  it('turn back when a road never becomes free', () => {
    const { sim, walkers } = live();
    const p = walkers.roadCrossing;
    const blocker = sim.vehicles.find((c) => c.path && c.role === 'through') ?? (sim.run(20), sim.vehicles.find((c) => c.role === 'through')!);
    // A car that is for ever about to drive over the crossing.
    const hold = () => { Object.assign(blocker, { x: p.x1 + 4, z: places.lanes.west, a: Math.PI, s: places.ends.east - p.x1 - 4, v: 5 }); };
    const waiting = new Map<number, number>();
    for (let n = 0; n < 400 * 30; n++) {
      hold();
      walkers.step(1 / 30);
      for (const w of walkers.list) if (w.waited > 0) waiting.set(w.id, Math.max(waiting.get(w.id) ?? 0, w.waited));
    }
    expect(Math.max(...waiting.values())).toBeGreaterThan(80);
    expect(Math.max(...waiting.values())).toBeLessThan(95);
    expect(walkers.list.length).toBeLessThanOrEqual(MOST);
  });
});

describe('the outside and the live data', () => {
  const er = new Set(model.beds.filter((b) => b.dept === 'ER').map((b) => b.id));
  /** A hospital in which every bed gets somebody new, very ill, with each state. */
  const live = (turn: number, run = 'a') => ({
    run, beds: model.beds.map((b) => ({ bedId: b.id, caseId: turn * 1000 + b.id, acuity: 1 })),
  }) as unknown as LiveState;
  const second = (o: Outside) => { for (let i = 0; i < 60; i++) o.step(1 / 60); };

  it('sends nobody out and calls no ambulance while nothing moves, and goes on as if nothing had been', () => {
    const [away, stayed] = [new Outside(places, er), new Outside(places, er)];
    for (const o of [away, stayed]) o.setLive(live(0));
    // Half an hour in a hidden tab. The state that comes first may still belong to the time before.
    for (let turn = 1; turn < 1800; turn++) away.setLive(live(turn));
    for (let i = 0; i < 20; i++) for (const o of [away, stayed]) second(o);
    const people = (o: Outside) => o.walkers.list.map((w) => [w.id, w.x, w.z]);
    expect(people(away)).toEqual(people(stayed));
    expect(away.sim.vehicles).toEqual(stayed.sim.vehicles);
    expect(away.sim.vehicles.some((c) => c.role === 'ambulance')).toBe(false);
  });

  it('sees people go home and an ambulance come while it plays, and starts again with another run', () => {
    const o = new Outside(places, er);
    const quiet = new Outside(places, er);
    for (let turn = 0; turn < 20; turn++) {
      o.setLive(live(turn));
      quiet.setLive(live(0));
      second(o);
      second(quiet);
    }
    expect(o.sim.vehicles.some((c) => c.role === 'ambulance')).toBe(true);
    expect(o.walkers.list.length).toBeGreaterThan(quiet.walkers.list.length);
    o.setLive(live(1, 'b'));
    const fresh = new Outside(places, er);
    expect(o.walkers.list.map((w) => [w.x, w.z])).toEqual(fresh.walkers.list.map((w) => [w.x, w.z]));
  });
});

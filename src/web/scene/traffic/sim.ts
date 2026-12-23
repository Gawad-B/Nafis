// What the vehicles do: spawning at the far ends of the road, keeping distance, braking, turning into
// the grounds, parking, backing out, the bus at its stop and the ambulance's errand. No three.js.
// Everything comes from one seed, so a run can be repeated.
//
// Why nothing collides: on the road each vehicle stops short of whatever stands on the way ahead of
// it; off the road only one car is under way at a time; and whoever goes out onto the road waits for
// a gap. The ambulance's drive and bays are its own.
import type { SitePlaces } from '../site';
import { SPEED, makeRoutes, sampleAt } from './roads';
import type { Path, Routes, Sample } from './roads';

export type Kind = 'sedan' | 'hatch' | 'suv' | 'taxi' | 'ambulance' | 'bus';

export const SIZE: Record<Kind, { length: number; width: number; base: number; wheel: number }> = {
  sedan: { length: 4.5, width: 1.82, base: 2.82, wheel: 0.33 },
  hatch: { length: 4.1, width: 1.78, base: 2.62, wheel: 0.33 },
  suv: { length: 4.6, width: 1.92, base: 2.92, wheel: 0.37 },
  taxi: { length: 4.5, width: 1.82, base: 2.82, wheel: 0.33 },
  ambulance: { length: 5.4, width: 2.26, base: 3.2, wheel: 0.38 },
  bus: { length: 11, width: 2.5, base: 6.6, wheel: 0.48 },
};

/** Muted paints: nothing that could be read as a status colour. */
export const PAINTS = ['#4a505a', '#232c3d', '#4d2624', '#8b8d92', '#2c2f35', '#33413a', '#15171a', '#b6b8ba', '#3a4f6b'];

/** The most vehicles under way at once. */
export const MAX_MOVING = 14;

export type Role = 'through' | 'drop' | 'park' | 'leave' | 'ambulance' | 'bus' | 'still' | 'boarding';

export interface Vehicle {
  id: number;
  kind: Kind;
  paint: string;
  role: Role;
  /** What a car from the east means to do when it reaches the driveway. */
  wants: 'drop' | 'park' | null;
  path: Path | null;
  s: number;
  v: number;
  at: number;
  stop: number;
  /** Seconds left at the stop it stands at. */
  wait: number;
  x: number;
  z: number;
  /** Heading: the nose points along (cos a, sin a) in (x, z). */
  a: number;
  back: boolean;
  braking: boolean;
  lights: boolean;
  beacon: boolean;
  /** How far the wheels have turned, in radians, and the angle of the front wheels. */
  spin: number;
  steer: number;
  /** The stall it stands in or is bound for, else -1. */
  stall: number;
  /** Seconds it has been standing without being meant to. */
  blocked: number;
  /** Steps until it looks along its way again, and what it saw: free metres and the speed for the turns ahead. */
  looked: number; free: number; limit: number;
}

/** A point on the ground that no vehicle may drive over: somebody on foot. */
export interface Person { x: number; z: number }

/** What people on foot have to know of: a car has parked or wants to go, or somebody has stopped. */
export interface TrafficEvent { kind: 'parked' | 'drop' | 'bus' | 'bay' | 'leaving'; car: Vehicle }

const BUS_PAINT = '#31596a';
const AMBULANCE_PAINT = '#e8eaea';

function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether a point lies in a vehicle's outline, grown by `by`. */
function covers(c: Vehicle, x: number, z: number, by: number): boolean {
  const size = SIZE[c.kind];
  const dx = x - c.x;
  const dz = z - c.z;
  const cos = Math.cos(c.a);
  const sin = Math.sin(c.a);
  return Math.abs(dx * cos + dz * sin) < size.length / 2 + by && Math.abs(dz * cos - dx * sin) < size.width / 2 + by;
}

export class TrafficSim {
  readonly vehicles: Vehicle[] = [];
  readonly people: Person[] = [];
  readonly events: TrafficEvent[] = [];
  /** With people on foot about, a parked car only goes once they have got in (see `depart`). */
  escorted = false;
  private routes: Routes;
  private rand: () => number;
  private ids = 0;
  private time = 0;
  private nextWest = 1;
  private nextEast = 4;
  private nextBus = 20;
  private nextLeave = 15;
  private ambulanceWanted = false;
  private near: Vehicle[] = [];
  private nearPeople: Person[] = [];
  private probe: Sample = { x: 0, z: 0, a: 0, s: 0, v: 0, back: false };

  constructor(readonly places: SitePlaces, seed = 1) {
    this.routes = makeRoutes(places);
    this.rand = random(seed);
    // The car park is already in use, and one ambulance stands in its bay.
    const free = places.stalls.x.map((_, i) => i);
    for (let n = 0; n < 8 && free.length; n++) {
      const i = free.splice(Math.floor(this.rand() * free.length), 1)[0];
      const c = this.make(this.carKind(), this.paint());
      Object.assign(c, { x: places.stalls.x[i], z: this.routes.stallZ, a: Math.PI / 2, stall: i });
    }
    Object.assign(this.make('ambulance', AMBULANCE_PAINT), { x: places.approach.x1, z: places.bayZ, a: Math.PI });
  }

  private paint() {
    return PAINTS[Math.floor(this.rand() * PAINTS.length)];
  }

  private carKind(): Kind {
    const r = this.rand();
    return r < 0.42 ? 'sedan' : r < 0.72 ? 'hatch' : 'suv';
  }

  private make(kind: Kind, paint: string): Vehicle {
    const c: Vehicle = {
      id: ++this.ids, kind, paint, role: 'still', wants: null, path: null, s: 0, v: 0, at: 0, stop: 0, wait: -1,
      x: 0, z: 0, a: 0, back: false, braking: false, lights: false, beacon: false, spin: 0, steer: 0, stall: -1, blocked: 0, looked: 0, free: 0, limit: 0,
    };
    this.vehicles.push(c);
    return c;
  }

  private drive(c: Vehicle, path: Path, role: Role, v: number) {
    Object.assign(c, { path, role, s: 0, v, at: 0, stop: 0, wait: -1, lights: true, blocked: 0, looked: 0 });
    c.at = sampleAt(path, 0, 0, this.probe);
    c.x = this.probe.x;
    c.z = this.probe.z;
    c.a = this.probe.a;
  }

  get moving(): number {
    let n = 0;
    for (const c of this.vehicles) if (c.path) n++;
    return n;
  }

  /** One car at a time is under way off the road. */
  private get groundsBusy(): boolean {
    return this.vehicles.some((c) => c.role === 'drop' || c.role === 'park' || c.role === 'leave' || c.role === 'boarding');
  }

  /** Asks for the ambulance to come. While it is on an errand, further calls join that one. */
  callAmbulance() {
    if (!this.vehicles.some((c) => c.role === 'ambulance')) this.ambulanceWanted = true;
  }

  /** Room at the far end of a lane for one more. */
  private clearEnd(x: number, z: number): boolean {
    return !this.vehicles.some((c) => c.path && Math.abs(c.z - z) < 1 && Math.abs(c.x - x) < 30);
  }

  private spawn() {
    const { ends, lanes } = this.places;
    if (this.ambulanceWanted && this.clearEnd(220, lanes.west)) {
      this.ambulanceWanted = false;
      const c = this.make('ambulance', AMBULANCE_PAINT);
      this.drive(c, this.routes.ambulance(220, 28), 'ambulance', SPEED.ambulance);
      c.beacon = true;
    }
    const moving = this.moving;
    if (moving >= MAX_MOVING) return;
    if (this.time >= this.nextBus && this.clearEnd(ends.east, lanes.west) && !this.vehicles.some((c) => c.role === 'bus')) {
      this.nextBus = this.time + 70 + this.rand() * 60;
      this.drive(this.make('bus', BUS_PAINT), this.routes.through(false, { x: this.places.busStop.x + 1.5, wait: 12 }), 'bus', SPEED.road);
      return;
    }
    if (this.time >= this.nextWest && this.clearEnd(ends.east, lanes.west)) {
      this.nextWest = this.time + 6 + this.rand() * 12;
      const r = this.rand();
      const wants = r < 0.22 ? 'drop' : r < 0.45 ? 'park' : null;
      const taxi = this.rand() < (wants === 'drop' ? 0.5 : 0.08);
      const c = taxi ? this.make('taxi', '#c6c0ae') : this.make(this.carKind(), this.paint());
      this.drive(c, this.routes.through(false), 'through', SPEED.road);
      c.wants = taxi && wants === 'park' ? 'drop' : wants;
    } else if (this.time >= this.nextEast && this.clearEnd(ends.west, lanes.east)) {
      this.nextEast = this.time + 6 + this.rand() * 12;
      const c = this.make(this.carKind(), this.paint());
      this.drive(c, this.routes.through(true), 'through', SPEED.road);
    }
  }

  /** A car from the east turns in, if nobody else is under way there and there is a place for it. */
  private turnIn(c: Vehicle) {
    const x = c.x;
    if (x > this.places.loop.east[1] + 30) return;
    const wants = c.wants;
    c.wants = null;
    if (x < this.places.loop.east[1] + 10 || this.groundsBusy) return;
    if (wants === 'drop') {
      this.drive(c, this.routes.dropOff(x, 9), 'drop', c.v);
      return;
    }
    const free = this.places.stalls.x.map((_, i) => i).filter((i) => !this.vehicles.some((o) => o.stall === i));
    if (this.places.stalls.x.length - free.length >= 11) return;
    const i = free[Math.floor(this.rand() * free.length)];
    this.drive(c, this.routes.park(x, i), 'park', c.v);
    c.stall = i;
  }

  private pullOut() {
    if (this.time < this.nextLeave || this.groundsBusy || this.moving >= MAX_MOVING) return;
    const parked = this.vehicles.filter((c) => !c.path && c.stall >= 0 && c.role === 'still');
    if (parked.length <= 4) return;
    this.nextLeave = this.time + 18 + this.rand() * 25;
    const c = parked[Math.floor(this.rand() * parked.length)];
    if (!this.escorted) return this.depart(c);
    c.role = 'boarding';
    this.events.push({ kind: 'leaving', car: c });
  }

  /** A parked car backs out and goes. */
  depart(c: Vehicle) {
    if (c.path || c.stall < 0) return;
    this.drive(c, this.routes.unpark(c.stall), 'leave', 0);
    c.stall = -1;
  }

  /** Nobody came to drive it: it is parked as before. */
  stays(c: Vehicle) {
    if (c.role === 'boarding') c.role = 'still';
  }

  /** Whether the near lane is free for somebody who wants to go out at `x`. */
  private gap(c: Vehicle): boolean {
    const { road } = this.places;
    return !this.vehicles.some((o) => o !== c && o.path && o.z > road && o.z < road + 4.5 && o.x > c.x - 18 && o.x < c.x + 42);
  }

  /** How far ahead on its way something stands in it: another vehicle or somebody on foot. */
  private room(c: Vehicle, look: number): number {
    const size = SIZE[c.kind];
    const half = size.length / 2;
    const side = size.width / 2;
    const path = c.path!;
    let hint = c.at;
    // Only what is near enough to be reached is looked at.
    const reach = look + size.length + 7;
    const near = this.near;
    near.length = 0;
    for (const o of this.vehicles) {
      if (o !== c && o.path && Math.abs(o.x - c.x) < reach && Math.abs(o.z - c.z) < reach) near.push(o);
    }
    const on = this.nearPeople;
    on.length = 0;
    for (const o of this.people) {
      if (Math.abs(o.x - c.x) < reach && Math.abs(o.z - c.z) < reach) on.push(o);
    }
    if (!near.length && !on.length) return Infinity;
    for (let d = 0.4; d <= look; d += 0.7) {
      if (c.s + d > path.length) break;
      hint = sampleAt(path, c.s + d, hint, this.probe);
      const p = this.probe;
      const front = p.back ? -half : half;
      const cos = Math.cos(p.a);
      const sin = Math.sin(p.a);
      for (let k = -1; k <= 1; k++) {
        const x = p.x + cos * front - sin * side * k;
        const z = p.z + sin * front + cos * side * k;
        for (const o of near) if (covers(o, x, z, 0.2)) return d;
        for (const o of on) if ((o.x - x) ** 2 + (o.z - z) ** 2 < 0.36) return d;
      }
    }
    return Infinity;
  }

  private move(c: Vehicle, dt: number) {
    const path = c.path!;
    const stop = path.stops[c.stop];
    const toStop = stop ? stop.s - c.s : Infinity;
    const look = (c.v * c.v) / 3.2 + 9;
    // Short of the bumper in front by a metre and a half on the road, less at walking speed.
    const margin = c.v > 4 ? 2.5 : 1.2;
    // Looking along the way is the costly part, so each vehicle does it a few times a second and in
    // between counts down what it covered.
    if (--c.looked < 0) {
      c.looked = (c.id % 3) + 2;
      c.free = this.room(c, look + margin);
      // Slow down ahead of a turn, not in it.
      let hint = c.at;
      c.limit = Infinity;
      for (let d = 0; d <= look; d += 1.5) {
        hint = sampleAt(path, c.s + d, hint, this.probe);
        c.limit = Math.min(c.limit, Math.sqrt(this.probe.v * this.probe.v + 2 * 1.2 * d));
      }
    }
    const space = Math.max(0, c.free - margin);
    const halt = Math.min(toStop, space);
    const allowed = Math.min(Math.sqrt(2 * 1.8 * halt), c.limit);
    const before = c.v;
    let v = allowed < c.v ? Math.max(allowed, c.v - 8 * dt) : Math.min(allowed, c.v + 1.4 * dt);
    if (halt > 0.02) v = Math.min(Math.max(v, 0.25), halt / dt);
    else v = 0;
    c.v = v;
    c.s += v * dt;
    c.free -= v * dt;
    c.braking = v === 0 || (before - v) / dt > 0.4;
    c.blocked = v === 0 && !(stop && toStop < 0.1 && stop.tag !== 'yield') ? c.blocked + dt : 0;

    if (stop && stop.s - c.s < 0.05) {
      c.s = stop.s;
      c.v = 0;
      if (stop.tag === 'yield') {
        if (this.gap(c)) c.stop++;
      } else {
        if (c.wait < 0) {
          c.wait = stop.wait;
          if (this.escorted && (stop.tag === 'drop' || stop.tag === 'bus' || stop.tag === 'bay')) this.events.push({ kind: stop.tag, car: c });
        }
        c.wait -= dt;
        if (c.wait <= 0) {
          c.wait = -1;
          c.stop++;
          if (stop.tag === 'bay') c.beacon = false;
        }
      }
    }

    c.at = sampleAt(path, c.s, c.at, this.probe);
    c.x = this.probe.x;
    c.z = this.probe.z;
    c.a = this.probe.a;
    c.back = this.probe.back;
    c.spin += ((c.back ? -1 : 1) * v * dt) / SIZE[c.kind].wheel;
    // The front wheels point where the curve goes, a little ahead of it.
    sampleAt(path, c.s + 1.2, c.at, this.probe);
    const ahead = this.probe.a;
    const run = this.probe.s;
    const gear = this.probe.back;
    sampleAt(path, c.s - 0.2, c.at, this.probe);
    const span = Math.max(0.5, Math.min(run, path.length) - Math.max(0, this.probe.s));
    const turn = gear === c.back ? Math.atan2(Math.sin(ahead - this.probe.a), Math.cos(ahead - this.probe.a)) : 0;
    const want = Math.max(-0.6, Math.min(0.6, Math.atan((SIZE[c.kind].base * turn) / span) * (c.back ? -1 : 1)));
    c.steer += (want - c.steer) * Math.min(1, dt * 6);

    // Once out on the road again the grounds are free for the next car.
    if ((c.role === 'drop' || c.role === 'leave') && c.z > this.places.road + 2 && c.x < this.places.loop.west[0]) c.role = 'through';
    if (c.role === 'park' && path.length - c.s < 0.05) {
      Object.assign(c, { path: null, role: 'still', v: 0, lights: false, braking: false, steer: 0 });
      if (this.escorted) this.events.push({ kind: 'parked', car: c });
    }
  }

  step(dt: number) {
    this.time += dt;
    this.spawn();
    this.pullOut();
    for (let i = 0; i < this.vehicles.length; i++) {
      const c = this.vehicles[i];
      if (!c.path) continue;
      if (c.wants) this.turnIn(c);
      this.move(c, dt);
      // Gone, at the far end of the road.
      if (c.path && c.path.length - c.s < 0.05) this.vehicles.splice(i--, 1);
    }
  }

  /** Lives through `seconds` without being looked at, so that the road is not empty at first. */
  run(seconds: number) {
    for (let t = 0; t < seconds; t += 0.05) this.step(0.05);
  }
}

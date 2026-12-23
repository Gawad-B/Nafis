// The people outside: each has a way to walk and does something at its end. No three.js, so it can be
// tested. A road is only stepped onto when no vehicle can no longer stop, and while somebody is on it
// the vehicles are told, so that they wait short of the whole crossing.
import { STRIDE } from '../life/gait';
import type { Action } from '../life/gait';
import type { Role } from '../life/sim';
import type { SitePlaces } from '../site';
import { sampleAt } from './roads';
import type { Sample } from './roads';
import { SIZE } from './sim';
import type { TrafficSim, Vehicle } from './sim';

/** How many are about when nothing in particular happens, and the most there can be. */
export const CROWD = 30;
export const MOST = 48;
/** Up to this many somebody who was discharged still comes out; the places above are for the people of cars and the bus. */
const BUSY = 36;
/** The last places are kept for those who drive a car away: it waits for them. */
const DRIVERS = 2;
/** Discharged and not yet out of the doors, at most. More would come out as a procession. */
const DUE = 3;
/** With fewer visitors than this in the building nobody goes out, and with more nobody comes in on foot. */
const FEW = 5;
const MANY = 40;
/** The places at the bus stop, which are as many as get on. */
const BUS_PLACES = [-1.6, -0.8, 0, 0.8, 1.6];
/** Whoever has waited this long at a road gives up and turns back. */
const PATIENCE = 90;
/** People keep their middles this far apart, and look this far ahead to step aside in time. */
const APART = 0.55;
/** From one place at the edge of a road to the next. */
const LANE = 0.62;
const AHEAD = 2.4;

/** The piece of a road or driveway that somebody walks over. */
export interface Crossing { x0: number; x1: number; z0: number; z1: number }

const strip = (x: number, half: number, z0: number, z1: number): Crossing => ({ x0: x - half, x1: x + half, z0, z1 });

/** One point of a way. `cross` marks the stretch that starts here as going over a road. */
export interface Point { x: number; z: number; cross?: Crossing }

/** What happens at the end of a way. */
type End =
  | { do: 'vanish'; inside?: boolean; car?: Vehicle }
  | { do: 'stay'; action: Action; heading: number; seconds: number; then: () => void }
  | { do: 'bus' };

export interface Walker {
  id: number;
  seed: number;
  role: Role;
  female: boolean;
  old: boolean;
  size: number;
  x: number;
  z: number;
  heading: number;
  action: Action;
  /** In strides, for the legs. */
  walked: number;
  /** 0 there, 1 gone: at the doors and at the ends of the pavements. */
  fade: number;
  way: Point[];
  next: number;
  end: End;
  /** Seconds left of staying somewhere. */
  left: number;
  speed: number;
  /** Seconds before setting out. */
  delay: number;
  /** Who appears out of a door or a car fades in over the first steps, and whoever goes in, out. */
  gone: number;
  appears: boolean;
  /** On this crossing now, once it was safe to step onto it. */
  over: Crossing | null;
  /** The place at the edge of the road that is theirs while they wait. */
  slot: { x: number; z: number } | null;
  /** Seconds waited at a road, or for the way out of a door to be free. */
  waited: number;
  /** Speed over the ground, in metres a second. */
  vx: number;
  vz: number;
  /** Steps until they look round again, and what came of it: metres a second to the side, and the part of the usual pace. */
  looked: number; side: number; pace: number;
}

/** A stretcher between the ambulance and the doors, with its two bearers. */
export interface Stretcher {
  x: number;
  z: number;
  heading: number;
  walked: number;
  /** Carries somebody, or comes back empty. */
  full: boolean;
  from: Point;
  to: Point;
  wait: number;
}

function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const within = (v: number, from: number, to: number) => Math.max(from, Math.min(to, v));

const probe: Sample = { x: 0, z: 0, a: 0, s: 0, v: 0, back: false };

/** Whether no vehicle that is under way would have to run over somebody who steps onto this crossing. */
export function safe(crossing: Crossing, sim: TrafficSim): boolean {
  return !sim.vehicles.some((c) => {
    if (!c.path) return false;
    const { length, width } = SIZE[c.kind];
    // Room to stop comfortably at its speed now, and a little more. One that has been waiting a while
    // gets its turn before anybody else steps out.
    const moves = c.v > 0.2 || c.blocked > 5;
    const reach = length / 2 + (moves ? (c.v * c.v) / 3 + c.v * 1.5 + 4 : 0.6);
    if (Math.abs(c.x - (crossing.x0 + crossing.x1) / 2) > reach + 12 || Math.abs(c.z - (crossing.z0 + crossing.z1) / 2) > reach + 12) return false;
    let hint = c.at;
    for (let d = -length / 2; d <= reach; d += 0.8) {
      hint = sampleAt(c.path, c.s + d, hint, probe);
      // Beyond the ends of its way the car's own length still counts.
      const past = c.s + d - probe.s;
      const x = probe.x + Math.cos(probe.a) * past * (probe.back ? -1 : 1);
      const z = probe.z + Math.sin(probe.a) * past * (probe.back ? -1 : 1);
      const side = width / 2 + 0.3;
      if (x > crossing.x0 - side && x < crossing.x1 + side && z > crossing.z0 - side && z < crossing.z1 + side) return true;
    }
    return false;
  });
}

export class Walkers {
  readonly list: Walker[] = [];
  readonly stretchers: Stretcher[] = [];
  /** How many of those who came in from outside are in the building. Never below none. */
  inside = 20;
  private rand: () => number;
  private ids = 0;
  private nextOne = 0;
  /** Discharged and still to come out of the doors, and seconds until the next of them does. */
  private due = 0;
  private nextHome = 0;
  /** The cars that wait for their people, and how many have got in. */
  private boarding = new Map<Vehicle, number>();
  /** Crossings with somebody on them now. */
  private busy: Crossing[] = [];

  /** The path to the main doors goes over the loop road here, west of where cars set people down. */
  readonly loopCrossing: Crossing;
  /** And over the main road, straight out from the doors. */
  readonly roadCrossing: Crossing;

  /** Where driveways cut across the walks, from x to x. */
  private driveways: number[][] = [];
  /** Lamp posts and the like, which one walks round. */
  private posts: { x: number; z: number }[] = [];

  constructor(private sim: TrafficSim, seed = 2) {
    const p: SitePlaces = sim.places;
    this.rand = random(seed);
    const { loop, road } = p.zebras;
    this.loopCrossing = strip(loop.x, loop.half, loop.z0, loop.z1);
    this.roadCrossing = strip(road.x, road.half, road.z0, road.z1);
    this.driveways = [p.loop.west, p.loop.east, [p.approach.x0, p.approach.x1]].map(([x0, x1]) => [x0 - 0.6, x1 + 0.6]);
    this.posts = [...p.lamps, ...p.posts.canopy, ...p.posts.ambulance];
    sim.escorted = true;
    // Two pairs talk by the doors and some sit about from the start.
    for (const dx of [3.6, -8]) this.talk(p.ex + dx, p.front + 4.4);
    for (let i = 0; i < 4; i++) this.toBench(true);
    // The rest are already somewhere on their way.
    for (let i = 0; this.list.length < CROWD && i < 60; i++) {
      this.start();
      const w = this.list[this.list.length - 1];
      w.delay = 0;
      this.jump(w, this.rand());
    }
  }

  /** Marks, on a walk that runs east or west, each driveway it goes over. */
  private split(way: Point[]): Point[] {
    const { loop, road } = this.sim.places;
    const out: Point[] = [way[0]];
    for (let i = 1; i < way.length; i++) {
      const a = way[i - 1];
      const b = way[i];
      if (!a.cross && Math.abs(b.z - a.z) < 1.5 && a.z > loop.z1 && a.z < road) {
        const east = b.x > a.x;
        const over = this.driveways.filter(([x0, x1]) => Math.min(a.x, b.x) < x0 - 0.3 && Math.max(a.x, b.x) > x1 + 0.3)
          .sort((p, q) => (east ? p[0] - q[0] : q[0] - p[0]));
        for (const [x0, x1] of over) {
          const [near, far] = east ? [x0 - 0.3, x1 + 0.3] : [x1 + 0.3, x0 - 0.3];
          const z = a.z + ((b.z - a.z) * (near - a.x)) / (b.x - a.x);
          // As wide as the pavement, so that two can pass on it. The same for all who walk there.
          const cross = z > this.pavement - 1 ? { x0, x1, z0: this.pavement - 1.3, z1: this.pavement + 0.4 } : { x0, x1, z0: z - 0.6, z1: z + 0.6 };
          out.push({ x: near, z, cross }, { x: far, z });
        }
      }
      out.push(b);
    }
    return out;
  }

  private make(way: Point[], end: End, appears = true, role: Role = 'visitor'): Walker {
    const r = this.rand;
    const old = r() < 0.18;
    const size = 0.93 + r() * 0.13;
    // Nobody walks in the very footsteps of the one before.
    const dx = (r() - 0.5) * 0.7;
    const dz = (r() - 0.5) * 0.5;
    const share = r();
    const own = way.map((p, i) => {
      const [a, b] = i < way.length - 1 ? [p, way[i + 1]] : [way[Math.max(0, i - 1)], p];
      const d = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const [rx, rz] = [-(b.z - a.z) / d, (b.x - a.x) / d];
      // Everybody keeps to their right, on a road as far over as it is wide, so that few meet head on.
      if (p.cross) return { ...p, x: p.x + Math.sign(rx) * share * Math.max(0, (p.cross.x1 - p.cross.x0) / 2 - 0.35) };
      return { ...p, x: p.x + dx * 0.6 + rx * 0.3, z: p.z + dz * 0.6 + rz * 0.3 };
    });
    for (let i = 0; i < own.length - 1; i++) {
      if (!way[i].cross) continue;
      const lane = own[i].x;
      // The far side of a crossing is straight ahead of the near one, and so are the steps up to it and away from it:
      // nobody cuts through those who wait.
      own[i + 1].x = lane;
      if (i > 1 && Math.abs(way[i - 1].x - way[i].x) < 2.1) own[i - 1].x = lane;
      if (i + 2 < own.length - 1 && Math.abs(way[i + 2].x - way[i].x) < 2.1) own[i + 2].x = lane;
    }
    const walk = this.split(own);
    const w: Walker = {
      id: ++this.ids, seed: r() * 100, role, female: r() < 0.5, old, size,
      x: walk[0].x, z: walk[0].z, heading: 0, action: 'walk', walked: r(), fade: 0, way: walk, next: 1, end,
      left: 0, speed: (old ? 0.85 : 1.15 + r() * 0.3) * size, delay: 0, gone: 0, appears, over: null, slot: null, waited: 0, vx: 0, vz: 0, looked: 0, side: 0, pace: 1,
    };
    if (walk.length > 1) w.heading = Math.atan2(walk[1].x - walk[0].x, walk[1].z - walk[0].z);
    this.list.push(w);
    return w;
  }

  /** How many more may come out of cars, the bus or the doors. */
  private get room(): number {
    return Math.max(0, MOST - DRIVERS - this.list.length);
  }

  /** Somebody who came in from outside goes out again. */
  private goesOut() {
    this.inside = Math.max(0, this.inside - 1);
  }

  private stay(w: Walker, action: Action, heading: number, seconds: number, then: () => void) {
    w.end = { do: 'stay', action, heading, seconds, then };
  }

  private talk(x: number, z: number) {
    for (const [dx, heading] of [[-0.42, Math.PI / 2], [0.42, -Math.PI / 2]]) {
      const w = this.make([{ x: x + dx, z }], { do: 'vanish' }, false);
      Object.assign(w, { x: x + dx, z, heading, action: 'talk' });
      w.way = [{ x: x + dx, z }];
      w.left = 1e9;
      this.stay(w, 'talk', heading, 1e9, () => {});
    }
  }

  // ---------- The ways ----------

  private get loopX() {
    return this.sim.places.zebras.loop.x;
  }

  private get roadX() {
    return this.sim.places.zebras.road.x;
  }

  /** From inside the main doors down to the pavement side of the drive. */
  private outOfDoors(): Point[] {
    const p = this.sim.places;
    return [{ x: p.ex - 1, z: p.front + 0.5 }, { x: p.ex - 1.6, z: p.front + 3 }, { x: this.loopX, z: p.drive.z0 - 1 }];
  }

  /** From the doors over the loop road onto the forecourt. */
  private toForecourt(): Point[] {
    const c = this.loopCrossing;
    return [...this.outOfDoors(), { x: this.loopX, z: c.z0 - 0.3, cross: c }, { x: this.loopX, z: c.z1 + 0.5 }];
  }

  /** The pavement beside the road, on the hospital's side. */
  private get pavement() {
    return this.sim.places.road - 0.55;
  }

  /** A free place at the bus stop, or null: a bus takes no more than stand there. */
  private busPlace(): { x: number; z: number } | null {
    const { busStop } = this.sim.places;
    const free = BUS_PLACES.map((dx) => busStop.x + dx)
      .filter((x) => !this.list.some((w) => w.end.do === 'bus' && Math.abs(w.way[w.way.length - 1].x - x) < 0.1));
    return free.length ? { x: free[Math.floor(this.rand() * free.length)], z: busStop.z + 0.3 + this.rand() * 0.35 } : null;
  }

  /** Over the road from the far pavement and in, or out and over. */
  private overRoad(out: boolean) {
    const c = this.roadCrossing;
    const far = this.sim.places.road + 9.7;
    const x = this.roadX;
    const end = x + (this.rand() < 0.5 ? -1 : 1) * (25 + this.rand() * 35);
    const way: Point[] = [
      ...this.toForecourt(), { x: x - 2, z: this.pavement - 1.6 }, { x, z: this.pavement, cross: c },
      { x, z: c.z1 + 0.6 }, { x: end, z: far },
    ];
    if (out) this.make(way, { do: 'vanish' });
    else {
      // The same way backwards: a crossing is marked where it is stepped onto.
      const back = way.map((p) => ({ x: p.x, z: p.z })).reverse() as Point[];
      for (let i = 0; i < back.length; i++) {
        const j = back.length - 1 - i;
        if (j > 0 && way[j - 1].cross) back[i].cross = way[j - 1].cross;
      }
      this.make(back, { do: 'vanish', inside: true });
    }
  }

  /** To the bus stop, or over the road when it is full. */
  private toBus() {
    const place = this.busPlace();
    if (!place) return this.overRoad(true);
    const w = this.make([...this.toForecourt(), { x: this.loopX, z: this.pavement }, { x: place.x + 2, z: this.pavement }, place], { do: 'bus' });
    w.way[w.way.length - 1] = place;
  }

  private backIn(from: { x: number; z: number }): Point[] {
    const c = this.loopCrossing;
    const p = this.sim.places;
    return [
      { x: from.x, z: from.z }, { x: this.loopX, z: from.z }, { x: this.loopX, z: c.z1 + 0.5, cross: c }, { x: this.loopX, z: c.z0 - 0.3 },
      { x: p.ex - 1.6, z: p.front + 3 }, { x: p.ex - 1, z: p.front + 0.5 },
    ];
  }

  /** To a free bench for a while and in again; false when every bench is taken. */
  private toBench(seated = false): boolean {
    const p = this.sim.places;
    const benches = p.gardens.x.map((x) => ({ x: x + 4.45, z: p.gardens.z }))
      .filter((b) => !this.list.some((w) => w.end.do === 'stay' && Math.abs(w.way[w.way.length - 1].x - b.x) < 0.3 && Math.abs(w.way[w.way.length - 1].z - b.z) < 1));
    if (!benches.length) return false;
    const bench = benches[Math.floor(this.rand() * benches.length)];
    const z = bench.z + (this.rand() - 0.5) * 1.2;
    const south = p.gardens.z + p.gardens.depth / 2 + 0.7;
    this.goesOut();
    const w = this.make(
      [...this.toForecourt(), { x: this.loopX, z: south }, { x: bench.x - 0.6, z: south }, { x: bench.x, z }],
      { do: 'vanish' },
    );
    w.way[w.way.length - 1] = { x: bench.x, z };
    this.stay(w, 'sit', -Math.PI / 2, 40 + this.rand() * 80, () => {
      w.way = this.split([{ x: w.x, z: w.z }, ...this.backIn({ x: bench.x - 0.6, z: south })]);
      w.next = 1;
      w.end = { do: 'vanish', inside: true };
    });
    if (seated) {
      Object.assign(w, { x: bench.x, z, next: w.way.length, action: 'sit', heading: -Math.PI / 2, appears: false });
      w.left = 10 + this.rand() * 90;
    }
    return true;
  }

  /** Somebody passing by, on either pavement or along the river. */
  private passBy() {
    const p = this.sim.places;
    const r = this.rand();
    const z = r < 0.45 ? p.road + 9.7 : r < 0.6 ? this.pavement + 0.1 : p.bankZ;
    const middle = z === p.bankZ ? p.ex - 40 : p.ex - 25;
    const half = 55 + this.rand() * 25;
    const way = [{ x: middle - half, z }, { x: middle + half, z }];
    this.make(this.rand() < 0.5 ? way : way.reverse(), { do: 'vanish' });
  }

  private start() {
    let r = this.rand();
    // A building that has emptied takes people in, and a full one lets them out.
    if (r < 0.62 && this.inside < FEW) r = 0.3;
    else if (r >= 0.2 && r < 0.4 && this.inside > MANY) r = 0;
    if (r < 0.2) {
      this.goesOut();
      this.overRoad(true);
    } else if (r < 0.4) this.overRoad(false);
    else if (r < 0.52) {
      this.goesOut();
      this.toBus();
    } else if (r >= 0.62 || !this.toBench()) this.passBy();
  }

  /** Puts somebody part of the way along, as if they had set out a while ago. */
  private jump(w: Walker, share: number) {
    // Never onto a road: only up to the first crossing.
    let last = w.way.findIndex((p) => p.cross);
    if (last < 0) last = w.way.length - 1;
    const at = share * last;
    const i = Math.floor(at);
    const a = w.way[i];
    const b = w.way[Math.min(i + 1, w.way.length - 1)];
    w.x = a.x + (b.x - a.x) * (at - i);
    w.z = a.z + (b.z - a.z) * (at - i);
    w.next = Math.min(i + 1, w.way.length - 1);
    w.appears = false;
  }

  // ---------- What vehicles set off ----------

  /** Somebody has been discharged: out of the main doors and away, as soon as there is room (see `step`). */
  discharge() {
    this.due = Math.min(DUE, this.due + 1);
  }

  private fromCar(c: Vehicle, wanted: number) {
    const p = this.sim.places;
    const n = Math.min(wanted, this.room);
    for (let i = 0; i < n; i++) {
      let way: Point[];
      if (c.stall >= 0) {
        // Between this car and the next, over the drive, and along its far side to the doors.
        const x = c.x + 1.4;
        const aisle = strip(x, 0.5, p.drive.z0, p.drive.z1);
        way = [
          { x, z: c.z - 0.5 + i * 0.9 }, { x, z: p.drive.z1 + 0.3, cross: aisle }, { x, z: p.drive.z0 - 0.9 },
          { x: this.loopX, z: p.drive.z0 - 1 }, { x: p.ex - 1.6, z: p.front + 3 }, { x: p.ex - 1, z: p.front + 0.5 },
        ];
      } else {
        // Set down at the doors, on the car's right, which is its north side.
        way = [{ x: c.x - 0.4 + i * 0.8, z: c.z - 1.5 }, { x: p.ex - 1.2, z: p.front + 3.5 }, { x: p.ex - 1, z: p.front + 0.5 }];
      }
      const w = this.make(way, { do: 'vanish', inside: true }, true, c.stall < 0 && i === 0 ? 'patient' : 'visitor');
      w.way = this.split(way);
      w.x = way[0].x;
      w.z = way[0].z;
      w.delay = 1.2 + i * 1.6;
      w.fade = 1;
    }
  }

  private toCar(c: Vehicle) {
    const p = this.sim.places;
    const n = this.rand() < 0.7 ? 1 : 2;
    this.boarding.set(c, 0);
    for (let i = 0; i < n; i++) {
      const x = c.x + 1.4;
      const aisle = strip(x, 0.5, p.drive.z0, p.drive.z1);
      const way: Point[] = [
        { x: p.ex - 1, z: p.front + 0.5 }, { x: p.ex - 1.6, z: p.front + 3 }, { x: this.loopX, z: p.drive.z0 - 1 },
        { x, z: p.drive.z0 - 0.9, cross: aisle }, { x, z: p.drive.z1 + 0.3 }, { x, z: c.z - 0.3 },
      ];
      this.goesOut();
      const w = this.make(way, { do: 'vanish', car: c });
      w.way = this.split(way);
      w.delay = i * 1.8;
      // Somebody in a hurry, or the car would wait for a minute and more.
      w.speed *= 1.25;
    }
  }

  private bus(c: Vehicle) {
    // The doors are on the bus's right, the side of the pavement, 4.5 m ahead of its middle.
    const door = { x: c.x + Math.cos(c.a) * 4.55, z: c.z - 1.45 };
    let n = 0;
    for (const w of this.list) {
      if (w.end.do !== 'bus' || w.next < w.way.length) continue;
      w.way = this.split([{ x: w.x, z: w.z }, { x: door.x, z: this.pavement + 0.2 }, door]);
      w.next = 1;
      w.speed = 1.6;
      w.end = { do: 'vanish' };
      w.delay = n++ * 0.9;
    }
    const off = Math.min(this.room, Math.floor(this.rand() * 3));
    for (let i = 0; i < off; i++) {
      const way = [door, { x: door.x + 1.5, z: this.pavement }, ...this.backIn({ x: this.loopX, z: this.pavement }).slice(1)];
      const w = this.make(way, { do: 'vanish', inside: true });
      w.way = this.split(way);
      w.x = door.x;
      w.z = door.z;
      w.delay = 1 + i * 1.4;
      w.fade = 1;
    }
  }

  /** The ambulance has backed in: its crew take somebody to the doors. */
  private unload(c: Vehicle) {
    // Half drawn out of the back doors, and on through the doors of the building.
    const back = SIZE.ambulance.length / 2 + 0.8;
    const from = { x: c.x - Math.cos(c.a) * back, z: c.z - Math.sin(c.a) * back };
    const to = { x: this.sim.places.erDoor.x + 1.6, z: from.z };
    this.stretchers.push({ x: from.x, z: from.z, heading: Math.atan2(to.x - from.x, to.z - from.z), walked: 0, full: true, from, to, wait: 3 });
  }

  // ---------- Going on ----------

  /** One second or less for one person; false once they are gone. */
  private move(w: Walker, dt: number): boolean {
    w.vx = w.vz = 0;
    if (w.delay > 0 || (w.appears && w.gone === 0 && this.spotTaken(w, dt))) {
      w.delay -= dt;
      w.fade = w.appears && w.gone === 0 ? 1 : w.fade;
      w.action = 'stand';
      return true;
    }
    if (w.next >= w.way.length) return this.arrived(w, dt);
    const to = w.way[w.next];
    const crossing = w.way[w.next - 1].cross;
    if (crossing && !w.over) {
      if (!safe(crossing, this.sim)) {
        w.action = 'stand';
        w.waited += dt;
        if (w.waited > PATIENCE) this.turnBack(w);
        return true;
      }
      w.over = crossing;
      w.slot = null;
      w.waited = 0;
    }
    if (w.over) this.busy.push(w.over);

    const last = w.next === w.way.length - 1;
    let tx = to.x;
    let tz = to.z;
    if (to.cross && !w.slot && Math.hypot(to.x - w.x, to.z - w.z) < 3) w.slot = this.slotAt(w, w.next);
    if (to.cross && w.slot) ({ x: tx, z: tz } = w.slot);
    else if (crossing) {
      // Straight over, on the side one is on.
      if (this.alongX(w.way, w.next - 1)) tz = within(w.z, crossing.z0 + 0.3, crossing.z1 - 0.3);
      else tx = within(w.x, crossing.x0 + 0.3, crossing.x1 - 0.3);
    }
    const d = Math.hypot(tx - w.x, tz - w.z);
    if (d > 1e-6) {
      const ux = (tx - w.x) / d;
      const uz = (tz - w.z) / d;
      // Looking round is the costly part, so everybody does it a few times a second.
      if (--w.looked < 0) {
        w.looked = 2;
        this.giveWay(w, ux, uz, d);
      }
      const { side } = w;
      const go = Math.min(d, w.speed * w.pace * dt);
      let x = w.x + ux * go;
      let z = w.z + uz * go;
      if (side) {
        const beside = { x: x - uz * side * dt, z: z + ux * side * dt };
        if (this.mayStand(w, beside.x, beside.z)) ({ x, z } = beside);
      }
      this.shift(w, x, z, dt);
      const want = Math.atan2(w.vx, w.vz);
      if (go > 0 || side) w.heading += Math.atan2(Math.sin(want - w.heading), Math.cos(want - w.heading)) * Math.min(1, dt * 8);
    }
    const moved = Math.hypot(w.vx, w.vz) * dt;
    w.action = moved > 0.15 * dt ? 'walk' : 'stand';
    w.gone += moved;
    // Out of a door or a car over the first steps, into it over the last.
    const left = Math.hypot(tx - w.x, tz - w.z);
    let fade = w.appears ? Math.max(0, 1 - w.gone / 0.8) : 0;
    if (w.end.do === 'vanish' && last) fade = Math.max(fade, 1 - left / 0.8);
    w.fade = Math.min(1, fade);
    // Corners may be cut a little; the edge of a road and the end of the way are gone to.
    if (left < (last || to.cross || crossing ? 0.06 : 0.5)) {
      w.next++;
      w.over = null;
    }
    return true;
  }

  /** Whether the stretch that starts at point `i` of a way runs east or west. */
  private alongX(way: Point[], i: number): boolean {
    const [a, b] = [way[i], way[i + 1]];
    return Math.abs(b.x - a.x) > Math.abs(b.z - a.z);
  }

  /** A free place at the edge of the road before point `i` of the way: side by side on one's own half, then behind. */
  private slotAt(w: Walker, i: number): { x: number; z: number } {
    const edge = w.way[i];
    const beyond = w.way[i + 1];
    const c = edge.cross!;
    const along = this.alongX(w.way, i);
    const [from, to] = along ? [c.z0 + 0.3, c.z1 - 0.3] : [c.x0 + 0.3, c.x1 - 0.3];
    const own = within(along ? edge.z : edge.x, from, to);
    const lanes = Math.max(1, Math.floor((to - from) / LANE + 1e-6) + 1);
    const first = (from + to) / 2 - ((lanes - 1) * LANE) / 2;
    const middle = (from + to) / 2;
    const onto = Math.sign(along ? beyond.x - edge.x : beyond.z - edge.z);
    const taken = (x: number, z: number) => this.list.some((o) => o.slot && Math.abs(o.slot.x - x) < 0.4 && Math.abs(o.slot.z - z) < 0.4);
    let best = { x: edge.x, z: edge.z };
    let least = Infinity;
    for (let row = 0; row < 4; row++) {
      for (let k = 0; k < lanes; k++) {
        const lane = first + k * LANE;
        // The other half is for those who come the other way.
        const cost = row * 1.5 + Math.abs(lane - own) + ((lane - middle) * (own - middle) < -0.01 ? 3 : 0);
        const x = along ? edge.x - onto * row * LANE : lane;
        const z = along ? lane : edge.z - onto * row * LANE;
        if (cost < least && !taken(x, z)) {
          least = cost;
          best = { x, z };
        }
      }
    }
    return best;
  }

  /** Metres still to go before the edge of the road at point `i` of the way, whatever the side one is on. */
  private short(w: Walker, edge: Point, i: number): number {
    const beyond = w.way[i + 1];
    return this.alongX(w.way, i) ? (edge.x - w.x) * Math.sign(beyond.x - edge.x) : (edge.z - w.z) * Math.sign(beyond.z - edge.z);
  }

  /** Nobody comes out of a door or a car into somebody who stands right there, unless that one stays. */
  private spotTaken(w: Walker, dt: number): boolean {
    w.waited += dt;
    if (w.waited < 8 && this.list.some((o) => o !== w && o.fade < 1 && Math.abs(o.x - w.x) < 0.7 && Math.abs(o.z - w.z) < 0.7)) return true;
    w.waited = 0;
    return false;
  }

  /** The way back over what has been walked. Whoever was bound for a car leaves it where it stands. */
  private turnBack(w: Walker) {
    const back = w.way.slice(0, w.next - 1).reverse().map((p) => ({ x: p.x, z: p.z }));
    const inside = Math.abs(w.way[0].z - this.sim.places.front) < 1;
    w.way = this.split([{ x: w.x, z: w.z }, ...(back.length ? back : [{ x: w.x + 0.1, z: w.z }])]);
    // Over the crossings that were behind, from the other side.
    for (let i = 1; i < w.way.length; i++) {
      const [a, b] = [w.way[i - 1], w.way[i]];
      const c = [this.loopCrossing, this.roadCrossing].find((o) => Math.min(a.z, b.z) < o.z0 && Math.max(a.z, b.z) > o.z1 && a.x > o.x0 && a.x < o.x1);
      if (c) a.cross = c;
    }
    w.next = 1;
    w.waited = 0;
    w.over = null;
    w.slot = null;
    w.end = { do: 'vanish', inside };
  }

  /**
   * How to get past the others: metres a second to the side (positive to the right of `ux, uz`), and which part of
   * the usual pace.
   */
  private giveWay(w: Walker, ux: number, uz: number, left: number) {
    let side = 0;
    let pace = 1;
    let nearest = AHEAD;
    const look = (x: number, z: number, vx: number, vz: number, id: number) => {
      const dx = x - w.x;
      const dz = z - w.z;
      if (dx > AHEAD || dx < -AHEAD || dz > AHEAD || dz < -AHEAD) return;
      const ahead = dx * ux + dz * uz;
      // Whoever is beyond the place one goes to is not in the way.
      if (ahead < 0.05 || ahead > Math.min(nearest, left + APART)) return;
      const aside = dz * ux - dx * uz;
      const gap = Math.abs(aside);
      if (gap > APART + 0.1) return;
      const closing = w.speed - (vx * ux + vz * uz);
      if (closing < 0.05) return;
      nearest = ahead;
      // Head on both step to their right. Otherwise to the side where more room is.
      const right = gap < 0.12 ? vx * ux + vz * uz < 0 || w.id > id : aside < 0;
      side = (right ? 1 : -1) * Math.min(0.8, Math.max(0.25, ((APART + 0.12 - gap) * closing) / Math.max(0.3, ahead - 0.3)));
      if (ahead < 0.95 && gap < 0.42) pace = Math.max(0.25, Math.min(1, (vx * ux + vz * uz) / w.speed));
    };
    for (const o of this.list) if (o !== w && o.fade < 0.5) look(o.x, o.z, o.vx, o.vz, o.id);
    for (const post of this.posts) look(post.x, post.z, 0, 0, 0);
    w.side = side;
    w.pace = pace;
  }

  /** Nobody steps aside onto a road, or into a lamp post, a planter or a garden. */
  private mayStand(w: Walker, x: number, z: number): boolean {
    if (w.over) {
      const c = w.over;
      const along = this.alongX(w.way, w.next - 1);
      // Once off the road again there is room on both sides.
      if (along ? x < c.x0 || x > c.x1 : z < c.z0 || z > c.z1) return true;
      const [from, to, now, then] = along ? [c.z0, c.z1, w.z, z] : [c.x0, c.x1, w.x, x];
      const middle = (from + to) / 2;
      return (then > from + 0.2 && then < to - 0.2) || Math.abs(then - middle) <= Math.abs(now - middle);
    }
    const enters = (r: { x0: number; x1: number; z0: number; z1: number }, by: number) =>
      x > r.x0 - by && x < r.x1 + by && z > r.z0 - by && z < r.z1 + by && !(w.x > r.x0 - by && w.x < r.x1 + by && w.z > r.z0 - by && w.z < r.z1 + by);
    const { drivable, obstacles } = this.sim.places;
    return !drivable.some((r) => enters(r, 0)) && !obstacles.some((r) => enters(r, 0.15));
  }

  /** Puts somebody a step further, with the legs to it. */
  private shift(w: Walker, x: number, z: number, dt: number) {
    w.vx += (x - w.x) / dt;
    w.vz += (z - w.z) / dt;
    w.walked += Math.hypot(x - w.x, z - w.z) / (STRIDE * w.size);
    w.x = x;
    w.z = z;
  }

  /** Whoever has come too close to somebody else is moved off them: walkers most, those who sit or talk not at all. */
  private separate(dt: number) {
    const gives = (w: Walker) => {
      if (w.next >= w.way.length) return 0;
      return w.way[w.next - 1].cross && !w.over ? 0.35 : 1;
    };
    for (let i = 0; i < this.list.length; i++) {
      const a = this.list[i];
      if (a.fade >= 0.5) continue;
      for (let j = i + 1; j < this.list.length; j++) {
        const b = this.list[j];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        if (dx > APART || dx < -APART || dz > APART || dz < -APART || b.fade >= 0.5) continue;
        const d = Math.hypot(dx, dz);
        const ga = gives(a);
        const gb = gives(b);
        if (d >= APART || ga + gb === 0) continue;
        const [nx, nz] = d > 0.01 ? [dx / d, dz / d] : [Math.cos(a.id), Math.sin(a.id)];
        const by = Math.min(APART - d, 2.5 * dt) / (ga + gb);
        this.push(a, -nx * by * ga, -nz * by * ga, dt);
        this.push(b, nx * by * gb, nz * by * gb, dt);
      }
    }
  }

  private push(w: Walker, dx: number, dz: number, dt: number) {
    if (!dx && !dz) return;
    // Along the edge of the road one waits at or comes to, or back from it, never onto it.
    const i = w.way[w.next - 1]?.cross && !w.over ? w.next - 1 : w.way[w.next]?.cross ? w.next : -1;
    if (i >= 0 && !w.over) {
      const edge = w.way[i];
      const beyond = w.way[i + 1];
      const left = Math.max(0, this.short(w, edge, i));
      if (this.alongX(w.way, i)) dx = beyond.x > edge.x ? Math.min(dx, left) : Math.max(dx, -left);
      else dz = beyond.z > edge.z ? Math.min(dz, left) : Math.max(dz, -left);
    }
    if (!this.mayStand(w, w.x + dx, w.z + dz)) return;
    this.shift(w, w.x + dx, w.z + dz, dt);
  }

  private arrived(w: Walker, dt: number): boolean {
    const end = w.end;
    if (end.do === 'vanish') {
      if (end.inside) this.inside++;
      if (end.car) this.boarding.set(end.car, (this.boarding.get(end.car) ?? 0) + 1);
      return false;
    }
    if (end.do === 'stay') {
      if (w.left <= 0) w.left = end.seconds;
      w.action = end.action;
      w.heading = end.heading;
      w.fade = 0;
      w.left -= dt;
      if (w.left <= 0) end.then();
      return true;
    }
    // Waiting for the bus, looking down the road for it.
    w.action = 'stand';
    w.heading = Math.PI / 2;
    w.left += dt;
    if (w.left > 200) {
      w.way = this.split(this.backIn({ x: w.x, z: this.pavement }));
      w.next = 1;
      w.left = 0;
      w.end = { do: 'vanish', inside: true };
    }
    return true;
  }

  private carry(s: Stretcher, dt: number): boolean {
    if (s.wait > 0) {
      s.wait -= dt;
      return true;
    }
    const to = s.full ? s.to : s.from;
    const d = Math.hypot(to.x - s.x, to.z - s.z);
    const step = Math.min(d, 1.1 * dt);
    if (d > 1e-6) {
      s.x += ((to.x - s.x) / d) * step;
      s.z += ((to.z - s.z) / d) * step;
      s.heading = Math.atan2(to.x - s.x, to.z - s.z) || s.heading;
    }
    s.walked += step / STRIDE;
    if (d - step > 0.05) return true;
    if (!s.full) return false;
    s.full = false;
    s.wait = 6;
    s.heading = Math.atan2(s.from.x - s.x, s.from.z - s.z);
    return true;
  }

  step(dt: number) {
    for (const event of this.sim.events.splice(0)) {
      const c = event.car;
      if (event.kind === 'parked') this.fromCar(c, this.rand() < 0.65 ? 1 : 2);
      else if (event.kind === 'drop') this.fromCar(c, 1);
      else if (event.kind === 'bus') this.bus(c);
      else if (event.kind === 'bay') this.unload(c);
      else this.toCar(c);
    }
    this.nextOne -= dt;
    this.nextHome -= dt;
    if (this.due > 0 && this.nextHome <= 0 && this.list.length < BUSY) {
      this.due--;
      this.nextHome = 1.5 + this.rand() * 2;
      if (this.rand() < 0.5) this.toBus();
      else this.overRoad(true);
    } else if (this.nextOne <= 0 && this.list.length < CROWD) {
      this.nextOne = 0.8 + this.rand() * 2.5;
      this.start();
    }
    this.busy.length = 0;
    for (let i = 0; i < this.list.length; i++) {
      if (!this.move(this.list[i], dt)) this.list.splice(i--, 1);
    }
    this.separate(dt);
    // A car goes when nobody is on the way to it any more, and stays when nobody has come.
    for (const [car, aboard] of this.boarding) {
      if (this.list.some((w) => w.end.do === 'vanish' && w.end.car === car)) continue;
      this.boarding.delete(car);
      if (aboard > 0) this.sim.depart(car);
      else this.sim.stays(car);
    }
    for (let i = 0; i < this.stretchers.length; i++) {
      if (!this.carry(this.stretchers[i], dt)) this.stretchers.splice(i--, 1);
    }
    this.tell();
  }

  /** Marks each crossing that is in use, all round its edge, as not to be driven onto. */
  private tell() {
    const people = this.sim.people;
    let n = 0;
    const mark = (x: number, z: number) => {
      const point = people[n] ?? (people[n] = { x: 0, z: 0 });
      point.x = x;
      point.z = z;
      n++;
    };
    for (let i = 0; i < this.busy.length; i++) {
      const c = this.busy[i];
      if (this.busy.findIndex((o) => o.x0 === c.x0 && o.z0 === c.z0) !== i) continue;
      const nx = Math.ceil((c.x1 - c.x0) / 0.9);
      const nz = Math.ceil((c.z1 - c.z0) / 0.9);
      for (let k = 0; k <= nx; k++) for (const z of [c.z0, c.z1]) mark(c.x0 + ((c.x1 - c.x0) * k) / nx, z);
      for (let k = 1; k < nz; k++) for (const x of [c.x0, c.x1]) mark(x, c.z0 + ((c.z1 - c.z0) * k) / nz);
    }
    people.length = n;
  }
}

// The ways vehicles drive, as sampled paths: straights, arcs and lane changes, forwards or backing.
// No three.js. Angles are headings in the ground plane: the nose points along (cos a, sin a) in (x, z),
// so a growing angle is a turn to the right.
import type { SitePlaces } from '../site';

export interface Sample { x: number; z: number; a: number; s: number; v: number; back: boolean }

/** A place on the way where the vehicle comes to a halt. */
export interface Stop { s: number; wait: number; tag: 'pause' | 'yield' | 'drop' | 'bus' | 'bay' }

export interface Path { samples: Sample[]; length: number; stops: Stop[] }

const STEP = 0.4;

/** Speeds in metres per second. */
export const SPEED = { road: 9, grounds: 3.2, curve: 2.6, back: 1.2, ambulance: 11 };

/** Draws a path the way one would drive it. */
export class Pen {
  private samples: Sample[] = [];
  private stops: Stop[] = [];
  private s = 0;
  constructor(private x: number, private z: number, private a: number, private v: number) {
    this.put(false);
  }

  private put(back: boolean) {
    this.samples.push({ x: this.x, z: this.z, a: this.a, s: this.s, v: this.v, back });
  }

  /** A change between forwards and backwards always halts. */
  private gear(back: boolean) {
    const last = this.samples[this.samples.length - 1];
    if (this.samples.length > 1 && last.back !== back) this.stop('pause', 1.2);
    last.back = back;
  }

  private walk(length: number, v: number, back: boolean, at: (t: number) => [x: number, z: number, a: number]) {
    this.gear(back);
    this.v = v;
    this.samples[this.samples.length - 1].v = v;
    const n = Math.max(1, Math.ceil(length / STEP));
    const s0 = this.s;
    for (let i = 1; i <= n; i++) {
      [this.x, this.z, this.a] = at(i / n);
      this.s = s0 + (length * i) / n;
      this.put(back);
    }
    return this;
  }

  /** Straight on, or straight back. */
  go(length: number, v = this.v, back = false) {
    const { x, z, a } = this;
    const k = back ? -length : length;
    return this.walk(length, v, back, (t) => [x + Math.cos(a) * k * t, z + Math.sin(a) * k * t, a]);
  }

  /** An arc on which the heading changes by `turn` (positive: clockwise seen from above). */
  arc(radius: number, turn: number, v = SPEED.curve, back = false) {
    const { x, z, a } = this;
    const side = Math.sign(turn) * (back ? -1 : 1);
    const cx = x - Math.sin(a) * side * radius;
    const cz = z + Math.cos(a) * side * radius;
    return this.walk(radius * Math.abs(turn), v, back, (t) => {
      const h = a + turn * t;
      return [cx + Math.sin(h) * side * radius, cz - Math.cos(h) * side * radius, h];
    });
  }

  /** Forwards while moving smoothly `right` metres sideways over `length`. */
  shift(right: number, length: number, v = this.v) {
    const { x, z, a } = this;
    return this.walk(length, v, false, (t) => {
      const u = length * t;
      const off = (right * (1 - Math.cos(Math.PI * t))) / 2;
      return [
        x + Math.cos(a) * u - Math.sin(a) * off,
        z + Math.sin(a) * u + Math.cos(a) * off,
        a + Math.atan(((right * Math.PI) / (2 * length)) * Math.sin(Math.PI * t)),
      ];
    });
  }

  stop(tag: Stop['tag'], wait = 0) {
    this.stops.push({ s: this.s, tag, wait });
    return this;
  }

  get at() {
    return { x: this.x, z: this.z };
  }

  done(): Path {
    return { samples: this.samples, length: this.s, stops: this.stops };
  }
}

/** The pose at distance `s`. `hint` is the index found last time, so that the search is short. */
export function sampleAt(path: Path, s: number, hint: number, out: Sample): number {
  const list = path.samples;
  let i = Math.min(Math.max(hint, 0), list.length - 2);
  while (i > 0 && list[i].s > s) i--;
  while (i < list.length - 2 && list[i + 1].s < s) i++;
  const p = list[i];
  const q = list[i + 1];
  const t = Math.min(1, Math.max(0, (s - p.s) / (q.s - p.s || 1)));
  out.x = p.x + (q.x - p.x) * t;
  out.z = p.z + (q.z - p.z) * t;
  out.a = p.a + Math.atan2(Math.sin(q.a - p.a), Math.cos(q.a - p.a)) * t;
  out.s = s;
  out.v = q.v;
  out.back = q.back;
  return i;
}

const EAST = 0;
const SOUTH = Math.PI / 2;
const WEST = Math.PI;
const RIGHT = Math.PI / 2;
const LEFT = -Math.PI / 2;

/** Right turn radius from the westbound lane into a driveway, and out of one. */
const MOUTH = 5;

/** All the ways of one site. */
export function makeRoutes(p: SitePlaces) {
  const { lanes, ends, loop, drive } = p;
  const inX = (loop.east[0] + loop.east[1]) / 2;
  const outX = (loop.west[0] + loop.west[1]) / 2;
  /** The westbound lane of the drive and the loop, and the way back. */
  const westZ = drive.z0 + 1.8;
  const eastZ = drive.z0 + 3.6;
  const stallZ = (p.stalls.z0 + p.stalls.z1) / 2;
  /** Where one waits for a gap before going out onto the road. */
  const exitZ = p.road - 2.8;

  /** From a point of the westbound lane (heading west) in through the east leg to the top of the loop. */
  const enter = (fromX: number) => {
    const pen = new Pen(fromX, lanes.west, WEST, SPEED.road);
    pen.go(fromX - (inX + MOUTH)).arc(MOUTH, RIGHT);
    return pen.go(lanes.west - MOUTH - (westZ + 6), SPEED.grounds).arc(6, LEFT);
  };

  /** Out of the west leg onto the road and away to the west. */
  const leave = (pen: Pen) => {
    pen.go(exitZ - pen.at.z, SPEED.grounds).stop('yield');
    pen.go(lanes.west - MOUTH - exitZ, SPEED.curve).arc(MOUTH, RIGHT);
    return pen.go(pen.at.x - ends.west, SPEED.road);
  };

  return {
    /** Straight through, in the lane that drives east or west. */
    through(east: boolean, stopAt?: { x: number; wait: number }): Path {
      const pen = new Pen(east ? ends.west : ends.east, east ? lanes.east : lanes.west, east ? EAST : WEST, SPEED.road);
      const span = ends.east - ends.west;
      if (stopAt) {
        const first = east ? stopAt.x - ends.west : ends.east - stopAt.x;
        return pen.go(first).stop('bus', stopAt.wait).go(span - first).done();
      }
      return pen.go(span).done();
    },

    /** Past the doors, where somebody gets out or in, and away. */
    dropOff(fromX: number, wait: number): Path {
      const pen = enter(fromX);
      pen.go(pen.at.x - p.ex, SPEED.grounds).stop('drop', wait);
      pen.go(p.ex - (outX + 5)).arc(5, LEFT);
      return leave(pen).done();
    },

    /** In, round past the doors, along the drive and nose first into stall `i`. */
    park(fromX: number, i: number): Path {
      const x = p.stalls.x[i];
      const pen = enter(fromX);
      pen.go(pen.at.x - (x + 5), SPEED.grounds).arc(5, LEFT, SPEED.back + 0.6);
      return pen.go(stallZ - (westZ + 5), SPEED.back).done();
    },

    /** Backs out of stall `i`, drives along the drive and leaves by the west leg. */
    unpark(i: number): Path {
      const x = p.stalls.x[i];
      const pen = new Pen(x, stallZ, SOUTH, SPEED.back);
      pen.stop('pause', 2.5).go(stallZ - (westZ + 5), SPEED.back, true).arc(5, LEFT, SPEED.back, true);
      pen.shift(eastZ - westZ, 7, SPEED.grounds);
      pen.go(outX - 4 - pen.at.x, SPEED.grounds).arc(4, RIGHT);
      return leave(pen).done();
    },

    /**
     * The ambulance: from the road in the east, up its drive, back to the doors, a wait there, and
     * away to the west.
     */
    ambulance(fromX: number, wait: number): Path {
      const north = p.approach.x0 + 5.1;
      const south = p.approach.x0 + 1.9;
      const clear = p.bay.x0 + 4.2;
      const bayZ = p.errandZ;
      const pen = new Pen(fromX, lanes.west, WEST, SPEED.ambulance);
      pen.go(fromX - (north + 6)).arc(6, RIGHT, 3.5);
      pen.go(lanes.west - 6 - 33, SPEED.grounds);
      pen.shift(clear - north, 13, SPEED.grounds).go(pen.at.z - (bayZ - 6), 2.4);
      pen.arc(6, LEFT, SPEED.back, true).go(p.approach.x0 + 5.4 - pen.at.x, SPEED.back, true);
      pen.stop('bay', wait);
      pen.go(pen.at.x - (clear + 6), 2.2).arc(6, LEFT, 2.2);
      pen.go(2, SPEED.grounds).shift(-(south - clear), 13, SPEED.grounds);
      pen.go(lanes.west - 6 - pen.at.z).stop('yield').arc(6, RIGHT, 3.5);
      return pen.go(pen.at.x - ends.west, SPEED.road).done();
    },

    stallZ,
  };
}
export type Routes = ReturnType<typeof makeRoutes>;

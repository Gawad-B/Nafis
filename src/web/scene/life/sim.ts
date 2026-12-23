// The people of one floor: how they walk, give way, push things, sit down and stand up. What they
// decide to do is in scenes.ts. Pure and seeded, so the same hospital always plays the same way and can
// be tested. No three.js.
import type { DeptCode, HospitalModel, TransitionZone } from '../../../shared/types';
import { BED_SIZE } from '../../../core/building';
import { CORRIDOR, coreGaps, slotOfDept } from '../geometry';
import { blankPose, poseOf, STRIDE } from './gait';
import type { Action, Pose } from './gait';
import { Grid } from './grid';
import type { Rect, Spot } from './grid';
import { makePlaces, USUAL } from './places';
import type { Place, Seat } from './places';
import { forget, nextStops, peopleOfFloor, tick } from './scenes';

export type Role = 'nurse' | 'doctor' | 'porter' | 'cleaner' | 'patient' | 'sitter' | 'visitor' | 'clerk' | 'lab' | 'surgeon' | 'theatre-patient';

/** Half the width of a pushed thing together with the air round it. */
export const WIDE = 0.38;

/** One thing to do: go somewhere and spend some seconds there. */
export interface Stop {
  place: Place;
  action?: Action;
  secs: number;
  /** Where to look, if not the way the place does. */
  face?: number;
  /** Then out of sight (into the lift) for this long; Infinity: for good. */
  vanish?: number;
  /** The pushed thing is left where it is and one walks there alone. */
  alone?: boolean;
  /** The place has been marked as taken for whoever has this stop, before they set out. */
  kept?: boolean;
}

/** Something pushed: a wheelchair, a cart or a drip stand. It leads and its owner follows it. */
export interface Thing {
  x: number; z: number;
  heading: number;
  /** How far behind the owner walks. */
  tow: number;
  /** Where the thing has been, newest last: the owner walks along this. */
  trail: Spot[];
  /** Left standing while its owner is busy elsewhere, and the place it takes up meanwhile. */
  parked: boolean;
  place?: Place;
}

export interface Person {
  id: number;
  role: Role;
  dept: DeptCode;
  /** Height against 1.75 m, and width against the average. */
  size: number;
  width: number;
  female: boolean;
  old: boolean;
  seed: number;
  x: number; z: number;
  heading: number;
  /** Strides walked. */
  walked: number;
  action: Action;
  pose: Pose;
  stop: Stop | null;
  queue: Stop[];
  /** Where to go next, as corner points. */
  path: Spot[];
  /** Waypoints left when somebody going back for their thing gets to it. */
  fetch: number;
  /** Seconds left of what is being done. */
  left: number;
  /** 0 standing by the chair, 1 sitting on it. */
  seated: number;
  /** Seconds spent held up by somebody else; past a limit one squeezes by. */
  held: number;
  squeeze: number;
  /** Steps until they look round again, and what came of it: metres a second to the right, and the part of the usual pace. */
  looked: number; side: number; pace: number;
  /** Who was nearest in the way then, whether they come towards one, and seconds walked along something instead of straight on. */
  blocker?: Person;
  oncoming: boolean;
  strayed: number;
  moving: boolean;
  /** Out of sight, and for how many seconds more. */
  hidden: boolean;
  away: number;
  /** Came for one errand and leaves the floor after it, at the latest when the world's time is `until`. */
  temp: boolean;
  until?: number;
  /** For the picture: 0 there, 1 faded out. */
  fade: number;
  /** One of those the data says are waiting in the emergency department. */
  waiter?: boolean;
  /** Keeps with this person: a ward round. */
  follows?: Person;
  /** The stop of the leader that was last answered. */
  answered?: Stop | null;
  thing?: Thing;
  passenger?: Person;
}

export interface World {
  model: HospitalModel;
  floor: number;
  grid: Grid;
  /** For whoever pushes something: further from walls and beds. */
  wide: Grid;
  places: Place[];
  people: Person[];
  /** Simulated seconds. */
  time: number;
  random: () => number;
  /** Beds being cleaned now, from the live data. */
  cleaning: Set<number>;
  nextId: number;
}

export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPEED: Record<Role, number> = {
  nurse: 1.25, doctor: 1.2, porter: 1, cleaner: 0.9, patient: 0.55, sitter: 0.7, visitor: 1.05, clerk: 1.1, lab: 1.1, surgeon: 1.1, 'theatre-patient': 0,
};

/** What each role pushes, and how far behind it they walk. */
export const TOWS: Partial<Record<Role, number>> = { porter: 0.72, cleaner: 0.62, patient: 0.42 };

/** How long a person's steps are against the usual. */
export const strideOf = (p: Person) => (p.thing && !p.thing.parked ? 0.75 : p.role === 'sitter' ? 0.7 : p.old ? 0.78 : 1);

/** The walkable floor: the wings and the link corridor through the stair cores. */
export function floorGrid(model: HospitalModel, floor: number, obstacles: Rect[], radius?: number): Grid {
  const slots = model.slots.filter((s) => s.floor === floor);
  const walkable: Rect[] = slots.map((s) => ({ x0: s.x, x1: s.x + s.w, z0: s.z, z1: s.z + s.d }));
  for (const g of coreGaps(model)) walkable.push({ x0: g.x - 0.3, x1: g.x + g.w + 0.3, z0: g.z + CORRIDOR.from, z1: g.z + CORRIDOR.to });
  const half = BED_SIZE.w / 2 + 0.05;
  const beds = model.beds.filter((b) => slotOfDept(model, b.dept).floor === floor).map((b) => {
    const s = slotOfDept(model, b.dept);
    return { x0: s.x + b.x - half, x1: s.x + b.x + half, z0: s.z + b.z - BED_SIZE.d / 2, z1: s.z + b.z + BED_SIZE.d / 2 };
  });
  const area = {
    x0: Math.min(...walkable.map((r) => r.x0)), x1: Math.max(...walkable.map((r) => r.x1)),
    z0: Math.min(...walkable.map((r) => r.z0)), z1: Math.max(...walkable.map((r) => r.z1)),
  };
  return new Grid(area, walkable, [...obstacles, ...beds], radius);
}

export interface Floorplan {
  floor: number;
  obstacles: Rect[];
  seats: Seat[];
  redRooms: Set<number>;
  transitions: TransitionZone[];
}

/** Builds a floor's world, stopping between its parts so that the work can be spread. */
export function* buildWorld(model: HospitalModel, plan: Floorplan, seed = 1): Generator<void, World> {
  const random = seeded(seed + plan.floor * 101);
  const grid = floorGrid(model, plan.floor, plan.obstacles);
  yield;
  const wide = floorGrid(model, plan.floor, plan.obstacles, WIDE);
  yield;
  const places = yield* makePlaces(model, plan.floor, grid, plan.seats, plan.redRooms, plan.transitions, random);
  const world: World = { model, floor: plan.floor, grid, wide, places, people: [], time: 0, random, cleaning: new Set(), nextId: 0 };
  peopleOfFloor(world, plan.redRooms);
  return world;
}

/** The same in one go. */
export function makeWorld(model: HospitalModel, plan: Floorplan, seed = 1): World {
  const work = buildWorld(model, plan, seed);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

export function makePerson(world: World, role: Role, dept: DeptCode): Person {
  const { random } = world;
  const female = random() < (role === 'nurse' ? 0.75 : 0.5);
  const old = (role === 'visitor' || role === 'sitter' || role === 'patient') && random() < 0.18;
  const person: Person = {
    id: world.nextId++, role, dept, female, old,
    size: (female ? 0.93 : 0.99) + random() * 0.08 - (old ? 0.04 : 0),
    width: 0.9 + random() * 0.22,
    seed: random() * 10,
    x: 0, z: 0, heading: 0, walked: random(), action: 'stand', pose: blankPose(), stop: null, queue: [], path: [],
    left: 0, fetch: 0, seated: 0, held: 0, squeeze: 0, looked: 0, side: 0, pace: 1, oncoming: false, strayed: 0, moving: false, hidden: false, away: 0, temp: false, fade: 0,
  };
  world.people.push(person);
  return person;
}

/** The grid this person walks on just now. */
export const gridOf = (world: World, person: Person, stop: Stop | null = person.stop) =>
  (person.thing && !stop?.alone ? world.wide : world.grid);

/** Puts somebody at a stop as if they had been there already. */
export function settle(world: World, person: Person, stop: Stop) {
  const place = stop.place;
  place.taken = true;
  person.stop = stop;
  person.path = [];
  person.left = stop.secs;
  person.hidden = false;
  person.away = 0;
  const p = place.seat ?? place.at;
  person.x = p.x;
  person.z = p.z;
  person.heading = stop.face ?? place.face;
  person.seated = place.seat ? 1 : 0;
  person.action = stop.action ?? (place.seat && place.kind === 'bench' ? 'type' : USUAL[place.kind]);
  const tow = TOWS[person.role];
  if (!tow) return;
  // The thing stands ahead, along the corridor, where there is room for it.
  const ahead = [Math.PI / 2, -Math.PI / 2, 0, Math.PI]
    .map((h) => ({ h, x: p.x + Math.sin(h) * tow, z: p.z + Math.cos(h) * tow }))
    .find((c) => world.wide.free(c.x, c.z) && world.wide.clear(p, c));
  const at = ahead ?? { h: place.face, x: p.x, z: p.z };
  person.heading = at.h;
  person.thing = { x: at.x, z: at.z, heading: at.h, tow, trail: [{ x: p.x, z: p.z }, { x: at.x, z: at.z }], parked: false };
}

/** Sends somebody to their next stop; false when there is no way there. */
export function goTo(world: World, person: Person, stop: Stop): boolean {
  const old = person.stop?.place;
  // Somebody may have got there since this was planned.
  if (stop.place.taken && stop.place !== old && !stop.kept) return false;
  const grid = gridOf(world, person, stop);
  const pushing = person.thing && !stop.alone;
  // Back to the thing that was left, before pushing it on.
  const returning = pushing && person.thing!.parked;
  const lead = pushing ? person.thing! : person;
  // Somebody who stepped aside sets out from where they are.
  let from: Spot = old && !person.thing && (old.seat || !grid.free(person.x, person.z)) ? old.at : lead;
  const way: Spot[] = [];
  if (returning) {
    const back = world.grid.path(world.grid.nearest(person.x, person.z, 0.6) ?? person, person.thing!.trail[0]);
    if (!back) return false;
    way.push(...back);
    from = person.thing!;
  }
  const start = grid.nearest(from.x, from.z, 0.8);
  const path = start && grid.path(start, stop.place.at);
  if (!path) return false;
  if (old) {
    old.taken = false;
    // The place where a cart is left is not free.
    if (person.thing && stop.alone && !person.stop!.alone) (person.thing.place = old).taken = true;
  }
  stop.place.taken = true;
  person.stop = stop;
  person.left = stop.secs;
  // The thing may stand a little off the grid: first onto it, so no leg of the way cuts a corner.
  const rest = pushing && Math.hypot(start.x - lead.x, start.z - lead.z) > 1e-6 ? [start, ...path] : path;
  // From a chair one first steps back to where one sat down from.
  person.path = [...(old?.seat ? [old.at] : []), ...way, ...rest];
  // With this much of the way left, whoever went back for their thing has reached it.
  person.fetch = returning ? rest.length : 0;
  return true;
}

const turnTo = (from: number, to: number, by: number) => {
  const d = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + Math.max(-by, Math.min(by, d));
};

/** People keep their middles this far apart, and something pushed a little further. They look this far ahead. */
const APART = 0.52;
const THING = 0.08;
const AHEAD = 1.9;

/** Who takes no part in giving way: out of sight, carried, sitting or lying down. */
const apart = (p: Person) => p.hidden || p.away === Infinity || p.seated > 0.5 || p.action === 'lie';

/**
 * How to get past the others on the way along (ux, uz): how fast to step to the side, positive to the right, and which
 * part of the usual pace. `left`: metres to the end of this leg.
 */
function giveWay(world: World, person: Person, at: Spot, ux: number, uz: number, left: number, pushing: boolean) {
  let side = 0;
  let pace = 1;
  let nearest = Math.min(AHEAD, left + 0.4);
  person.blocker = undefined;
  const speed = SPEED[person.role] * person.size;
  const grid = pushing ? world.wide : world.grid;
  const look = (p: Spot, other: Person, thing: boolean) => {
    const dx = p.x - at.x;
    const dz = p.z - at.z;
    if (dx > AHEAD || dx < -AHEAD || dz > AHEAD || dz < -AHEAD) return;
    const ahead = dx * ux + dz * uz;
    // Of two side by side in the same steps, the one who came later falls behind.
    if (ahead > nearest || ahead < (person.id > other.id ? -0.05 : 0.02)) return;
    const aside = dz * ux - dx * uz;
    const gap = Math.abs(aside);
    const need = APART + (thing ? THING : 0) + (pushing ? THING : 0);
    if (gap > need + 0.05) return;
    // How fast they go the same way, or, below 0, come towards one.
    const along = other.moving && !(thing && (other.thing!.parked || other.stop?.alone)) ? (Math.sin(other.heading) * ux + Math.cos(other.heading) * uz) * SPEED[other.role] * other.pace : 0;
    // Close behind somebody who walks as fast: a little slower until there is room.
    if (along > 0.1 && ahead < need && gap < need - 0.1) pace = Math.min(pace, (ahead < 0.42 ? 0 : 0.6 * along) / speed);
    if (speed - along < 0.05) return;
    nearest = ahead;
    person.blocker = other;
    person.oncoming = along < -0.1;
    // Head on both step to their right. Otherwise to the side where less is missing, unless there is a wall.
    const beside = (to: number) => grid.free(p.x - uz * to * (need + 0.05), p.z + ux * to * (need + 0.05)) && grid.free(at.x - uz * to * 0.2, at.z + ux * to * 0.2);
    let to = person.oncoming ? (aside > 0.25 ? -1 : 1) : gap < 0.1 ? (person.id > other.id || !other.moving ? 1 : -1) : aside < 0 ? 1 : -1;
    if (!person.oncoming && !beside(to) && beside(-to)) to = -to;
    side = to * Math.min(0.9, Math.max(0.2, ((need + 0.08 + to * aside) * (speed - along)) / Math.max(0.3, ahead - 0.4)));
    if (ahead < need + 0.35 && gap < need - 0.12) pace = Math.min(pace, Math.max(ahead < need + 0.05 ? 0 : 0.2, along / speed));
  };
  for (const other of world.people) {
    if (other === person || apart(other)) continue;
    look(other, other, false);
    if (other.thing) look(other.thing, other, true);
  }
  person.side = side;
  person.pace = pace;
}

/** The point `back` metres behind the newest end of a trail; older points are forgotten. */
function along(trail: Spot[], back: number): Spot {
  let left = back;
  for (let i = trail.length - 1; i > 0; i--) {
    const d = Math.hypot(trail[i].x - trail[i - 1].x, trail[i].z - trail[i - 1].z);
    if (d >= left) {
      const t = left / d;
      const at = { x: trail[i].x + (trail[i - 1].x - trail[i].x) * t, z: trail[i].z + (trail[i - 1].z - trail[i].z) * t };
      trail.splice(0, i - 1);
      return at;
    }
    left -= d;
  }
  return trail[0];
}

/**
 * Moves somebody, or what they push, a little out of the way, never into a wall or a bed. Whoever stands somewhere
 * stays near that place.
 */
function moveBody(world: World, person: Person, dx: number, dz: number): boolean {
  const pushing = person.thing && !person.thing.parked && person.path.length > 0 && !person.stop!.alone ? person.thing : null;
  const lead = pushing ?? person;
  const grid = pushing ? world.wide : world.grid;
  const to = { x: lead.x + dx, z: lead.z + dz };
  if (!grid.free(to.x, to.z)) return false;
  const { at } = person.stop!.place;
  if (!person.path.length && (Math.hypot(to.x - at.x, to.z - at.z) > 0.6 || !grid.clear(to, at))) return false;
  lead.x = to.x;
  lead.z = to.z;
  pushing?.trail.push({ ...to });
  return true;
}

/** Whoever has come too close to somebody else, or to a cart, is moved off: walkers most, those who stand less. */
function separate(world: World, dt: number) {
  const bodies: { p: Person; at: Spot; gives: number; by: number }[] = [];
  for (const p of world.people) {
    if (apart(p) || !p.stop) continue;
    const pushing = p.thing && !p.thing.parked && p.path.length > 0 && !p.stop.alone;
    // Behind a thing one goes where it goes. At a table or on a chair nobody gives way.
    bodies.push({ p, at: p, gives: p.squeeze > 0 || p.seated > 0 || (p.thing && !p.stop.alone) || p.stop.place.kind === 'theatre' ? 0 : p.path.length ? 1 : 0.4, by: 0 });
    if (p.thing) bodies.push({ p, at: p.thing, gives: pushing && p.squeeze <= 0 ? 0.5 : 0, by: THING });
  }
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      const dx = b.at.x - a.at.x;
      const dz = b.at.z - a.at.z;
      const need = APART + a.by + b.by;
      if (dx > need || dx < -need || dz > need || dz < -need || a.p === b.p || a.gives + b.gives === 0) continue;
      const d = Math.hypot(dx, dz);
      if (d >= need) continue;
      const [nx, nz] = d > 0.01 ? [dx / d, dz / d] : [Math.cos(a.p.id), Math.sin(a.p.id)];
      const push = Math.min(need - d, 2 * dt) / (a.gives + b.gives);
      // Straight off the other, or else past them on whichever side is free.
      const off = (body: typeof a, sx: number, sz: number) => {
        const by = push * body.gives;
        if (by > 0 && !moveBody(world, body.p, sx * by, sz * by) && !moveBody(world, body.p, -sz * by, sx * by)) moveBody(world, body.p, sz * by, -sx * by);
      };
      off(a, -nx, -nz);
      off(b, nx, nz);
    }
  }
}

function walk(world: World, person: Person, dt: number) {
  if (person.thing?.parked && !person.stop!.alone && person.path.length <= person.fetch) {
    person.thing.parked = false;
    // The place it stood on is free again, unless this is where it goes.
    if (person.thing.place && person.thing.place !== person.stop!.place) person.thing.place.taken = false;
    person.thing.place = undefined;
  }
  const thing = person.thing && !person.stop!.alone && !person.thing.parked ? person.thing : null;
  const lead = thing ?? person;
  const before = { x: lead.x, z: lead.z };
  // Looking round is the costly part, so everybody does it ten times a second.
  if (person.squeeze > 0) {
    person.side = 0;
    // Quickly, sideways.
    person.pace = 1.5;
  } else if (--person.looked < 0) {
    person.looked = 2;
    // Past somebody at a corner there may be a straight way to the point after it.
    if (person.blocker && person.path.length > 1 && !person.thing?.parked && (thing ? world.wide : world.grid).clear(lead, person.path[1])) person.path.shift();
    const to = person.path[0];
    const d = Math.hypot(to.x - lead.x, to.z - lead.z);
    if (d > 1e-6) giveWay(world, person, lead, (to.x - lead.x) / d, (to.z - lead.z) / d, person.path.length > 1 ? AHEAD : d, thing !== null);
  }
  // Held up for long, one squeezes past.
  person.held = person.pace < 0.3 ? person.held + dt : Math.max(0, person.held - dt);
  if (person.held > 2) {
    const { blocker } = person;
    // Two side by side on the same way would stay side by side: one after the other.
    if (person.oncoming || !world.people.some((p) => p !== person && p.squeeze > 0 && !p.hidden && Math.hypot(p.x - person.x, p.z - person.z) < 1.2)) {
      person.squeeze = 0.9;
      person.held = 0;
      if (person.oncoming && blocker && blocker.held > 0.5) Object.assign(blocker, { squeeze: 0.9, held: 0 });
    }
  }
  if (person.side && person.path.length) {
    const to = person.path[0];
    const d = Math.hypot(to.x - lead.x, to.z - lead.z);
    const [x, z] = [-((to.z - lead.z) / d) * person.side * dt, ((to.x - lead.x) / d) * person.side * dt];
    // On the other side when there is a wall on this one.
    if (d > 0.3 && !moveBody(world, person, x, z) && !person.oncoming && moveBody(world, person, -x, -z)) person.side = -person.side;
  }
  // Somebody else is still at the lift or beside the bed: near it is near enough.
  if ((person.stop!.vanish !== undefined || person.stop!.place.kind === 'door') && person.path.length === 1) {
    const [to] = person.path;
    if (Math.hypot(to.x - lead.x, to.z - lead.z) < 1.1 && world.people.some((p) => p !== person && !apart(p) && !p.path.length
      && [p, p.thing].some((at) => at && Math.hypot(at.x - to.x, at.z - to.z) < 0.6 && Math.hypot(at.x - lead.x, at.z - lead.z) < 1.1))) person.path = [];
  }
  const grid = thing ? world.wide : world.grid;
  let go = SPEED[person.role] * person.size * person.pace * dt;
  while (go > 0 && person.path.length) {
    const to = person.path[0];
    const d = Math.hypot(to.x - lead.x, to.z - lead.z);
    if (d < 1e-6) {
      person.path.shift();
      continue;
    }
    const dx = (to.x - lead.x) / d;
    const dz = (to.z - lead.z) / d;
    const step = Math.min(go, d);
    const [x, z] = [lead.x + dx * step, lead.z + dz * step];
    if (step < d && grid.free(lead.x, lead.z) && !grid.free(x, z) && !grid.clear(lead, to)) {
      // Pushed off the straight way, with something in between now: along it, and after a moment a new way.
      person.strayed += dt;
      const slide = grid.free(x, lead.z) && Math.abs(dx) > 0.2 ? { x, z: lead.z } : grid.free(lead.x, z) && Math.abs(dz) > 0.2 ? { x: lead.x, z } : null;
      if (slide) Object.assign(lead, slide);
      if (!slide || person.strayed > 0.5) {
        const start = grid.nearest(lead.x, lead.z, 0.6);
        const way = start && grid.path(start, to);
        if (way) person.path.splice(0, 1, start, ...way);
        person.strayed = 0;
      }
      thing?.trail.push({ x: lead.x, z: lead.z });
      break;
    }
    lead.x = x;
    lead.z = z;
    go -= step;
    if (step === d) person.path.shift();
    thing?.trail.push({ x: lead.x, z: lead.z });
    // Back at the thing: the rest of the way is pushed, from the next step on.
    if (person.thing?.parked && !person.stop!.alone && person.path.length === person.fetch) break;
  }
  const from = thing ? { x: person.x, z: person.z } : before;
  if (thing) {
    const pushed = Math.hypot(thing.x - before.x, thing.z - before.z);
    if (pushed > 1e-4) thing.heading = turnTo(thing.heading, Math.atan2(thing.x - before.x, thing.z - before.z), dt * 7);
    const at = along(thing.trail, thing.tow);
    person.x = at.x;
    person.z = at.z;
  }
  const moved = Math.hypot(person.x - from.x, person.z - from.z);
  person.walked += moved / (STRIDE * person.size * strideOf(person));
  person.moving = moved > dt * 0.2;
  if (person.moving) {
    // Somebody pushing keeps facing the thing, even while stepping back to turn it.
    const face = thing ? Math.atan2(thing.x - person.x, thing.z - person.z) : Math.atan2(person.x - from.x, person.z - from.z);
    person.heading = turnTo(person.heading, face, dt * 7);
  }
  person.action = !person.moving ? 'stand' : thing ? 'push' : 'walk';
}

/** At the end of the way: turn round, sit down if it is a chair, and do the thing for its time. */
function atStop(world: World, person: Person, dt: number) {
  const stop = person.stop!;
  const { place } = stop;
  const action = stop.action ?? (place.seat && place.kind === 'bench' ? 'type' : USUAL[place.kind]);
  person.moving = false;
  person.squeeze = 0;
  // Arrived on foot from the cart: it stays parked until one pushes on.
  if (person.thing && stop.alone) person.thing.parked = true;
  else if (person.thing) person.thing.parked = false;
  if (place.seat && person.seated < 1) {
    person.seated = Math.min(1, person.seated + dt / 0.9);
    const k = person.seated;
    person.x = place.at.x + (place.seat.x - place.at.x) * k;
    person.z = place.at.z + (place.seat.z - place.at.z) * k;
    person.heading = turnTo(person.heading, stop.face ?? place.face, dt * 5);
    person.action = k > 0.45 ? action : 'stand';
    return;
  }
  // A thing waits along the way it came; its owner does not turn from it.
  if (!person.thing || stop.alone) person.heading = turnTo(person.heading, stop.face ?? place.face, dt * 4);
  person.action = action;
  // Back to the place after having stepped aside.
  if (!place.seat && (!person.thing || stop.alone) && stop.vanish === undefined) {
    const d = Math.hypot(place.at.x - person.x, place.at.z - person.z);
    if (d > 0.02) {
      const step = Math.min(d, 0.5 * dt) / d;
      person.x += (place.at.x - person.x) * step;
      person.z += (place.at.z - person.z) * step;
    }
  }
  person.left -= dt;
  if (person.left > 0) return;
  // The new patient is in bed: the wheelchair goes back empty.
  if (place.kind === 'door' && person.passenger) {
    world.people = world.people.filter((p) => p !== person.passenger);
    person.passenger = undefined;
  }
  if (stop.vanish !== undefined) {
    place.taken = false;
    person.stop = null;
    person.hidden = true;
    person.away = stop.vanish;
    return;
  }
  if (!person.queue.length) person.queue = nextStops(world, person);
  const next = person.queue.shift();
  if (!next || !goTo(world, person, next)) {
    person.left = 2;
    // Whoever is leaving, or has a chair kept for them, tries again.
    if (next && (next.vanish === Infinity || next.kept)) person.queue.unshift(next);
  }
}

/** Rising from a chair: back to the spot it was sat down from. */
function rise(person: Person, dt: number) {
  person.seated = Math.max(0, person.seated - dt / 0.8);
  const from = person.path[0];
  person.x += (from.x - person.x) * Math.min(1, dt * 4);
  person.z += (from.z - person.z) * Math.min(1, dt * 4);
  person.action = person.seated > 0.5 ? 'sit' : 'stand';
}

/** A wheelchair's passenger rides in it. */
function ride(porter: Person, passenger: Person, time: number) {
  const thing = porter.thing!;
  passenger.x = thing.x;
  passenger.z = thing.z;
  passenger.heading = thing.heading;
  passenger.hidden = porter.hidden;
  poseOf('sit', 0, time, passenger.seed, passenger.pose);
}

/** Moves every person on by `dt` seconds. */
export function stepWorld(world: World, dt: number) {
  world.time += dt;
  tick(world, dt);
  // Over a copy: whoever has done an errand leaves the list.
  for (const person of world.people) {
    // A passenger is carried (below); somebody hidden waits for the lift.
    if (person.hidden || !person.stop) continue;
    person.squeeze = Math.max(0, person.squeeze - dt);
    if (person.path.length) {
      if (person.seated > 0) rise(person, dt);
      else walk(world, person, dt);
    } else {
      atStop(world, person, dt);
    }
    poseOf(person.action, person.walked, world.time, person.seed, person.pose, strideOf(person));
  }
  separate(world, dt);
  for (const porter of world.people) {
    if (porter.passenger) ride(porter, porter.passenger, world.time);
  }
  forget(world);
}

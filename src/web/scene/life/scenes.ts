// What the people of a floor do: who works there, the short scenes each of them plays one after the
// other, and how the live data steers it (nurses on duty, people waiting, beds taken, freed and cleaned).
import type { DeptCode, LiveState } from '../../../shared/types';
import { slotOfDept } from '../geometry';
import type { Spot } from './grid';
import type { Kind, Place } from './places';
import { goTo, makePerson, settle, TOWS } from './sim';
import type { Person, Role, Stop, World } from './sim';

/** About how many people an open floor has in sight. */
const CROWD = 40;
/** The ground floor is the busiest: more of them sit in the waiting rooms of the clinics and X-ray. */
const GROUND_WAITING = 14;
/** Errands that somebody must run at once, at most. */
const ERRANDS = 6;
/** No errand takes longer than this many seconds. A way that does not work out must not hold one of them for ever. */
const ERRAND_S = 240;

const between = (world: World, a: number, b: number) => a + world.random() * (b - a);
const oneOf = <T>(world: World, list: T[]): T | undefined => list[Math.floor(world.random() * list.length)];

/** Visitors and walking patients stay where the public may go. */
const PUBLIC = new Set<Role>(['visitor', 'patient', 'sitter']);

/** Whether somebody, or a cart left standing, is where a person would stand. */
const occupied = (world: World, at: Spot, by = 0.6) => world.people.some((p) =>
  (!p.hidden && Math.abs(p.x - at.x) < by && Math.abs(p.z - at.z) < by)
  || (p.thing && (p.thing.parked || !p.hidden) && Math.abs(p.thing.x - at.x) < by && Math.abs(p.thing.z - at.z) < by));

/**
 * The lift for somebody at `from`: the nearest of the floor, whichever department it belongs to, since not every one
 * has its own. With `empty` only where nobody stands. Otherwise one that few are bound for.
 */
function liftNear(world: World, from: Spot, empty: boolean): Place | null {
  const bound = (p: Place) => world.people.filter((o) => !o.hidden && (o.stop?.place.at === p.at || o.queue.some((s) => s.place.at === p.at))).length;
  let best: Place | null = null;
  let least = Infinity;
  for (const p of world.places) {
    if (p.kind !== 'lift' || (empty && (p.taken || occupied(world, p.at)))) continue;
    const cost = Math.hypot(p.at.x - from.x, p.at.z - from.z) + (empty ? 0 : bound(p) * 2);
    if (cost < least) {
      least = cost;
      best = p;
    }
  }
  return best;
}

/** The last stop of whoever goes for good. Leaving does not wait for a free spot at the lift. */
function exit(world: World, from: Spot): Stop[] {
  const lift = liftNear(world, from, false);
  return lift ? [{ place: { ...lift, taken: false }, secs: 0.5, vanish: Infinity }] : [];
}

/** The middle of a department's corridor. */
function middleOf(world: World, dept: DeptCode): Spot {
  const slot = slotOfDept(world.model, dept);
  return { x: slot.x + slot.w / 2, z: slot.z + slot.d / 2 };
}

/** Forgets what somebody was going to do, and the chair that was kept for them. */
function drop(person: Person) {
  for (const stop of person.queue) if (stop.kept) stop.place.taken = false;
  person.queue = [];
}

/** Out of sight at once and for good, wherever they are. */
function vanish(person: Person) {
  drop(person);
  if (person.stop) person.stop.place.taken = false;
  if (person.thing?.place) person.thing.place.taken = false;
  person.stop = null;
  person.path = [];
  person.hidden = true;
  person.away = Infinity;
}

function free(world: World, person: Person, kind: Kind, more: (p: Place) => boolean = () => true): Place[] {
  return world.places.filter((p) => p.kind === kind && !p.taken && p.dept === person.dept
    && !(PUBLIC.has(person.role) && p.staffOnly)
    // Behind the reception counter sit the receptionists.
    && !(kind === 'desk' && p.roomType === 'reception' && person.role !== 'clerk')
    // A shut-off laboratory is for its own staff, who do not leave it.
    && (p.island === undefined ? person.stop?.place.island === undefined : person.role === 'lab' && (!person.stop || person.stop.place.island === p.island))
    // The chairs of the emergency waiting room and of triage are for those the data counts.
    && !(kind === 'seat' && (p.roomType === 'waiting' || p.roomType === 'triage') && p.dept === 'ER' && !person.waiter) && more(p));
}

/** A stop at a free place of that kind, or nothing. */
function at(world: World, person: Person, kind: Kind, secs: number, more?: (p: Place) => boolean): Stop | null {
  // Whoever pushes something goes only where there is room for it.
  const room = (p: Place) => !TOWS[person.role] || world.wide.free(p.at.x, p.at.z);
  const place = oneOf(world, free(world, person, kind, (p) => room(p) && (!more || more(p))));
  return place ? { place, secs } : null;
}

/** What each role likes to do: the kind of place, how often, and for how many seconds. */
const HABITS: Record<Role, [Kind, number, number, number][]> = {
  nurse: [['bed', 6, 6, 14], ['desk', 2, 10, 25], ['stand', 2, 4, 9], ['corridor', 1, 3, 7], ['basin', 1, 2, 3]],
  doctor: [['bed', 5, 10, 18], ['desk', 2, 10, 22], ['corridor', 1, 5, 9], ['stand', 1, 5, 9]],
  porter: [['corridor', 1, 4, 9]],
  cleaner: [['bed', 1, 9, 14]],
  patient: [['corridor', 1, 3, 9]],
  sitter: [['seat', 5, 25, 60], ['corridor', 1, 4, 8], ['stand', 1, 5, 10]],
  visitor: [['seat', 5, 20, 45], ['bed', 2, 10, 20], ['corridor', 3, 5, 14], ['stand', 2, 6, 14]],
  clerk: [['desk', 6, 25, 60], ['stand', 1, 5, 10]],
  lab: [['bench', 6, 8, 20], ['stand', 1, 4, 8], ['basin', 1, 2, 3], ['desk', 1, 10, 20]],
  surgeon: [['theatre', 1, 25, 60]],
  'theatre-patient': [['table', 1, 1e9, 1e9]],
};

function habit(world: World, person: Person): Stop | null {
  const habits = HABITS[person.role];
  let roll = world.random() * habits.reduce((sum, h) => sum + h[1], 0);
  const picked = habits.find((h) => (roll -= h[1]) <= 0) ?? habits[0];
  for (const [kind, , min, max] of [picked, ...habits]) {
    const stop = at(world, person, kind, between(world, min, max));
    if (stop) return stop;
  }
  return at(world, person, 'corridor', between(world, 3, 8));
}

/** On a ward round: beside the leader, at the same bed or in the same room. */
function beside(world: World, leader: Person): Stop | null {
  const goal = leader.stop?.place;
  if (!goal) return null;
  const near = world.places
    .filter((p) => !p.taken && !p.seat && p !== goal && p.kind !== 'table' && (p.roomId === goal.roomId || p.kind === goal.kind)
      && Math.hypot(p.at.x - goal.at.x, p.at.z - goal.at.z) < 2.8)
    .sort((a, b) => Math.hypot(a.at.x - goal.at.x, a.at.z - goal.at.z) - Math.hypot(b.at.x - goal.at.x, b.at.z - goal.at.z))[0];
  if (!near) return null;
  // Everybody on the round looks at the one who leads it.
  const face = Math.atan2(goal.at.x - near.at.x, goal.at.z - near.at.z);
  return { place: near, face, action: 'talk', secs: 1e6 };
}

/** The next things somebody does: usually one stop, sometimes with something before or after it. */
export function nextStops(world: World, person: Person): Stop[] {
  const { random } = world;
  if (person.temp) return person.waiter ? sitDown(world, person) : exit(world, person);
  if (person.follows && !person.follows.hidden) {
    const stop = beside(world, person.follows);
    person.answered = person.follows.stop;
    if (stop) return [stop];
  }
  if (person.role === 'cleaner') return clean(world, person);
  // Into the lift now and then, and back from another floor later.
  if (random() < 0.05 && person.role !== 'surgeon' && person.role !== 'clerk' && person.role !== 'sitter') {
    const lift = person.stop?.place.island === undefined ? liftNear(world, person, true) : null;
    if (lift) return [{ place: lift, secs: between(world, 4, 9), vanish: between(world, 6, 16) }];
  }
  // The reception queue.
  if (person.role === 'visitor' && random() < 0.45) {
    const last = world.places.filter((p) => p.kind === 'queue' && p.dept === person.dept && !p.taken).sort((a, b) => a.turn! - b.turn!)[0];
    if (last) return [{ place: last, secs: between(world, 8, 14), action: last.turn ? 'stand' : 'talk' }];
  }
  const stop = habit(world, person);
  if (!stop) return [];
  const stops = [stop];
  const { place } = stop;
  if (place.kind === 'bed') {
    if (person.role === 'visitor') stop.action = 'talk';
    if (person.role === 'doctor' && random() < 0.5) stop.action = 'talk';
    // And the hands afterwards, at the basin by the door.
    if (!PUBLIC.has(person.role) && random() < 0.6) {
      const basin = at(world, person, 'basin', 2.5, (p) => p.roomId === place.roomId);
      if (basin) stops.push(basin);
    }
  }
  if ((place.kind === 'stand' || place.kind === 'corridor') && random() < 0.4 && !person.thing) stop.action = 'talk';
  // Into a high-risk room only by way of its hand rub.
  if (place.roomId !== person.stop?.place.roomId) {
    const rub = at(world, person, 'rub', 3, (p) => p.roomId === place.roomId);
    if (rub) stops.unshift(rub);
  }
  return stops;
}

/** The cart waits in the corridor by the door; the cleaner goes in to the bed and comes back to it. */
function clean(world: World, person: Person): Stop[] {
  const dirty = free(world, person, 'bed', (p) => world.cleaning.has(p.bedId!));
  const goal = oneOf(world, dirty.length ? dirty : free(world, person, world.random() < 0.7 ? 'bed' : 'basin'));
  if (!goal) return [];
  const door = world.places
    .filter((p) => p.kind === 'corridor' && !p.taken && p.dept === person.dept && world.wide.free(p.at.x, p.at.z))
    .sort((a, b) => Math.abs(a.at.x - goal.at.x) + Math.abs(a.at.z - goal.at.z) - Math.abs(b.at.x - goal.at.x) - Math.abs(b.at.z - goal.at.z))[0];
  if (!door) return [];
  return [{ place: door, secs: 1.5 }, { place: goal, secs: between(world, 10, 18), action: 'bend', alone: true }];
}

/** The wards keep their rounds and the reception queue moves up. */
export function tick(world: World, dt: number) {
  for (const person of world.people) {
    if (person.hidden) {
      person.away -= dt;
      if (person.away <= 0) comeBack(world, person);
      continue;
    }
    const stop = person.stop;
    // The leader has moved on: follow after a moment.
    if (person.follows && person.follows.stop !== person.answered && person.left > 3) person.left = 0.5 + world.random() * 1.5;
    if (stop?.place.kind === 'queue' && stop.place.turn! > 0 && !person.path.length) {
      const ahead = world.places.find((p) => p.kind === 'queue' && p.dept === person.dept && p.turn === stop.place.turn! - 1);
      if (ahead && !ahead.taken) goTo(world, person, { place: ahead, secs: stop.secs, action: ahead.turn ? 'stand' : 'talk' });
    }
    // Only the one at the counter is served.
    if (stop?.place.kind === 'queue' && stop.place.turn! > 0) person.left = stop.secs;
  }
}

/** Out of the lift again, as soon as somebody would not step out into another. */
function comeBack(world: World, person: Person) {
  const lift = liftNear(world, middleOf(world, person.dept), true);
  if (!lift) {
    person.away = 1;
    return;
  }
  settle(world, person, { place: lift, secs: 0.6 });
}

/** To the lift and away. */
function leave(world: World, person: Person) {
  const way = exit(world, person);
  if (person.hidden || !way.length) return vanish(person);
  drop(person);
  person.follows = undefined;
  person.queue = way;
  if (!person.path.length) person.left = 0;
}

/** Who works on and visits each floor, about CROWD of them. */
export function peopleOfFloor(world: World, redRooms: Set<number>) {
  const { model } = world;
  const depts = model.departments.filter((d) => slotOfDept(model, d.code).floor === world.floor);
  const has = (dept: DeptCode, kind: Kind) => world.places.filter((p) => p.dept === dept && p.kind === kind).length;
  const red = new Map(depts.map((d) => {
    const rooms = model.rooms.filter((r) => r.dept === d.code);
    return [d.code, rooms.filter((r) => redRooms.has(r.id)).length > rooms.length / 2];
  }));
  const add = (role: Role, dept: DeptCode, n: number) => {
    const made: Person[] = [];
    for (let i = 0; i < n; i++) {
      const person = makePerson(world, role, dept);
      // Whoever pushes something starts in the corridor, where there is room for it.
      const stop = TOWS[role] ? at(world, person, 'corridor', 1) : habit(world, person);
      if (stop) {
        settle(world, person, { ...stop, secs: 1 + world.random() * 18 });
        made.push(person);
      } else world.people.pop();
    }
    return made;
  };
  for (const d of depts) {
    const beds = model.beds.filter((b) => b.dept === d.code).length;
    const nurses = add('nurse', d.code, d.nurseRatio ? Math.min(10, Math.ceil(beds / d.nurseRatio)) : 0);
    const doctors = add('doctor', d.code, d.code === 'PHA' || d.code === 'LAB' ? 1 : 3);
    // A ward round of three.
    if (beds > 0 && doctors.length > 1) {
      doctors[1].follows = doctors[0];
      if (nurses[0]) nurses[0].follows = doctors[0];
    }
    add('cleaner', d.code, 1);
    add('clerk', d.code, Math.min(4, has(d.code, 'desk') > 3 ? 3 : has(d.code, 'desk') ? 1 : 0));
    add('lab', d.code, Math.min(10, has(d.code, 'bench')));
    // Two theatres at work: a patient on the table and four or five round it.
    for (const table of world.places.filter((p) => p.dept === d.code && p.kind === 'table').filter((_, i) => i % 3 === 0)) {
      const patient = makePerson(world, 'theatre-patient', d.code);
      // The size the table and the drape are made for.
      patient.size = patient.width = 1;
      settle(world, patient, { place: table, secs: 1e9 });
      for (const place of world.places.filter((p) => p.kind === 'theatre' && p.roomId === table.roomId)) {
        settle(world, makePerson(world, 'surgeon', d.code), { place, secs: 1e9, action: world.random() < 0.3 ? 'stand' : 'bend' });
      }
    }
    if (!red.get(d.code)) {
      for (const porter of add('porter', d.code, 1)) {
        const passenger = makePerson(world, 'sitter', d.code);
        passenger.action = 'sit';
        // Carried, never called out of a lift by itself.
        passenger.away = Infinity;
        porter.passenger = passenger;
      }
    }
  }
  // Three already stand in line at the reception desk.
  for (const place of world.places.filter((p) => p.kind === 'queue' && p.turn! < 3)) {
    const person = makePerson(world, 'visitor', place.dept);
    settle(world, person, { place, secs: 6 + place.turn! * 5, action: place.turn ? 'stand' : 'talk' });
  }
  // Seated in the clinics' and X-ray's waiting rooms, a good while before anybody is called.
  if (world.floor === 0) {
    const chairs = world.places.filter((p) => p.kind === 'seat' && p.roomType === 'waiting' && p.dept !== 'ER');
    for (let i = 0; i < GROUND_WAITING; i++) {
      const place = oneOf(world, chairs.filter((c) => !c.taken));
      if (!place) break;
      settle(world, makePerson(world, 'sitter', place.dept), { place, secs: between(world, 20, 240) });
    }
  }
  // The rest of the crowd comes from outside, where the public may go.
  const open = depts.filter((d) => !red.get(d.code));
  const short = Math.max(0, CROWD - world.people.length);
  open.forEach((d, i) => {
    const share = Math.floor(short / open.length) + (i < short % open.length ? 1 : 0);
    const waiting = has(d.code, 'seat');
    add('patient', d.code, d.nurseRatio ? 1 : 0);
    add('sitter', d.code, Math.min(Math.round(share * 0.25), waiting));
    add('visitor', d.code, share - Math.min(Math.round(share * 0.25), waiting));
  });
}

/**
 * The live data: nurses on duty, people in the emergency waiting room and beds. With `before` the floor is being
 * watched: somebody is seen to bring a new patient to a bed, and somebody leaving one is seen to go. Without it all is
 * at once as it should be.
 */
export function applyLive(world: World, live: LiveState, before: LiveState | null) {
  world.cleaning = new Set(live.beds.filter((b) => b.status === 'cleaning').map((b) => b.bedId));
  for (const dept of live.departments) nursesOnDuty(world, dept.code, dept.nurses, !before);
  if (world.floor === 0) {
    waitingRoom(world, live.ed.waiting, !before);
    triageDesk(world, live.ed.atTriage ?? 0, !before);
  }
  if (!before) {
    // Errands of a time when the floor was last seen.
    for (const person of world.people) if (person.temp && !person.waiter && !person.hidden) vanish(person);
    forget(world);
    return;
  }
  const was = new Map(before.beds.map((b) => [b.bedId, b.status]));
  for (const bed of live.beds) {
    const old = was.get(bed.bedId);
    if (old === bed.status) continue;
    if (bed.status === 'occupied') bring(world, bed.bedId);
    else if (old === 'occupied') goHome(world, bed.bedId);
  }
}

const gone = (p: Person) => p.hidden && p.away === Infinity;

/** Never more nurses in a department than are on duty: whoever goes off duty is out of sight at once. */
function nursesOnDuty(world: World, dept: DeptCode, wanted: number, atOnce: boolean) {
  const all = world.people.filter((p) => p.role === 'nurse' && p.dept === dept && !p.temp);
  const on = all.filter((p) => !gone(p));
  // Those who are in the lift just now go first, and whoever is with the doctor last.
  const order = (p: Person) => (p.hidden ? 0 : p.follows ? 2 : 1);
  for (const nurse of on.sort((a, b) => order(a) - order(b)).slice(0, Math.max(0, on.length - wanted))) vanish(nurse);
  for (const nurse of all.filter(gone).slice(0, Math.max(0, wanted - on.length))) {
    nurse.away = atOnce ? 0 : 1 + world.random() * 20;
    if (atOnce) appear(world, nurse);
  }
}

/** Somewhere in their department, as if they had been there for a while. */
function appear(world: World, person: Person) {
  const stop = habit(world, person);
  if (stop) settle(world, person, { ...stop, secs: 1 + world.random() * 18 });
}

/** To a chair of the emergency waiting room that is kept from now on; away again when there is none. */
function sitDown(world: World, person: Person): Stop[] {
  const chair = oneOf(world, world.places.filter((p) => p.kind === 'seat' && p.roomType === 'waiting' && p.dept === 'ER' && !p.taken));
  if (!chair) return exit(world, person);
  chair.taken = true;
  return [{ place: chair, secs: 1e9, kept: true }];
}

/** As many sit in the emergency waiting room as the data says wait, up to the chairs there are. */
function waitingRoom(world: World, waiting: number, atOnce: boolean) {
  const chairs = world.places.filter((p) => p.kind === 'seat' && p.roomType === 'waiting' && p.dept === 'ER').length;
  let waiters = world.people.filter((p) => p.waiter);
  while (waiters.length < Math.min(waiting, chairs, 24)) {
    const person = makePerson(world, 'sitter', 'ER');
    person.temp = true;
    person.waiter = true;
    person.hidden = true;
    person.away = Infinity;
    waiters = [...waiters, person];
  }
  let coming = 0;
  waiters.forEach((person, i) => {
    const leaving = person.queue.some((s) => s.vanish === Infinity) || person.stop?.vanish === Infinity;
    const staying = !gone(person) && !leaving;
    if (i < waiting && !staying) {
      const [chair] = sitDown(world, person);
      if (!chair?.kept) return;
      if (atOnce) {
        if (person.stop) person.stop.place.taken = false;
        drop(person);
        settle(world, person, chair);
      } else if (gone(person)) {
        // One after the other out of the lift.
        person.queue = [chair];
        person.away = 0.5 + coming++ * 2;
      } else {
        // Called back on the way out: to the lift's doors and round again.
        drop(person);
        if (person.stop) person.stop = { ...person.stop, vanish: undefined };
        person.queue = [chair];
      }
    } else if (i >= waiting && staying) {
      if (atOnce) vanish(person);
      else leave(world, person);
    }
  });
}

/** A chair that is kept, and that somebody sits on or is on the way to. */
const keptBy = (p: Person): Stop | undefined => p.queue.find((s) => s.kept) ?? (p.stop?.kept ? p.stop : undefined);

/** From now on somebody has this chair for themselves. */
function keep(world: World, person: Person, chair: Place, atOnce: boolean) {
  const stop: Stop = { place: chair, secs: 1e9, kept: true };
  drop(person);
  chair.taken = true;
  if (atOnce) {
    if (person.stop && person.stop.place !== chair) person.stop.place.taken = false;
    settle(world, person, stop);
  } else {
    person.queue = [stop];
    // Somebody still on the way to another place goes on from there.
    person.left = 0;
  }
}

/** While a patient is at the triage desk, one of those who wait sits there, and a nurse of the department stands beside it. */
function triageDesk(world: World, atDesk: number, atOnce: boolean) {
  const inRoom = world.places.filter((p) => p.roomType === 'triage' && p.dept === 'ER');
  const chair = inRoom.find((p) => p.kind === 'seat');
  const desk = inRoom.find((p) => p.kind === 'stand' && p.staffOnly);
  if (!chair || !desk) return;
  const patient = world.people.find((p) => p.waiter && keptBy(p)?.place === chair);
  const nurse = world.people.find((p) => p.role === 'nurse' && keptBy(p)?.place === desk);
  if (atDesk > 0) {
    // The first of the row, who is also the last to go home, so nobody is taken from the desk half way.
    const next = patient ?? world.people.find((p) => p.waiter && keptBy(p));
    if (next && next !== patient) keep(world, next, chair, atOnce);
    const free = nurse ?? world.people.find((p) => p.role === 'nurse' && p.dept === 'ER' && !p.temp && !p.hidden && !p.follows);
    if (free && free !== nurse && (!desk.taken || free.stop?.place === desk)) keep(world, free, desk, atOnce);
    return;
  }
  if (patient) {
    const [back] = sitDown(world, patient);
    if (back?.kept) keep(world, patient, back.place, atOnce);
  }
  // Back to what nurses do.
  if (nurse) {
    drop(nurse);
    if (nurse.stop?.place === desk) nurse.stop = { ...nurse.stop, kept: undefined };
    nurse.left = 0;
  }
}

const errandsRunning = (world: World) => world.people.filter((p) => p.temp && !p.waiter && p.role !== 'sitter' && !p.hidden).length;

/** Somebody who is here for one errand from the lift nearest to a bed; null when nobody can step out there now. */
function errand(world: World, role: Role, bed: Place): Person | null {
  const lift = liftNear(world, bed.at, true);
  if (!lift) return null;
  const person = makePerson(world, role, bed.dept);
  person.temp = true;
  person.until = world.time + ERRAND_S;
  settle(world, person, { place: lift, secs: 1 });
  return person;
}

/** A new patient is wheeled from the lift to the bed's room, or walks when no wheelchair gets near the bed. */
function bring(world: World, bedId: number) {
  const bed = world.places.find((p) => p.bedId === bedId);
  if (!bed || errandsRunning(world) >= ERRANDS) return;
  const lift = liftNear(world, bed.at, true);
  const start = lift && world.wide.nearest(lift.at.x, lift.at.z, 0.8);
  // As near to the bed as a wheelchair gets.
  const near = start && world.wide.nearest(bed.at.x, bed.at.z, 2.5, start);
  const person = errand(world, near ? 'porter' : 'visitor', bed);
  if (!person) return;
  if (!near) {
    person.queue = [{ place: { ...bed, taken: false }, secs: 1, action: 'stand', vanish: Infinity }];
    return;
  }
  const passenger = makePerson(world, 'sitter', bed.dept);
  passenger.action = 'sit';
  passenger.temp = true;
  passenger.away = Infinity;
  person.passenger = passenger;
  person.queue = [{ place: { ...bed, kind: 'door', at: near, seat: undefined, taken: false }, secs: 4 }, ...exit(world, near)];
}

/** Whoever left a bed walks out, in their own clothes. */
function goHome(world: World, bedId: number) {
  const bed = world.places.find((p) => p.bedId === bedId && !p.taken && !occupied(world, p.at));
  if (!bed || errandsRunning(world) >= ERRANDS) return;
  const person = makePerson(world, 'visitor', bed.dept);
  person.temp = true;
  person.until = world.time + ERRAND_S;
  settle(world, person, { place: bed, secs: 2 + world.random() * 3, action: 'stand' });
  person.queue = exit(world, bed.at);
}

/** Somebody in a wheelchair goes with the one who pushes it. */
const carried = (world: World, person: Person) => world.people.some((p) => p.passenger === person);

/** Takes away those who came for one errand and have gone again (the waiting room's chairs are reused). */
export function forget(world: World) {
  for (const p of world.people) if (p.until !== undefined && world.time > p.until && !p.hidden) vanish(p);
  const left = new Set(world.people.filter((p) => p.temp && !p.waiter && gone(p) && !carried(world, p)).flatMap((p) => (p.passenger ? [p, p.passenger] : [p])));
  if (left.size) world.people = world.people.filter((p) => !left.has(p));
}

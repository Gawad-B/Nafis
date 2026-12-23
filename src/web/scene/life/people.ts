// The people on the screen: takes what stands on each floor, plays the world of the open one and draws
// it through a Crowd per floor. The worlds are built bit by bit while the view goes on.
import * as THREE from 'three';
import type { HospitalModel, HospitalResponse, LiveState } from '../../../shared/types';
import type { Pose as CameraPose } from '../geometry';
import { floorY } from '../geometry';
import { PLATE } from '../interiors';
import type { Shapes, Trash } from '../kit';
import { lifeDebug } from './debug';
import { Crowd, PROPS, clothes } from './crowd';
import type { Figure, Wear } from './crowd';
import { readFloor } from './obstacles';
import { applyLive } from './scenes';
import { buildWorld, stepWorld } from './sim';
import type { Floorplan, Person, World } from './sim';

/** The simulation's own step, so that it plays the same whatever the screen's rate. */
const TICK = 1 / 30;
/** Seconds already lived when a floor is first opened, so nobody starts in step, and their step. */
const WARM = 30;
const WARM_TICK = 0.1;
/** How long one slice of preparing a floor may take, in milliseconds. */
const SLICE = 6;
/** The most people one floor can show. */
const ROOM = 120;

/** A way a rolling bed takes: people keep out of it. */
export interface Clear { floor: number; x0: number; z0: number; x1: number; z1: number }

export class PeopleView {
  private worlds: (World | null)[];
  private crowds: Crowd[];
  private jobs = new Map<number, Generator<void, World>>();
  private plans: Floorplan[];
  private grey = 0;
  private full = true;
  private shown = true;
  private behind = 0;
  private watched = false;
  private live: LiveState | null = null;
  private clear: Clear[] = [];
  /** The floor that has been played since the last live state: only there people are seen to come and go. */
  private played: number | null = null;
  private wear = new WeakMap<Person, Wear>();

  constructor(
    private model: HospitalModel, hospital: HospitalResponse, parents: THREE.Group[], shapes: Shapes,
    trash: Trash, contact: THREE.Texture,
  ) {
    const redRooms = new Set((hospital.roomZones ?? []).filter((r) => r.zone === 'red').map((r) => r.roomId));
    // What stands on each floor is read now, before beds and people are added to it.
    this.plans = parents.map((group, floor) => ({
      floor, redRooms, transitions: hospital.transitions ?? [], ...readFloor(group, floorY(floor) + PLATE),
    }));
    this.worlds = parents.map(() => null);
    // Made at once, so that their shaders are compiled with the rest of the scene's.
    this.crowds = parents.map((group) => new Crowd(group, shapes, trash, contact, ROOM));
  }

  /**
   * A floor's people as they are some while after the view opens. It takes a few hundred
   * milliseconds, so it is done in small pieces between pictures.
   */
  private *build(floor: number): Generator<void, World> {
    const world = yield* buildWorld(this.model, this.plans[floor]);
    if (this.live) applyLive(world, this.live, null);
    for (let t = 0; t < WARM; t += WARM_TICK) {
      stepWorld(world, WARM_TICK);
      yield;
    }
    return world;
  }

  /** Works on one floor for about `ms`. */
  private work(floor: number, ms: number) {
    let job = this.jobs.get(floor);
    if (!job) this.jobs.set(floor, (job = this.build(floor)));
    const until = performance.now() + ms;
    do {
      const step = job.next();
      if (!step.done) continue;
      this.worlds[floor] = step.value;
      this.jobs.delete(floor);
      return;
    } while (performance.now() < until);
  }

  /** Gets the floors ready one after the other, a slice at a time. True while there is more to do. */
  prepare(): boolean {
    // Without the data there is nothing to prepare for.
    if (!this.live) return true;
    const next = this.worlds.findIndex((w) => w === null);
    if (next < 0) return false;
    this.work(next, SLICE);
    return true;
  }

  setLive(live: LiveState) {
    const before = this.live;
    this.live = live;
    // After a restart everybody starts again, and nobody is brought or sent home for it.
    const again = before !== null && (live.run !== before.run || live.nowMin < before.nowMin);
    if (again) {
      this.jobs.clear();
      this.worlds.fill(null);
      return;
    }
    // On a floor nobody looks at, or while nothing moves, all is at once as the data says.
    this.worlds.forEach((world, floor) => {
      if (world) applyLive(world, live, floor === this.played ? before : null);
    });
    this.played = null;
  }

  /** In the colour views people are grey. */
  setGrey(grey: boolean) {
    this.grey = grey ? 0.9 : 0;
    this.crowds[0]?.setGrey(this.grey);
  }

  /** On a slow machine: fewer people, and simpler ones. */
  setFull(full: boolean) {
    this.full = full;
    for (const crowd of this.crowds) crowd.fine = full;
  }

  /** The switch "People and traffic". */
  setShown(shown: boolean) {
    this.shown = shown;
    if (!shown) for (const crowd of this.crowds) crowd.hide();
  }

  /** While a patient is being moved: the places people step back from. */
  setClear(clear: Clear[]) {
    this.clear = clear;
  }

  /** Plays on and redraws the open floor. True while there is something that moves. */
  step(dtMs: number, floor: number | null, camera: THREE.Camera, still: boolean): boolean {
    if (floor === null || !this.shown) return false;
    const world = this.worlds[floor];
    // Not ready yet: the people appear in a moment rather than the picture stopping for them.
    if (!world) {
      if (this.live) this.work(floor, SLICE);
      return this.live !== null;
    }
    if (!still) {
      this.behind = Math.min(0.25, this.behind + dtMs / 1000);
      for (; this.behind >= TICK; this.behind -= TICK) stepWorld(world, TICK);
      this.played = floor;
    }
    this.draw(world, this.crowds[floor], camera, still ? 1 : dtMs / 250);
    return !still;
  }

  /** The development page's pictures: a view of whoever is walking the longest way just now. */
  watch(floor: number | null): CameraPose | null {
    if (floor === null || this.watched || !this.live) return null;
    while (!this.worlds[floor]) this.work(floor, SLICE);
    const world = this.worlds[floor]!;
    this.watched = true;
    const later = () => {
      for (let t = 0; t < (lifeDebug.at ?? 0) - 1e-6; t += TICK) stepWorld(world, TICK);
    };
    const want = lifeDebug.watch;
    if (!want) {
      later();
      return null;
    }
    const seen = world.people.filter((p) => !p.hidden);
    const length = (p: Person) => p.path.reduce((sum, at, i) => sum + Math.hypot(at.x - (p.path[i - 1] ?? p).x, at.z - (p.path[i - 1] ?? p).z), 0);
    // Without something to push the walk is seen best.
    const walker = seen.filter((p) => p.moving && (p.role === 'doctor' || p.role === 'nurse')).sort((a, b) => length(b) - length(a))[0];
    // From further off, the busiest spot; from close by, one walker seen from a side of their own way.
    const room = want.distance > 8;
    const company = (p: Person) => seen.filter((o) => Math.hypot(o.x - p.x, o.z - p.z) < 3).length;
    const wanted = lifeDebug.of ? seen.filter((p) => p.role === lifeDebug.of || p.stop?.place.kind === lifeDebug.of) : seen;
    const subject = room || !walker ? [...wanted].sort((a, b) => company(b) - company(a))[0] : lifeDebug.of ? wanted[0] : walker;
    if (!subject) return null;
    const ahead = room ? 0 : 0.6;
    const pose: CameraPose = {
      distance: want.distance, elevation: want.elevation, azimuth: (room ? 0 : subject.heading) + want.azimuth,
      target: [subject.x + Math.sin(subject.heading) * ahead, floorY(floor) + (want.height ?? 0.9), subject.z + Math.cos(subject.heading) * ahead],
    };
    later();
    return pose;
  }

  /** 1 when this person has to be out of sight for a bed to pass. */
  private inWay(person: Person, floor: number): number {
    return this.clear.some((c) => {
      if (c.floor !== floor) return false;
      const dx = c.x1 - c.x0;
      const dz = c.z1 - c.z0;
      const t = Math.max(0, Math.min(1, ((person.x - c.x0) * dx + (person.z - c.z0) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(person.x - c.x0 - dx * t, person.z - c.z0 - dz * t) < 1.6;
    }) ? 1 : 0;
  }

  private draw(world: World, crowd: Crowd, camera: THREE.Camera, fadeStep: number) {
    const y = floorY(world.floor) + PLATE + 0.015;
    crowd.begin(camera);
    for (const person of world.people) {
      const goal = person.hidden ? 1 : this.inWay(person, world.floor);
      const fade = person.fade = goal > person.fade ? Math.min(goal, person.fade + fadeStep) : Math.max(goal, person.fade - fadeStep);
      // A cart left standing stays when its owner has gone out of sight.
      const thing = person.thing;
      const parts = PROPS[person.role];
      if (parts && fade < 0.5 && !(person.hidden && !thing?.parked)) crowd.props(thing ?? person, parts, y);
      if (person.hidden && fade >= 1) continue;
      // On a slow machine those who only visit or wait by themselves are left out.
      if (!this.full && (person.role === 'visitor' || person.role === 'sitter') && !person.waiter && person.away !== Infinity) continue;
      if (person.role === 'theatre-patient' && fade < 0.5) crowd.drape(person, y);
      let wear = this.wear.get(person);
      if (!wear) this.wear.set(person, (wear = clothes(person)));
      const { x, z, heading, size, width, pose } = person;
      const figure: Figure = { x, z, heading, size, width, pose, wear, lying: person.action === 'lie' };
      crowd.person(figure, y, fade);
    }
    crowd.end();
  }
}

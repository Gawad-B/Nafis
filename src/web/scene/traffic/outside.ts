// The road, the forecourt and the people on them as one world, and how the live data steers it: who was discharged
// walks out, and somebody very urgent comes by ambulance. No three.js, so it can be tested; traffic.ts draws it.
import type { LiveState } from '../../../shared/types';
import type { SitePlaces } from '../site';
import { TrafficSim } from './sim';
import { Walkers } from './walkers';

export class Outside {
  sim!: TrafficSim;
  walkers!: Walkers;
  private run: string | undefined;
  /** Who was in a bed at the last look, to see somebody go home. */
  private cases = new Set<number>();
  /** Who lies in each emergency bed, to see somebody new arrive. */
  private emergency = new Map<number, number | null>();
  /** Something has moved since the last live state. */
  private moved = false;

  constructor(private places: SitePlaces, private erBeds: Set<number>) {
    this.fill();
  }

  /** A road and forecourt that have been lived in for a while. */
  private fill() {
    this.sim = new TrafficSim(this.places);
    // The road takes longest to fill; the people start on their way already.
    this.sim.run(70);
    this.walkers = new Walkers(this.sim);
    for (let t = 0; t < 20; t += 0.05) this.play(0.05);
    this.moved = false;
  }

  private play(dt: number) {
    this.sim.step(dt);
    this.walkers.step(dt);
  }

  step(dt: number) {
    if (dt > 0) this.moved = true;
    // Short steps, or braking would overshoot at a low frame rate.
    for (let left = dt; left > 1e-4; left -= 1 / 30) this.play(Math.min(left, 1 / 30));
  }

  setLive(live: LiveState): void {
    const fresh = live.run !== this.run;
    // Another run of the hospital: the outside starts again too.
    if (fresh && this.run !== undefined) {
      this.emergency.clear();
      this.cases.clear();
      this.fill();
    }
    this.run = live.run;
    // While nothing moves (a hidden tab, the switch "People and traffic", reduced motion) the hospital goes on, but
    // nobody sets out: they would all stand at the doors when the picture comes back.
    const { moved } = this;
    this.moved = false;
    const cases = new Set(live.beds.flatMap((b) => (b.caseId === null ? [] : [b.caseId])));
    let home = 0;
    for (const c of this.cases) if (!cases.has(c)) home++;
    this.cases = cases;
    if (moved) for (let i = 0; i < Math.min(2, home); i++) this.walkers.discharge();
    for (const bed of live.beds) {
      if (!this.erBeds.has(bed.bedId)) continue;
      const before = this.emergency.get(bed.bedId);
      this.emergency.set(bed.bedId, bed.caseId);
      // The data does not say how anybody came: somebody very urgent is taken to have come by ambulance.
      if (moved && !fresh && before !== undefined && bed.caseId !== null && bed.caseId !== before && (bed.acuity ?? 5) <= 2) {
        this.sim.callAmbulance();
      }
    }
  }
}

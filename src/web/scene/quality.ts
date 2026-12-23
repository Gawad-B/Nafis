// How much picture this machine can afford. The floor is 30 pictures a second, so a step is taken before
// it is reached: over two seconds of motion, a median above 22 ms or one picture in twenty above 33 ms.
// People go first, then the shading in corners, then sharpness. After a long smooth stretch one step is
// taken back, at most twice in a view, so that the picture cannot flicker between two of them.

/** From the full picture downwards. `crowd` false: fewer people, all of them in the simple figure. */
export const QUALITY_STEPS = [
  { ratio: 1, ao: true, crowd: true },
  { ratio: 1, ao: true, crowd: false },
  { ratio: 1, ao: false, crowd: false },
  { ratio: 0.85, ao: false, crowd: false },
  { ratio: 0.7, ao: false, crowd: false },
] as const;

const WINDOW_MS = 2000;
const SLOW_MEDIAN_MS = 22;
/** A little over 1/30 s, so that a screen held at exactly 30 does not count as slow by rounding. */
const SLOW_P95_MS = 34;
/** Ignored after a start, a shader compile or a hidden tab. */
const SETTLE_MS = 1000;
const MIN_SAMPLES = 15;
/** One step back up after this long at the screen's own rate, with hardly a picture later than this. */
const GOOD_MS = 20_000;
const GOOD_P95_MS = 20;
const MAX_RAISES = 2;

export class Quality {
  step = 0;
  private times: number[] = [];
  private total = 0;
  private settle = SETTLE_MS;
  /** The shortest median so far: the screen's own rate, as far as it has been seen. */
  private rate = Infinity;
  private good = 0;
  private raises = 0;

  get level() {
    return QUALITY_STEPS[this.step];
  }

  /** Forgets what was measured: shaders are compiling or the tab was hidden. */
  reset() {
    this.times = [];
    this.total = 0;
    this.settle = SETTLE_MS;
    this.good = 0;
  }

  /** One frame's time while the picture is moving. True when a step was just taken, down or up. */
  sample(ms: number): boolean {
    if (this.settle > 0) {
      this.settle -= ms;
      return false;
    }
    this.times.push(ms);
    this.total += ms;
    if (this.total < WINDOW_MS || this.times.length < MIN_SAMPLES) return false;
    const sorted = [...this.times].sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    const p95 = sorted[Math.floor((sorted.length - 1) * 0.95)];
    const { total } = this;
    this.times = [];
    this.total = 0;
    this.rate = Math.min(this.rate, median);
    this.good = median <= this.rate * 1.15 && p95 < GOOD_P95_MS ? this.good + total : 0;
    if (median > SLOW_MEDIAN_MS || p95 > SLOW_P95_MS) {
      if (this.step >= QUALITY_STEPS.length - 1) return false;
      this.step++;
    } else if (this.good >= GOOD_MS && this.step > 0 && this.raises < MAX_RAISES) {
      this.step--;
      this.raises++;
      this.good = 0;
    } else {
      return false;
    }
    this.settle = SETTLE_MS;
    return true;
  }
}

// Where one can walk on a floor: a fine grid with everything that stands on the floor marked on it, and
// the shortest way between two points (A*, then pulled straight). No three.js, so it can be tested.

/** The footprint of something on the floor, in world metres. */
export interface Rect { x0: number; x1: number; z0: number; z1: number }
export interface Spot { x: number; z: number }

export const CELL = 0.15;
/** Half the width a person needs. */
export const RADIUS = 0.2;

export class Grid {
  readonly w: number;
  readonly h: number;
  /** 1 where a person's middle may not be. */
  private blocked: Uint8Array;
  /** Dearer to walk over: cells close to something, so that paths keep a little off the walls. */
  private near: Uint8Array;

  // Kept from search to search.
  private cost: Float64Array;
  private came: Int32Array;
  private regions: Int32Array | null = null;

  constructor(private area: Rect, walkable: Rect[], obstacles: Rect[], radius = RADIUS) {
    this.w = Math.ceil((area.x1 - area.x0) / CELL);
    this.h = Math.ceil((area.z1 - area.z0) / CELL);
    this.blocked = new Uint8Array(this.w * this.h).fill(1);
    this.near = new Uint8Array(this.w * this.h);
    this.cost = new Float64Array(this.w * this.h);
    this.came = new Int32Array(this.w * this.h);
    for (const r of walkable) this.fill(r, (i) => { this.blocked[i] = 0; });
    for (const r of obstacles) {
      this.fill(grow(r, radius + 0.3), (i) => { this.near[i] = 1; });
      this.fill(grow(r, radius), (i) => { this.blocked[i] = 1; });
    }
  }

  private fill(r: Rect, each: (i: number) => void) {
    // A cell belongs to a rectangle when its middle lies inside.
    const from = (v: number, origin: number) => Math.max(0, Math.ceil((v - origin) / CELL - 0.5));
    const to = (v: number, origin: number, n: number) => Math.min(n - 1, Math.floor((v - origin) / CELL - 0.5));
    for (let j = from(r.z0, this.area.z0); j <= to(r.z1, this.area.z0, this.h); j++) {
      for (let i = from(r.x0, this.area.x0); i <= to(r.x1, this.area.x0, this.w); i++) each(j * this.w + i);
    }
  }

  private cell(x: number, z: number): number {
    const i = Math.floor((x - this.area.x0) / CELL);
    const j = Math.floor((z - this.area.z0) / CELL);
    return i < 0 || j < 0 || i >= this.w || j >= this.h ? -1 : j * this.w + i;
  }

  private centre(c: number): Spot {
    return { x: this.area.x0 + ((c % this.w) + 0.5) * CELL, z: this.area.z0 + (Math.floor(c / this.w) + 0.5) * CELL };
  }

  free(x: number, z: number): boolean {
    const c = this.cell(x, z);
    return c >= 0 && this.blocked[c] === 0;
  }

  /**
   * True when there is a way from a to b. Every free cell is numbered once by the piece of floor it
   * belongs to, so asking is instant, where a search that fails would look at the whole floor.
   * (Diagonal steps need both sides free, so pieces joined by straight steps are all there are.)
   */
  joined(a: Spot, b: Spot): boolean {
    const from = this.cell(a.x, a.z);
    const to = this.cell(b.x, b.z);
    if (from < 0 || to < 0 || this.blocked[from] || this.blocked[to]) return false;
    if (!this.regions) {
      const { w, h, blocked } = this;
      const regions = new Int32Array(w * h);
      const open: number[] = [];
      let count = 0;
      const take = (c: number) => {
        if (blocked[c] || regions[c]) return;
        regions[c] = count;
        open.push(c);
      };
      for (let first = 0; first < w * h; first++) {
        if (blocked[first] || regions[first]) continue;
        count++;
        take(first);
        while (open.length) {
          const c = open.pop()!;
          if (c % w > 0) take(c - 1);
          if (c % w < w - 1) take(c + 1);
          if (c >= w) take(c - w);
          if (c < w * (h - 1)) take(c + w);
        }
      }
      this.regions = regions;
    }
    return this.regions[from] === this.regions[to];
  }

  /** True when one can walk in a straight line from a to b. */
  clear(a: Spot, b: Spot): boolean {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (CELL * 0.5));
    for (let k = 0; k <= steps; k++) {
      const t = steps === 0 ? 0 : k / steps;
      if (!this.free(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false;
    }
    return true;
  }

  /** The free point closest to (x, z), looking at most `within` metres away; with `from` only where one gets from there. */
  nearest(x: number, z: number, within = 1, from?: Spot): Spot | null {
    let best: Spot | null = null;
    let least = within;
    for (let dz = -within; dz <= within; dz += CELL) {
      for (let dx = -within; dx <= within; dx += CELL) {
        const d = Math.hypot(dx, dz);
        const at = { x: x + dx, z: z + dz };
        if (d <= least && this.free(at.x, at.z) && (!from || this.joined(from, at))) {
          least = d;
          best = at;
        }
      }
    }
    return best;
  }

  /** The way from a to b as corner points (b included, a not), or null when there is none. */
  path(a: Spot, b: Spot): Spot[] | null {
    const start = this.cell(a.x, a.z);
    const goal = this.cell(b.x, b.z);
    if (start < 0 || goal < 0 || this.blocked[start] || this.blocked[goal]) return null;
    if (this.clear(a, b)) return [b];
    const { w } = this;
    // Doubles: rounded costs could be "improved" for ever and tie the way back into a loop.
    const cost = this.cost.fill(Infinity);
    const came = this.came.fill(-1);
    const gi = goal % w;
    const gj = Math.floor(goal / w);
    const guess = (c: number) => {
      const dx = Math.abs((c % w) - gi);
      const dz = Math.abs(Math.floor(c / w) - gj);
      return Math.max(dx, dz) + 0.414 * Math.min(dx, dz);
    };
    // A binary heap of [estimate, cell].
    const heap: [number, number][] = [[guess(start), start]];
    const push = (item: [number, number]) => {
      let i = heap.push(item) - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up][0] <= item[0]) break;
        heap[i] = heap[up];
        i = up;
      }
      heap[i] = item;
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        let i = 0;
        for (;;) {
          let child = i * 2 + 1;
          if (child >= heap.length) break;
          if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
          if (heap[child][0] >= last[0]) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = last;
      }
      return top;
    };
    cost[start] = 0;
    while (heap.length) {
      const [, c] = pop();
      if (c === goal) break;
      const i = c % w;
      const j = Math.floor(c / w);
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if ((!di && !dj) || i + di < 0 || i + di >= w || j + dj < 0 || j + dj >= this.h) continue;
          const n = (j + dj) * w + i + di;
          // No squeezing diagonally past a corner.
          if (this.blocked[n] || (di && dj && (this.blocked[j * w + i + di] || this.blocked[(j + dj) * w + i]))) continue;
          const next = cost[c] + (di && dj ? 1.414 : 1) * (this.near[n] ? 1.6 : 1);
          if (next < cost[n]) {
            cost[n] = next;
            came[n] = c;
            push([next + guess(n), n]);
          }
        }
      }
    }
    if (came[goal] < 0) return null;
    const cells: Spot[] = [b];
    for (let c = came[goal]; c !== start && c >= 0; c = came[c]) cells.push(this.centre(c));
    cells.reverse();
    // Pull the string tight: go straight to the furthest point in sight.
    const out: Spot[] = [];
    let from = a;
    let k = 0;
    while (k < cells.length) {
      // In growing, then shrinking strides, so that a long way costs few looks.
      let far = k;
      for (let stride = 1, growing = true; stride > 0;) {
        if (far + stride < cells.length && this.clear(from, cells[far + stride])) {
          far += stride;
          if (growing) stride *= 2;
        } else {
          growing = false;
          stride >>= 1;
        }
      }
      from = cells[far];
      out.push(from);
      k = far + 1;
    }
    return out;
  }
}

export const grow = (r: Rect, by: number): Rect => ({ x0: r.x0 - by, x1: r.x1 + by, z0: r.z0 - by, z1: r.z1 + by });

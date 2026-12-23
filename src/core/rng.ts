// Seeded random numbers, so every simulation run can be repeated exactly.

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in 0..n-1. */
  int(n: number): number;
  /** Exponential with the given mean. */
  exp(mean: number): number;
  pick<T>(a: T[]): T;
}

// mulberry32: a small, well-mixed 32-bit generator.
export function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  return {
    next,
    int,
    exp: (mean) => -mean * Math.log(1 - next()),
    pick: <T>(a: T[]): T => a[int(a.length)],
  };
}

/** A separate stream per purpose, so adding draws in one place does not shift another (FNV-1a hash). */
export function deriveSeed(seed: number, label: string): number {
  let h = 2166136261;
  for (const ch of `${seed}:${label}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

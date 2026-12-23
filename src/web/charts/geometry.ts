// The arithmetic of the small charts, kept apart from the drawing so it can be tested.

/** A trend as line and area paths in a `width` by `height` box. A null leaves a gap. */
export function sparkPaths(values: (number | null)[], width: number, height: number, pad = 4): { line: string; area: string } {
  const real = values.filter((v): v is number => v !== null && Number.isFinite(v));
  const min = Math.min(...real);
  const span = Math.max(...real) - min;
  const x = (i: number) => round(values.length > 1 ? (i / (values.length - 1)) * width : width / 2);
  const y = (v: number) => round(span ? pad + (1 - (v - min) / span) * (height - 2 * pad) : height / 2);

  const runs: [number, number][][] = [];
  let open = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) { open = false; return; }
    if (!open) runs.push([]);
    runs[runs.length - 1].push([x(i), y(v)]);
    open = true;
  });
  const path = (run: [number, number][]) => `M${run.map(([px, py]) => `${px} ${py}`).join('L')}`;
  return {
    // A lone value has no line; a zero-length stroke with a round cap shows it as a dot.
    line: runs.map((r) => (r.length === 1 ? `${path(r)}h0` : path(r))).join(''),
    area: runs.filter((r) => r.length > 1).map((r) => `${path(r)}L${r[r.length - 1][0]} ${height}L${r[0][0]} ${height}Z`).join(''),
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

/** A clockwise arc; angles in radians from twelve o'clock. */
export function arcPath(cx: number, cy: number, r: number, from: number, to: number): string {
  const at = (a: number) => `${round(cx + r * Math.sin(a))} ${round(cy - r * Math.cos(a))}`;
  return `M${at(from)}A${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${at(to)}`;
}

export interface Arc { from: number; to: number; /** Where the part starts and how much it covers, as shares of the circle. */ start: number; share: number }

/** One arc per value with `gap` pixels between neighbours, or null for a value that has no share. */
export function donutArcs(values: number[], r: number, gap: number): (Arc | null)[] {
  const amounts = values.map((v) => (v > 0 ? v : 0));
  const total = amounts.reduce((sum, v) => sum + v, 0);
  const several = amounts.filter(Boolean).length > 1;
  let used = 0;
  return amounts.map((v) => {
    if (!v) return null;
    const start = used / total;
    const share = v / total;
    used += v;
    // A lone part is the whole ring: stop just short, as an arc cannot end where it began.
    const trim = several ? Math.min(gap / r / 2, share * Math.PI * 0.8) : 0.0005;
    return { from: start * 2 * Math.PI + trim, to: (start + share) * 2 * Math.PI - trim, start, share };
  });
}

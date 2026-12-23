// The warehouse tables of db/migrations/003_dw.sql. Dimensions sit in one row, with fact tables above and below.
// Connectors run only across and down, each between two ports of its own, so that no two meet.
const DIMENSIONS = [
  { name: 'dim_date', x: 109, holds: 'day, month, weekday' },
  { name: 'dim_acuity', x: 335, holds: 'triage level, target' },
  { name: 'dim_diagnosis', x: 561, holds: 'diagnosis chapter' },
  { name: 'dim_department', x: 787, holds: 'name, kind' },
];
const FACTS = [
  { name: 'fact_ed_visit', x: 335, y: 10, holds: 'one row per emergency visit', uses: ['dim_date', 'dim_acuity', 'dim_diagnosis'] },
  { name: 'fact_bed_assignment', x: 335, y: 250, holds: 'one row per bed given', uses: ['dim_date', 'dim_acuity', 'dim_diagnosis', 'dim_department'] },
  { name: 'fact_occupancy_hourly', x: 747, y: 250, holds: 'beds in use each hour', uses: ['dim_department'] },
];
const H = 48;
const DIM_Y = 130;
const DIM_W = 200;
const FACT_W = 240;

/**
 * The way of each connector: `port` is where it leaves the fact, `end` where it reaches the dimension,
 * and `turn` the height at which it runs across when the two differ.
 */
const ROUTES: Record<string, { port: number; end: number; turn?: number }> = {
  'fact_ed_visit dim_date': { port: 255, end: 109, turn: 94 },
  'fact_ed_visit dim_acuity': { port: 335, end: 335 },
  'fact_ed_visit dim_diagnosis': { port: 415, end: 561, turn: 94 },
  'fact_bed_assignment dim_date': { port: 255, end: 109, turn: 214 },
  'fact_bed_assignment dim_acuity': { port: 335, end: 335 },
  'fact_bed_assignment dim_diagnosis': { port: 375, end: 561, turn: 206 },
  // Turns below the diagnosis line, which it would otherwise cross.
  'fact_bed_assignment dim_department': { port: 415, end: 737, turn: 228 },
  'fact_occupancy_hourly dim_department': { port: 837, end: 837 },
};

export const BOXES = [
  ...DIMENSIONS.map((d) => ({ name: d.name, left: d.x - DIM_W / 2, right: d.x + DIM_W / 2, top: DIM_Y, bottom: DIM_Y + H })),
  ...FACTS.map((f) => ({ name: f.name, left: f.x - FACT_W / 2, right: f.x + FACT_W / 2, top: f.y, bottom: f.y + H })),
];

/** One connector for every use of a dimension by a fact, as the corners it goes through. */
export function connectors(): { from: string; to: string; points: [number, number][] }[] {
  return FACTS.flatMap((f) => f.uses.map((use) => {
    const { port, end, turn } = ROUTES[`${f.name} ${use}`];
    const above = f.y < DIM_Y;
    const start = above ? f.y + H : f.y;
    const stop = above ? DIM_Y : DIM_Y + H;
    const points: [number, number][] = turn === undefined
      ? [[port, start], [end, stop]]
      : [[port, start], [port, turn], [end, turn], [end, stop]];
    return { from: f.name, to: use, points };
  }));
}

function Box({ x, y, width, name, holds, fact = false }: { x: number; y: number; width: number; name: string; holds: string; fact?: boolean }) {
  return (
    <g>
      <rect x={x - width / 2} y={y} width={width} height={H} rx="6" className={fact ? 'fact' : undefined} />
      <text className="head" x={x} y={y + 20}>{name}</text>
      <text x={x} y={y + 38}>{holds}</text>
    </g>
  );
}

export function StarSchema() {
  const spoken = FACTS.map((f) => `${f.name} (${f.holds}) uses ${f.uses.join(', ')}`).join('. ');
  return (
    <svg className="star" viewBox="0 0 896 308" role="img" aria-label={`Star schema. ${spoken}.`}>
      {connectors().map((c) => <polyline key={`${c.from}-${c.to}`} points={c.points.join(' ')} />)}
      {DIMENSIONS.map((d) => <Box key={d.name} {...d} y={DIM_Y} width={DIM_W} />)}
      {FACTS.map((f) => <Box key={f.name} x={f.x} y={f.y} name={f.name} holds={f.holds} width={FACT_W} fact />)}
    </svg>
  );
}

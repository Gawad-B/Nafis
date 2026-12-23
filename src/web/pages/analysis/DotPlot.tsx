// One row per method, one dot per replicate: shows how much the result depends on the random patients.
import { ChartFrame, Plot, clip, scale, textWidth, timeTicks } from '../../charts/frame';
import { axisWait, fmtWait } from './helpers';

const ROW = 36;
const AXIS = 22;

export interface DotRow { key: string; label: string; colour: string; values: number[] }

const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / (values.length || 1);
const facts = (v: number[]) => [
  { name: 'lowest', value: fmtWait(Math.min(...v)) },
  { name: 'average', value: fmtWait(average(v)) },
  { name: 'highest', value: fmtWait(Math.max(...v)) },
];

export function DotPlot({ rows, label }: { rows: DotRow[]; label: string }) {
  const all = rows.flatMap((r) => r.values);
  const ticks = timeTicks(Math.min(...all), Math.max(...all));
  const height = rows.length * ROW + AXIS;
  return (
    <ChartFrame
      head={['Replicate', ...rows.map((r) => r.label)]}
      rows={(rows[0]?.values ?? []).map((_, i) => [String(i + 1), ...rows.map((r) => fmtWait(r.values[i]))])}
    >
      <Plot
        label={label}
        height={height}
        vertical
        at={() => rows.map((_, i) => i * ROW + ROW / 2)}
        tip={(i) => ({ title: rows[i].label, rows: facts(rows[i].values) })}
        draw={(width, active) => {
          const left = Math.min(width * 0.38, 190, Math.max(...rows.map((r) => textWidth(r.label))) + 12);
          const x = scale(ticks[0], ticks[ticks.length - 1], left, width - 24);
          const every = Math.max(1, Math.ceil(ticks.length / Math.max(1, Math.floor((width - left) / 80))));
          return (
            <>
              {ticks.map((t, i) => (
                <g key={t}>
                  <line className="grid" x1={x(t)} x2={x(t)} y1={0} y2={rows.length * ROW} />
                  {i % every === 0 && <text x={x(t)} y={height - 6} textAnchor="middle">{axisWait(t)}</text>}
                </g>
              ))}
              {rows.map((r, i) => {
                const y = i * ROW + ROW / 2;
                const mean = x(average(r.values));
                return (
                  <g key={r.key} className={i === active ? 'row active' : 'row'}>
                    <text className="strong" x={left - 8} y={y + 4} textAnchor="end">{clip(r.label, left - 8)}</text>
                    {r.values.map((v, n) => (
                      // A small fixed offset keeps equal values from hiding each other.
                      <circle key={n} cx={x(v)} cy={y + ((n % 5) - 2) * 3} r="3" fill={r.colour} fillOpacity="0.75" />
                    ))}
                    <line className="mean-mark" x1={mean} x2={mean} y1={y - 13} y2={y + 13} />
                  </g>
                );
              })}
            </>
          );
        }}
      />
    </ChartFrame>
  );
}

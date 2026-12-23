// The three charts with one row per category: bars, intervals and Pareto.
import type { CSSProperties } from 'react';
import { fmtPct } from '../format';
import { ChartFrame, Plot, clip, niceTicks, scale, textWidth } from './frame';

const ROW = 28;
const BAR = 18;
const AXIS = 22;

/** Stagger position of a row's entrance; long charts do not keep the reader waiting. */
const order = (i: number) => ({ '--i': Math.min(i, 12) }) as CSSProperties;

/** Label column on the left, value column on the right, rows down the page. */
function columns(width: number, labels: string[], values: string[]) {
  const left = Math.min(width * 0.38, 190, Math.max(...labels.map(textWidth)) + 12);
  const right = Math.max(...values.map(textWidth)) + 14;
  return { left, right };
}

const rowCentres = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => offset + i * ROW + ROW / 2);

/** Square at the baseline, rounded at the data end. */
function barPath(x: number, y: number, w: number) {
  const r = Math.min(4, w);
  return `M${x} ${y}h${w - r}a${r} ${r} 0 0 1 ${r} ${r}v${BAR - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${r - w}z`;
}

export interface BarRow { key: string; label: string; value: number; detail?: string; colour?: string }

export function BarChart({ rows, format, colour = 'var(--accent)', target, max, label = 'Bar chart' }: {
  rows: BarRow[];
  format(value: number): string;
  colour?: string;
  target?: number | { value: number; label: string };
  max?: number;
  label?: string;
}) {
  const mark = typeof target === 'number' ? { value: target, label: 'Target' } : target;
  const top = max ?? (Math.max(0, mark?.value ?? 0, ...rows.map((r) => r.value)) || 1);
  const offset = mark ? 16 : 0;
  const detailed = rows.some((r) => r.detail);
  return (
    <ChartFrame
      head={['', 'Value', ...(detailed ? ['Detail'] : []), ...(mark ? [mark.label] : [])]}
      rows={rows.map((r) => [r.label, format(r.value), ...(detailed ? [r.detail ?? ''] : []), ...(mark ? [format(mark.value)] : [])])}
    >
      <Plot
        label={label}
        height={offset + rows.length * ROW}
        vertical
        at={() => rowCentres(rows.length, offset)}
        tip={(i) => ({
          title: rows[i].label,
          rows: [
            { name: rows[i].detail ?? '', value: format(rows[i].value), colour: rows[i].colour ?? colour },
            ...(mark ? [{ name: mark.label, value: format(mark.value) }] : []),
          ],
        })}
        draw={(width, active) => {
          const { left, right } = columns(width, rows.map((r) => r.label), rows.map((r) => format(r.value)));
          const x = scale(0, top, left, width - right);
          const w = (v: number) => Math.max(0, x(Math.min(v, top)) - left);
          return (
            <>
              {rows.map((r, i) => {
                const y = offset + i * ROW + (ROW - BAR) / 2;
                return (
                  <g key={r.key} className={i === active ? 'row active' : 'row'}>
                    <text className="strong" x={left - 8} y={y + 13} textAnchor="end">{clip(r.label, left - 8)}</text>
                    {r.value > 0 && <path className="mark bar" style={order(i)} d={barPath(left, y, w(r.value))} fill={r.colour ?? colour} />}
                    <text className="late" x={left + w(r.value) + 6} y={y + 13}>{format(r.value)}</text>
                  </g>
                );
              })}
              <line className="grid" x1={left} x2={left} y1={offset} y2={offset + rows.length * ROW} />
              {mark && (
                <g>
                  <line className="reference" x1={x(mark.value)} x2={x(mark.value)} y1={14} y2={offset + rows.length * ROW} />
                  <text x={x(mark.value)} y={10} textAnchor={x(mark.value) > width / 2 ? 'end' : 'start'}>
                    {mark.label} {format(mark.value)}
                  </text>
                </g>
              )}
            </>
          );
        }}
      />
    </ChartFrame>
  );
}

export interface IntervalRow { key: string; label: string; mean: number; lo: number; hi: number; colour: string }

export function IntervalChart({ rows, format, zeroLine = false, label = 'Interval chart', ticksFor = niceTicks, tickFormat = format }: {
  rows: IntervalRow[];
  format(value: number): string;
  /** Axis ticks and their labels, when the default round numbers do not suit the unit. */
  ticksFor?(min: number, max: number): number[];
  tickFormat?(value: number): string;
  zeroLine?: boolean;
  label?: string;
}) {
  const zero = zeroLine ? [0] : [];
  const ticks = ticksFor(Math.min(...zero, ...rows.map((r) => r.lo)), Math.max(...zero, ...rows.map((r) => r.hi)));
  const range = (r: IntervalRow) => `${format(r.lo)} to ${format(r.hi)}`;
  const height = rows.length * ROW + AXIS;
  return (
    <ChartFrame head={['', 'Mean', 'Low', 'High']} rows={rows.map((r) => [r.label, format(r.mean), format(r.lo), format(r.hi)])}>
      <Plot
        label={label}
        height={height}
        vertical
        at={() => rowCentres(rows.length)}
        tip={(i) => ({
          title: rows[i].label,
          rows: [
            { name: 'mean', value: format(rows[i].mean), colour: rows[i].colour },
            { name: '95% interval', value: range(rows[i]) },
          ],
        })}
        draw={(width, active) => {
          const { left, right } = columns(width, rows.map((r) => r.label), rows.map((r) => format(r.mean)));
          const x = scale(ticks[0], ticks[ticks.length - 1], left, width - right);
          const every = Math.max(1, Math.ceil(ticks.length / Math.max(1, Math.floor((width - left - right) / 70))));
          return (
            <>
              {ticks.map((t, i) => (
                <g key={t}>
                  <line className="grid" x1={x(t)} x2={x(t)} y1={0} y2={rows.length * ROW} />
                  {i % every === 0 && <text x={x(t)} y={height - 6} textAnchor="middle">{tickFormat(t)}</text>}
                </g>
              ))}
              {zeroLine && <line className="reference" x1={x(0)} x2={x(0)} y1={0} y2={rows.length * ROW} />}
              {rows.map((r, i) => {
                const y = i * ROW + ROW / 2;
                return (
                  <g key={r.key} className={i === active ? 'row active' : 'row'}>
                    <text className="strong" x={left - 8} y={y + 4} textAnchor="end">{clip(r.label, left - 8)}</text>
                    <line className="line span" x1={x(r.lo)} x2={x(r.hi)} y1={y} y2={y} stroke={r.colour} style={{ ...order(i), transformOrigin: `${x(r.mean)}px ${y}px` }} />
                    <circle className="dot mark late" cx={x(r.mean)} cy={y} r="5" fill={r.colour} />
                    <text className="late" x={width - right + 8} y={y + 4}>{format(r.mean)}</text>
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

export interface ParetoRow { cause: string; count: number; /** Running share, 0..1. */ cumulative: number }

/** Bars (share of the total) and the running total use one percentage axis, so there is no second scale. */
export function ParetoChart({ rows, format, label = 'Pareto chart' }: {
  rows: ParetoRow[];
  format(count: number): string;
  label?: string;
}) {
  const total = rows.reduce((sum, r) => sum + r.count, 0) || 1;
  const height = rows.length * ROW + AXIS;
  return (
    <ChartFrame
      head={['Cause', 'Count', 'Share', 'Running total']}
      rows={rows.map((r) => [r.cause, format(r.count), fmtPct(r.count / total), fmtPct(r.cumulative)])}
      legend={[{ name: 'Share of total', colour: 'var(--accent)' }, { name: 'Running total', colour: 'var(--ink-2)' }]}
    >
      <Plot
        label={label}
        height={height}
        vertical
        at={() => rowCentres(rows.length)}
        tip={(i) => ({
          title: rows[i].cause,
          rows: [
            { name: 'cases', value: format(rows[i].count) },
            { name: 'of the total', value: fmtPct(rows[i].count / total), colour: 'var(--accent)' },
            { name: 'running total', value: fmtPct(rows[i].cumulative), colour: 'var(--ink-2)' },
          ],
        })}
        draw={(width, active) => {
          const { left, right } = columns(width, rows.map((r) => r.cause), ['100%']);
          const x = scale(0, 1, left, width - right);
          const running = rows.map((r, i) => `${x(r.cumulative)} ${i * ROW + ROW / 2}`);
          return (
            <>
              {[0, 0.25, 0.5, 0.75, 1].map((t) => (
                <g key={t}>
                  <line className="grid" x1={x(t)} x2={x(t)} y1={0} y2={rows.length * ROW} />
                  <text x={x(t)} y={height - 6} textAnchor="middle">{fmtPct(t)}</text>
                </g>
              ))}
              {rows.map((r, i) => {
                const y = i * ROW + (ROW - BAR) / 2;
                return (
                  <g key={r.cause} className={i === active ? 'row active' : 'row'}>
                    <text className="strong" x={left - 8} y={y + 13} textAnchor="end">{clip(r.cause, left - 8)}</text>
                    {r.count > 0 && <path className="mark bar" style={order(i)} d={barPath(left, y, x(r.count / total) - left)} fill="var(--accent)" />}
                  </g>
                );
              })}
              <path className="line draw" pathLength={1} d={`M${running.join('L')}`} stroke="var(--ink-2)" />
              {rows.map((r, i) => <circle key={r.cause} className="dot late" cx={x(r.cumulative)} cy={i * ROW + ROW / 2} r="4" fill="var(--ink-2)" />)}
            </>
          );
        }}
      />
    </ChartFrame>
  );
}

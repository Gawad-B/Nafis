import { useId } from 'react';
import { ChartFrame, Key, Plot, clip, niceTicks, scale, spread, textWidth } from './frame';

export interface LineSeries { key: string; name: string; colour: string; points: { x: number; y: number | null }[] }

/** Keeps the axis labels that stay inside the chart and clear of the label before them. */
function fitting(ticks: { v: number; at: number; text: string; anchor: 'start' | 'middle' }[], min: number, max: number) {
  let edge = min;
  return ticks.filter((t) => {
    const size = textWidth(t.text);
    const start = t.at - (t.anchor === 'start' ? 0 : size / 2);
    if (start < edge || start + size > max) return false;
    edge = start + size + 8;
    return true;
  });
}

export function LineChart({ series, xFormat, xTickFormat = xFormat, dayLength, yFormat, yTickFormat = yFormat, yUnit = 1, yMax, target, height = 240, label = 'Line chart', legendOnly = false, fromData = false }: {
  series: LineSeries[];
  xFormat(x: number): string;
  /** Axis labels, when they should be shorter than in the tooltip and table. */
  xTickFormat?(x: number): string;
  /** For a time axis: how many x units make a day. Ticks then fall on midnight. */
  dayLength?: number;
  yFormat(y: number): string;
  yTickFormat?(y: number): string;
  /** Ticks are round numbers of this many y units, e.g. 60 for hours when y is in minutes. */
  yUnit?: number;
  yMax?: number;
  target?: { value: number; label: string };
  height?: number;
  label?: string;
  /** Name the series in a legend above, not at the line ends, when the names are long. */
  legendOnly?: boolean;
  /** Start the y axis near the lowest value instead of at zero. */
  fromData?: boolean;
}) {
  const fill = useId();
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b);
  const byX = series.map((s) => new Map(s.points.map((p) => [p.x, p.y])));
  const values = series.flatMap((s) => s.points.flatMap((p) => (p.y === null ? [] : [p.y])));
  const top = yMax ?? Math.max(0, ...values, target?.value ?? 0);
  const ticks = niceTicks((fromData && values.length ? Math.min(...values) : Math.min(0, ...values)) / yUnit, top / yUnit).map((t) => t * yUnit);
  const low = ticks[0];
  const high = yMax ?? ticks[ticks.length - 1];
  const text = (y: number | null | undefined) => (y == null ? 'No data' : yFormat(y));
  const direct = !legendOnly && series.length <= 4;

  const layout = (width: number) => {
    const left = Math.max(...ticks.map((t) => textWidth(yTickFormat(t)))) + 10;
    // On a narrow chart end labels would eat the plot, so a legend takes over.
    const labelled = direct && width >= 420;
    const right = labelled ? Math.min(130, Math.max(...series.map((s) => textWidth(s.name))) + 20) : 16;
    const x = scale(xs[0], xs[xs.length - 1], left, xs.length > 1 ? width - right : left);
    return { left, right, labelled, x, y: scale(low, high, height - 24, 10) };
  };

  return (
    <ChartFrame
      head={['', ...series.map((s) => s.name)]}
      rows={values.length ? xs.map((x) => [xFormat(x), ...byX.map((m) => text(m.get(x)))]) : []}
      legend={direct ? undefined : series}
    >
      {/* Below 420 px the end labels are dropped, and this legend shows in their place. */}
      {direct && series.length > 1 && (
        <ul className="legend legend-narrow">
          {series.map((s) => <li key={s.key}><Key colour={s.colour} />{s.name}</li>)}
        </ul>
      )}
      <Plot
        label={label}
        height={height}
        at={(width) => xs.map(layout(width).x)}
        tip={(i) => ({
          title: xFormat(xs[i]),
          rows: series.map((s, n) => ({ name: s.name, colour: s.colour, value: text(byX[n].get(xs[i])) })),
        })}
        draw={(width, active) => {
          const { left, right, labelled, x, y } = layout(width);
          const plot = width - left - right;
          let marks: number[];
          if (dayLength && xs.length > 1) {
            const first = Math.ceil(xs[0] / dayLength);
            const days = Math.max(0, Math.floor(xs[xs.length - 1] / dayLength) - first + 1);
            const perDay = (plot * dayLength) / (xs[xs.length - 1] - xs[0]);
            const room = textWidth(xTickFormat(first * dayLength)) + 12;
            const step = Math.max(1, Math.ceil(days / 10), Math.ceil(room / perDay));
            marks = Array.from({ length: days }, (_, i) => (first + i) * dayLength).filter((_, i) => i % step === 0);
          } else {
            const every = Math.max(1, Math.ceil(xs.length / Math.max(1, Math.floor(plot / 90))));
            marks = xs.filter((_, i) => i % every === 0);
          }
          const xLabels = fitting(marks.map((v) => ({
            v, at: xs.length > 1 ? x(v) : left, text: xTickFormat(v),
            anchor: v === xs[0] ? 'start' as const : 'middle' as const,
          })), left - 8, width);
          const ends = series.flatMap((s) => {
            const last = s.points.filter((p) => p.y !== null).at(-1);
            return last ? [{ s, y: y(last.y as number) }] : [];
          });
          const labelY = spread(ends.map((e) => e.y), 14, height - 26);
          return (
            <>
              {/* A single line from zero gets a faint fill; several would muddy each other. */}
              {series.length === 1 && !fromData && (
                <defs>
                  <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor={series[0].colour} stopOpacity="0.16" />
                    <stop offset="1" stopColor={series[0].colour} stopOpacity="0" />
                  </linearGradient>
                </defs>
              )}
              {ticks.filter((t) => t <= high).map((t) => (
                <g key={t}>
                  <line className="grid" x1={left} x2={width - right} y1={y(t)} y2={y(t)} />
                  <text x={left - 8} y={y(t) + 4} textAnchor="end">{yTickFormat(t)}</text>
                </g>
              ))}
              {xLabels.map((t) => <text key={t.v} x={t.at} y={height - 6} textAnchor={t.anchor}>{t.text}</text>)}
              {target && (
                <g>
                  <line className="reference" x1={left} x2={width - right} y1={y(target.value)} y2={y(target.value)} />
                  <text x={left + 4} y={y(target.value) - 5}>{target.label} {yFormat(target.value)}</text>
                </g>
              )}
              {active !== null && <line className="crosshair" x1={x(xs[active])} x2={x(xs[active])} y1={10} y2={height - 24} />}
              {series.map((s, n) => {
                let d = '';
                let under = '';
                let pen = 'M';
                let from = 0;
                const floor = y(Math.max(0, low));
                s.points.forEach((p, i) => {
                  if (p.y === null) { pen = 'M'; return; }
                  if (pen === 'M') from = x(p.x);
                  d += `${pen}${x(p.x)} ${y(p.y)}`;
                  under += `${pen}${x(p.x)} ${y(p.y)}`;
                  if (s.points[i + 1]?.y == null) under += `L${x(p.x)} ${floor}L${from} ${floor}Z`;
                  pen = 'L';
                });
                // A value with gaps on both sides has no line, so it gets a dot.
                const alone = s.points.filter((p, i) => p.y !== null && s.points[i - 1]?.y == null && s.points[i + 1]?.y == null);
                const at = active === null ? null : byX[n].get(xs[active]);
                return (
                  <g key={s.key}>
                    {series.length === 1 && !fromData && <path className="late" d={under} fill={`url(#${fill})`} />}
                    <path className="line draw" pathLength={1} d={d} stroke={s.colour} />
                    {alone.map((p) => <circle key={p.x} className="dot late" cx={x(p.x)} cy={y(p.y as number)} r="4" fill={s.colour} />)}
                    {active !== null && at != null && <circle className="dot" cx={x(xs[active])} cy={y(at)} r="4" fill={s.colour} />}
                  </g>
                );
              })}
              {labelled && ends.map((e, i) => (
                <g key={e.s.key} className="late">
                  <line x1={width - right + 5} x2={width - right + 13} y1={labelY[i]} y2={labelY[i]} stroke={e.s.colour} strokeWidth="3" />
                  <text className="strong" x={width - right + 17} y={labelY[i] + 4}>{clip(e.s.name, right - 18)}</text>
                </g>
              ))}
            </>
          );
        }}
      />
    </ChartFrame>
  );
}

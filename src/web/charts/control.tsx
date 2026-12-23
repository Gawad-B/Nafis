import { ChartFrame, Plot, niceTicks, scale, spread, textWidth } from './frame';

export interface ControlPoint { label: string; value: number; out: boolean }

const HEIGHT = 260;

export function ControlChart({ points, centre, ucl, lcl, usl, format, label = 'Control chart', ticksFor = niceTicks, tickFormat = format }: {
  points: ControlPoint[];
  centre: number;
  ucl: number;
  lcl: number;
  usl?: number;
  format(value: number): string;
  label?: string;
  /** Axis ticks and their labels, when the default round numbers do not suit the unit. */
  ticksFor?(min: number, max: number): number[];
  tickFormat?(value: number): string;
}) {
  const lines = [
    { name: 'Upper limit', value: ucl, kind: 'reference' },
    { name: 'Average', value: centre, kind: 'centre' },
    { name: 'Lower limit', value: lcl, kind: 'reference' },
    ...(usl === undefined ? [] : [{ name: 'Target limit', value: usl, kind: 'reference spec' }]),
  ];
  const all = [...points.map((p) => p.value), ...lines.map((l) => l.value)];
  const ticks = ticksFor(Math.min(...all), Math.max(...all));
  const state = (p: ControlPoint) => (p.out ? 'Out of control' : 'In control');

  const layout = (width: number) => {
    const left = Math.max(...ticks.map((t) => textWidth(tickFormat(t)))) + 10;
    const right = Math.max(...lines.map((l) => textWidth(`${l.name} ${format(l.value)}`))) + 10;
    const x = scale(0, Math.max(1, points.length - 1), left + 6, width - right - 6);
    return { left, right, x, y: scale(ticks[0], ticks[ticks.length - 1], HEIGHT - 24, 10) };
  };

  return (
    <ChartFrame
      head={['', 'Value', 'State', ...lines.map((l) => l.name)]}
      rows={points.map((p) => [p.label, format(p.value), state(p), ...lines.map((l) => format(l.value))])}
    >
      <Plot
        label={label}
        height={HEIGHT}
        at={(width) => points.map((_, i) => layout(width).x(i))}
        tip={(i) => ({
          title: points[i].label,
          rows: [
            { name: state(points[i]), value: format(points[i].value), colour: points[i].out ? 'var(--critical)' : 'var(--accent)' },
            ...lines.map((l) => ({ name: l.name, value: format(l.value) })),
          ],
        })}
        draw={(width, active) => {
          const { left, right, x, y } = layout(width);
          const every = Math.max(1, Math.ceil(points.length / Math.max(1, Math.floor((width - left - right) / 90))));
          const labelY = spread(lines.map((l) => y(l.value)), 14, HEIGHT - 26);
          return (
            <>
              {ticks.map((t) => (
                <g key={t}>
                  <line className="grid" x1={left} x2={width - right} y1={y(t)} y2={y(t)} />
                  <text x={left - 8} y={y(t) + 4} textAnchor="end">{tickFormat(t)}</text>
                </g>
              ))}
              {points.map((p, i) => i % every === 0 && (
                <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor={i === 0 ? 'start' : 'middle'}>{p.label}</text>
              ))}
              {lines.map((l, i) => (
                <g key={l.name}>
                  <line className={l.kind} x1={left} x2={width - right} y1={y(l.value)} y2={y(l.value)} />
                  <text x={width - right + 6} y={labelY[i] + 4}>{l.name} {format(l.value)}</text>
                </g>
              ))}
              {active !== null && <line className="crosshair" x1={x(active)} x2={x(active)} y1={10} y2={HEIGHT - 24} />}
              <path className="line draw" pathLength={1} d={`M${points.map((p, i) => `${x(i)} ${y(p.value)}`).join('L')}`} stroke="var(--accent)" />
              {/* Out-of-control points are squares, so they do not depend on colour. */}
              {points.map((p, i) => p.out
                ? <rect key={i} className="dot late" x={x(i) - 5} y={y(p.value) - 5} width="10" height="10" fill="var(--critical)" />
                : <circle key={i} className="dot late" cx={x(i)} cy={y(p.value)} r="4" fill="var(--accent)" />)}
            </>
          );
        }}
      />
    </ChartFrame>
  );
}

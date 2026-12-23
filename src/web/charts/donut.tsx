import { useState } from 'react';
import { fmtPct } from '../format';
import { ChartFrame } from './frame';
import { arcPath, donutArcs } from './geometry';

const SIZE = 168;
const RADIUS = 72;

export interface DonutPart { key: string; label: string; value: number; colour: string }

/** Shares of a whole, up to five parts. The legend lists every value, so colour is never alone. */
export function Donut({ parts, centre, format, label = 'Donut chart' }: {
  parts: DonutPart[];
  centre: { value: string; label: string };
  format(value: number): string;
  label?: string;
}) {
  const [on, setOn] = useState<string | null>(null);
  const total = parts.reduce((sum, p) => sum + Math.max(0, p.value), 0);
  const share = (value: number) => fmtPct(total ? Math.max(0, value) / total : 0);
  const arcs = donutArcs(parts.map((p) => p.value), RADIUS, 2);
  return (
    <ChartFrame head={['', 'Value', 'Share']} rows={parts.map((p) => [p.label, format(p.value), share(p.value)])}>
      <div className="donut" role="group" aria-label={label} onPointerLeave={() => setOn(null)}>
        <div className="donut-ring">
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
            {total === 0 && <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" stroke="var(--grid)" strokeWidth="22" />}
            {parts.map((p, i) => {
              const arc = arcs[i];
              return arc && (
                <path
                  key={p.key}
                  className={on && on !== p.key ? 'sweep dim' : 'sweep'}
                  d={arcPath(SIZE / 2, SIZE / 2, RADIUS, arc.from, arc.to)}
                  pathLength={1}
                  stroke={p.colour}
                  style={{ animationDelay: `${120 + arc.start * 900}ms`, animationDuration: `${arc.share * 900}ms` }}
                  onPointerEnter={() => setOn(p.key)}
                >
                  <title>{`${p.label}: ${format(p.value)}, ${share(p.value)}`}</title>
                </path>
              );
            })}
          </svg>
          <div className="donut-centre">
            <strong>{centre.value}</strong>
            <span>{centre.label}</span>
          </div>
        </div>
        <ul className="donut-legend">
          {parts.map((p) => (
            <li key={p.key} className={on === p.key ? 'on' : undefined} onPointerEnter={() => setOn(p.key)}>
              <i style={{ background: p.colour }} aria-hidden="true" />
              <span className="name">{p.label}</span>
              <strong>{format(p.value)}</strong>
              <span className="share">{share(p.value)}</span>
            </li>
          ))}
        </ul>
      </div>
    </ChartFrame>
  );
}

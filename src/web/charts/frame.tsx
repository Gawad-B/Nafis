// What every chart shares: width, ticks, the table view and the tooltip. Styles: styles/charts.css.
import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useFits } from '../ui/fit';
import { PanelHead } from '../ui/head';
import { useDrawing } from '../ui/motion';

/** Round tick values covering min..max. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) max = min + 1;
  const rough = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * ([1, 2, 2.5, 5].find((m) => m * power >= rough) ?? 10);
  const first = Math.floor(min / step);
  const last = Math.ceil(max / step - 1e-9);
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}

const MINUTE_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240, 360, 720, 1440];

/** Ticks for an axis in minutes: whole hours or simple parts of one, so labels read as clock lengths. */
export function timeTicks(min: number, max: number, count = 5): number[] {
  if (min === max) max = min + 1;
  const rough = (max - min) / count;
  const step = MINUTE_STEPS.find((s) => s >= rough) ?? 1440 * Math.ceil(rough / 1440);
  const first = Math.floor(min / step);
  const last = Math.ceil(max / step);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

export const scale = (d0: number, d1: number, r0: number, r1: number) => (v: number) =>
  r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);

/** Room for a label, estimated because SVG text cannot be measured before it is drawn. */
export const textWidth = (text: string) => text.length * 7;

export const clip = (text: string, width: number) => {
  const max = Math.max(3, Math.floor(width / 7));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** Pushes labels apart so none overlaps, keeping their order and staying inside 0..limit. */
export function spread(ys: number[], gap: number, limit: number): number[] {
  const order = ys.map((_, i) => i).sort((a, b) => ys[a] - ys[b]);
  const out = [...ys];
  order.forEach((i, n) => { if (n) out[i] = Math.max(out[i], out[order[n - 1]] + gap); });
  let ceiling = limit;
  for (const i of [...order].reverse()) {
    out[i] = Math.min(out[i], ceiling);
    ceiling = out[i] - gap;
  }
  return out;
}

export function ChartFrame({ head, rows, legend, children }: {
  head: string[];
  /** The same values as the drawing; the first column names the row. */
  rows: string[][];
  legend?: { name: string; colour: string }[];
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  // Held here, not in the drawing, so coming back from the table does not draw again.
  const drawing = useDrawing(rows.length > 0);
  const fits = useFits();
  // The only chart of a panel puts its toggle on the line of the panel's title.
  const slot = useContext(PanelHead);
  const join = slot?.join;
  const shown = rows.length > 0;
  useLayoutEffect(() => (shown ? join?.() : undefined), [shown, join]);
  if (rows.length === 0) return <p className="empty">There is no data to show yet.</p>;
  const up = slot?.charts === 1 ? slot.node : null;
  const toggle = (
    <button type="button" className="chart-toggle" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
      Show as table
    </button>
  );
  return (
    <div className={drawing ? 'chart drawing' : 'chart'}>
      {up && createPortal(toggle, up)}
      {(legend || !up) && (
        <div className="chart-tools">
          {legend && (
            <ul className="legend">
              {legend.map((l) => (
                <li key={l.name}><Key colour={l.colour} />{l.name}</li>
              ))}
            </ul>
          )}
          {!up && toggle}
        </div>
      )}
      {asTable ? (
        <div className="table-box" ref={fits}>
          <table>
            <thead>
              <tr>{head.map((h, i) => <th key={i} scope="col" className={i ? 'num' : undefined}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>{row.map((cell, i) => <td key={i} className={i ? 'num' : undefined}>{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : children}
    </div>
  );
}

export function Key({ colour }: { colour: string }) {
  return (
    <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
      <line x1="1" y1="4" x2="11" y2="4" stroke={colour} strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

export interface Tip { title: string; rows: { name: string; value: string; colour?: string }[] }

/**
 * The measured drawing area. The tooltip follows the nearest position to the pointer
 * (along x, or along y for horizontal bars) and moves with the arrow keys when focused.
 */
export function Plot({ label, height, at, vertical = false, tip, draw }: {
  label: string;
  height: number;
  /** Pixel position of each data item along the search axis, for a given width. */
  at(width: number): number[];
  vertical?: boolean;
  tip(index: number): Tip;
  draw(width: number, active: number | null): ReactNode;
}) {
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const measure = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!node) return;
    observer.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.current.observe(node);
  }, []);

  const positions = width ? at(width) : [];
  const count = positions.length;
  // Data can shrink under an open tooltip.
  const index = active === null || count === 0 ? null : Math.min(active, count - 1);

  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const p = vertical ? e.clientY - box.top : e.clientX - box.left;
    let best = 0;
    positions.forEach((q, i) => { if (Math.abs(q - p) < Math.abs(positions[best] - p)) best = i; });
    setActive(best);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = STEPS[e.key];
    let next: number | null;
    if (step) next = Math.max(0, Math.min(count - 1, (index ?? (step > 0 ? -1 : count)) + step));
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
    else if (e.key === 'Escape') next = null;
    else return;
    e.preventDefault();
    setActive(next);
  };

  const shown = index === null ? null : tip(index);
  const left = index === null || vertical ? width / 2 : positions[index];
  const side = left > width / 2 ? 'left' : 'right';
  return (
    <div
      ref={measure}
      style={{ height }}
      className="plot"
      tabIndex={0}
      role="group"
      aria-label={`${label}. Use the arrow keys to read values.`}
      onPointerMove={onPointer}
      onPointerDown={onPointer}
      onPointerLeave={() => setActive(null)}
      onBlur={() => setActive(null)}
      onKeyDown={onKey}
    >
      {width > 0 && <svg width={width} height={height} aria-hidden="true">{draw(width, index)}</svg>}
      {shown && index !== null && (
        <div className={`tip tip-${side}`} style={{ left, top: vertical ? positions[index] : 8 }}>
          <div className="tip-title">{shown.title}</div>
          {shown.rows.map((r, i) => (
            <div key={i} className="tip-row">
              {r.colour && <Key colour={r.colour} />}
              <strong>{r.value}</strong>
              <span>{r.name}</span>
            </div>
          ))}
        </div>
      )}
      <div className="sr-only" aria-live="polite">
        {shown && `${shown.title}: ${shown.rows.map((r) => `${r.name} ${r.value}`).join(', ')}`}
      </div>
    </div>
  );
}

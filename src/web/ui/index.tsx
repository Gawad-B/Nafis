// Shared building blocks. Styles: styles/ui.css.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ComponentProps, KeyboardEvent, ReactNode } from 'react';
import type { Acuity, Zone } from '../../shared/types';
import { Sparkline } from '../charts/spark';
import { ACUITY_NAMES, fmtDateTime } from '../format';
import { Link } from '../router';
import { useFits } from './fit';
import { PanelHead } from './head';
import { Icon } from './icons';
import type { IconName } from './icons';
import { Tip } from './more';
import { changeDirection, useRowEntrance, useSlidingMark } from './motion';

export { Icon } from './icons';
export type { IconName } from './icons';
export { useRowEntrance } from './motion';
export { Chips, Disclosure, JumpNav, SearchField, TabPart, Tip } from './more';

/** Status words. Each is shown with its own shape and a label, never colour alone. */
export type Tone = 'good' | 'warning' | 'serious' | 'critical';

type DataKind = 'real' | 'derived' | 'generated';

export function Page({ title, tag, asOf, intro, actions, children }: {
  title: string;
  /** Kind of the data, beside the title. */
  tag?: DataKind;
  /** The virtual moment of the page's live figures (ISO). */
  asOf?: string;
  intro?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${title} · Nafis`;
  }, [title]);
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="title-line">
            <h1>{title}</h1>
            {tag && <DataTag kind={tag} />}
          </div>
          {intro && <p className="intro">{intro}</p>}
          {asOf && <p className="note as-of">Figures as of <time dateTime={asOf}>{fmtDateTime(asOf)}</time>, virtual time.</p>}
        </div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Panel({ title, tag, tip, id, note, actions, children }: {
  title: string;
  /** Kind of the data, beside the title. */
  tag?: DataKind;
  /** A longer explanation behind an "i" button beside the title. */
  tip?: ReactNode;
  /** A target for `JumpNav`. */
  id?: string;
  note?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  const heading = useId();
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [charts, setCharts] = useState(0);
  const join = useCallback(() => {
    setCharts((n) => n + 1);
    return () => setCharts((n) => n - 1);
  }, []);
  const slot = useMemo(() => ({ node, charts, join }), [node, charts, join]);
  return (
    <section className="panel" id={id} aria-labelledby={heading}>
      <header className="panel-head">
        <div className="panel-title">
          <div className="title-line">
            <h2 id={heading}>{title}</h2>
            {tag && <DataTag kind={tag} />}
            {tip && <Tip label={title}>{tip}</Tip>}
            <div className="head-tools" ref={setNode} />
          </div>
          {note && <p className="note">{note}</p>}
        </div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      <PanelHead.Provider value={slot}>{children}</PanelHead.Provider>
    </section>
  );
}

const TONE_PATHS: Record<Tone, string> = {
  good: 'M2 6.5 5 9.5 10 3',
  warning: 'M6 1.5 11 10.5H1Z',
  serious: 'M6 1 11 6 6 11 1 6Z',
  critical: 'M2 2 10 10M10 2 2 10',
};

function ToneIcon({ tone }: { tone: Tone }) {
  return (
    <svg className={`tone tone-${tone}`} width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d={TONE_PATHS[tone]} />
    </svg>
  );
}

type PillTone = 'good' | 'bad' | 'warning' | 'neutral';
const PILL_ICONS: Record<PillTone, IconName> = { good: 'check', bad: 'close', warning: 'alert', neutral: 'clock' };

/** A status or a change in words, with a small icon. The word carries the meaning. */
export function Pill({ tone, icon = PILL_ICONS[tone], children }: { tone: PillTone; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={13} />
      {children}
    </span>
  );
}

const TREND_COLOURS = { good: '#178a4a', bad: '#c2383d', neutral: 'var(--accent)' } as const;

/** Give a `detail` in words whenever `tone` is set, so the meaning does not rest on the icon. */
export function Stat({ label, value, detail, tone, icon, tile, change, trend, tip, link }: {
  label: string; value: ReactNode; detail?: ReactNode; tone?: Tone;
  icon?: IconName;
  /** Ground of the icon; without it the cards of a `.stats` row take blue, lavender, peach and mint in turn. */
  tile?: 'blue' | 'lavender' | 'peach' | 'mint';
  change?: { text: string; tone: 'good' | 'bad' | 'neutral' };
  /** A sparkline along the bottom of the card; null leaves a gap. */
  trend?: (number | null)[];
  /** The longer explanation of this figure, behind an "i" button after the label. */
  tip?: ReactNode;
  /** Where this figure is worked on. */
  link?: { to: string; label: string };
}) {
  const direction = change ? changeDirection(change.text) : 'flat';
  return (
    <div className={tip || link ? 'stat has-more' : 'stat'}>
      <div className="stat-body">
        <div className="stat-main">
          <div className="stat-line">
            <div className="stat-value">{value}</div>
            {change && (
              <span className={`pill pill-${change.tone}`}>
                <Icon name="arrow" size={12} className={`arrow-${direction}`} />
                {change.text}
              </span>
            )}
          </div>
          <div className="stat-label">
            {/* The last word and the "i" stay on one line. */}
            {tip ? <>{label.slice(0, label.lastIndexOf(' ') + 1)}<span className="nowrap">{label.slice(label.lastIndexOf(' ') + 1)} <Tip label={label}>{tip}</Tip></span></> : label}
          </div>
          {(detail || tone) && (
            <div className="stat-detail">
              {tone && <ToneIcon tone={tone} />}
              {detail}
            </div>
          )}
          {link && <Link to={link.to} className="stat-link">{link.label}</Link>}
        </div>
        {icon && <span className={tile ? `stat-icon tile-${tile}` : 'stat-icon'}><Icon name={icon} size={19} /></span>}
      </div>
      {trend && trend.some((v) => v !== null) && (
        <div className="stat-trend"><Sparkline values={trend} colour={TREND_COLOURS[change?.tone ?? 'neutral']} /></div>
      )}
    </div>
  );
}

/**
 * `aria-disabled` switches a button off without taking the keyboard focus from it, which `disabled` does.
 * Use it for a button that goes off because it was pressed.
 */
export function Button({ kind = 'plain', className = '', type = 'button', onClick, ...rest }:
  { kind?: 'primary' | 'plain' | 'danger' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const off = rest['aria-disabled'] === true;
  return (
    <button
      type={type}
      className={`btn btn-${kind} ${className}`}
      // Stops the click itself, so a submit button does not send its form either.
      onClick={off ? (e) => e.preventDefault() : onClick}
      {...rest}
    />
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label, disabled }: {
  value: T;
  options: { value: T; label: string }[];
  onChange(value: T): void;
  /** Names the group for screen readers. */
  label: string;
  disabled?: boolean;
}) {
  const box = useSlidingMark<HTMLDivElement>('button[aria-pressed="true"]');
  return (
    <div className="segmented" role="group" aria-label={label} ref={box}>
      <span className="slide-mark" aria-hidden="true" />
      {options.map((o) => (
        <button key={o.value} type="button" data-label={o.label} aria-pressed={o.value === value} disabled={disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Tabs with the ARIA pattern: one tab stop, arrows, Home and End. Pair with `TabPanel` through `panelId`. */
export function Tabs<T extends string | number>({ value, options, onChange, label, panelId }: {
  value: T;
  options: { value: T; label: string }[];
  onChange(value: NoInfer<T>): void;
  /** Names the tab list for screen readers. */
  label: string;
  panelId?: string;
}) {
  const box = useSlidingMark<HTMLDivElement>('[aria-selected="true"]', true);
  const current = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: KeyboardEvent) => {
    const last = options.length - 1;
    const next = e.key === 'ArrowRight' ? (current === last ? 0 : current + 1)
      : e.key === 'ArrowLeft' ? (current === 0 ? last : current - 1)
        : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (next === null) return;
    e.preventDefault();
    onChange(options[next].value);
    box.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} ref={box} onKeyDown={onKey}>
      <span className="slide-mark" aria-hidden="true" />
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          id={panelId && `${panelId}-tab-${o.value}`}
          aria-controls={panelId}
          aria-selected={o.value === value}
          tabIndex={i === current ? 0 : -1}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The part a tab shows. It is rebuilt when the tab changes, so its blocks enter in steps. */
export function TabPanel({ id, value, children }: { id: string; value: string | number; children: ReactNode }) {
  return (
    <div key={value} className="page steps" id={id} role="tabpanel" aria-labelledby={`${id}-tab-${value}`}>
      {children}
    </div>
  );
}

export interface Column<T> {
  key: string;
  label: string;
  /** Shown in the head in place of `label`, for a head with a Tip. */
  head?: ReactNode;
  num?: boolean;
  render(row: T): ReactNode;
}

export function Table<T>({ columns, rows, keyOf, onRow, empty, body, selected, rowClass, caption }: {
  columns: Column<T>[];
  rows: T[];
  keyOf(row: T): string | number;
  onRow?(row: T): void;
  /** Shown instead of the table when there are no rows. */
  empty: ReactNode;
  /** Handlers for the rows as a group. */
  body?: ComponentProps<'tbody'>;
  /** Key of the row to mark as the chosen one. */
  selected?: string | number;
  rowClass?(row: T): string | undefined;
  caption?: ReactNode;
}) {
  const entrance = useRowEntrance();
  const fits = useFits();
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  const onKey = (e: KeyboardEvent, row: T) => {
    // Keys pressed on a control inside the row belong to that control.
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onRow?.(row);
  };
  return (
    <div className="table-box" ref={fits}>
      <table>
        {caption && <caption>{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => <th key={c.key} scope="col" className={c.num ? 'num' : undefined}>{c.head ?? c.label}</th>)}
          </tr>
        </thead>
        <tbody {...body}>
          {rows.map((row) => (
            <tr
              key={keyOf(row)}
              ref={entrance}
              className={[onRow && 'clickable', keyOf(row) === selected && 'selected', rowClass?.(row)].filter(Boolean).join(' ') || undefined}
              aria-current={keyOf(row) === selected ? 'true' : undefined}
              tabIndex={onRow ? 0 : undefined}
              onClick={onRow && (() => onRow(row))}
              onKeyDown={onRow && ((e) => onKey(e, row))}
            >
              {columns.map((c) => <td key={c.key} className={c.num ? 'num' : undefined}>{c.render(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AcuityBadge({ acuity }: { acuity: Acuity | null }) {
  if (acuity === null) return <span className="muted">Not triaged yet</span>;
  return (
    <span className={`badge acuity acuity-${acuity}`}>
      <b>{acuity}</b> {ACUITY_NAMES[acuity]}
    </span>
  );
}

const ZONE_WORDS: Record<Zone, string> = { green: 'Green', yellow: 'Yellow', red: 'Red' };
const ZONE_PILLS = { green: 'good', yellow: 'warning', red: 'bad' } as const;
const STATUS_PILLS = { good: 'good', warning: 'warning', serious: 'serious', critical: 'bad' } as const;

export function ZoneBadge({ zone }: { zone: Zone }) {
  return (
    <span className={`pill pill-${ZONE_PILLS[zone]}`}>
      <i className={`swatch zone-${zone}`} aria-hidden="true" />
      {ZONE_WORDS[zone]}
    </span>
  );
}

export function StatusBadge({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className={`pill pill-${STATUS_PILLS[tone]}`}>
      <ToneIcon tone={tone} />
      {label}
    </span>
  );
}

const DATA_KINDS = {
  real: ['Real data', 'Taken from a public dataset.'],
  derived: ['Derived', 'Worked out from real data by a stated rule.'],
  generated: ['Generated', 'Made up by the simulator; not from a real patient or hospital.'],
} as const;

export function DataTag({ kind }: { kind: 'real' | 'derived' | 'generated' }) {
  const [label, meaning] = DATA_KINDS[kind];
  // The hidden words say the meaning where no pointer can hover.
  return <span className={`data-tag data-${kind}`} title={meaning}>{label}<span className="sr-only">: {meaning}</span></span>;
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?(): void }) {
  return (
    <div className="error-note" role="alert">
      <span>{message}</span>
      {onRetry && <Button onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="loading" role="status">{label}</p>;
}

/** Side panel on a native dialog: the browser keeps focus inside it while it is open. */
export function Drawer({ open, title, onClose, children }: {
  open: boolean; title: string; onClose(): void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const back = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      dialog.close();
      back?.focus();
    };
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      {open && (
        <div className="drawer-body">
          <PanelHead.Provider value={null}>
          <header className="drawer-head">
            <h2 id={id}>{title}</h2>
            <Button onClick={onClose}><Icon name="close" size={14} />Close</Button>
          </header>
          {children}
          </PanelHead.Provider>
        </div>
      )}
    </dialog>
  );
}

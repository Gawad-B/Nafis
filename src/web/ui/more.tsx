// The dashboard parts for detail on demand and for finding things: Tip, Disclosure, Chips, SearchField, JumpNav, TabPart.
// Exported through ui/index.tsx. Styles: styles/ui.css.
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { PanelHead } from './head';

/**
 * A round "i" button with a short explanation. Hover, focus and press open it, Escape closes it.
 * The panel is a popover, so it lies above everything without leaving its place in the page.
 */
export function Tip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  /** Opened by a press: it stays when the pointer goes. */
  const pinned = useRef(false);
  const leaving = useRef(0);

  const close = () => {
    pinned.current = false;
    setOpen(false);
  };

  useEffect(() => () => window.clearTimeout(leaving.current), []);

  useLayoutEffect(() => {
    const box = panel.current;
    const from = button.current;
    if (!open || !box || !from) return;
    box.showPopover?.();
    const place = () => {
      const at = from.getBoundingClientRect();
      const width = box.offsetWidth;
      const height = box.offsetHeight;
      const below = at.bottom + 6;
      const top = below + height <= window.innerHeight - 8 ? below
        : at.top - height - 6 >= 8 ? at.top - height - 6
          : Math.max(8, window.innerHeight - height - 8);
      box.style.top = `${top}px`;
      box.style.left = `${Math.max(8, Math.min(at.left + at.width / 2 - width / 2, document.documentElement.clientWidth - width - 8))}px`;
    };
    place();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Taken here, so that a drawer around the tip stays open.
      e.preventDefault();
      e.stopPropagation();
      if (document.activeElement === box) from.focus();
      close();
    };
    const onPress = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', onPress, true);
      if (box.matches(':popover-open')) box.hidePopover();
    };
  }, [open]);

  return (
    <span
      className="tip-wrap"
      ref={wrap}
      // A tip can sit in a row or a card that reacts to a click itself.
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return;
        window.clearTimeout(leaving.current);
        setOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        leaving.current = window.setTimeout(() => {
          if (!pinned.current && !wrap.current?.contains(document.activeElement)) setOpen(false);
        }, 200);
      }}
      onFocus={() => setOpen(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}
    >
      <button
        ref={button}
        type="button"
        className="tip-btn"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={id}
        onClick={() => {
          if (pinned.current) return close();
          pinned.current = true;
          setOpen(true);
        }}
      >
        <span aria-hidden="true">i</span>
      </button>
      <span ref={panel} id={id} className="tip-panel" role="tooltip" popover="manual" tabIndex={-1}>{children}</span>
    </span>
  );
}

/** Detail that is one press away, on a native details element. It is open on paper. */
export function Disclosure({ summary, note, open, id, children }: {
  summary: ReactNode; note?: ReactNode; open?: boolean; id?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    let opened = false;
    const before = () => {
      if (!ref.current || ref.current.open) return;
      opened = true;
      ref.current.open = true;
    };
    const after = () => {
      if (opened && ref.current) ref.current.open = false;
      opened = false;
    };
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);

  return (
    <details ref={ref} id={id} className="disclosure" open={open}>
      <summary>
        <span className="disclosure-title">{summary}</span>
        {note && <span className="note">{note}</span>}
      </summary>
      <div className="disclosure-body">
        <PanelHead.Provider value={null}>{children}</PanelHead.Provider>
      </div>
    </details>
  );
}

/** One choice out of a few, as filter chips. The page gives the "All" option itself. */
export function Chips<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange(value: T): void;
}) {
  const id = useId();
  return (
    <div className="chips" role="group" aria-labelledby={id}>
      <span className="chips-label" id={id}>{label}</span>
      {options.map((o) => (
        <button key={o.value} type="button" className="chip" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="chip-count">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function SearchField({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange(value: string): void; placeholder?: string;
}) {
  return (
    <label className="field search-field">
      <span>{label}</span>
      <input
        type="search"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Escape empties the field first; only on an empty one does it close a drawer around it.
          if (e.key !== 'Escape' || !value) return;
          e.preventDefault();
          onChange('');
        }}
      />
    </label>
  );
}

function jumpTo(id: string) {
  const part = document.getElementById(id);
  if (!part) return;
  if (part instanceof HTMLDetailsElement) part.open = true;
  const head = part.querySelector<HTMLElement>('h2, h3, summary') ?? part;
  if (head.tagName !== 'SUMMARY') head.tabIndex = -1;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  part.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' });
  head.focus({ preventScroll: true });
}

/** Jumps within a page. Buttons, not links: the address after # belongs to the router. */
export function JumpNav({ label, items }: { label: string; items: { id: string; label: string; count?: number }[] }) {
  return (
    <nav className="jump-nav" aria-label={label}>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => jumpTo(item.id)}>
              {item.label}
              {item.count !== undefined && <span className="chip-count">{item.count}</span>}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The part a tab shows, kept in the page while another tab is chosen, and always printed. */
export function TabPart({ id, value, current, children }: {
  /** The `panelId` given to `Tabs`. */
  id: string;
  value: string | number;
  current: string | number;
  children: ReactNode;
}) {
  const head = useContext(PanelHead);
  const on = value === current;
  return (
    <div className="tab-part" id={on ? id : `${id}-${value}`} role="tabpanel" aria-labelledby={`${id}-tab-${value}`} hidden={!on}>
      <PanelHead.Provider value={on ? head : null}>{children}</PanelHead.Provider>
    </div>
  );
}

// Keeps the rows still under the reader's pointer or keyboard focus while the list behind them refreshes.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent, PointerEvent } from 'react';

/** Longest hold without a pointer or key event, so a forgotten pointer does not leave an old list on screen. */
export const HOLD_MS = 15_000;

/** Decides when rows are held. No React and no DOM, so it can be tested with a fake clock. */
export function makeHold(change: (held: boolean) => void, idleMs = HOLD_MS) {
  let over = false;
  let keyboard = false;
  let awake = false;
  let spot = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tell = () => change(awake && (over || keyboard));
  const wake = () => {
    clearTimeout(timer);
    awake = true;
    timer = setTimeout(() => { awake = false; tell(); }, idleMs);
    tell();
  };
  const pointer = (x: number, y: number) => {
    over = true;
    // Browsers repeat the last position when the page moves under a pointer that lies still.
    if (spot === `${x},${y}`) return tell();
    spot = `${x},${y}`;
    wake();
  };
  return {
    pointer,
    leave: () => { over = false; tell(); },
    /** Focus put there by a mouse click holds nothing. */
    focus: (byKeyboard: boolean) => { keyboard = byKeyboard; if (byKeyboard) wake(); else tell(); },
    blur: () => { keyboard = false; tell(); },
    key: wake,
    /** The rows went away, and their last events with them. */
    drop: () => { over = false; keyboard = false; tell(); },
    stop: () => clearTimeout(timer),
  };
}

export interface Answer<T, M> { data: T | null; mark: M }

/** While held, only an answer that belongs to something else (`mark`), or none at all, replaces what is shown. */
export function settle<T, M>(shown: Answer<T, M>, next: Answer<T, M>, held: boolean): Answer<T, M> {
  const replaced = shown.data === null || next.data === null || !Object.is(shown.mark, next.mark);
  return held && !replaced ? shown : next;
}

/** `holders` go on the table body, `keyOf` lists what the reader would see change. */
export function useSteady<T, M>(data: T | null, mark: M, keyOf: (data: T) => string) {
  const [held, setHeld] = useState(false);
  const [shown, setShown] = useState<Answer<T, M>>({ data, mark });
  const hold = useRef<ReturnType<typeof makeHold> | null>(null);
  hold.current ??= makeHold(setHeld);
  useEffect(() => () => hold.current?.stop(), []);

  const gone = useCallback((node: HTMLElement | null) => {
    if (!node) hold.current?.drop();
  }, []);

  const now = settle(shown, { data, mark }, held);
  // During the render, not after it: the old list must not appear once more under a new filter.
  if (now.data !== shown.data || !Object.is(now.mark, shown.mark)) setShown(now);

  const at = (e: PointerEvent) => hold.current?.pointer(e.clientX, e.clientY);
  return {
    ...now,
    /** True when what is held back would look different. */
    behind: now.data !== data && now.data !== null && data !== null && keyOf(now.data) !== keyOf(data),
    holders: {
      ref: gone,
      onPointerEnter: at,
      onPointerMove: at,
      onPointerLeave: () => hold.current?.leave(),
      onPointerDown: () => hold.current?.key(),
      onWheel: () => hold.current?.key(),
      onKeyDown: () => hold.current?.key(),
      onFocus: (e: FocusEvent<HTMLElement>) => hold.current?.focus(e.target.matches(':focus-visible')),
      onBlur: (e: FocusEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hold.current?.blur();
      },
    },
  };
}

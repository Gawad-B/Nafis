// What movement needs from script: the sliding selection mark, "draw once", new table rows, and hidden tabs.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Which way a change such as "+5%" or "-3 min" points. Words without a sign point neither way. */
export function changeDirection(text: string): 'up' | 'down' | 'flat' {
  const sign = text.trim()[0];
  if (sign === '+') return 'up';
  return sign === '-' || sign === '−' ? 'down' : 'flat';
}

/**
 * Keeps the `.slide-mark` child of a box over the chosen item. Only the transform is animated.
 * `line` is for an underline: a 100 px bar scaled to the item's width.
 */
export function useSlidingMark<T extends HTMLElement>(selector: string, line = false) {
  const box = useRef<T>(null);
  const place = useCallback(() => {
    const host = box.current;
    const mark = host?.querySelector<HTMLElement>(':scope > .slide-mark');
    if (!host || !mark) return;
    const on = host.querySelector<HTMLElement>(selector);
    mark.hidden = !on || on.offsetWidth === 0;
    if (!on || mark.hidden) return;
    if (line) {
      mark.style.transform = `translateX(${on.offsetLeft}px) scaleX(${on.offsetWidth / 100})`;
    } else {
      mark.style.width = `${on.offsetWidth}px`;
      mark.style.height = `${on.offsetHeight}px`;
      mark.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    }
    if (host.dataset.slid === undefined) {
      // Settle the first position before the transition is switched on, so it does not slide in.
      void mark.offsetWidth;
      host.dataset.slid = '';
    }
  }, [selector, line]);

  useLayoutEffect(place);
  useEffect(() => {
    const host = box.current;
    if (!host) return;
    // Window size, wrapping and the web font all move the items.
    const observer = new ResizeObserver(place);
    observer.observe(host);
    host.querySelectorAll('a, button').forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [place]);
  return box;
}

/** True for the first moments after `ready`; charts carry the class "drawing" while it holds. */
export function useDrawing(ready = true): boolean {
  const [drawing, setDrawing] = useState(true);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => setDrawing(false), 1600);
    return () => window.clearTimeout(timer);
  }, [ready]);
  return drawing;
}

/** A ref for table rows: a row that mounts after the table did fades in once. */
export function useRowEntrance() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
  }, []);
  return useCallback((row: HTMLTableRowElement | null) => {
    if (!row || !mounted.current) return;
    row.classList.add('row-new');
    // Taken off again, because a row that is re-ordered would otherwise play it a second time.
    row.addEventListener('animationend', () => row.classList.remove('row-new'), { once: true });
  }, []);
}

/** While the tab is hidden, animations jump to their end, so nothing waits to be seen. */
export function watchStillness(): void {
  const root = document.documentElement;
  let timer = 0;
  const update = () => {
    window.clearTimeout(timer);
    if (document.visibilityState === 'hidden') root.dataset.still = '';
    // Held a little after the tab is shown: what arrived meanwhile has then finished for good.
    else timer = window.setTimeout(() => delete root.dataset.still, 2000);
  };
  document.addEventListener('visibilitychange', update);
  if (document.visibilityState === 'hidden') update();
}

// The "Start again" button with its question. It is used in the clock card and where the 3D view says
// that the patient data has ended.
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ofOtherRun } from '../api';
import { useLive } from '../live';
import { runsBeds, useRole } from '../role';
import { Button } from '../ui';
import { RESTARTED, confirmWords, firstLeft } from './reset';
import './reset.css';

// One start at a time, however many buttons are on the screen.
let running = false;
const watchers = new Set<() => void>();
const setRunning = (next: boolean) => {
  running = next;
  watchers.forEach((tell) => tell());
};
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => { watchers.delete(tell); };
};

/** The button in the clock: where the focus goes when the one that was pressed has gone with its card. */
const focusClock = () => document.querySelector<HTMLElement>('.clock .start-again > button')?.focus();

const Circle = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12a9 9 0 1 0 2.6-6.4" />
    <path d="M3 3v5h5" />
  </svg>
);

/** Whole seconds until an ended hospital starts again by itself; null while there is no countdown. */
export function useCountdown(restartsAt: number | null | undefined): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (restartsAt == null) return;
    // From here on by a clock that nobody sets.
    const end = performance.now() + firstLeft(restartsAt, Date.now());
    const look = () => setLeft(Math.max(0, Math.ceil((end - performance.now()) / 1000)));
    look();
    const timer = setInterval(look, 200);
    return () => {
      clearInterval(timer);
      setLeft(null);
    };
  }, [restartsAt]);
  if (restartsAt == null) return null;
  // The very first drawing comes before the counter has looked.
  return left ?? Math.ceil(firstLeft(restartsAt, Date.now()) / 1000);
}

/** `now`: beside the countdown. It would start again in a moment anyway, so there is nothing to ask. */
export function StartAgain({ hint, now = false }: { hint: string; now?: boolean }) {
  const { live, change } = useLive();
  // The server lets nobody else do it.
  const viewer = !runsBeds(useRole().role);
  const busy = useSyncExternalStore(watch, () => running);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLSpanElement>(null);
  const whole = useRef<HTMLSpanElement>(null);
  const title = useId();

  useEffect(() => {
    const box = dialog.current;
    if (!asking || !box) return;
    const back = document.activeElement as HTMLElement | null;
    box.showModal();
    // The safe answer has the focus: Enter must not delete anything.
    cancel.current?.querySelector('button')?.focus();
    return () => {
      box.close();
      if (back?.isConnected) back.focus();
      else focusClock();
    };
  }, [asking]);

  // "Start again now" is pressed without a dialog, and its card goes when the new run begins.
  useLayoutEffect(() => {
    const button = whole.current?.querySelector('button');
    return () => { if (button && document.activeElement === button) focusClock(); };
  }, []);

  // Another run has begun: by this button, also when the answer got lost, by another person or by itself. The question is over.
  const runs = useRef(0);
  useEffect(() => {
    const onRestart = () => {
      runs.current += 1;
      setAsking(false);
      setError(null);
    };
    window.addEventListener(RESTARTED, onRestart);
    return () => window.removeEventListener(RESTARTED, onRestart);
  }, []);

  const start = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    const before = runs.current;
    try {
      await change('/api/reset', {});
      setAsking(false);
    } catch (e) {
      if (runs.current !== before) return;
      // Somebody else was faster. The top bar says so.
      if (ofOtherRun(e)) {
        setAsking(false);
        return;
      }
      // The browser may have closed the dialog meanwhile, and the reason has to be seen.
      setError(e instanceof Error ? e.message : 'The hospital could not be started again.');
      setAsking(true);
    } finally {
      setRunning(false);
    }
  };

  return (
    <span ref={whole} className="start-again" title={viewer ? hint : 'Start again'}>
      {/* While the server is at work it is off by `aria-disabled`: the focus comes back here before the work is over. */}
      <Button disabled={viewer || !live} aria-disabled={busy} onClick={() => { setError(null); if (now) void start(); else setAsking(true); }}>
        <Circle />
        {/* Where the bar is short only the arrow shows; the words stay for screen readers. */}
        <span className="start-words">{busy ? 'Starting again...' : now ? 'Start again now' : 'Start again'}</span>
      </Button>
      {asking && (
        <dialog
          ref={dialog}
          className="start-dialog"
          aria-labelledby={title}
          // Escape cancels, but not while the server is at work.
          onCancel={(e) => { e.preventDefault(); if (!running) setAsking(false); }}
          // A browser closes a dialog that keeps refusing Escape. The button goes on saying that the server is at work.
          onClose={() => { if (!dialog.current?.open) setAsking(false); }}
        >
          <h2 id={title}>Start again</h2>
          <p>{confirmWords()}</p>
          {error && <p className="start-error" role="alert">{error}</p>}
          <div>
            <Button kind="primary" aria-disabled={busy} onClick={() => void start()}>{busy ? 'Starting again...' : 'Start again'}</Button>
            <span ref={cancel}><Button aria-disabled={busy} onClick={() => setAsking(false)}>Cancel</Button></span>
          </div>
        </dialog>
      )}
    </span>
  );
}

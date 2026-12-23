// Pieces shared by the five dashboard pages.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { Bed } from '../../../shared/types';
import { fmtDateTime, fmtNum } from '../../format';
import { useLive } from '../../live';
import { RESTARTED } from '../../scene/reset';
import { Button, ErrorNote, Loading } from '../../ui';
import './core.css';

/** What a page needs of one request to show it. */
export interface Remoted<T> { data: T | null; error: string | null; loading: boolean; reload(): void }

/**
 * The error of one request, or null while the whole server is away: `Disconnected` says that once for the page.
 * When the server is back, a request that failed meanwhile is sent again first, and only a new failure is shown.
 */
export function useOwnError({ error, loading, reload }: Omit<Remoted<unknown>, 'data'>): string | null {
  const { connected } = useLive();
  /** `away`: the error is from the time without a server. `again`: the request has been sent again. */
  const [phase, setPhase] = useState<'here' | 'away' | 'again'>(connected ? 'here' : 'away');
  if (!connected && phase !== 'away') setPhase('away');
  else if (phase === 'again' && !loading) setPhase('here');
  const failed = error !== null;
  useEffect(() => {
    if (!connected || phase !== 'away') return;
    if (failed) reload();
    setPhase(failed ? 'again' : 'here');
  }, [connected, phase, failed, reload]);
  return connected && phase === 'here' ? error : null;
}

/** Loading, error and data in one place. Old data stays on screen when a refresh fails. */
export function Remote<T>({ state, height = 120, children }: {
  state: Remoted<T>;
  /** Space kept while the first answer is on its way, so the page does not jump. */
  height?: number;
  children(data: T): ReactNode;
}) {
  const { data, reload } = state;
  const error = useOwnError(state);
  if (data === null) {
    return (
      <div style={{ minHeight: height }}>
        {error ? <ErrorNote message={error} onRetry={reload} /> : <Loading />}
      </div>
    );
  }
  return (
    <>
      {error && <ErrorNote message={`${error} Showing the last data.`} onRetry={reload} />}
      {children(data)}
    </>
  );
}

/** Says how old the figures are when the server has gone away. */
export function Disconnected() {
  const { live, connected } = useLive();
  if (connected) return null;
  return (
    <ErrorNote message={live
      ? `Not connected to the server. The figures are from ${fmtDateTime(live.nowIso)}.`
      : 'Not connected to the server. Trying again.'} />
  );
}

/** Above rows that are held still. Its space is always kept, so the note never moves the rows it is about. */
export function HeldNote({ show }: { show: boolean }) {
  return <p className={show ? 'held' : 'held idle'}>Held still while you are on the rows. Newer figures are ready.</p>;
}

/** Goes away with the last rows, and hands the keyboard focus to the count: otherwise it falls to the top of the page. */
function MoreButton({ onClick, count }: { onClick(): void; count: RefObject<HTMLSpanElement | null> }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const button = box.current?.querySelector('button');
    // Runs while the button is still in the page. The count comes after the button, so it is not there yet when this begins.
    return () => { if (button && document.activeElement === button) count.current?.focus({ preventScroll: true }); };
  }, [count]);
  return <span ref={box}><Button onClick={onClick}>Show more</Button></span>;
}

/** "Show more" while there are more rows, and how many are shown. `spoken`: the count is read out when it changes. */
export function MoreRows({ shown, total, step, onMore, spoken }: {
  shown: number; total: number; step: number; onMore(next: number): void; spoken?: boolean;
}) {
  const count = useRef<HTMLSpanElement>(null);
  return (
    <>
      {total > shown && <MoreButton count={count} onClick={() => onMore(shown + step)} />}
      <span ref={count} className="muted" tabIndex={-1} role={spoken ? 'status' : undefined}>{fmtNum(Math.min(shown, total))} of {fmtNum(total)} shown</span>
    </>
  );
}

/** Under a long list that shows its first `step` rows only. */
export function ShowMore(props: { shown: number; total: number; step: number; onMore(next: number): void }) {
  if (props.total <= props.step) return null;
  return <div className="pager"><MoreRows {...props} /></div>;
}

/** Bed by id, from the building model. */
export function useBeds(): (id: number) => Bed | undefined {
  const { hospital } = useLive();
  return (id) => hospital?.model.beds.find((b) => b.id === id);
}

/** Runs `forget` when the hospital has started again: what the page remembers of a patient belongs to the old one. */
export function useRestart(forget: () => void): void {
  const latest = useRef(forget);
  useEffect(() => { latest.current = forget; });
  useEffect(() => {
    const run = () => latest.current();
    window.addEventListener(RESTARTED, run);
    return () => window.removeEventListener(RESTARTED, run);
  }, []);
}

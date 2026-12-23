import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { RESTARTED } from './scene/reset';

interface State<T> { data: T | null; error: string | null; loading: boolean }
/** The answer together with the path it belongs to, and the group of paths that may show it meanwhile. */
export type Held<T> = State<T> & { path: string | null; keep?: string };

/**
 * What may be shown for `path`: an answer for another path is not an answer yet. Only when the caller put both
 * paths in the same `keep` group does the old answer stay, marked `stale`.
 */
export function viewOf<T>(held: Held<T>, path: string | null, keep?: string): State<T> & { stale: boolean } {
  const { data, error, loading } = held;
  if (held.path === path) return { data, error, loading, stale: false };
  if (path !== null && keep !== undefined && held.keep === keep && data !== null) return { data, error, loading, stale: true };
  return { data: null, error: null, loading: path !== null, stale: false };
}

/** A reload waits this long for a request that is under way, and no longer: that one may be hanging. */
export const PATIENCE_MS = 500;

export interface Loader { ask(): void; tick(): void; stop(): void }

/**
 * Sends requests so that the newest answer wins. A reload that comes while a request is under way is sent when
 * that one ends, or after PATIENCE_MS beside it. At most two run: the oldest is left to finish, so that a slow
 * server still gets its answer through, and the newest makes room for one that is newer still.
 * An answer ends every request sent before its own, so none of them can overwrite it later.
 */
export function newestWins<T>(
  send: (signal: AbortSignal) => Promise<T>, done: (answer: T) => void, failed: (error: unknown) => void,
): Loader {
  interface Run { no: number; since: number; cancel: AbortController }
  let running: Run[] = [];
  let count = 0;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const drop = (run: Run) => {
    running = running.filter((r) => r !== run);
    run.cancel.abort();
  };
  const start = () => {
    clearTimeout(waiting);
    waiting = undefined;
    if (running.length > 1) drop(running[running.length - 1]);
    const run: Run = { no: ++count, since: Date.now(), cancel: new AbortController() };
    running.push(run);
    const over = (tell: () => void) => {
      if (!running.includes(run)) return; // dropped
      running = running.filter((r) => r !== run);
      tell();
      if (waiting !== undefined) start();
    };
    send(run.cancel.signal).then(
      (answer) => over(() => {
        running.filter((r) => r.no < run.no).forEach(drop);
        done(answer);
      }),
      // Only the newest request may report a failure: an older one has been replaced already.
      (error: unknown) => over(() => { if (run.no === count && waiting === undefined) failed(error); }),
    );
  };
  return {
    ask: () => {
      if (stopped || waiting !== undefined) return;
      const newest = running[running.length - 1];
      const left = newest ? newest.since + PATIENCE_MS - Date.now() : 0;
      if (left <= 0) start();
      else waiting = setTimeout(start, left);
    },
    /** For a timer: a request that is under way is good enough. */
    tick: () => { if (!stopped && running.length === 0) start(); },
    stop: () => {
      stopped = true;
      clearTimeout(waiting);
      running.forEach(drop);
    },
  };
}

interface Options<M> {
  /** Paths with the same `keep` (pages of one list) show the old answer, as `stale`, until the new one is here. */
  keep?: string;
  /** Read at the moment a request is sent and returned with its answer: what the answer belongs to. */
  mark?: () => M;
}

/**
 * GET with optional refresh. Old data stays while the same path is fetched again. After `path` changes
 * `data` is null until the new path has answered, so one thing is never shown under another's name;
 * `keep` is the exception the caller can choose.
 * `loading` is true for a first load, a path change or reload(), not for a timed refresh.
 * When the hospital starts again everything is dropped, also an answer still under way, and what the page still
 * wants once it has been drawn for the new run is asked for anew.
 * reload() does not wait for a request that hangs, and never lets an older answer replace a newer one.
 */
export function useApi<T, M = null>(path: string | null, refreshMs?: number, { keep, mark }: Options<M> = {}):
  State<T> & { stale: boolean; mark: M | null; reload(): void } {
  const [held, setHeld] = useState<Held<T> & { mark: M | null }>(
    { path, keep, data: null, error: null, loading: path !== null, mark: null },
  );
  /** Counts the runs of the hospital this hook has seen begin. */
  const [run, setRun] = useState(0);
  const latest = useRef({ keep, mark });
  const ask = useRef<() => void>(() => {});
  // Before the effect below, which may send a request at once.
  useEffect(() => { latest.current = { keep, mark }; });

  useEffect(() => {
    if (path === null) {
      setHeld({ path, data: null, error: null, loading: false, mark: null });
      return;
    }
    const group = latest.current.keep;
    const begin = () => {
      const next = newestWins(
        async (signal) => {
          const asked = latest.current.mark?.() ?? null;
          return { asked, data: await api.get<T>(path, signal) };
        },
        ({ asked, data }) => setHeld({ path, keep: group, data, error: null, loading: false, mark: asked }),
        (e) => {
          const error = e instanceof Error ? e.message : 'Something went wrong.';
          setHeld((s) => ({ ...s, error, loading: false }));
        },
      );
      next.ask();
      return next;
    };
    const empty = { path, keep: group, data: null, error: null, loading: true, mark: null };
    setHeld((s) => (viewOf(s, path, group).data !== null ? { ...s, error: null, loading: true } : empty));
    const loader = begin();
    ask.current = () => {
      setHeld((s) => ({ ...s, loading: true }));
      loader.ask();
    };
    const restart = () => {
      loader.stop();
      setHeld(empty);
      // Sent by the next drawing and not here: by then a path that names a patient of the old run is gone.
      setRun((n) => n + 1);
    };
    window.addEventListener(RESTARTED, restart);
    const timer = refreshMs ? setInterval(() => loader.tick(), refreshMs) : undefined;
    return () => {
      loader.stop();
      ask.current = () => {};
      window.removeEventListener(RESTARTED, restart);
      clearInterval(timer);
    };
  }, [path, refreshMs, run]);

  const reload = useCallback(() => ask.current(), []);
  const view = viewOf(held, path, keep);
  return { ...view, mark: view.data === null ? null : held.mark, reload };
}

// One connection to the server for the whole app: the building once, then live state.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ClockBody, HospitalResponse, LiveState } from '../shared/types';
import { api, setRun } from './api';
import { RESTARTED, restartedWords } from './scene/reset';

const RETRY_MS = 3000;

interface Live {
  hospital: HospitalResponse | null;
  live: LiveState | null;
  /** False once neither the stream nor polling gets an answer. */
  connected: boolean;
  clock(body: ClockBody): Promise<void>;
  /**
   * Sends a write that is answered with the new state, and shows that state. `first` runs just before it is shown.
   * It belongs to the state it is handed out with: the write names that run, also when another one has begun since.
   */
  change(path: string, body: unknown, first?: () => void): Promise<void>;
}

/**
 * Decides which of the arriving states is shown. The stream is in order, but the answer to a request can be older than
 * what the stream has brought since. Whatever is left out here is no loss: the stream or the next poll brings it.
 */
export function makeOrder() {
  let shown: LiveState | null = null;
  let count = 0;
  const past = new Set<string | undefined>();
  return {
    /** Ask when a request is sent, and hand it to `take` with the answer. */
    mark: () => count,
    /** Null for a state that is out of date. `restarted` has words when another run begins, but not for the very first state. */
    take(state: LiveState, mark?: number): { restarted: string | null } | null {
      if (past.has(state.run)) return null;
      const before = shown;
      const sameRun = before !== null && before.run === state.run;
      if (sameRun && mark !== undefined
        && (state.nowMin < before.nowMin || (state.nowMin === before.nowMin && mark !== count))) return null;
      count += 1;
      shown = state;
      if (before === null || sameRun) return { restarted: null };
      past.add(before.run);
      return { restarted: restartedWords(before, state) };
    },
  };
}

/** What the top bar says when another run of the hospital has begun. */
export interface News {
  text: string;
  /** The server's own words to a write that came too late for the old run. */
  refused: boolean;
}

/**
 * One restart, one message. The server's answer also says what became of the write, so it takes the place of the
 * page's words, whichever of the two comes first.
 */
export const newsAfter = (shown: News | null, next: News): News => (shown?.refused && !next.refused ? shown : next);

/** How long it stays: longer when something the person did was refused. */
export const newsMs = (news: News): number => (news.refused ? 12_000 : 6000);

const Context = createContext<Live | null>(null);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [hospital, setHospital] = useState<HospitalResponse | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  const [connected, setConnected] = useState(true);
  const [order] = useState(makeOrder);

  /** Every state goes through here, wherever it comes from. `mark` belongs to the request it answers. */
  const receive = useCallback((state: LiveState, mark?: number) => {
    setConnected(true);
    const taken = order.take(state, mark);
    if (!taken) return;
    // First the mark for the writes, then everything of the old run is dropped, then the new one is shown.
    setRun(state.run);
    if (taken.restarted) window.dispatchEvent(new CustomEvent(RESTARTED, { detail: taken.restarted }));
    setLive(state);
  }, [order]);

  useEffect(() => {
    let stopped = false;
    let source: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const stopPolling = () => {
      clearInterval(poll);
      poll = undefined;
    };
    const fetchLive = async () => {
      try {
        const mark = order.mark();
        const state = await api.get<LiveState>('/api/live');
        if (!stopped) receive(state, mark);
      } catch {
        if (!stopped) setConnected(false);
      }
      // The browser gives up on a stream after an HTTP error, so open a new one.
      if (!stopped && source?.readyState === EventSource.CLOSED) openStream();
    };
    const openStream = () => {
      source = new EventSource('/api/stream');
      source.addEventListener('live', (e: MessageEvent<string>) => {
        stopPolling();
        receive(JSON.parse(e.data) as LiveState);
      });
      source.onopen = () => {
        stopPolling();
        setConnected(true);
      };
      source.onerror = () => {
        if (poll) return;
        poll = setInterval(fetchLive, RETRY_MS);
        void fetchLive();
      };
    };
    const start = async () => {
      try {
        const data = await api.get<HospitalResponse>('/api/hospital');
        if (stopped) return;
        setHospital(data);
        openStream();
        void fetchLive();
      } catch {
        if (stopped) return;
        setConnected(false);
        retry = setTimeout(start, RETRY_MS);
      }
    };

    void start();
    return () => {
      stopped = true;
      source?.close();
      stopPolling();
      clearTimeout(retry);
    };
  }, [order, receive]);

  const drawnRun = live?.run;
  const change = useCallback(async (path: string, body: unknown, first?: () => void) => {
    const mark = order.mark();
    const state = await api.post<LiveState>(path, body, true, drawnRun);
    first?.();
    receive(state, mark);
  }, [order, receive, drawnRun]);
  const clock = useCallback((body: ClockBody) => change('/api/clock', body), [change]);

  const value = useMemo(() => ({ hospital, live, connected, clock, change }), [hospital, live, connected, clock, change]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useLive(): Live {
  const value = useContext(Context);
  if (!value) throw new Error('useLive needs a LiveProvider above it.');
  return value;
}

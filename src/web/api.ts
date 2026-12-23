import type { ApiError, BlockReason } from '../shared/types';
import { getRole } from './role';

/** `status` is 0 when the server could not be reached at all. */
export class ApiFailure extends Error {
  status: number;
  reasons?: BlockReason[];

  constructor(status: number, message: string, reasons?: BlockReason[]) {
    super(message);
    this.name = 'ApiFailure';
    this.status = status;
    this.reasons = reasons;
  }
}

/** The answers to a write that names another run of the hospital than the present one. */
const OTHER_RUN = /^(The hospital was (started|loaded) again|Another program changed the hospital)\b/;
export const ofOtherRun = (e: unknown): e is ApiFailure => e instanceof ApiFailure && e.status === 409 && OTHER_RUN.test(e.message);
/**
 * Sent on `window` with such an answer, whose text is the `detail`. The top bar shows it in place of its own words about
 * the restart, so whoever sent the write has nothing left to say.
 */
export const REFUSED = 'hospital-write-refused';

/** Longest wait for an answer. Without a limit a request that hangs leaves its page waiting without a word. */
export const LIMIT_MS = 15_000;
/** The searches for a layout and the restart of the whole hospital may take longer than any other answer. */
const LONG_LIMIT_MS = 60_000;
const LONG = ['/api/layout/optimise', '/api/reset'];
export const limitFor = (path: string): number => (LONG.includes(path.split('?')[0]) ? LONG_LIMIT_MS : LIMIT_MS);

/** `signal` is for a caller who no longer wants the answer. */
async function request<T>(path: string, init: RequestInit, late: string, signal?: AbortSignal): Promise<T> {
  const limit = AbortSignal.timeout(limitFor(path));
  try {
    const res = await fetch(path, { ...init, signal: signal ? AbortSignal.any([limit, signal]) : limit });
    // The limit covers the body too: it can stop half way.
    if (res.ok) return (await res.json()) as T;
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new ApiFailure(res.status, body?.error ?? `The server answered with an error (${res.status}).`, body?.reasons);
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    if (limit.aborted) throw new ApiFailure(0, late);
    throw new ApiFailure(0, e instanceof SyntaxError ? 'The answer of the server could not be read.' : 'Cannot reach the server.');
  }
}

/** The run of the hospital on screen. Request numbers begin again after a restart, so every write names its run. */
let run: string | undefined;
/** Called by the live connection with each state, before anything of that state is shown. */
export function setRun(next: string | undefined): void {
  run = next;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, {}, 'The server did not answer in time.', signal),
  /**
   * Never sent a second time by itself: after a timeout the server may have done it, or may still do it.
   * `saves` is false for a calculation that changes nothing. `chosenIn` is the run that was on screen when the person
   * chose, for a caller that knows it: a click can come after the next run has begun and before it is drawn.
   */
  post: async <T>(path: string, body: unknown, saves = true, chosenIn = run): Promise<T> => {
    try {
      return await request<T>(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-role': getRole(), ...(chosenIn === undefined ? {} : { 'x-run': chosenIn }) },
        body: JSON.stringify(body),
      }, `The server did not answer in time${saves ? ', so it is not known whether this was saved' : ''}.`);
    } catch (e) {
      if (ofOtherRun(e)) window.dispatchEvent(new CustomEvent(REFUSED, { detail: e.message }));
      throw e;
    }
  },
};

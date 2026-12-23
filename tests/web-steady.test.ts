import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMIT_MS, limitFor } from '../src/web/api';
import { HOLD_MS, makeHold, settle } from '../src/web/pages/core/steady';
import { PATIENCE_MS, newestWins, viewOf } from '../src/web/useApi';

describe('makeHold', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const start = () => {
    const state = { held: false };
    return { state, hold: makeHold((held) => { state.held = held; }) };
  };

  it('holds while the pointer is over the rows and lets go when it leaves', () => {
    const { state, hold } = start();
    hold.pointer(5, 5);
    expect(state.held).toBe(true);
    hold.leave();
    expect(state.held).toBe(false);
  });

  it('is not held by the focus a mouse click leaves behind', () => {
    const { state, hold } = start();
    hold.pointer(5, 5);
    hold.focus(false);
    hold.leave();
    expect(state.held).toBe(false);
    hold.focus(true);
    expect(state.held).toBe(true);
    hold.blur();
    expect(state.held).toBe(false);
  });

  it('never lasts longer than the limit without a pointer or key event', () => {
    const { state, hold } = start();
    hold.pointer(5, 5);
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(state.held).toBe(true);
    // The browser repeats the position when the page moves under a still pointer: that is no event.
    hold.pointer(5, 5);
    vi.advanceTimersByTime(1);
    expect(state.held).toBe(false);
    hold.pointer(5, 5);
    expect(state.held).toBe(false);
    hold.pointer(6, 5);
    expect(state.held).toBe(true);
  });

  it('starts the limit again with a key', () => {
    const { state, hold } = start();
    hold.focus(true);
    vi.advanceTimersByTime(HOLD_MS - 1);
    hold.key();
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(state.held).toBe(true);
  });

  it('lets go when the rows themselves are gone', () => {
    const { state, hold } = start();
    hold.pointer(5, 5);
    hold.drop();
    expect(state.held).toBe(false);
  });
});

describe('settle', () => {
  const shown = { data: ['a'], mark: 0 };
  it('keeps the rows only while held, and only for the same page or decision', () => {
    expect(settle(shown, { data: ['b'], mark: 0 }, true)).toBe(shown);
    expect(settle(shown, { data: ['b'], mark: 0 }, false).data).toEqual(['b']);
    expect(settle(shown, { data: ['b'], mark: 1 }, true).data).toEqual(['b']);
  });
  it('never keeps rows once their answer is gone, as after a change of filter', () => {
    expect(settle<string[], number | null>(shown, { data: null, mark: null }, true).data).toBeNull();
  });
});

describe('viewOf with a group', () => {
  const held = { path: '/list?page=1', keep: 'all', data: 1, error: null, loading: true };
  it('keeps the old page, marked stale, only inside the group', () => {
    expect(viewOf(held, '/list?page=2', 'all')).toEqual({ data: 1, error: null, loading: true, stale: true });
    expect(viewOf(held, '/list?page=1', 'all')).toMatchObject({ data: 1, stale: false });
    expect(viewOf(held, '/list?status=waiting', 'waiting')).toMatchObject({ data: null, stale: false });
    expect(viewOf(held, null, 'all')).toMatchObject({ data: null, loading: false });
  });
});

describe('newestWins', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const start = () => {
    const sent: { answer(text: string): Promise<void>; fail(): Promise<void>; signal: AbortSignal }[] = [];
    const shown: string[] = [];
    const loader = newestWins<string>(
      (signal) => new Promise((resolve, reject) => {
        const then = async (act: () => void) => { act(); await vi.advanceTimersByTimeAsync(0); };
        sent.push({ signal, answer: (text) => then(() => resolve(text)), fail: () => then(() => reject(new Error('no'))) });
      }),
      (text) => shown.push(text),
      () => shown.push('error'),
    );
    return { sent, shown, loader };
  };

  it('asks once more, however often it was told to, when a quick request has ended', async () => {
    const { sent, shown, loader } = start();
    loader.ask();
    loader.ask();
    loader.ask();
    loader.tick();
    expect(sent).toHaveLength(1);
    await sent[0].answer('one');
    expect(sent).toHaveLength(2);
    await sent[1].answer('two');
    vi.advanceTimersByTime(PATIENCE_MS);
    expect(sent).toHaveLength(2);
    expect(shown).toEqual(['one', 'two']);
  });

  it('does not wait for a request that hangs, and never shows its late answer', async () => {
    const { sent, shown, loader } = start();
    loader.ask();
    vi.advanceTimersByTime(10_000);
    loader.ask();
    expect(sent).toHaveLength(2);
    await sent[1].answer('new');
    expect(sent[0].signal.aborted).toBe(true);
    await sent[0].answer('old');
    expect(shown).toEqual(['new']);
  });

  it('waits a short time only when the request under way is young', () => {
    const { sent, loader } = start();
    loader.ask();
    loader.ask();
    vi.advanceTimersByTime(PATIENCE_MS - 1);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(2);
  });

  it('gets an answer through although it is asked again all the time', async () => {
    const { sent, shown, loader } = start();
    for (let i = 0; i < 20; i++) {
      loader.ask();
      vi.advanceTimersByTime(1000);
    }
    expect(sent.filter((r) => !r.signal.aborted)).toHaveLength(2);
    expect(sent[0].signal.aborted).toBe(false);
    await sent[0].answer('slow');
    expect(shown).toEqual(['slow']);
  });

  it('reports a failure of the newest request only, and nothing after stop', async () => {
    const { sent, shown, loader } = start();
    loader.ask();
    vi.advanceTimersByTime(1000);
    loader.ask();
    await sent[0].fail();
    expect(shown).toEqual([]);
    await sent[1].fail();
    expect(shown).toEqual(['error']);
    loader.ask();
    loader.stop();
    await sent[2].answer('late');
    expect(shown).toEqual(['error']);
    expect(sent[2].signal.aborted).toBe(true);
  });
});

describe('limitFor', () => {
  it('gives long calculations more time than an ordinary answer', () => {
    expect(limitFor('/api/requests')).toBe(LIMIT_MS);
    expect(limitFor('/api/analytics/quality?process=bed_wait')).toBe(LIMIT_MS);
    expect(limitFor('/api/layout/optimise')).toBe(60_000);
    expect(limitFor('/api/reset')).toBe(60_000);
  });
});

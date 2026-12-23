import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure, REFUSED, api, ofOtherRun } from '../src/web/api';
import { newsAfter, newsMs } from '../src/web/live';
import type { News } from '../src/web/live';
import { agedWords, targetWords } from '../src/web/pages/core/helpers';

const STARTED = 'The hospital was started again. Nothing was changed.';
const LOADED = 'The hospital was loaded again from the database. Nothing was changed.';
const OTHER_PROGRAM = 'Another program changed the hospital. It was loaded again and the clock is paused.';

describe('the number of waiting patients', () => {
  it('is said without more words when the slower answer counted the same number', () => {
    expect(agedWords(6, 6)).toBe('');
    expect(targetWords({ n: 6, overTarget: 2 }, 6)).toBe('2 past their target wait');
  });

  it('marks the slower answer as older when it counted another number', () => {
    expect(agedWords(7, 6)).toBe(' a moment ago');
    expect(targetWords({ n: 7, overTarget: 7 }, 6)).toBe('7 past their target wait a moment ago');
  });

  it('has nothing to add when nobody waits, or while one of the two is missing', () => {
    expect(targetWords({ n: 1, overTarget: 1 }, 0)).toBe('Right now');
    expect(targetWords(undefined, 6)).toBe('Right now');
    expect(agedWords(7, undefined)).toBe('');
  });
});

describe('a write for a run that is over', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('is known by the texts the server really sends', () => {
    const server = readFileSync(new URL('../src/server/live-hospital.ts', import.meta.url), 'utf8');
    for (const text of [STARTED, LOADED, OTHER_PROGRAM]) {
      expect(server).toContain(text);
      expect(ofOtherRun(new ApiFailure(409, text))).toBe(true);
    }
  });

  it('is not taken for any other refusal', () => {
    expect(ofOtherRun(new ApiFailure(409, 'This bed cannot take the patient.', ['bed_unavailable']))).toBe(false);
    expect(ofOtherRun(new ApiFailure(503, 'The database could not be written, so the hospital was not started again. Nothing has changed.'))).toBe(false);
    expect(ofOtherRun(new ApiFailure(0, STARTED))).toBe(false);
    expect(ofOtherRun(new Error(STARTED))).toBe(false);
  });

  /** The events that a refused write sends to the top bar. */
  const refuse = async (status: number, error: string) => {
    const heard: string[] = [];
    vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent<string>) => heard.push(`${e.type}: ${e.detail}`) });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error }), { status }));
    await expect(api.post('/api/clock', {})).rejects.toThrow(error);
    return heard;
  };

  it('tells the top bar the words of the server, once, and still fails for the caller', async () => {
    expect(await refuse(409, STARTED)).toEqual([`${REFUSED}: ${STARTED}`]);
  });

  it('leaves every other failure to the caller', async () => {
    expect(await refuse(409, 'The patient is waiting for a bed.')).toEqual([]);
    expect(await refuse(503, 'The database cannot be reached.')).toEqual([]);
  });
});

describe('newsAfter', () => {
  const own: News = { text: 'The hospital started again.', refused: false };
  const server: News = { text: STARTED, refused: true };

  it('keeps one message for one restart: the words of the server, whichever comes first', () => {
    expect([own, server].reduce(newsAfter, null as News | null)).toBe(server);
    expect([server, own].reduce(newsAfter, null as News | null)).toBe(server);
  });

  it('shows the words of the page when nothing was refused', () => {
    expect(newsAfter(null, own)).toBe(own);
    const next: News = { text: 'The hospital was loaded again.', refused: false };
    expect(newsAfter(own, next)).toBe(next);
  });

  it('gives a refusal more time to be read', () => {
    expect(newsMs(server)).toBeGreaterThan(newsMs(own));
  });
});

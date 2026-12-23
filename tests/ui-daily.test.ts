import { describe, expect, it } from 'vitest';
import { filterDecisions, matchWords, overTone, targetState, trendTone } from '../src/web/pages/core/helpers';
import type { AuditRow, GapRow } from '../src/shared/types';

describe('signal colour of the week comparison', () => {
  const week = (recent: number, before: number) => ({ kind: 'compared', recent, before, direction: 'worse' } as const);

  it('is amber when worse and red only from twice last week', () => {
    expect(trendTone('worse', week(199, 100))).toBe('warning');
    expect(trendTone('worse', week(200, 100))).toBe('bad');
    expect(trendTone('better', week(50, 100))).toBe('good');
    expect(trendTone('same', week(100, 100))).toBe('neutral');
    expect(trendTone('unclear', week(50, 100))).toBe('neutral');
  });
});

describe('a wait in the queue', () => {
  it('is amber over its target and red from twice it', () => {
    expect(overTone(120, 120)).toBeNull();
    expect(overTone(121, 120)).toBe('warning');
    expect(overTone(240, 120)).toBe('bad');
  });
});

describe('a measure against its target', () => {
  const row = (current: number | null, met: boolean | null): GapRow =>
    ({ indicator: 'Bed wait', target: 120, unit: 'min', lowerIsBetter: true, current, gapPct: null, met });

  it('follows the server on met and says how far a missed one is', () => {
    expect(targetState(row(null, null))).toBeNull();
    expect(targetState(row(100, true))).toBe('met');
    expect(targetState(row(130, false))).toBe('missed');
    expect(targetState(row(240, false))).toBe('severe');
  });
});

describe('the search in the recent decisions', () => {
  const entry = (id: number, action: string, detail: string): AuditRow =>
    ({ id, at: '2026-03-02T10:00:00', actor: 'system', action, entity: 'bed_request', detail });
  const rows = [
    entry(1, 'assign', 'P-1 placed in MED-101 after waiting 90 min (priority)'),
    entry(2, 'override', 'P-2 placed in SUR-204 after waiting 30 min (manual). Reason: near the family'),
    entry(3, 'transfer', 'P-3 moved from ICU-1 to SDU-2. Reason: stable'),
    entry(4, 'set_policy', 'policy: fcfs -> priority'),
  ];
  const ids = (found: AuditRow[]) => found.map((r) => r.id);

  it('keeps only placements and moves, of the chosen kind', () => {
    expect(ids(filterDecisions(rows, 'all', ''))).toEqual([1, 2, 3]);
    expect(ids(filterDecisions(rows, 'override', ''))).toEqual([2]);
  });

  it('finds a patient, a bed or a reason, every word, in any case', () => {
    expect(ids(filterDecisions(rows, 'all', 'p-3'))).toEqual([3]);
    expect(ids(filterDecisions(rows, 'all', 'med-101'))).toEqual([1]);
    expect(ids(filterDecisions(rows, 'all', ' family  SUR '))).toEqual([2]);
    expect(ids(filterDecisions(rows, 'assign', 'family'))).toEqual([]);
  });

  it('says how many match, also for one', () => {
    expect([0, 1, 1200].map(matchWords)).toEqual(['0 decisions match', '1 decision matches', '1,200 decisions match']);
  });
});

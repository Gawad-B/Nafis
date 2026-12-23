import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { DEPT_RISK, zoneReport } from '../src/core/zones';
import type { HospitalResponse, PolicyResult } from '../src/shared/types';
import { shortCode, shortVerdict, zoneLetters } from '../src/web/pages/analysis/helpers';
import { ZonePlan } from '../src/web/pages/analysis/ZonePlan';

describe('the verdict in one line', () => {
  const run = (policy: PolicyResult['policy'], urgentDiff: PolicyResult['urgentDiff']) => ({ policy, urgentDiff }) as PolicyResult;
  const results = [run('fcfs', null), run('priority', { mean: -30, lo: -40, hi: -20 }), run('optimiser', { mean: -3, lo: -8, hi: 2 })];

  it('names each method against first come, first served', () => {
    expect(shortVerdict(results, 30))
      .toBe('Urgent waits against first come, first served: priority score shorter; optimiser no clear difference.');
  });

  it('calls nothing clear from a single run', () => {
    expect(shortVerdict(results, 1)).toContain('priority score 30 min less, from a single run');
  });
});

describe('the words on the zone plan', () => {
  const model = buildHospital();
  const report = zoneReport(model, DEPT_RISK);

  it('gives a room its own code and the letter of its zone', () => {
    expect(shortCode('ER-N3')).toBe('N3');
    const room = (dynamic: boolean) => ({ roomId: 1, zone: 'yellow' as const, dynamic });
    expect(zoneLetters({ room: room(false), zone: 'yellow', key: 'yellow', because: null })).toBe('Y');
    expect(zoneLetters({ room: room(true), zone: 'red', key: 'dynamic', because: 'contact' })).toBe('D/R');
  });

  it('draws every room with them, one tab stop for each floor', () => {
    const hospital = {
      model, roomZones: report.rooms, transitions: report.transitions,
      zones: report.rows.map((r) => ({ dept: r.dept, score: r.total, zone: r.zone })),
    } as unknown as HospitalResponse;
    const out = renderToStaticMarkup(createElement(ZonePlan, { hospital, live: null, only: null }));
    expect(out.match(/class="zp-words"/g)).toHaveLength(model.rooms.length);
    expect(out).toContain('<span class="zp-words"><b>N4</b><span>D/Y</span></span>');
    expect(out.match(/tabindex="0"/g)).toHaveLength(4);
    expect(out).not.toContain('upright');
  });
});

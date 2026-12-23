import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartFrame } from '../src/web/charts/frame';
import { BREACH_TONE, breach } from '../src/web/pages/core/breach';
import { Chips, DataTag, Disclosure, JumpNav, Page, Panel, SearchField, Stat, TabPart, Table, Tip } from '../src/web/ui';

const html = renderToStaticMarkup;

describe('breach', () => {
  it('is missed past a limit and severe at twice it', () => {
    expect(breach(120, 120, true)).toBe('met');
    expect(breach(121, 120, true)).toBe('missed');
    expect(breach(239, 120, true)).toBe('missed');
    expect(breach(240, 120, true)).toBe('severe');
  });

  it('is missed under a share to reach and severe at half of it', () => {
    expect(breach(0.9, 0.9, false)).toBe('met');
    expect(breach(0.6, 0.9, false)).toBe('missed');
    expect(breach(0.45, 0.9, false)).toBe('severe');
  });

  it('keeps red for the severe case', () => {
    expect(BREACH_TONE).toEqual({ met: 'good', missed: 'warning', severe: 'bad' });
  });
});

describe('shared parts', () => {
  it('names a tip after its subject and ties the panel to the button', () => {
    const out = html(createElement(Tip, { label: 'Mean wait', children: 'Waits that ended.' }));
    expect(out).toContain('aria-label="About Mean wait"');
    expect(out).toContain('aria-expanded="false"');
    const id = /aria-describedby="([^"]+)"/.exec(out)![1];
    expect(out).toContain(`id="${id}"`);
    expect(out).toContain('popover="manual"');
    expect(out).toContain('Waits that ended.');
  });

  it('says what a data tag means without a pointer and keeps it out of the tab order', () => {
    const out = html(createElement(DataTag, { kind: 'generated' }));
    expect(out).toContain('<span class="sr-only">: Made up by the simulator');
    expect(out).not.toContain('tabindex');
  });

  it('puts the tag beside a title and the moment in the page head', () => {
    const page = html(createElement(Page, { title: 'Staff', tag: 'generated', asOf: '2026-04-07T08:00:00', children: null }));
    expect(page).toMatch(/<h1>Staff<\/h1><span class="data-tag data-generated"/);
    expect(page).toContain('dateTime="2026-04-07T08:00:00"');
    const panel = html(createElement(Panel, { title: 'Wards', tag: 'real', id: 'wards', tip: 'More.', children: null }));
    expect(panel).toContain('id="wards"');
    expect(panel).toMatch(/<\/h2><span class="data-tag data-real"/);
    expect(panel).toContain('aria-label="About Wards"');
  });

  it('marks only a card with a tip or a link', () => {
    expect(html(createElement(Stat, { label: 'Free', value: 3 }))).toContain('<div class="stat">');
    const out = html(createElement(Stat, { label: 'Waiting', value: 3, link: { to: '/queue', label: 'Open the bed queue' } }));
    expect(out).toContain('class="stat has-more"');
    expect(out).toContain('href="#/queue"');
  });

  it('keeps every tab part in the page and hides all but the current one', () => {
    const part = (value: string) => html(createElement(TabPart, { id: 'p', value, current: 'a', children: `part ${value}` }));
    expect(part('a')).not.toContain('hidden');
    expect(part('a')).toContain('id="p"');
    expect(part('b')).toContain('hidden=""');
    expect(part('b')).toContain('part b');
  });

  it('has its detail in a disclosure from the start', () => {
    const out = html(createElement(Disclosure, { summary: 'Limits', note: 'three', children: 'All of it.' }));
    expect(out).toContain('<details class="disclosure">');
    expect(out).toContain('All of it.');
  });

  it('marks the chosen chip and row, and names search and jumps', () => {
    const chips = html(createElement(Chips<string>, { label: 'Triage', value: 'b', options: [{ value: 'a', label: 'All' }, { value: 'b', label: 'Level 1', count: 2 }], onChange() {} }));
    expect(chips).toMatch(/aria-pressed="true">Level 1<span class="chip-count">2</);
    expect(html(createElement(SearchField, { label: 'Search', value: '', onChange() {} }))).toContain('type="search"');
    expect(html(createElement(JumpNav, { label: 'On this page', items: [{ id: 'x', label: 'Queue' }] }))).toContain('aria-label="On this page"');
    const table = html(createElement(Table<number>, {
      rows: [1, 2], keyOf: (n) => n, selected: 2, rowClass: (n) => (n === 1 ? 'low' : undefined), caption: 'Numbers', empty: 'None.',
      columns: [{ key: 'n', label: 'N', head: 'Number', render: (n) => n }],
    }));
    expect(table).toContain('<caption>Numbers</caption>');
    expect(table).toContain('>Number</th>');
    expect(table).toContain('<tr class="low">');
    expect(table).toContain('<tr class="selected" aria-current="true">');
  });

  it('leaves the table toggle with a chart that is in no panel', () => {
    const out = html(createElement(ChartFrame, { head: ['', 'Value'], rows: [['a', '1']], children: null }));
    expect(out).toContain('class="chart-tools"><button');
  });
});

describe('contrast (WCAG 2.2 AA)', () => {
  const css = readFileSync(new URL('../src/web/styles/tokens.css', import.meta.url), 'utf8');
  const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)![1];
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [light(token(a)), light(token(b))].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const text: [string, string[]][] = [
    ['ink', ['surface', 'bg', 'accent-soft', 'pill-neutral']],
    ['ink-2', ['surface', 'bg', 'accent-soft', 'pill-neutral']],
    ['accent', ['surface', 'bg', 'accent-soft']],
    ['danger', ['surface', 'bg', 'pill-bad']],
    ['on-accent', ['accent', 'accent-strong', 'zone-transition']],
    ...['good', 'bad', 'warning', 'serious', 'neutral'].map((p): [string, string[]] => [`pill-${p}-ink`, [`pill-${p}`]]),
    ...['blue', 'lavender', 'peach', 'mint'].map((t): [string, string[]] => [`tile-${t}-ink`, [`tile-${t}`]]),
  ];

  it('gives all text 4.5:1 on its grounds', () => {
    for (const [ink, grounds] of text) {
      for (const ground of grounds) expect(ratio(ink, ground), `${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives control borders and the focus ring 3:1', () => {
    for (const ground of ['surface', 'bg']) {
      expect(ratio('control-line', ground)).toBeGreaterThanOrEqual(3);
      expect(ratio('accent', ground)).toBeGreaterThanOrEqual(3);
    }
  });
});

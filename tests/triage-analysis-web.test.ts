import { describe, expect, it } from 'vitest';
import {
  averageMetres, CAUSE_NAMES, changeSentence, inEdSentence, metresChange, metresToBed, ofShare, patientsByZone, planSentence, shareSentence,
  sideFigures, triageDmaic, walkingSentence,
} from '../src/web/pages/analysis/triage';
import type { DeptCode, TriagePaths, TriageQuality, TriageSide } from '../src/shared/types';

const paths: TriagePaths = {
  patients: 20, notAdmitted: { patients: 8, urgent: 2, raised: 1 }, inEd: 2,
  rows: [
    { dept: 'MED', patients: 5, urgent: 1, raised: 0 },
    { dept: 'ICU', patients: 3, urgent: 3, raised: 2 },
    { dept: 'SUR', patients: 2, urgent: 0, raised: 0 },
  ],
};
const empty: TriagePaths = { patients: 0, notAdmitted: { patients: 0, urgent: 0, raised: 0 }, inEd: 0, rows: [] };
const zones = [
  { dept: 'ER', zone: 'yellow' }, { dept: 'MED', zone: 'yellow' }, { dept: 'SUR', zone: 'yellow' }, { dept: 'ICU', zone: 'red' },
] as const;

const layout: DeptCode[] = ['ER', 'MED', 'ICU', 'SUR'];
const distances = [[0, 10, 40, 20], [10, 0, 0, 0], [40, 0, 0, 0], [20, 0, 0, 0]];

const side = (missed: number, overcalled: number): TriageSide => ({
  missed, overcalled, missedDpmo: 250_000, missedSigma: 2.17, overcalledDpmo: 125_000, overcalledSigma: 2.65,
});
const quality: TriageQuality = {
  patients: 100, critical: 8, nurse: side(3, 10), final: side(2, 14),
  chart: [{ label: '2026-04-01', value: 0.1, outOfControl: false }, { label: '2026-04-02', value: 0.5, outOfControl: true }],
  centre: 0.16, ucl: 0.4, lcl: 0, pareto: [{ cause: 'quiet', count: 2, cumulative: 1 }],
};

describe('patients by zone', () => {
  it('groups departments green to red and keeps those without an inpatient bed apart', () => {
    expect(patientsByZone(paths, [...zones])).toEqual([
      { key: 'home', zone: 'yellow', where: 'Emergency only, no inpatient bed', patients: 8, urgent: 2, raised: 1 },
      { key: 'yellow', zone: 'yellow', where: 'Medical ward, Surgical ward', patients: 7, urgent: 1, raised: 0 },
      { key: 'red', zone: 'red', where: 'Intensive care', patients: 3, urgent: 3, raised: 2 },
    ]);
  });

  it('has no row without patients', () => {
    expect(patientsByZone(empty, [...zones])).toEqual([]);
  });

  it('counts those still there, without saying who will be admitted', () => {
    expect(inEdSentence(0)).toBe('No triaged patient is still in the emergency department.');
    expect(inEdSentence(1)).toContain('1 triaged patient is still in the emergency department');
    expect(inEdSentence(2)).toContain('2 triaged patients are still');
    expect(inEdSentence(2)).not.toMatch(/admitted|waiting/);
  });
});

describe('metres to the first bed', () => {
  const rows = metresToBed(paths.rows, layout, distances);

  it('weights by patients', () => {
    expect(rows.map((r) => r.metres)).toEqual([10, 40, 20]);
    expect(averageMetres(rows, 'patients')).toBe(21); // (5*10 + 3*40 + 2*20) / 10
    expect(averageMetres(rows, 'urgent')).toBe(32.5); // (1*10 + 3*40) / 4
    expect(averageMetres(rows, 'raised')).toBe(40);
  });

  it('leaves out a department that is not in the layout', () => {
    const short = metresToBed(paths.rows, ['ER', 'MED'], distances);
    expect(short.map((r) => r.metres)).toEqual([10, null, null]);
    expect(averageMetres(short, 'patients')).toBe(10);
    expect(averageMetres(short, 'raised')).toBeNull();
  });

  it('has no average for nobody', () => {
    expect(averageMetres([], 'patients')).toBeNull();
  });

  it('states the change', () => {
    expect(metresChange(21, 18)).toEqual({ text: '−3 m', tone: 'good' });
    expect(metresChange(21, 25)).toEqual({ text: '+4 m', tone: 'bad' });
    expect(metresChange(21, 21.2)).toEqual({ text: 'no change', tone: 'neutral' });
  });

  it('names the departments that took most raised patients, all of them in a tie', () => {
    expect(walkingSentence(rows)).toContain('the largest group went to Intensive care (2)');
    const tie = rows.map((r) => ({ ...r, raised: r.dept === 'SUR' ? 0 : 2 }));
    expect(walkingSentence(tie)).toContain('the largest groups went to Medical ward and Intensive care (2 each)');
    expect(walkingSentence([])).toContain('No patient with an inpatient bed was raised');
    expect(walkingSentence(rows)).toContain('It changes no distance');
  });

  it('says when a plan that saves walking makes this way longer', () => {
    expect(planSentence(29, 35, 0.198)).toBe('The proposed plan saves walking overall, but it makes the way from the emergency department to the first bed longer: 35 m instead of 29 m on average.');
    expect(planSentence(35, 29, 0.1)).toContain('saves walking overall, and it makes the way from the emergency department to the first bed shorter');
    expect(planSentence(35, 29, 0)).toContain('does not save walking overall, but it makes');
    expect(planSentence(35, 35.2, 0.1)).toContain('stays about the same');
  });
});

describe('triage quality wording', () => {
  it('says which way each count moved', () => {
    expect(changeSentence(quality)).toBe('From the nurse alone to the final level, overlooked critical patients fell from 3 to 2, while other patients given level 1 or 2 rose from 10 to 14.');
    expect(changeSentence({ ...quality, final: side(3, 10) })).toContain('stayed at 3, and other patients given level 1 or 2 stayed at 10');
    expect(changeSentence({ ...quality, final: side(4, 9) })).toContain('rose from 3 to 4, while other patients given level 1 or 2 fell from 10 to 9');
    expect(changeSentence({ ...quality, critical: 0 })).toContain('no critical patient yet');
  });

  it('does not invent a share of nothing', () => {
    expect(ofShare(2, 8)).toBe('2 of 8 (25%)');
    expect(ofShare(0, 0)).toBe('none to count');
    expect(sideFigures(0, 0, 0)).toBe('No DPMO or sigma level yet');
  });

  it('names the days outside the limits', () => {
    expect(shareSentence(quality.chart, quality.centre, (d) => d)).toContain('2026-04-02 (50%, above)');
    expect(shareSentence([], 0, (d) => d)).toContain('No full day');
  });

  it('fills the five steps from the figures', () => {
    const rows = triageDmaic(quality);
    expect(rows.map((r) => r.step)).toEqual(['Define', 'Measure', 'Analyse', 'Improve', 'Control']);
    expect(rows[1].text).toContain('overlooked 3 of 8 (38%), others given level 1 or 2 10 of 92 (11%)');
    expect(rows[2].text).toContain('cause of overlooked critical patients is "No AI warning" with 2 of 2; 1 of 2 days');
    expect(rows[4].text).toContain('40%');
  });

  it('names every cause in a tie', () => {
    const tie = triageDmaic({ ...quality, pareto: [
      { cause: 'quiet', count: 2, cumulative: 0.4 }, { cause: 'rejected', count: 2, cumulative: 0.8 }, { cause: 'unsure', count: 1, cumulative: 1 },
    ] });
    expect(tie[2].text).toContain('causes of overlooked critical patients are "No AI warning" and "Turned down" with 2 each of 5');
    expect(tie[3].text).toMatch(/^Start with "No AI warning": .* Then "Turned down": read the written reasons/);
  });

  it('has names of causes that fit beside a chart on a phone', () => {
    expect(Object.values(CAUSE_NAMES).filter((name) => name.length > 14)).toEqual([]);
  });

  it('says when there is nothing to work on', () => {
    const none = triageDmaic({ ...quality, pareto: [], chart: [] });
    expect(none[3].text).toContain('No critical patient was overlooked');
    expect(triageDmaic({ ...quality, critical: 0, pareto: [] })[3].text).toContain('no critical patient yet');
    expect(none[4].text).toContain('once a full day');
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Role, TriageConfig, TriageDesk, TriagePatient } from '../src/shared/types';
import { LiveProvider } from '../src/web/live';
import { draftOf, keepDraft, pruneDrafts } from '../src/web/pages/triage/draft';
import { turnOf, finishedLine } from '../src/web/pages/triage/turn';
import type { Desk } from '../src/web/pages/triage/useDesk';
import { TriageView, deskBadge, firstTab } from '../src/web/scene/TriagePanel';

const roles: Role[] = ['viewer', 'triage_nurse', 'bed_manager', 'clinical_lead'];

const patient: TriagePatient = {
  caseId: 1, code: 'P-1', age: 80, sex: 'F', ambulance: true, arrivedAt: '2026-04-05T08:00:00', waitedMin: 3, dutyNurseInMin: 27,
  complaints: ['Fainting'], conditions: 1, vitals: { resp: 28, spo2: 86, sbp: 92, pulse: 120, temp: 37, pain: null },
  nurseLevel: null, nurseBy: null, warning: null, alarm: null,
};
const line = { caseId: 2, code: 'P-2', at: '2026-04-05T07:00:00', nurseLevel: 3, nurseBy: 'duty_nurse', ai: { state: 'warning', level: 2 }, answer: 'accepted', finalLevel: 2, finalBy: 'duty_nurse' } as TriageDesk['latest'][number];

function show(role: Role, mode: TriageConfig['mode'], queue: TriagePatient[] = [patient], over: Partial<NonNullable<Desk['triage']>> = {}) {
  const data = { queue, latest: [line] } as TriageDesk;
  const triage = { mode, ai: 2, accept: 0.5, hold: true, holding: false, fault: null, silencedByWatch: null, raised: [], ...over } as unknown as Desk['triage'];
  const canTriage = role === 'triage_nurse' || role === 'clinical_lead';
  const desk = {
    state: { data, error: null }, data, triage, canTriage, manual: mode === 'manual', queue, current: queue[0], finished: null, left: queue.length,
    turn: turnOf({ mode, ai: 2, role, running: true, patient: queue[0] ?? null, decided: null }), busy: false, sending: null, error: null,
  } as unknown as Desk;
  return renderToStaticMarkup(createElement(LiveProvider, null, createElement(TriageView, { desk, role, running: true, onTake: () => {} })));
}

describe('Operations in the 3D view', () => {
  it('opens on Triage for whoever runs triage', () => {
    expect(roles.map(firstTab)).toEqual(['beds', 'triage', 'beds', 'triage']);
  });

  it('counts the desk on the button only for who has to decide there', () => {
    expect(roles.map((r) => deskBadge('manual', 2, r))).toEqual([null, 2, null, 2]);
    expect(roles.map((r) => deskBadge('auto', 2, r))).toEqual([null, null, null, null]);
    expect(deskBadge(undefined, 0, 'clinical_lead')).toBeNull();
  });

  it('gives the desk buttons to whoever may triage, and the others a sentence', () => {
    for (const role of roles) {
      const may = role === 'triage_nurse' || role === 'clinical_lead';
      const auto = show(role, 'auto');
      expect(auto.includes('Take the desk</button>')).toBe(may);
      expect(auto.includes('can take the desk')).toBe(!may);
      const manual = show(role, 'manual');
      expect(manual.includes('Hand back to the duty nurse')).toBe(may);
      expect(manual.includes('Clock waits')).toBe(may);
      expect(manual.includes('<button type="button">' + '<b>1</b>')).toBe(may);
    }
  });

  it('lets only the clinical lead change what the AI may do', () => {
    for (const role of roles) {
      const markup = show(role, 'auto');
      const lead = role === 'clinical_lead';
      expect(markup).toContain('<summary>What the AI may do</summary>');
      expect(markup).not.toContain('<details open');
      expect(markup.includes('type="range"')).toBe(lead);
      expect(markup.includes('<select')).toBe(lead);
      expect(markup.includes('Give this step')).toBe(lead);
      expect(markup.includes('Only the clinical lead can change this')).toBe(!lead);
    }
  });

  it('keeps the AI sealed until a level is chosen', () => {
    const markup = show('triage_nurse', 'manual');
    expect(markup).toContain('The AI’s second reading is sealed');
    expect(markup).not.toContain('It argues for level');
    expect(markup).not.toContain('Accept: raise');
  });

  it('says nothing about number keys', () => {
    expect(show('triage_nurse', 'manual')).not.toContain('Keys 1 to 5');
  });

  it('lists the patients only when there is more than one', () => {
    expect(show('triage_nurse', 'manual')).not.toContain('longest wait first');
    expect(show('triage_nurse', 'manual', [patient, { ...patient, caseId: 3, code: 'P-3' }])).toContain('2 patients, longest wait first');
  });

  it('says that the duty nurse takes over, and when, only while the clock does not wait', () => {
    const second = { ...patient, caseId: 3, code: 'P-3', waitedMin: 1, dutyNurseInMin: 29 };
    const runs = show('triage_nurse', 'manual', [patient], { hold: false });
    expect(runs).toContain('after 30 minutes the duty nurse takes over');
    expect(runs).toContain('This patient has waited 3 min, duty nurse in 27 min.');
    const list = show('triage_nurse', 'manual', [patient, second], { hold: false });
    expect(list).toContain('Fainting, waited 3 min, duty nurse in 27 min</span>');
    expect(list).toContain('Fainting, waited 1 min, duty nurse in 29 min</span>');
    const waits = show('triage_nurse', 'manual', [patient, second]);
    expect(waits).not.toContain('duty nurse in');
    expect(waits).not.toContain('takes over');
  });

  it('shows a silenced AI without calling it out again at each return to the tab', () => {
    const markup = show('viewer', 'auto', [], { silencedByWatch: 'No warning in 120 patients' });
    expect(markup).toContain('The watch has silenced the AI.');
    expect(markup).not.toContain('role="alert"');
  });

  it('tells in one line what became of a finished patient', () => {
    expect(finishedLine(line)).toBe('P-2: Duty nurse (simulated) chose 3. AI: Argued for level 2, accepted. Final level 2.');
    expect(show('viewer', 'auto')).toContain(finishedLine(line));
  });
});

describe('a half-written answer', () => {
  const warned: TriagePatient = {
    ...patient, nurseLevel: 4, nurseBy: 'triage_nurse', warning: { state: 'warning', level: 2, risk: 0.2, reasons: [], redFlag: false, problems: [] },
  };
  const half = { reason: 'Seen before, stable', senior: true };

  it('is there again when the desk is drawn anew, for its own patient only', () => {
    // The desk of these tests has no run.
    keepDraft(undefined, warned.caseId, half);
    const again = show('triage_nurse', 'manual', [warned]);
    expect(again).toContain('Seen before, stable</textarea>');
    expect(again).toContain('checked=""');
    const other = show('triage_nurse', 'manual', [{ ...warned, caseId: 3 }]);
    expect(other).not.toContain('Seen before');
    expect(other).not.toContain('checked=""');
  });

  it('is forgotten when the patient is decided or gone, and in another run', () => {
    keepDraft('a', 1, half);
    keepDraft('a', 2, half);
    pruneDrafts('a', [2, 5]);
    expect([draftOf('a', 1), draftOf('a', 2)]).toEqual([{ reason: '', senior: false }, half]);
    expect(draftOf('b', 2)).toEqual({ reason: '', senior: false });
    expect(draftOf('a', 2)).toEqual({ reason: '', senior: false });
  });
});

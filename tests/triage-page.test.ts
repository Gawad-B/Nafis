import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Reading } from '../src/core/triage/model';
import type { Role, TriagePatient } from '../src/shared/types';
import { Case, ReadOnlyCase } from '../src/web/pages/triage/desk';
import { aiSaid, answerWord, chosenBy, clockWords, dutyWords, raisedWords, stepsOf, turnOf, waitWords } from '../src/web/pages/triage/turn';
import { verdictOf } from '../src/web/pages/triage/parts';
import { runsBeds, runsTriage } from '../src/web/role';

type At = Parameters<typeof turnOf>[0];
const warning: Reading = { state: 'warning', level: 2, risk: 0.2, reasons: [], redFlag: false, problems: [] };
const fresh = { code: 'P-1', nurseLevel: null, warning: null, alarm: null };
const warned = { ...fresh, nurseLevel: 3 as const, warning };
const alarmed = { ...fresh, alarm: ['Came unconscious'] };
const at = (over: Partial<At> = {}) => turnOf({ mode: 'manual', ai: 2, role: 'triage_nurse', running: true, patient: fresh, decided: null, ...over });

describe('who runs what', () => {
  it('gives the lead both desks and the others only their own', () => {
    const roles: Role[] = ['viewer', 'triage_nurse', 'bed_manager', 'clinical_lead'];
    expect(roles.filter(runsBeds)).toEqual(['bed_manager', 'clinical_lead']);
    expect(roles.filter(runsTriage)).toEqual(['triage_nurse', 'clinical_lead']);
  });
});

describe('whose turn it is at the triage desk', () => {
  it('gives the turn to the person who may triage', () => {
    expect(at().nurse).toEqual({ title: 'Nurse', who: 'You, as triage nurse', status: 'Your turn', active: true });
    expect(at({ role: 'clinical_lead' }).nurse).toMatchObject({ title: 'Clinical lead', who: 'You' });
    expect(at().ai).toEqual({ status: 'Waits for the first choice', speaking: false });
  });

  it('asks for an answer to an open warning, and shows the AI speaking', () => {
    expect(at({ patient: warned }).nurse).toMatchObject({ status: 'Your turn: answer the AI', active: true });
    // Also when its authority was lowered since.
    for (const ai of [0, 1, 2, 3] as const) {
      expect(at({ ai, patient: warned }).ai).toEqual({ status: 'Speaking: argues for level 2', speaking: true });
    }
  });

  it('shows the AI speaking first in an alarm, to everybody', () => {
    for (const role of ['triage_nurse', 'viewer'] as const) {
      expect(at({ ai: 3, role, patient: alarmed }).ai).toEqual({ status: 'Alarm: speaks first', speaking: true });
    }
    expect(at({ ai: 3, patient: alarmed }).nurse).toMatchObject({ status: 'Your turn', active: true });
  });

  it('says how many more wait after a decision', () => {
    expect(at({ patient: null, decided: 2 }).nurse).toMatchObject({ status: 'Decided. 2 more wait for you', active: true });
    expect(at({ patient: null, decided: 1 }).nurse).toMatchObject({ status: 'Decided. 1 more waits for you', active: true });
    expect(at({ patient: null, decided: 0 }).nurse).toMatchObject({ status: 'Waiting for the next patient', active: false });
  });

  it('claims nobody at work whom it cannot know', () => {
    expect(at({ role: 'viewer', patient: warned }).nurse).toEqual({ title: 'Nurse', who: 'A person at the desk', status: 'Has to decide', active: true });
    expect(at({ mode: 'auto', running: false }).nurse).toMatchObject({ status: 'Paused', active: false });
  });

  it('shows the duty nurse as simulated, and the AI as checking afterwards', () => {
    const auto = at({ mode: 'auto' });
    expect(auto.nurse).toEqual({ title: 'Nurse', who: 'Duty nurse (simulated)', status: 'Working now', active: true });
    expect(auto.ai.status).toBe('Checks after the nurse');
    expect(auto.lastWord).toBe('Final word: the nurse, here simulated');
    expect(at().lastWord).toBe('Final word: a person');
  });

  it('waits, or is paused, when nobody is at the desk', () => {
    expect(at({ patient: null }).nurse).toMatchObject({ status: 'Waiting for the next patient', active: false });
    expect(at({ patient: null, running: false }).nurse).toMatchObject({ status: 'Paused', active: false });
  });

  it('says when the AI is off or silent, in both modes', () => {
    for (const mode of ['auto', 'manual'] as const) {
      expect(at({ mode, ai: 0 }).ai.status).toBe('Off');
      expect(at({ mode, ai: 1 }).ai.status).toBe('Reads silently');
    }
  });

  it('speaks to a screen reader only when it is the turn of this user', () => {
    expect(at().spoken).toBe('Patient P-1. Your turn: choose a level.');
    expect(at({ patient: warned }).spoken).toBe('Patient P-1. The AI argues for level 2. Your turn to answer.');
    expect(at({ ai: 3, patient: alarmed }).spoken).toBe('Patient P-1. AI alarm: Came unconscious. Your turn: choose a level.');
    for (const quiet of [{ mode: 'auto' }, { role: 'viewer' }, { patient: null }, { patient: null, decided: 1 }] as Partial<At>[]) {
      expect(at(quiet).spoken).toBe('');
    }
  });
});

describe('the three steps', () => {
  const states = (...args: Parameters<typeof stepsOf>) => stepsOf(...args).map((s) => [s.name, s.state]);

  it('never ticks an AI that says nothing', () => {
    expect(states(0, 3)).toEqual([['First choice', 'done'], ['AI is off', null], ['Final decision', 'now']]);
    expect(states(1, 4)).toEqual([['First choice', 'done'], ['AI is silent', null], ['Final decision', 'done']]);
    expect(states(null, 4)[1]).toEqual(['AI was off or silent', null]);
    // Nothing to wait for either: the choice is still on its way.
    expect(states(0, 2)[0]).toEqual(['First choice', 'now']);
  });

  it('ticks an AI that has checked', () => {
    expect(states(2, 1)).toEqual([['First choice', 'now'], ['AI checks', null], ['Final decision', null]]);
    expect(states(2, 2)[1]).toEqual(['AI checks', 'now']);
    expect(states(3, 3)[1]).toEqual(['AI checks', 'done']);
  });
});

describe('the words about the duty nurse', () => {
  it('names a share of warnings only when the AI speaks', () => {
    expect(dutyWords(0, 0.5)).toContain('The AI is off');
    expect(dutyWords(1, 0.5)).toContain('The AI is silent');
    expect(dutyWords(0, 0.5) + dutyWords(1, 0.5)).not.toContain('%');
    expect(dutyWords(2, 0.5)).toContain('accepts 50% of the AI’s warnings');
    expect(dutyWords(2, 0.5)).not.toContain('alarm');
    expect(dutyWords(3, 0.5)).toContain('always accepts an alarm');
  });
});

describe('the words about the clock', () => {
  it('says who has to act before it goes on', () => {
    expect(clockWords({ hold: true, holding: true }, true)).toBe('The clock waits for a decision.');
    expect(clockWords({ hold: true, holding: false }, true)).toBe('The clock runs until the next patient comes.');
    expect(clockWords({ hold: true, holding: false }, false)).toContain('Press Play');
    expect(clockWords({ hold: false, holding: false }, true)).toBe('The clock does not wait: after 30 minutes the duty nurse takes over.');
  });

  it('counts down to the duty nurse only when asked, and when there is a time', () => {
    expect(waitWords({ waitedMin: 3, dutyNurseInMin: 27 }, true)).toBe('waited 3 min, duty nurse in 27 min');
    expect(waitWords({ waitedMin: 3, dutyNurseInMin: 27 }, false)).toBe('waited 3 min');
    expect(waitWords({ waitedMin: 3, dutyNurseInMin: null }, true)).toBe('waited 3 min');
  });
});

describe('one patient on the page', () => {
  const patient: TriagePatient = {
    caseId: 1, code: 'P-1', age: 80, sex: 'F', ambulance: true, arrivedAt: '2026-04-05T08:00:00', waitedMin: 3, dutyNurseInMin: 27,
    complaints: ['Fainting'], conditions: 1, vitals: { resp: 28, spo2: 86, sbp: 92, pulse: 120, temp: 37, pain: null },
    nurseLevel: null, nurseBy: null, warning: null, alarm: null,
  };
  const wide: TriagePatient = { ...patient, nurseLevel: 4, nurseBy: 'triage_nurse', warning };
  const show = (over: Partial<Parameters<typeof Case>[0]> = {}) => renderToStaticMarkup(createElement(Case, {
    patient, ai: 2, role: 'triage_nurse', busy: false, sending: false, onLevel: () => {}, onAnswer: () => {}, ...over,
  }));

  it('says whose alarm it is, and that the level is still sealed', () => {
    const alarm = show({ ai: 3, patient: { ...patient, alarm: ['Came unconscious'] } });
    expect(alarm).toContain('AI alarm: Came unconscious');
    expect(alarm).toContain('The level the AI argues for is still sealed');
    expect(show()).not.toContain('alarm');
    const watching = renderToStaticMarkup(createElement(ReadOnlyCase, { patient: { ...patient, alarm: ['Came unconscious'] }, ai: 3, manual: true }));
    expect(watching).toContain('AI alarm: Came unconscious');
    expect(watching).toContain('Waits for the triage nurse or the clinical lead');
  });

  it('keeps an open warning and its buttons when the AI is switched off meanwhile', () => {
    const open = show({ ai: 0, patient: wide });
    expect(open).toContain('Accept: raise to level 2');
    expect(open).toContain('Keep level 4');
    expect(open).not.toContain('AI is off');
  });

  it('asks the nurse for a senior at a wide gap, and not the lead', () => {
    const tick = 'A senior nurse or doctor agrees';
    expect(show({ patient: wide })).toContain(tick);
    expect(show({ patient: wide, role: 'clinical_lead' })).not.toContain(tick);
    expect(show({ patient: { ...wide, nurseLevel: 3 } })).not.toContain(tick);
  });

  it('calls a level yours only when you chose it', () => {
    expect(show({ patient: wide })).toContain('Your choice');
    const other = show({ patient: wide, role: 'clinical_lead' });
    expect(other).toContain('First choice, by the triage nurse');
    expect(other).not.toContain('>You<');
    expect(chosenBy('triage_nurse', 'triage_nurse')).toBe('You');
    expect(chosenBy('triage_nurse', 'clinical_lead')).toBe('Triage nurse');
    const verdict = (chooser?: string) => verdictOf({ first: 4, final: 2, critical: true, outcome: 'died', ai: 'warned', chooser }).text;
    expect(verdict()).toMatch(/^You overlooked/);
    expect(verdict('Triage nurse')).toMatch(/^The triage nurse overlooked .* the warning you accepted/);
  });
});

describe('the words of the latest patients', () => {
  it('says what the AI said', () => {
    expect(aiSaid({ ai: null, answer: null })).toBe('Off or silent');
    expect(aiSaid({ ai: { state: 'quiet', level: null }, answer: null })).toBe('No warning');
    expect(aiSaid({ ai: { state: 'unsure', level: null }, answer: null })).toBe('Not sure');
    expect(aiSaid({ ai: { state: 'unreadable', level: null }, answer: null })).toBe('Could not read');
    expect(aiSaid({ ai: { state: 'warning', level: 2 }, answer: null })).toBe('Agreed');
    expect(aiSaid({ ai: { state: 'warning', level: 2 }, answer: 'rejected' })).toBe('Argued for level 2');
  });

  it('says what the person did, and marks only a level that the AI changed', () => {
    expect([answerWord('accepted'), answerWord('rejected'), answerWord(null)]).toEqual(['accepted', 'kept', '']);
    expect(raisedWords({ nurseLevel: 3, finalLevel: 2, answer: 'accepted' })).toBe('AI raised 3 to 2, accepted');
    expect(raisedWords({ nurseLevel: 3, finalLevel: 3, answer: 'rejected' })).toBeNull();
    expect(raisedWords({ nurseLevel: 2, finalLevel: 2, answer: null })).toBeNull();
  });
});

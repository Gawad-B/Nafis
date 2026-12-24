// The triage desk in the engine: who may do what, and what the merge must not change in the hospital.
import { describe, expect, it } from 'vitest';
import { HospitalEngine, TriageError } from '../src/core/engine';
import { DEFAULT_TRIAGE, DUTY_NURSE, WATCH, watchProblem } from '../src/core/triage/desk';
import type { TriageFacts } from '../src/core/triage/facts';
import type { Acuity, CareCase, EngineConfig, EngineEvent, TriageConfig, TriageNote } from '../src/shared/types';
import { studyVisits } from '../src/etl/study-visits';
import { flatRoster, randomCases, tinyModel, violations } from './helpers';

const model = tinyModel([
  { dept: 'ER', type: 'bay', beds: 6 }, { dept: 'MED', type: 'ward', beds: 4 }, { dept: 'MED', type: 'single', beds: 1 },
  { dept: 'SUR', type: 'ward', beds: 4 }, { dept: 'ICU', type: 'icu', beds: 1 }, { dept: 'ICU', type: 'icu', beds: 1 },
  { dept: 'SDU', type: 'ward', beds: 3 }, { dept: 'PSY', type: 'single', beds: 1 }, { dept: 'ISO', type: 'aiir', beds: 1 },
]);
const roster = flatRoster(model, 5);
const visits = studyVisits();
/** Random traffic of the engine tests, in which every patient brings the facts of a real visit. */
const cases: CareCase[] = randomCases(11, 500, 25).map((c, i) => {
  const v = visits[(i * 97) % visits.length];
  return { ...c, triage: { facts: v.facts, fold: v.fold, nurseKnown: v.nurse !== null, critical: v.critical, outcome: 'home' } };
});
const END = 60_000;
const config = (triage?: Partial<TriageConfig>): EngineConfig =>
  ({ policy: 'priority', mode: 'auto', cleaningMinutes: 60, ...(triage ? { triage: { ...DEFAULT_TRIAGE, ...triage } } : {}) });
const run = (triage?: Partial<TriageConfig>) => new HospitalEngine(model, cases, roster, config(triage)).advanceTo(END);
const notes = (events: EngineEvent[]) => events.flatMap((e) => (e.kind === 'triage' ? [{ t: e.t, caseId: e.caseId, note: e.note }] : []));
/** When each patient first saw a doctor. A later event of this kind moves somebody from the hallway to a bay. */
const roomed = (events: EngineEvent[]) =>
  new Map(events.flatMap((e) => (e.kind === 'ed_roomed' ? [[e.caseId, e.t] as const] : [])).reverse());

const calm: TriageFacts = {
  age: 30, ambulance: false, resp: 16, spo2: 98, sbp: 125, pulse: 75, temp: 36.8, pain: 2, conditions: 0, reasons: [1900],
};
const ill: TriageFacts = { ...calm, age: 80, ambulance: true, resp: 28, spo2: 86, sbp: 92, pulse: 120, conditions: 4, reasons: [1415] };
const collapsed: TriageFacts = { ...calm, reasons: [5840] };
const patient = (id: number, facts: TriageFacts, patch: Partial<CareCase> = {}): CareCase => ({
  id, arrivalMin: 10 * id, roomedMin: 10 * id + 60, edEndMin: 10 * id + 200, acuity: 3, sex: 'F', age: facts.age, isolation: 'none',
  needsVentilator: false, phases: [], triage: { facts, fold: 0, nurseKnown: true, critical: false, outcome: 'home' }, ...patch,
});
const desk = (list: CareCase[], triage: Partial<TriageConfig> = {}) =>
  new HospitalEngine(model, list, roster, config({ mode: 'manual', ...triage }));

describe('the hospital with a triage desk', () => {
  it('is the hospital of before, event for event, while the AI is off or silent', () => {
    const before = run();
    for (const ai of [0, 1] as const) {
      const after = run({ ai }).filter((e) => e.kind !== 'triage');
      expect(after).toEqual(before);
    }
  });

  it('breaks no rule of the hospital when warnings are accepted', () => {
    const events = run({ accept: 1 });
    expect(violations(model, cases, roster, events)).toEqual([]);
    expect(notes(events).some((n) => n.note.answer === 'accepted')).toBe(true);
  });

  it('triages everybody once, before or when they see a doctor, and never lowers the urgency', () => {
    const events = run({ accept: 1 });
    const all = notes(events);
    const seen = roomed(events);
    expect(all.map((n) => n.caseId).sort((a, b) => a - b)).toEqual(cases.map((c) => c.id));
    for (const { t, caseId, note } of all) {
      expect(note.finalLevel).toBeLessThanOrEqual(note.nurseLevel);
      expect(note.nurseLevel).toBe(cases[caseId - 1].acuity);
      expect(note.finalBy).toBe(DUTY_NURSE);
      expect(t).toBeLessThanOrEqual(seen.get(caseId)!);
    }
  });

  it('invents no doctor: what raised patients gain in waiting, others wait longer', () => {
    const [before, after] = [roomed(run({ accept: 0 })), roomed(run({ accept: 1 }))];
    const times = (m: Map<number, number>) => [...m.values()].sort((a, b) => a - b);
    expect(times(after)).toEqual(times(before));
    const raised = notes(run({ accept: 1 })).filter((n) => n.note.finalLevel < n.note.nurseLevel && n.note.finalLevel <= 2).map((n) => n.caseId);
    const change = (ids: number[]) => ids.reduce((sum, id) => sum + after.get(id)! - before.get(id)!, 0);
    expect(raised.length).toBeGreaterThan(10);
    expect(change(raised)).toBeLessThan(0);
    expect(change(raised.filter((id) => after.get(id)! > before.get(id)!))).toBe(0);
  });

  it('accepts about as many warnings as the setting says, and the same ones every time', () => {
    const share = (accept: number) => {
      const answered = notes(run({ accept })).filter((n) => n.note.answer !== null);
      return answered.filter((n) => n.note.answer === 'accepted').length / answered.length;
    };
    expect(share(0)).toBe(0);
    expect(share(0.5)).toBeGreaterThan(0.25);
    expect(share(0.5)).toBeLessThan(0.75);
    expect(share(1)).toBe(1);
    expect(run({ accept: 0.5 })).toEqual(run({ accept: 0.5 }));
  });

  it('goes on after a save as if nothing had been', () => {
    const whole = new HospitalEngine(model, cases, roster, config({}));
    const first = new HospitalEngine(model, cases, roster, config({}));
    const events = first.advanceTo(3000);
    const second = HospitalEngine.restore(model, cases, roster, JSON.parse(JSON.stringify(first.snapshot())));
    expect([...events, ...second.advanceTo(END)]).toEqual(whole.advanceTo(END));
  });
});

describe('a person at the desk', () => {
  it('sees nothing of the AI before choosing a level, and then only a warning', () => {
    const e = desk([patient(1, ill), patient(2, calm)]);
    e.advanceTo(20);
    expect(e.triageQueue().map((t) => [t.caseId, t.reading, t.alarm])).toEqual([[1, null, null], [2, null, null]]);
    expect(e.commitLevel(1, 3, 'triage_nurse')).toEqual([]);
    expect(e.triageQueue()[0]).toMatchObject({ caseId: 1, nurseLevel: 3, reading: { state: 'warning', level: 2 } });
    // Nothing to argue about: the level is final at once.
    expect(notes(e.commitLevel(2, 4, 'triage_nurse'))).toMatchObject([{ caseId: 2, note: { finalLevel: 4, answer: null, ai: { state: 'quiet' } } }]);
  });

  it('decides: a warning only counts when it is accepted', () => {
    const answer = (accept: boolean) => {
      const e = desk([patient(1, ill)]);
      e.advanceTo(15);
      e.commitLevel(1, 3, 'triage_nurse');
      return notes(e.answerWarning(1, { accept, by: 'triage_nurse', reason: accept ? null : 'known condition', senior: false }))[0].note;
    };
    expect(answer(true)).toMatchObject({ nurseLevel: 3, finalLevel: 2, answer: 'accepted', finalBy: 'triage_nurse' } satisfies Partial<TriageNote>);
    expect(answer(false)).toMatchObject({ nurseLevel: 3, finalLevel: 3, answer: 'rejected', reason: 'known condition' });
  });

  it('needs a reason to turn a warning down, and a senior when the gap is two levels', () => {
    const e = desk([patient(1, ill)]);
    e.advanceTo(15);
    e.commitLevel(1, 4, 'triage_nurse');
    const no = { accept: false, by: 'triage_nurse', reason: null as string | null, senior: false };
    expect(() => e.answerWarning(1, no)).toThrow(TriageError);
    expect(() => e.answerWarning(1, { ...no, reason: 'walks and talks' })).toThrow(/senior/);
    expect(notes(e.answerWarning(1, { ...no, reason: 'walks and talks', senior: true }))[0].note).toMatchObject({ finalLevel: 4, senior: true });
  });

  it('cannot choose twice, change a final level, or answer where there is no warning', () => {
    const e = desk([patient(1, ill), patient(2, calm)]);
    e.advanceTo(20);
    e.commitLevel(1, 3, 'triage_nurse');
    expect(() => e.commitLevel(1, 2, 'triage_nurse')).toThrow(TriageError);
    expect(() => e.answerWarning(2, { accept: true, by: 'triage_nurse', reason: null, senior: false })).toThrow(TriageError);
    e.commitLevel(2, 4, 'triage_nurse');
    expect(() => e.commitLevel(2, 2, 'triage_nurse')).toThrow(TriageError);
  });

  it('is relieved by the duty nurse after half an hour, and a warning left open is written down as unanswered', () => {
    const early = { roomedMin: 12 };
    const e = desk([patient(1, ill, early), patient(2, calm)]);
    e.advanceTo(15);
    e.commitLevel(1, 3, 'triage_nurse');
    expect(notes(e.advanceTo(39))).toEqual([]);
    expect(notes(e.advanceTo(40))).toMatchObject([{ t: 40, caseId: 1, note: { answer: 'unanswered', nurseBy: 'triage_nurse', finalLevel: 3, finalBy: DUTY_NURSE } }]);
    // Whose turn with the doctor is later may wait until then.
    expect(notes(e.advanceTo(300))).toMatchObject([{ t: 80, caseId: 2, note: { nurseBy: DUTY_NURSE } }]);
  });

  it('leaves everybody who waits to the duty nurse when they go', () => {
    const e = desk([patient(1, calm), patient(2, calm)]);
    e.advanceTo(20);
    expect(notes(e.setTriage({ mode: 'auto' }))).toHaveLength(2);
    expect(e.triageQueue()).toEqual([]);
  });

  it('sends the next free doctor to the patient who was raised', () => {
    const list = [patient(1, calm, { roomedMin: 50 }), patient(2, ill, { roomedMin: 90 })];
    const seen = (accept: number) => roomed(new HospitalEngine(model, list, roster, config({ accept })).advanceTo(1000));
    expect(seen(0)).toEqual(new Map([[1, 50], [2, 90]]));
    expect(seen(1)).toEqual(new Map([[2, 50], [1, 90]]));
  });
});

describe('the authority of the AI', () => {
  it('shows nothing at level 1 and announces a collapse before the nurse chooses at level 3', () => {
    const silent = desk([patient(1, ill)], { ai: 1 });
    silent.advanceTo(12);
    const [done] = notes(silent.commitLevel(1, 4, 'triage_nurse'));
    expect(done.note).toMatchObject({ finalLevel: 4, answer: null, ai: { state: 'warning', shown: false } });

    const loud = desk([patient(1, collapsed), patient(2, calm)], { ai: 3 });
    loud.advanceTo(20);
    expect(loud.triageQueue().map((t) => t.alarm !== null)).toEqual([true, false]);
    // Without a person the duty nurse sees such a patient at once.
    const auto = new HospitalEngine(model, [patient(1, collapsed)], roster, config({ ai: 3, accept: 0 }));
    expect(notes(auto.advanceTo(60))).toMatchObject([{ t: 10, note: { finalLevel: 1, answer: 'accepted' } }]);
  });

  it('is given back one step at a time and taken away at once', () => {
    const e = desk([], { ai: 0 });
    expect(() => e.setAuthority(2, 'clinical_lead', 'why not')).toThrow(/one step/);
    e.setAuthority(1, 'clinical_lead', 'silent trial');
    e.setAuthority(2, 'clinical_lead', 'good results');
    e.setAuthority(3, 'clinical_lead', 'good results');
    expect(e.setAuthority(0, 'clinical_lead', 'maintenance')).toMatchObject([{ kind: 'ai', from: 3, to: 0 }]);
    // Other settings cannot smuggle authority in.
    e.setTriage({ accept: 1, ai: 3 } as Partial<TriageConfig>);
    expect(e.config.triage).toMatchObject({ ai: 0, accept: 1 });
  });

  it.each([1, 0] as const)('keeps a warning open that a person has seen, when the authority falls to %i', (to) => {
    const open = () => {
      const e = desk([patient(1, ill, { roomedMin: 12 }), patient(2, ill)]);
      e.advanceTo(20);
      e.commitLevel(1, 4, 'triage_nurse');
      e.setAuthority(to, 'clinical_lead', 'maintenance');
      return e;
    };
    expect(open().triageQueue()[0]).toMatchObject({ caseId: 1, nurseLevel: 4, reading: { state: 'warning', level: 2 } });
    const shown = { ai: { level: 2, shown: true } };
    expect(notes(open().answerWarning(1, { accept: true, by: 'triage_nurse', reason: null, senior: false }))[0].note)
      .toMatchObject({ ...shown, answer: 'accepted', finalLevel: 2 });
    expect(notes(open().answerWarning(1, { accept: false, by: 'triage_nurse', reason: 'known condition', senior: true }))[0].note)
      .toMatchObject({ ...shown, answer: 'rejected', finalLevel: 4 });
    expect(notes(open().advanceTo(40))[0].note).toMatchObject({ ...shown, answer: 'unanswered', finalLevel: 4 });
    // The lower authority holds from the next patient on.
    expect(notes(open().commitLevel(2, 4, 'triage_nurse'))[0].note).toMatchObject({ answer: null, finalLevel: 4 });
  });

  it.each([1, 0] as const)('keeps it open through a save as well, with the authority at %i', (to) => {
    const loaded = () => {
      const e = desk([patient(1, ill)]);
      e.advanceTo(12);
      e.commitLevel(1, 4, 'triage_nurse');
      e.setAuthority(to, 'clinical_lead', 'maintenance');
      return HospitalEngine.restore(model, [patient(1, ill)], roster, JSON.parse(JSON.stringify(e.snapshot())));
    };
    expect(loaded().triageQueue()).toMatchObject([{ caseId: 1, nurseLevel: 4, reading: { state: 'warning', level: 2 } }]);
    const shown = { ai: { level: 2, shown: true } };
    expect(notes(loaded().answerWarning(1, { accept: true, by: 'triage_nurse', reason: null, senior: false }))[0].note)
      .toMatchObject({ ...shown, answer: 'accepted', finalLevel: 2 });
    expect(notes(loaded().answerWarning(1, { accept: false, by: 'triage_nurse', reason: 'known condition', senior: true }))[0].note)
      .toMatchObject({ ...shown, answer: 'rejected', finalLevel: 4 });
  });

  it('keeps a seen warning open when the watch silences the AI', () => {
    const e = desk([patient(1, ill), ...[2, 3, 4, 5].map((id) => patient(id, calm))]);
    e.advanceTo(12);
    e.commitLevel(1, 3, 'triage_nurse');
    e.setTriage({ fault: 'thermometer' });
    for (const id of [2, 3, 4, 5]) {
      e.advanceTo(10 * id);
      e.commitLevel(id, 4, 'triage_nurse');
    }
    expect(e.config.triage!.ai).toBe(1);
    expect(e.triageQueue()).toMatchObject([{ caseId: 1, reading: { level: 2 } }]);
  });

  it('drops an alarm nobody has answered when the authority falls', () => {
    const e = desk([patient(1, collapsed)], { ai: 3 });
    e.advanceTo(12);
    e.setAuthority(1, 'clinical_lead', 'maintenance');
    expect(e.triageQueue()).toMatchObject([{ alarm: null, reading: null }]);
  });

  it.each([['oximeter', 900], ['thermometer', 30], ['dead', 260]] as const)('is taken away by the watch when the %s fails', (fault, within) => {
    const many: CareCase[] = Array.from({ length: 3000 }, (_, i) => {
      const v = visits[(i * 211) % visits.length];
      return patient(i + 1, v.facts, { triage: { facts: v.facts, fold: v.fold, nurseKnown: true, critical: false, outcome: 'home' } });
    });
    const e = new HospitalEngine(model, many, roster, config({}));
    // Two hundred patients with a healthy AI: nothing happens.
    expect(e.advanceTo(2000).some((x) => x.kind === 'ai')).toBe(false);
    e.setTriage({ fault });
    const change = e.advanceTo(31_000).find((x) => x.kind === 'ai');
    expect(change).toMatchObject({ from: 2, to: 1, by: 'watch' });
    expect((change!.t - 2000) / 10).toBeLessThan(within);
    // Triage goes on without it.
    expect(notes(e.advanceTo(31_500)).every((n) => n.note.answer === null)).toBe(true);
  });

  it('is not questioned before there are enough patients', () => {
    const ok = { warned: true, impossible: false };
    expect(watchProblem(Array(WATCH.window - 1).fill(ok))).toBeNull();
    expect(watchProblem(Array(WATCH.window).fill(ok))).toMatch(/Warned about 120/);
    expect(watchProblem(Array(WATCH.window).fill({ ...ok, warned: false }))).toMatch(/No warning/);
    expect(watchProblem(Array(4).fill({ warned: false, impossible: true }))).toMatch(/Impossible values in 4 of the last 4/);
  });
});

it('refuses settings that make no sense', () => {
  for (const bad of [{ ai: 4 }, { accept: 1.2 }, { fault: 'fire' }, { mode: 'robot' }]) {
    expect(() => new HospitalEngine(model, [], roster, config(bad as unknown as Partial<TriageConfig>))).toThrow();
  }
  const level: Acuity = new HospitalEngine(model, [patient(1, calm)], roster, config({})).level(1);
  expect(level).toBe(3);
});

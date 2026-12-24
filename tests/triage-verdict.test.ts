import { describe, expect, it } from 'vitest';
import type { Acuity } from '../src/shared/types';
import { verdictOf } from '../src/web/pages/triage/parts';

type Case = Parameters<typeof verdictOf>[0];
const say = (final: number, outcome: Case['outcome'], ai: Case['ai'] = null, first = final) =>
  verdictOf({ first: first as Acuity, final: final as Acuity, critical: outcome === 'died' || outcome === 'intensive_care', outcome, ai });

describe('the sentence after a triage decision', () => {
  it('never praises level 4 or 5 for a patient who was admitted', () => {
    for (const level of [4, 5]) for (const ai of ['warned', 'quiet', null] as const) {
      const v = say(level, 'admitted', ai);
      expect(v.tone).toBe('bad');
      expect(v.text).toContain(`level ${level} was too low`);
    }
  });

  it('praises a refused warning only when the patient went home', () => {
    expect(say(3, 'home', 'warned')).toEqual({ tone: 'good', text: 'You were right to turn this warning down.' });
    expect(say(3, 'admitted', 'warned').tone).toBe('even');
    expect(say(3, 'intensive_care', 'warned').tone).toBe('bad');
  });

  it('tells a critical patient found alone from one found with the AI', () => {
    expect(say(2, 'died').text).toContain('on your own');
    expect(say(2, 'died', 'warned', 4).text).toContain('the warning you accepted');
    expect(say(3, 'died', 'quiet').text).toContain('neither you nor the AI');
  });

  it('counts the cost of calling a healthy patient urgent', () => {
    expect(say(2, 'home').tone).toBe('bad');
    expect(say(2, 'admitted').tone).toBe('even');
  });
});

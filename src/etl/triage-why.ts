// npm run triage:why
// The study of triage found that critical patients as a whole wait longer for a bed when every warning is accepted.
// This looks for the reason, after the fact: is it the false alarms, or who gets the intensive care bed first?
import { buildHospital } from '../core/building';
import { BASE_ARRIVALS_PER_DAY, generateCases } from '../core/cases';
import { HospitalEngine } from '../core/engine';
import { pairedDiff } from '../core/experiment';
import { deriveSeed } from '../core/rng';
import { makeRoster } from '../core/roster';
import { aiReading } from '../core/triage/desk';
import { measureTriage } from '../core/triage/study';
import { loadStudyInput } from '../db/load';
import { pool, tx } from '../db/pool';
import type { CareCase } from '../shared/types';

const REPLICATES = 120;
const DAY = 1440;
const [from, to] = [14 * DAY, 42 * DAY];
const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

try {
  const input = await tx(loadStudyInput);
  const model = buildHospital();
  const waits = { nurse: [] as number[], all: [] as number[], onlyTrue: [] as number[] };
  const stays: Record<string, { days: number[]; visits: Set<number> }> = {};
  for (let r = 0; r < REPLICATES; r++) {
    const seed = deriveSeed(412, `triage${r}`);
    const generated = generateCases(input.visits, { days: 42, perDay: BASE_ARRIVALS_PER_DAY, seed, icuShare: input.icuShare });
    const cases = generated.map((g): CareCase => ({ ...g.case, triage: input.triage.get(g.sourceId) }));
    const roster = makeRoster({ days: 42, seed, model });
    const wait = (list: CareCase[], ai: 0 | 2): number => {
      const engine = new HospitalEngine(model, list, roster, {
        policy: 'priority', mode: 'auto', cleaningMinutes: 60, triage: { mode: 'auto', fault: null, ai, accept: 1 },
      });
      return measureTriage(cases, engine.advanceTo(to - 1), from, to).bedCriticalMin;
    };
    waits.nurse.push(wait(cases, 0));
    waits.all.push(wait(cases, 2));
    // The AI never sees anybody who turns out not to be critical, so it cannot raise a false alarm.
    waits.onlyTrue.push(wait(cases.map((c) => (c.triage && !c.triage.critical ? { ...c, triage: undefined } : c)), 2));
    cases.forEach((c, i) => {
      if (!c.triage?.nurseKnown || !c.triage.critical || c.phases[0]?.unit !== 'ICU') return;
      const group = c.acuity <= 2 ? 'found by the nurse' : aiReading(c, null)!.level !== null ? 'caught by the AI' : 'missed by both';
      const s = (stays[group] ??= { days: [], visits: new Set() });
      s.days.push(c.phases[0].minutes / DAY);
      s.visits.add(generated[i].sourceId);
    });
  }
  const hours = (arm: keyof typeof waits, than: keyof typeof waits): string => {
    const d = pairedDiff(waits[arm], waits[than]);
    return `${(d.mean / 60).toFixed(1)} h (${(d.lo / 60).toFixed(1)} to ${(d.hi / 60).toFixed(1)})`;
  };
  console.log(`Wait of critical patients for a bed, ${REPLICATES} hospitals. Nurse alone: ${(mean(waits.nurse) / 60).toFixed(1)} h.`);
  console.log(`  every warning accepted:           ${hours('all', 'nurse')}`);
  console.log(`  the same without any false alarm: ${hours('onlyTrue', 'nurse')}`);
  console.log(`  what the false alarms add:        ${hours('all', 'onlyTrue')}`);
  console.log('Days in intensive care, first stay:');
  for (const [group, s] of Object.entries(stays)) console.log(`  ${group.padEnd(20)} ${mean(s.days).toFixed(2)}  (${s.visits.size} real visits behind it)`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}

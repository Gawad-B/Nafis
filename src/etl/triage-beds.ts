// npm run triage:beds [-- --replicates 200]
// Triage changes who gets an intensive care bed, not how many there are. What would one or two more beds do, with the
// nurse alone and with every warning accepted? Exploratory: run after the results of the study were known.
// The same patients and seeds as the study. Reads the database and writes nothing.
import { buildHospital } from '../core/building';
import { BASE_ARRIVALS_PER_DAY, generateCases } from '../core/cases';
import { HospitalEngine } from '../core/engine';
import { pairedDiff } from '../core/experiment';
import { deriveSeed } from '../core/rng';
import { makeRoster } from '../core/roster';
import { measureTriage } from '../core/triage/study';
import { loadStudyInput } from '../db/load';
import { pool, tx } from '../db/pool';
import type { CareCase, HospitalModel } from '../shared/types';

const DAY = 1440;
const [from, to] = [14 * DAY, 42 * DAY];
const at = process.argv.indexOf('--replicates');
const replicates = at > 0 ? Number(process.argv[at + 1]) : 200;
const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

/** The hospital with more single intensive care rooms. The roster adds nurses at the unit's ratio. */
function withBeds(extra: number): HospitalModel {
  const model = structuredClone(buildHospital());
  const bed = model.beds.find((b) => b.dept === 'ICU')!;
  const room = model.rooms.find((r) => r.id === bed.roomId)!;
  for (let i = 1; i <= extra; i++) {
    const roomId = Math.max(...model.rooms.map((r) => r.id)) + 1;
    model.rooms.push({ ...room, id: roomId, code: `ICU-X${i}` });
    model.beds.push({ ...bed, id: Math.max(...model.beds.map((b) => b.id)) + 1, code: `ICU-X${i}-1`, roomId });
  }
  return model;
}

try {
  const input = await tx(loadStudyInput);
  const hospitals = [0, 1, 2].map((extra) => ({ extra, model: withBeds(extra) }));
  const wait: Record<string, { all: number[]; caught: number[]; doctor: number[] }> = {};
  for (let r = 0; r < replicates; r++) {
    const seed = deriveSeed(412, `triage${r}`);
    const cases = generateCases(input.visits, { days: 42, perDay: BASE_ARRIVALS_PER_DAY, seed, icuShare: input.icuShare })
      .map((g): CareCase => ({ ...g.case, triage: input.triage.get(g.sourceId) }));
    for (const { extra, model } of hospitals) {
      const roster = makeRoster({ days: 42, seed, model });
      for (const ai of [0, 2] as const) {
        const engine = new HospitalEngine(model, cases, roster, {
          policy: 'priority', mode: 'auto', cleaningMinutes: 60, triage: { mode: 'auto', fault: null, ai, accept: 1 },
        });
        const m = measureTriage(cases, engine.advanceTo(to - 1), from, to);
        const w = (wait[`${extra}:${ai}`] ??= { all: [], caught: [], doctor: [] });
        w.all.push(m.bedCriticalMin); w.caught.push(m.bedCaughtMin); w.doctor.push(m.doctorCaughtMin);
      }
    }
  }
  console.log(`Wait of critical patients for a bed in hours, ${replicates} hospitals. In brackets: change against today, 10 beds and the nurse alone.`);
  for (const { extra } of hospitals) for (const ai of [0, 2]) {
    const w = wait[`${extra}:${ai}`];
    const d = pairedDiff(w.all, wait['0:0'].all);
    console.log(`  ${10 + extra} beds, ${ai ? 'warnings accepted' : 'nurse alone      '}  ${(mean(w.all) / 60).toFixed(1)}  (${(d.mean / 60).toFixed(1)}; ${(d.lo / 60).toFixed(1)} to ${(d.hi / 60).toFixed(1)})`
      + `   caught by the AI: ${(mean(w.caught) / 60).toFixed(1)}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}

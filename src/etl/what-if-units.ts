// npx tsx src/etl/what-if-units.ts: how much of the isolation and intensive-care wait comes from the table of allowed units?
// Exploratory, run after the main results were known. Same patients and rosters as the stored experiment at demand 1 (seed 412),
// priority method. Reads the database and writes nothing.
import { buildHospital } from '../core/building';
import { BASE_ARRIVALS_PER_DAY, generateCases } from '../core/cases';
import { HospitalEngine } from '../core/engine';
import { measure, pairedDiff } from '../core/experiment';
import { deriveSeed } from '../core/rng';
import { makeRoster } from '../core/roster';
import { UNIT_OPTIONS } from '../core/units';
import { loadIcuShare, loadPreparedVisits } from '../db/load';
import { pool, tx } from '../db/pool';

const base = structuredClone(UNIT_OPTIONS);
const variants = {
  asIs: base,
  isoClosedToWards: { ...base, MED: ['MED', 'SDU', 'SUR'], SUR: ['SUR', 'MED', 'SDU'] },
  alsoSduNotIcu: { ...base, MED: ['MED', 'SDU', 'SUR'], SUR: ['SUR', 'MED', 'SDU'], SDU: ['SDU', 'ISO'] },
} as Record<string, typeof base>;
const input = await tx(async (c) => ({ visits: await loadPreparedVisits(c), icuShare: await loadIcuShare(c) }));
const model = buildHospital();
const [from, to] = [14 * 1440, 42 * 1440];
const out: Record<string, Record<string, number[]>> = {};
for (const name of Object.keys(variants)) out[name] = { iso: [], icu: [], urgent: [], all: [] };
for (let r = 0; r < 30; r++) {
  const seed = deriveSeed(412, `rep${r}`);
  const cases = generateCases(input.visits, { days: 42, perDay: BASE_ARRIVALS_PER_DAY, seed, icuShare: input.icuShare }).map((g) => g.case);
  const roster = makeRoster({ days: 42, seed, model });
  for (const [name, table] of Object.entries(variants)) {
    Object.assign(UNIT_OPTIONS, structuredClone(table));
    const events = new HospitalEngine(model, cases, roster, { policy: 'priority', mode: 'auto', cleaningMinutes: 60 }).advanceTo(to - 1);
    const m = measure(model, cases, roster, events, from, to);
    out[name].urgent.push(m.urgentWaitMin); out[name].all.push(m.meanWaitMin);
    const placed = new Map(events.flatMap((e) => (e.kind === 'assign' ? [[e.requestId, e.waitMin] as const] : [])));
    for (const unit of ['ISO', 'ICU'] as const) {
      const w = events.flatMap((e) => (e.kind === 'request' && e.request.unit === unit && e.request.fromDept === 'ER' && e.t >= from
        ? [placed.get(e.request.id) ?? to - e.t] : []));
      out[name][unit === 'ISO' ? 'iso' : 'icu'].push(w.length ? w.reduce((a, b) => a + b, 0) / w.length : NaN);
    }
  }
}
for (const [name, m] of Object.entries(out)) for (const [k, v] of Object.entries(m)) {
  const ok = v.map((x, i) => !Number.isNaN(x) && !Number.isNaN(out.asIs[k][i]));
  const a = v.filter((_, i) => ok[i]); const b = out.asIs[k].filter((_, i) => ok[i]);
  const d = pairedDiff(a, b);
  console.log(name, k, 'n', a.length, 'mean', (a.reduce((x, y) => x + y, 0) / a.length).toFixed(0), 'diff', d.mean.toFixed(0), `(${d.lo.toFixed(0)} to ${d.hi.toFixed(0)})`);
}
await pool.end();

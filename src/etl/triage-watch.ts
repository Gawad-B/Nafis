// npm run triage:watch
// How good is the watch that silences a broken AI? Real visits arrive in random order at the pace of this hospital.
// Healthy AI: how often is it silenced for nothing? Broken AI: after how many patients is it silenced?
import { BASE_ARRIVALS_PER_DAY } from '../core/cases';
import { makeRng } from '../core/rng';
import { aiReading, WATCH, WATCH_LIMIT, watchEntry, watchProblem, type WatchEntry } from '../core/triage/desk';
import type { AiFault, CareCase } from '../shared/types';
import { studyVisits } from './study-visits';

const visits = studyVisits();
const read = (fault: AiFault | null): WatchEntry[] =>
  visits.map(({ facts, fold }) => watchEntry(aiReading({ triage: { facts, fold } } as CareCase, fault)!));
const FAULTS: AiFault[] = ['oximeter', 'cuff', 'thermometer', 'dead'];
const healthy = read(null);
const share = (feed: WatchEntry[], k: keyof WatchEntry) => `${(100 * feed.filter((r) => r[k]).length / feed.length).toFixed(1)}%`;

/** Patients until the watch acts, or null within `most`. A fault begins after a full window of healthy readings. */
function run(feed: WatchEntry[], seed: number, most: number): number | null {
  const rng = makeRng(seed);
  let last = Array.from({ length: WATCH.window }, () => healthy[rng.int(healthy.length)]);
  for (let i = 1; i <= most; i++) {
    last = [...last.slice(1), feed[rng.int(feed.length)]];
    if (watchProblem(last) !== null) return i;
  }
  return null;
}

const YEAR = 365 * BASE_ARRIVALS_PER_DAY;
let patients = 0;
let alarms = 0;
for (let i = 0; i < 40; i++) {
  const at = run(healthy, i + 1, 2 * YEAR);
  patients += at ?? 2 * YEAR;
  alarms += Number(at !== null);
}
console.log(`The AI warns about ${share(healthy, 'warned')} of patients; the limit is ${(100 * WATCH_LIMIT).toFixed(1)}% of ${WATCH.window}.`);
console.log(`Healthy AI: silenced for nothing ${(alarms / (patients / YEAR)).toFixed(2)} times a year (${alarms} times in ${(patients / YEAR).toFixed(0)} simulated years).`);
console.table(Object.fromEntries(FAULTS.map((fault) => {
  const feed = read(fault);
  const d = Array.from({ length: 300 }, (_, i) => run(feed, 1000 + i, YEAR) ?? Infinity).sort((a, b) => a - b);
  const days = (n: number) => `${n} patients, ${(n / BASE_ARRIVALS_PER_DAY).toFixed(1)} days`;
  return [fault, {
    warned: share(feed, 'warned'), 'impossible value': share(feed, 'impossible'), 'half noticed after': days(d[150]), '95% noticed after': days(d[285]),
  }];
})));

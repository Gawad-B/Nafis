// Turns real emergency visits into a timeline of arrivals for the virtual hospital.
import type { Acuity, CareCase, CasePhase, Sex } from '../shared/types';
import { deriveSeed, makeRng } from './rng';
import type { Rng } from './rng';
import { careUnitFor, homeUnit, isolationFor, stepDownUnit } from './units';

export const BASE_ARRIVALS_PER_DAY = 121;

export interface SourceVisit {
  id: number;
  /** 0 = Sunday, as in time.weekday. */
  weekday: number;
  arrivalMinute: number | null;
  waitMin: number | null;
  lovMin: number | null;
  boardedMin: number | null;
  losDays: number | null;
  acuity: Acuity | null;
  age: number;
  sex: Sex;
  admitted: boolean;
  admitUnit: number | null;
  diagnosis: string | null;
  ventilator: boolean;
  weight: number;
}

export interface PreparedVisit extends SourceVisit {
  waitMin: number; lovMin: number; boardedMin: number; losDays: number; acuity: Acuity;
  imputed: { wait: boolean; lov: boolean; boarded: boolean; los: boolean; acuity: boolean };
}

export interface GeneratedCase { case: CareCase; sourceId: number }

const ageBand = (age: number): number => (age < 45 ? 0 : age < 65 ? 1 : 2);
const groupKey = (v: SourceVisit): string => `${v.admitted}:${ageBand(v.age)}`;

/**
 * Drops children and fills gaps by hot-deck: copy the value of a random real patient
 * with the same admitted flag and age band. Every filled value is flagged.
 */
export function prepareVisits(rows: SourceVisit[], seed: number): PreparedVisit[] {
  const rng = makeRng(deriveSeed(seed, 'impute'));
  const adults = rows.filter((v) => v.age >= 16);

  const filler = <K extends 'waitMin' | 'lovMin' | 'boardedMin' | 'losDays' | 'acuity'>(field: K) => {
    const donors = new Map<string, NonNullable<SourceVisit[K]>[]>();
    for (const v of adults) {
      const value = v[field];
      if (value === null) continue;
      const list = donors.get(groupKey(v));
      if (list) list.push(value as NonNullable<SourceVisit[K]>);
      else donors.set(groupKey(v), [value as NonNullable<SourceVisit[K]>]);
    }
    return (v: SourceVisit, fallback: NonNullable<SourceVisit[K]>): [NonNullable<SourceVisit[K]>, boolean] => {
      const own = v[field];
      if (own !== null) return [own as NonNullable<SourceVisit[K]>, false];
      const list = donors.get(groupKey(v));
      return [list ? rng.pick(list) : fallback, true];
    };
  };

  const wait = filler('waitMin');
  const lov = filler('lovMin');
  const boarded = filler('boardedMin');
  const los = filler('losDays');
  const acuity = filler('acuity');

  return adults.map((v) => {
    const [waitMin, iWait] = wait(v, 0);
    const [lovMin, iLov] = lov(v, 0);
    // Boarding and ward stay do not exist for people who went home: zero, not "imputed".
    const [boardedMin, iBoarded] = v.admitted ? boarded(v, 0) : [v.boardedMin ?? 0, false];
    const [losDays, iLos] = v.admitted ? los(v, 1) : [v.losDays ?? 0, false];
    const [level, iAcuity] = acuity(v, 3);
    return {
      ...v, waitMin, lovMin, boardedMin, losDays, acuity: level,
      imputed: { wait: iWait, lov: iLov, boarded: iBoarded, los: iLos, acuity: iAcuity },
    };
  });
}

// Visits of one arrival hour with running weight totals, for weighted drawing.
interface Pool { visits: PreparedVisit[]; cumulative: number[]; total: number }
interface Sampler { hours: Pool[]; weekdayFactor: number[]; total: number }

// Built once per visits array: experiments generate many runs from the same data.
const samplers = new WeakMap<PreparedVisit[], Sampler>();

function samplerFor(visits: PreparedVisit[]): Sampler {
  const cached = samplers.get(visits);
  if (cached) return cached;
  const hours: Pool[] = Array.from({ length: 24 }, () => ({ visits: [], cumulative: [], total: 0 }));
  const days = new Array<number>(7).fill(0);
  let total = 0;
  for (const v of visits) {
    if (v.arrivalMinute === null) continue;
    const pool = hours[Math.floor(v.arrivalMinute / 60) % 24];
    pool.total += v.weight;
    pool.visits.push(v);
    pool.cumulative.push(pool.total);
    days[v.weekday] += v.weight;
    total += v.weight;
  }
  // Factors average 1 over a week, so perDay stays the daily mean.
  const sampler = { hours, weekdayFactor: days.map((w) => (7 * w) / total), total };
  samplers.set(visits, sampler);
  return sampler;
}

// Binary search for the first running total above a random point.
function draw(pool: Pool, rng: Rng): PreparedVisit {
  const point = rng.next() * pool.total;
  let lo = 0;
  let hi = pool.visits.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pool.cumulative[mid] > point) hi = mid;
    else lo = mid + 1;
  }
  return pool.visits[lo];
}

function toCase(id: number, arrivalMin: number, v: PreparedVisit, icuShare: number, rng: Rng): CareCase {
  const wait = Math.round(v.waitMin);
  const lov = Math.round(v.lovMin);
  const isolation = isolationFor(v.diagnosis);
  let edEndMin = arrivalMin + lov;
  const phases: CasePhase[] = [];

  if (v.admitted) {
    // The bed is requested when the real boarding started, but not before a provider saw them.
    edEndMin = arrivalMin + Math.max(wait + 15, lov - Math.round(v.boardedMin));
    // The source gives whole days, so spread the hours within half a day.
    const stay = Math.max(360, Math.round(v.losDays * 1440) + rng.int(1441) - 720);
    const unit = careUnitFor(v.admitUnit, v.diagnosis);
    if (unit === 'ICU') {
      const icu = Math.round(stay * icuShare);
      phases.push(
        { unit: homeUnit('ICU', isolation), minutes: icu },
        { unit: homeUnit(stepDownUnit(v.diagnosis), isolation), minutes: stay - icu },
      );
    } else {
      phases.push({ unit: homeUnit(unit, isolation), minutes: stay });
    }
  }

  return {
    id, arrivalMin, edEndMin, phases, isolation,
    roomedMin: Math.min(arrivalMin + wait, edEndMin),
    acuity: v.acuity, sex: v.sex, age: v.age, needsVentilator: v.ventilator,
  };
}

/** Poisson arrivals that follow the survey-weighted hour and weekday profile. */
export function generateCases(
  visits: PreparedVisit[],
  o: { days: number; perDay: number; seed: number; icuShare: number },
): GeneratedCase[] {
  const rng = makeRng(deriveSeed(o.seed, 'cases'));
  const { hours, weekdayFactor, total } = samplerFor(visits);
  const out: GeneratedCase[] = [];
  for (let day = 0; day < o.days; day++) {
    // Day 0 is a Sunday.
    const perDay = o.perDay * weekdayFactor[day % 7];
    for (let hour = 0; hour < 24; hour++) {
      const pool = hours[hour];
      const rate = (perDay * pool.total) / total; // arrivals expected in this hour
      if (!(rate > 0)) continue;
      // Exponential gaps between arrivals give a Poisson count.
      for (let t = rng.exp(60 / rate); t < 60; t += rng.exp(60 / rate)) {
        const visit = draw(pool, rng);
        const arrival = day * 1440 + hour * 60 + Math.floor(t);
        out.push({ sourceId: visit.id, case: toCase(out.length + 1, arrival, visit, o.icuShare, rng) });
      }
    }
  }
  return out;
}

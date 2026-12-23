// Dashboard numbers. Hourly occupancy and the waits per day come from the warehouse (schema dw). Figures that also count
// the patients still waiting come from ops: the warehouse may be 30 virtual minutes old, and a patient placed since then
// would be missing from both halves.
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { controlLimits, cpkUpper, dpmo, gapPct, pareto, sigmaLevel } from '../core/quality';
import { dayIndex, minToIso } from '../core/time';
import { TARGET_WAIT_MIN } from '../core/units';
import type { GapRow, OccupancyPoint, QualityReport, UtilisationRow, WaitStats } from '../shared/types';
import { integer, object } from './http';
import type { LiveHospital } from './live-hospital';
import { equipment } from './records';

type Db = Pick<Pool, 'query'>;
/** `run` is LiveHospital.run: another value means another hospital. */
export type Refresh = (nowMin: number, asOfIso: string, run: string) => Promise<void>;

/**
 * Rebuilds the warehouse when it is older than 30 virtual minutes, at most once every 5 real seconds
 * and never twice at once. What was built for another run of the hospital is wrong, not just old, whatever its time
 * was, so it is always rebuilt.
 */
export function makeRefresh(db: Db): Refresh {
  let builtRun: string | null = null;
  let builtMin = -Infinity;
  let builtAt = -Infinity;
  let running: Promise<void> | null = null;
  let runningRun = '';
  const refresh: Refresh = (nowMin, asOf, run) => {
    if (running) return runningRun === run ? running : running.catch(() => {}).then(() => refresh(nowMin, asOf, run));
    if (run === builtRun && (nowMin - builtMin <= 30 || Date.now() - builtAt < 5000)) return Promise.resolve();
    builtAt = Date.now();
    runningRun = run;
    running = db
      .query('SELECT dw.refresh($1)', [asOf])
      .then(() => {
        builtRun = run;
        builtMin = nowMin;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
  return refresh;
}

async function occupancy(db: Db, now: string, days: number): Promise<OccupancyPoint[]> {
  const { rows } = await db.query<OccupancyPoint>(
    `SELECT hour, dept, occupied, beds FROM dw.fact_occupancy_hourly
     WHERE hour > $1::timestamp - make_interval(days => $2) AND hour <= $1 ORDER BY hour, dept`,
    [now, days],
  );
  return rows;
}

const DAY = 1440;
const minutes = (interval: string): string => `floor(extract(epoch FROM ${interval}) / 60)::int`;

// Bed waits at time $1, one per request: those closed or made since $2, and all that are still open with the wait so far.
// A request closes when the patient gets a bed or goes home without one. A transfer answers no request, so it never
// appears here.
const bedWaits = (since: 'q.closed_at' | 'q.requested_at'): string => `
  WITH waits AS (
    SELECT q.unit, v.acuity, d.target_wait_min AS target, q.closed_at IS NULL OR q.closed_at > $1 AS waiting,
           q.requested_at::date AS day,
           ${minutes('least(q.closed_at, $1::timestamp) - q.requested_at')} AS wait_min
    FROM ops.bed_request q
    JOIN ops.ed_visit v ON v.id = q.visit_id
    JOIN dw.dim_acuity d ON d.level = v.acuity
    WHERE q.requested_at <= $1 AND (${since} >= $2 OR q.closed_at IS NULL OR q.closed_at > $1)
  )`;
// The same for the wait from arrival to the first provider.
const PROVIDER_WAITS = `
  SELECT v.arrival_at, v.roomed_at, v.roomed_at IS NULL OR v.roomed_at > $1 AS waiting,
         ${minutes('least(v.roomed_at, $1::timestamp) - v.arrival_at')} AS wait_min
  FROM ops.ed_visit v WHERE v.arrival_at <= $1`;

const SUMMARY = `count(*) AS n, avg(wait_min) AS "meanMin",
  percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_min) AS "p90Min"`;
/** Percentage of waits that satisfy a condition. Someone still waiting counts once they are past the limit: before that it is open. */
const share = (condition: string, limit: string): string =>
  `100 * avg((${condition})::int) FILTER (WHERE NOT waiting OR wait_min > ${limit})`;

async function waits(db: Db, nowMin: number): Promise<WaitStats> {
  const window = [minToIso(nowMin), minToIso(nowMin - 28 * DAY)];
  const select = async <T extends object>(sql: string): Promise<T[]> =>
    (await db.query<T>(`${bedWaits('q.closed_at')} ${sql}`, window)).rows;
  const { rows: daily } = await db.query<WaitStats['daily'][number]>(
    `SELECT f.date_key AS day, count(*) AS n, avg(f.wait_min) AS "meanMin",
            percentile_cont(0.9) WITHIN GROUP (ORDER BY f.wait_min) AS "p90Min"
     FROM dw.fact_bed_assignment f
     JOIN ops.bed_assignment a ON a.id = f.assignment_id
     WHERE a.assigned_at >= $2 AND a.assigned_at <= $1
     GROUP BY f.date_key ORDER BY f.date_key`,
    window,
  );
  // withinTarget is null while nobody is placed or past the target.
  const byAcuity = await select<WaitStats['byAcuity'][number]>(
    `SELECT acuity, ${SUMMARY}, target AS "targetMin",
            (${share('wait_min <= target', 'target')} / 100)::float8 AS "withinTarget"
     FROM waits GROUP BY acuity, target ORDER BY acuity`);
  const byDept = await select<WaitStats['byDept'][number]>(
    `SELECT unit AS dept, ${SUMMARY} FROM waits GROUP BY unit ORDER BY unit`);
  const [stillWaiting] = await select<WaitStats['stillWaiting']>(
    `SELECT count(*) AS n, coalesce(avg(wait_min), 0) AS "meanMin", coalesce(max(wait_min), 0) AS "longestMin",
            count(*) FILTER (WHERE wait_min > target) AS "overTarget"
     FROM waits WHERE waiting`);
  // What adults admitted through real emergency departments waited, unweighted.
  const { rows: [real] } = await db.query<WaitStats['realBoarding']>(
    `SELECT count(*) AS n, coalesce(avg(boarded_min), 0) AS "meanMin",
            coalesce(percentile_cont(0.5) WITHIN GROUP (ORDER BY boarded_min), 0) AS "medianMin",
            coalesce(percentile_cont(0.9) WITHIN GROUP (ORDER BY boarded_min), 0) AS "p90Min"
     FROM raw.nhamcs_ed WHERE admitted AND age >= 16 AND boarded_min IS NOT NULL`,
  );
  return { daily, byAcuity, byDept, stillWaiting, realBoarding: real };
}

// Standard minutes one imaging exam occupies its machine.
const IMAGING = [
  { column: 'ct', type: 'CT scanner', label: 'CT scanner', minutes: 20 },
  { column: 'mri', type: 'MRI scanner', label: 'MRI scanner', minutes: 45 },
  { column: 'xray', type: 'X-ray', label: 'X-ray', minutes: 10 },
  { column: 'ultrasound', type: 'ultrasound', label: 'Ultrasound', minutes: 25 },
] as const;

async function utilisation(db: Db, hospital: LiveHospital): Promise<UtilisationRow[]> {
  const live = hospital.state();
  const row = (resource: string, group: string, used: number, capacity: number): UtilisationRow =>
    ({ resource, group, used, capacity, ratio: capacity > 0 ? used / capacity : 0 });
  const name = new Map(hospital.model.departments.map((d) => [d.code, d.name]));

  const items = await equipment(db);
  const ofType = (type: string) => items.filter((e) => e.type === type);
  const devices = [['Ventilators', 'ventilator'], ['Patient monitors', 'patient monitor'], ['Infusion pumps', 'infusion pump']]
    .map(([label, type]) => row(label, 'Equipment', ofType(type).filter((e) => e.status === 'in_use').length, ofType(type).length));

  const { rows: [exams] } = await db.query<Record<(typeof IMAGING)[number]['column'], number>>(
    `SELECT count(*) FILTER (WHERE r.ct) AS ct, count(*) FILTER (WHERE r.mri) AS mri,
            count(*) FILTER (WHERE r.xray) AS xray, count(*) FILTER (WHERE r.ultrasound) AS ultrasound
     FROM ops.ed_visit v
     JOIN ops.patient p ON p.id = v.patient_id
     JOIN raw.nhamcs_ed r ON r.id = p.source_visit_id
     WHERE v.arrival_at > $1::timestamp - interval '24 hours' AND v.arrival_at <= $1`,
    [live.nowIso],
  );

  return [
    ...live.departments.map((d) => row(name.get(d.code)!, 'Beds', d.occupied, d.beds)),
    ...live.departments.map((d) => row(name.get(d.code)!, 'Nurses', d.occupied, d.nurseCapacity)),
    ...devices,
    // Minutes of examinations in 24 hours against the minutes the machines have.
    ...IMAGING.map((i) => row(i.label, 'Imaging', exams[i.column] * i.minutes, ofType(i.type).length * 1440)),
  ];
}

const GAP_LABELS: Record<string, string> = {
  provider_wait_mean: 'Mean wait to see a provider',
  bed_wait_mean: 'Mean wait for a bed',
  bed_wait_over_4h: 'Bed waits over 4 hours',
  occupancy: 'Inpatient bed occupancy',
  urgent_within_target: 'Urgent patients placed within target',
  off_unit_share: 'Patients placed off their unit',
};

async function gaps(db: Db, nowMin: number): Promise<GapRow[]> {
  const { rows: [current] } = await db.query<Record<string, number | null>>(
    `${bedWaits('q.closed_at')}, seen AS (${PROVIDER_WAITS})
     SELECT
       (SELECT avg(wait_min) FROM seen WHERE waiting OR roomed_at >= $2) AS provider_wait_mean,
       (SELECT avg(wait_min) FROM waits) AS bed_wait_mean,
       (SELECT ${share('wait_min > 240', '240')} FROM waits) AS bed_wait_over_4h,
       (SELECT 100.0 * sum(occupied) / nullif(sum(beds), 0) FROM dw.fact_occupancy_hourly
        WHERE hour >= $2 AND hour <= $1) AS occupancy,
       (SELECT ${share('wait_min <= target', 'target')} FROM waits WHERE acuity <= 2) AS urgent_within_target,
       (SELECT 100 * avg(off_unit::int) FROM ops.bed_assignment
        WHERE NOT is_transfer AND assigned_at >= $2 AND assigned_at <= $1) AS off_unit_share`,
    [minToIso(nowMin), minToIso(nowMin - 7 * DAY)],
  );
  const { rows: targets } = await db.query<{ indicator: string; target: number; unit: string; lowerIsBetter: boolean }>(
    'SELECT indicator, target, unit, lower_is_better AS "lowerIsBetter" FROM ops.kpi_target ORDER BY indicator',
  );
  return targets.map(({ indicator, target, unit, lowerIsBetter }) => {
    const row = { indicator: GAP_LABELS[indicator] ?? indicator, target, unit, lowerIsBetter };
    const value = current[indicator] ?? null;
    // Nothing measured in the window: say so rather than show a false zero.
    if (value === null) return { ...row, current: null, gapPct: null, met: null };
    return { ...row, current: value, gapPct: gapPct(value, target), met: lowerIsBetter ? value <= target : value >= target };
  });
}

interface Unit { day: string; minutes: number; cause: string; waiting: boolean }

// One row per wait that began since $2 or is still going on: the day it began, the wait (so far) and which group a defect
// would be counted in. Dated by its end, a long wait would be missing from the chart until it is over.
const PROCESSES = {
  provider_wait: {
    title: 'Arrival to first provider',
    uslMin: 60,
    sql: `SELECT arrival_at::date AS day, wait_min AS minutes, waiting,
                 (ARRAY['00-06', '06-12', '12-18', '18-24'])[extract(hour FROM arrival_at)::int / 6 + 1] AS cause
          FROM (${PROVIDER_WAITS}) seen WHERE waiting OR arrival_at >= $2 ORDER BY day`,
  },
  bed_wait: {
    title: 'Bed request to bed assignment',
    uslMin: TARGET_WAIT_MIN[3],
    sql: `${bedWaits('q.requested_at')} SELECT day, wait_min AS minutes, waiting, unit AS cause FROM waits ORDER BY day`,
  },
};

async function quality(db: Db, nowMin: number, process: keyof typeof PROCESSES): Promise<QualityReport> {
  const { title, uslMin, sql } = PROCESSES[process];
  // 28 full days and today so far. The control chart leaves today out: part of a day looks out of control for no reason.
  const today = minToIso(dayIndex(nowMin) * DAY);
  const since = minToIso((dayIndex(nowMin) - 28) * DAY);
  const { rows } = await db.query<Unit>(sql, [minToIso(nowMin), since]);
  const defective = rows.filter((r) => r.minutes > uslMin);
  const stillWaiting = defective.filter((r) => r.waiting).length;
  // Someone still waiting within the limit is no unit yet: how it ends is open. The mean and the spread count everyone.
  const units = rows.filter((r) => !r.waiting).length + stillWaiting;
  const causes: Record<string, number> = {};
  for (const r of defective) causes[r.cause] = (causes[r.cause] ?? 0) + 1;

  const mean = rows.length > 0 ? rows.reduce((sum, r) => sum + r.minutes, 0) / rows.length : 0;
  const sd = Math.sqrt(rows.reduce((sum, r) => sum + (r.minutes - mean) ** 2, 0) / Math.max(1, rows.length - 1));

  const byDay = new Map<string, number[]>();
  for (const r of rows) {
    if (r.day >= since.slice(0, 10) && r.day < today.slice(0, 10)) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r.minutes]);
  }
  const daily = [...byDay].map(([label, list]) => ({ label, value: list.reduce((a, b) => a + b, 0) / list.length }));
  const limits = controlLimits(daily.map((d) => d.value));
  const lcl = Math.max(0, limits.lcl); // a waiting time cannot be negative

  const perMillion = dpmo(defective.length, units, 1);
  return {
    process, title, uslMin, stillWaiting, units, defects: defective.length, dpmo: perMillion,
    yield: units > 0 ? 1 - defective.length / units : 1,
    sigmaLevel: sigmaLevel(perMillion), mean, sd, cpk: cpkUpper(mean, sd, uslMin),
    chart: daily.map((d) => ({ ...d, outOfControl: d.value > limits.ucl || d.value < lcl })),
    centre: limits.centre, ucl: limits.ucl, lcl,
    pareto: pareto(causes),
  };
}

export function analyticsRoutes(app: FastifyInstance, hospital: LiveHospital, db: Db, refresh: Refresh): void {
  /** Brings the warehouse up to date, then gives the current virtual time. */
  const fresh = async (): Promise<number> => {
    const { run } = hospital;
    const { nowMin, nowIso } = hospital.state();
    await refresh(nowMin, nowIso, run);
    // Started again meanwhile: that time belongs to the hospital before.
    return run === hospital.run ? nowMin : fresh();
  };

  app.get<{ Querystring: { days: number } }>(
    '/api/analytics/occupancy',
    { schema: { querystring: object({ days: integer(1, 35, 7) }) } },
    async (request) => occupancy(db, minToIso(await fresh()), request.query.days),
  );
  app.get('/api/analytics/waits', async () => waits(db, await fresh()));
  app.get('/api/analytics/utilisation', () => utilisation(db, hospital));
  app.get('/api/analytics/gaps', async () => gaps(db, await fresh()));
  app.get<{ Querystring: { process: keyof typeof PROCESSES } }>(
    '/api/analytics/quality',
    { schema: { querystring: object({ process: { type: 'string', enum: Object.keys(PROCESSES) } }, ['process']) } },
    (request) => quality(db, hospital.state().nowMin, request.query.process),
  );
}

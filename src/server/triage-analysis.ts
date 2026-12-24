// The triage figures of the Zones, Layout and Quality pages. Read only, from the finished triages of the last 28 full
// days and today.
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { controlLimits, dpmo, pareto, sigmaLevel } from '../core/quality';
import { dayIndex, minToIso } from '../core/time';
import type { Acuity, DeptCode, OverlookedCause, TriageAnswer, TriagePaths, TriageQuality, TriageSide } from '../shared/types';
import type { LiveHospital } from './live-hospital';

type Db = Pick<Pool, 'query'>;

const DAY = 1440;

/** $1 and $2 of both queries: now, and the start of the window. */
const windowAt = (nowMin: number): string[] => [minToIso(nowMin), minToIso((dayIndex(nowMin) - 28) * DAY)];
const IN_WINDOW = 't.final_at >= $2 AND t.final_at <= $1';

async function paths(db: Db, nowMin: number): Promise<TriagePaths> {
  const { rows } = await db.query<{
    dept: DeptCode | null; left: boolean; nurse: Acuity; final: Acuity; answer: TriageAnswer | null;
  }>(
    `SELECT first.dept, coalesce(v.left_ed_at <= $1, false) AS left, t.nurse_level AS nurse, t.final_level AS final, t.answer
     FROM ops.triage t JOIN ops.ed_visit v ON v.id = t.visit_id
     LEFT JOIN LATERAL (
       SELECT b.dept FROM ops.bed_assignment a JOIN ops.bed b ON b.id = a.bed_id
       WHERE a.visit_id = t.visit_id AND NOT a.is_transfer AND a.assigned_at <= $1
       ORDER BY a.assigned_at, a.id LIMIT 1
     ) first ON true
     WHERE ${IN_WINDOW}`,
    windowAt(nowMin),
  );
  // A patient with a first bed counts for its department. Without one it matters whether they have left. The admitted
  // flag of the visit is not used: it comes from the source, and nobody in the hospital knows it in advance.
  const byDept = new Map<DeptCode, TriagePaths['rows'][number]>();
  const notAdmitted: TriagePaths['notAdmitted'] = { patients: 0, urgent: 0, raised: 0 };
  let inEd = 0;
  for (const r of rows) {
    if (r.dept === null && !r.left) {
      inEd++;
      continue;
    }
    let group = notAdmitted;
    if (r.dept !== null) {
      const row = byDept.get(r.dept) ?? { dept: r.dept, patients: 0, urgent: 0, raised: 0 };
      byDept.set(r.dept, row);
      group = row;
    }
    group.patients++;
    if (r.final <= 2) group.urgent++;
    if (r.answer === 'accepted' && r.final < r.nurse) group.raised++;
  }
  return {
    patients: rows.length, notAdmitted, inEd,
    rows: [...byDept.values()].sort((a, b) => b.patients - a.patients || a.dept.localeCompare(b.dept)),
  };
}

interface Judged {
  day: string; nurse: Acuity; final: Acuity; critical: boolean; answer: TriageAnswer | null;
  state: 'warning' | 'unsure' | 'quiet' | 'unreadable' | null; shown: boolean;
}

const isMissed = (critical: boolean, level: Acuity): boolean => critical && level > 2;
const isOvercalled = (critical: boolean, level: Acuity): boolean => !critical && level <= 2;

function side(rows: Judged[], level: 'nurse' | 'final', critical: number): TriageSide {
  const missed = rows.filter((r) => isMissed(r.critical, r[level])).length;
  const overcalled = rows.filter((r) => isOvercalled(r.critical, r[level])).length;
  const missedDpmo = dpmo(missed, critical, 1);
  const overcalledDpmo = dpmo(overcalled, rows.length - critical, 1);
  return {
    missed, overcalled, missedDpmo, missedSigma: sigmaLevel(missedDpmo),
    overcalledDpmo, overcalledSigma: sigmaLevel(overcalledDpmo),
  };
}

function causeOf(r: Judged): OverlookedCause {
  if (r.state === null || !r.shown) return 'ai_off';
  if (r.answer === 'rejected' || r.answer === 'unanswered') return r.answer;
  // A warning argues for level 1 or 2 and so is always answered by somebody at level 3 to 5: it cannot get here.
  return r.state as OverlookedCause;
}

async function quality(db: Db, nowMin: number): Promise<TriageQuality> {
  // The same patients as the record of the AI: a real nurse level, and not dead on arrival. Critical: intensive care or death.
  const { rows } = await db.query<Judged>(
    `SELECT t.final_at::date AS day, t.nurse_level AS nurse, t.final_level AS final,
            r.outcome IN ('died', 'intensive_care') AS critical, t.answer, t.ai_state AS state, t.ai_shown AS shown
     FROM ops.triage t JOIN ops.ed_visit v ON v.id = t.visit_id JOIN ops.patient p ON p.id = v.patient_id
     JOIN raw.nhamcs_triage r ON r.visit_id = p.source_visit_id
     WHERE NOT v.acuity_imputed AND NOT r.dead_on_arrival AND ${IN_WINDOW}
     ORDER BY t.final_at, t.visit_id`,
    windowAt(nowMin),
  );
  const critical = rows.filter((r) => r.critical).length;

  // Today is left out of the chart: part of a day looks out of control for no reason.
  const today = minToIso(dayIndex(nowMin) * DAY).slice(0, 10);
  const byDay = new Map<string, { patients: number; wrong: number }>();
  for (const r of rows) {
    if (r.day >= today) continue;
    const day = byDay.get(r.day) ?? { patients: 0, wrong: 0 };
    day.patients++;
    if (isMissed(r.critical, r.final) || isOvercalled(r.critical, r.final)) day.wrong++;
    byDay.set(r.day, day);
  }
  const daily = [...byDay].map(([label, d]) => ({ label, value: d.wrong / d.patients }));
  const limits = controlLimits(daily.map((d) => d.value));
  // A share lies between 0 and 1.
  const lcl = Math.max(0, limits.lcl);
  const ucl = Math.min(1, limits.ucl);

  const causes: Partial<Record<OverlookedCause, number>> = {};
  for (const r of rows.filter((x) => isMissed(x.critical, x.final))) causes[causeOf(r)] = (causes[causeOf(r)] ?? 0) + 1;

  return {
    patients: rows.length, critical, nurse: side(rows, 'nurse', critical), final: side(rows, 'final', critical),
    chart: daily.map((d) => ({ ...d, outOfControl: d.value > ucl || d.value < lcl })),
    centre: limits.centre, ucl, lcl,
    pareto: pareto(causes) as TriageQuality['pareto'],
  };
}

export function triageAnalysisRoutes(app: FastifyInstance, hospital: LiveHospital, db: Db): void {
  app.get('/api/analytics/triage-paths', () => paths(db, hospital.state().nowMin));
  app.get('/api/analytics/triage-quality', () => quality(db, hospital.state().nowMin));
}

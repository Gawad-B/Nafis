// What the Zones, Layout and Quality pages say about AI triage. No React, so it can be tested on its own.
import type { DeptCode, OverlookedCause, TriagePaths, TriageQuality, TriageSide, Zone, ZoneRow } from '../../../shared/types';
import { DEPT_NAMES, fmtNum, fmtPct } from '../../format';
import { plural } from '../core/helpers';

type PathRow = TriagePaths['rows'][number];

/** Said once above each table that has these two columns. */
export const COLUMNS_NOTE = 'Level 1 or 2 is the level after triage. “Raised by the AI” means that a warning of the AI was accepted, so the level is more urgent than the first choice.';

/** "A", "A and B" or "A, B and C". */
const list = (names: string[]): string => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

// ---------- Zones ----------

export interface ZoneGroup {
  key: string;
  zone: Zone;
  /** Departments by name, or the words for those who left without an inpatient bed. */
  where: string;
  patients: number;
  /** Final level 1 or 2. */
  urgent: number;
  raised: number;
}

/** Where the triaged patients went, green to red. Those still in the emergency department are in no row. */
export function patientsByZone(paths: TriagePaths, rows: Pick<ZoneRow, 'dept' | 'zone'>[]): ZoneGroup[] {
  const zoneOf = new Map(rows.map((r) => [r.dept, r.zone]));
  return (['green', 'yellow', 'red'] as const).flatMap((zone) => {
    const groups: ZoneGroup[] = [];
    if (paths.notAdmitted.patients > 0 && zoneOf.get('ER') === zone) {
      groups.push({
        key: 'home', zone, where: `${DEPT_NAMES.ER} only, no inpatient bed`, ...paths.notAdmitted,
      });
    }
    const here = paths.rows.filter((r) => r.patients > 0 && zoneOf.get(r.dept) === zone);
    if (here.length > 0) {
      const sum = (key: 'patients' | 'urgent' | 'raised') => here.reduce((total, r) => total + r[key], 0);
      groups.push({
        key: zone, zone, where: here.map((r) => DEPT_NAMES[r.dept]).join(', '),
        patients: sum('patients'), urgent: sum('urgent'), raised: sum('raised'),
      });
    }
    return groups;
  });
}

export function inEdSentence(patients: number): string {
  if (patients === 0) return 'No triaged patient is still in the emergency department.';
  return `${plural(patients, 'triaged patient')} ${patients === 1 ? 'is' : 'are'} still in the emergency department. Where they go is not known yet, so they are not in the table.`;
}

// ---------- Layout ----------

export type MetresRow = PathRow & {
  /** Walking metres from the emergency department; null where the plan has no place for one of the two. */
  metres: number | null;
};

/** `layout[slot]` is a department; `distances` is slot by slot. */
export function metresToBed(rows: PathRow[], layout: DeptCode[], distances: number[][]): MetresRow[] {
  const from = layout.indexOf('ER');
  return rows.map((r) => ({ ...r, metres: distances[from]?.[layout.indexOf(r.dept)] ?? null }));
}

export type PatientGroup = 'patients' | 'urgent' | 'raised';

/** Average over patients, not over departments; null when the group has nobody with a known distance. */
export function averageMetres(rows: MetresRow[], group: PatientGroup): number | null {
  let people = 0;
  let total = 0;
  for (const r of rows) {
    if (r.metres === null) continue;
    people += r[group];
    total += r[group] * r.metres;
  }
  return people > 0 ? total / people : null;
}

/** The change in whole metres, shorter or longer. */
export function metresChange(now: number, proposed: number): { text: string; tone: 'good' | 'bad' | 'neutral' } {
  const d = Math.round(proposed - now);
  if (d === 0) return { text: 'no change', tone: 'neutral' };
  return d < 0 ? { text: `−${fmtNum(-d)} m`, tone: 'good' } : { text: `+${fmtNum(d)} m`, tone: 'bad' };
}

/** What a proposed plan does to this way. A plan is chosen for all walking, so it can still make this one longer. */
export function planSentence(now: number, proposed: number, savedOverall: number): string {
  const d = Math.round(proposed - now);
  const overall = savedOverall > 0 ? 'saves walking overall' : 'does not save walking overall';
  if (d === 0) return `The proposed plan ${overall}. The way from the emergency department to the first bed stays about the same.`;
  const way = `the way from the emergency department to the first bed ${d > 0 ? 'longer' : 'shorter'}: ${fmtNum(proposed)} m instead of ${fmtNum(now)} m on average`;
  return `The proposed plan ${overall}, ${(d > 0) === (savedOverall > 0) ? 'but' : 'and'} it makes ${way}.`;
}

export function walkingSentence(rows: MetresRow[]): string {
  const start = 'The AI changes who goes first. It changes no distance.';
  const raised = rows.reduce((sum, r) => sum + r.raised, 0);
  if (raised === 0) return `${start} No patient with an inpatient bed was raised by the AI in this window.`;
  const most = Math.max(...rows.map((r) => r.raised));
  const top = rows.filter((r) => r.raised === most).map((r) => DEPT_NAMES[r.dept]);
  return `${start} Of the ${plural(raised, 'patient')} raised by the AI who had an inpatient bed, the largest ${top.length > 1 ? 'groups' : 'group'} went to ${list(top)} (${fmtNum(most)}${top.length > 1 ? ' each' : ''}).`;
}

// ---------- Quality ----------

/** Short, because they are the labels of a chart on a phone. */
export const CAUSE_NAMES: Record<OverlookedCause, string> = {
  ai_off: 'AI off, silent',
  quiet: 'No AI warning',
  unsure: 'AI not sure',
  unreadable: 'Unreadable',
  rejected: 'Turned down',
  unanswered: 'Not answered',
};

/** "4 of 20 (20%)", or why there is no share yet. */
export const ofShare = (count: number, of: number): string =>
  (of > 0 ? `${fmtNum(count)} of ${fmtNum(of)} (${fmtPct(count / of)})` : 'none to count');

export const sideFigures = (dpmo: number, sigma: number, of: number): string =>
  (of > 0 ? `DPMO ${fmtNum(dpmo)}, sigma level ${fmtNum(sigma, 2)}` : 'No DPMO or sigma level yet');

const moved = (from: number, to: number) =>
  (to < from ? `fell from ${fmtNum(from)} to ${fmtNum(to)}` : to > from ? `rose from ${fmtNum(from)} to ${fmtNum(to)}` : `stayed at ${fmtNum(from)}`);

/** Nurse alone against the final level. Both count the same patients, so the counts compare directly. */
export function changeSentence({ critical, nurse, final }: Pick<TriageQuality, 'critical' | 'nurse' | 'final'>): string {
  const over = `other patients given level 1 or 2 ${moved(nurse.overcalled, final.overcalled)}`;
  if (critical === 0) return `From the nurse alone to the final level, ${over}. There is no critical patient yet, so nobody could be overlooked.`;
  const link = Math.sign(final.missed - nurse.missed) === Math.sign(final.overcalled - nurse.overcalled) ? 'and' : 'while';
  return `From the nurse alone to the final level, overlooked critical patients ${moved(nurse.missed, final.missed)}, ${link} ${over}.`;
}

export function shareSentence(chart: TriageQuality['chart'], centre: number, day: (label: string) => string): string {
  if (chart.length === 0) return 'No full day of triage is on the chart yet.';
  const out = chart.filter((p) => p.outOfControl);
  if (out.length === 0) return 'No day is outside the control limits, so the daily share varies only as much as usual.';
  const named = out.map((p) => `${day(p.label)} (${fmtPct(p.value)}, ${p.value > centre ? 'above' : 'below'})`);
  return `${out.length === 1 ? 'One day is' : `${out.length} days are`} out of control, meaning outside the limits: ${named.join('; ')}.`;
}

const IMPROVE: Record<OverlookedCause, string> = {
  ai_off: 'find out on the AI control page why the AI was off or silent.',
  quiet: 'review these patients with a clinician: neither the nurse nor the AI saw the danger.',
  unsure: 'ask for a second look by a person when the AI is not sure.',
  unreadable: 'measure every vital sign at the desk, so that the AI can read the patient.',
  rejected: 'read the written reasons for turning warnings down.',
  unanswered: 'answer warnings sooner.',
};

function side(name: string, s: TriageSide, critical: number, others: number): string {
  return `${name}: overlooked ${ofShare(s.missed, critical)}, others given level 1 or 2 ${ofShare(s.overcalled, others)}.`;
}

export function triageDmaic(r: TriageQuality): { step: string; text: string }[] {
  const others = r.patients - r.critical;
  // Several causes can be the largest.
  const worst = r.pareto.filter((p) => p.count === r.pareto[0].count);
  const names = list(worst.map((p) => `"${CAUSE_NAMES[p.cause]}"`));
  const overlooked = r.pareto.reduce((sum, p) => sum + p.count, 0);
  const none = r.critical === 0 ? 'There is no critical patient yet' : 'No critical patient was overlooked';
  const days = `${fmtNum(r.chart.filter((p) => p.outOfControl).length)} of ${plural(r.chart.length, 'day')} outside the control limits`;
  return [
    { step: 'Define', text: 'A defect is a wrong final level: a critical patient at level 3 to 5, or another patient at level 1 or 2.' },
    { step: 'Measure', text: `${side('Nurse alone', r.nurse, r.critical, others)} ${side('Final level', r.final, r.critical, others)}` },
    {
      step: 'Analyse',
      text: worst.length > 0
        ? `The largest ${worst.length > 1 ? 'causes' : 'cause'} of overlooked critical patients ${worst.length > 1 ? 'are' : 'is'} ${names} with ${fmtNum(worst[0].count)}${worst.length > 1 ? ' each' : ''} of ${fmtNum(overlooked)}; ${days}.`
        : `${none}, so there is no cause to group; ${days}.`,
    },
    {
      step: 'Improve',
      text: worst.length > 0
        ? `Start with ${worst.map((p) => `"${CAUSE_NAMES[p.cause]}": ${IMPROVE[p.cause]}`).join(' Then ')}`
        : `${none}, so there is no cause to work on in this window.`,
    },
    {
      step: 'Control',
      text: r.chart.length > 0
        ? `Keep plotting the daily share of wrong levels and look into any day above ${fmtPct(r.ucl)} (the upper control limit).`
        : 'Start the daily chart of wrong levels once a full day of triage is there.',
    },
  ];
}

// Wording, number formats and fixed colours shared by pages, charts and the 3D scene. No React, no CSS.
import type { Acuity, BedStatus, DeptCode, Policy, UnitCode } from '../shared/types';

const NONE = '–';
type Value = number | null | undefined;

export function fmtMin(min: Value): string {
  if (min == null || !Number.isFinite(min)) return NONE;
  const total = Math.max(0, Math.round(min));
  if (total < 60) return `${total} min`;
  // Waits of days are read in days: from 48 h on, "45 days 18 h".
  if (total >= 48 * 60) {
    const hours = Math.round(total / 60);
    const left = hours % 24;
    return `${Math.floor(hours / 24)} days${left ? ` ${left} h` : ''}`;
  }
  const rest = total % 60;
  return `${Math.floor(total / 60)} h${rest ? ` ${String(rest).padStart(2, '0')} min` : ''}`;
}

export function fmtNum(n: Value, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return NONE;
  return n.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** A share as a percentage. Only exactly none reads "0%" and only exactly all reads "100%". */
export function fmtPct(ratio: Value, digits = 0): string {
  if (ratio == null || !Number.isFinite(ratio)) return NONE;
  const pct = ratio * 100;
  // A sum of shares can miss a whole number by the last bit.
  const end = Math.abs(pct) < 1e-7 ? 0 : Math.abs(pct - 100) < 1e-7 ? 100 : null;
  if (end !== null) return `${fmtNum(end, digits)}%`;
  if (pct > 0 && pct < 0.1) return 'under 0.1%';
  if (pct > 99.9 && pct < 100) return 'over 99.9%';
  if (pct > 100 && pct < 100.1) return 'over 100%';
  const whole = Math.round(pct);
  return `${fmtNum(pct, whole === 0 || whole === 100 ? Math.max(1, digits) : digits)}%`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Virtual time has no time zone, so the string is read as written and never converted.
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/;

export function fmtDateTime(iso: string | null | undefined): string {
  const m = iso ? ISO.exec(iso) : null;
  if (!m) return NONE;
  const [, y, mo, d, time] = m;
  const weekday = DAYS[new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d))).getUTCDay()];
  const date = `${weekday} ${Number(d)} ${MONTHS[Number(mo) - 1]} ${y}`;
  return time ? `${date}, ${time}` : date;
}

export function fmtTime(iso: string | null | undefined): string {
  return (iso && ISO.exec(iso)?.[4]) || NONE;
}

export const DEPT_NAMES: Record<DeptCode, string> = {
  ER: 'Emergency',
  RAD: 'Radiology',
  OPD: 'Reception and outpatients',
  OR: 'Operating theatres',
  ICU: 'Intensive care',
  LAB: 'Laboratory',
  MED: 'Medical ward',
  SDU: 'Step-down and cardiac',
  ISO: 'Isolation unit',
  SUR: 'Surgical ward',
  PSY: 'Mental health',
  PHA: 'Pharmacy and administration',
};

export const UNIT_COLOURS: Record<UnitCode, string> = {
  MED: '#257de0', SUR: '#f47230', SDU: '#00b894', ICU: '#f2a600', PSY: '#ee7fac', ISO: '#008a17',
};

export const POLICY_NAMES: Record<Policy, string> = {
  fcfs: 'First come, first served', priority: 'Priority score', optimiser: 'Optimiser',
};

export const POLICY_COLOURS: Record<Policy, string> = {
  fcfs: '#f47230', priority: '#257de0', optimiser: '#00b894',
};

export const ACUITY_NAMES: Record<Acuity, string> = {
  1: 'Immediate', 2: 'Emergent', 3: 'Urgent', 4: 'Semi-urgent', 5: 'Non-urgent',
};

/** `light` is for dashboards, `dark` for the hospital page. `waiting` is an occupant waiting to move. */
export const BED_STATUS: Record<BedStatus | 'waiting', { label: string; light: string; dark: string }> = {
  available: { label: 'Available', light: '#00b894', dark: '#00a888' },
  occupied: { label: 'Occupied', light: '#257de0', dark: '#338ced' },
  cleaning: { label: 'Cleaning', light: '#f2a600', dark: '#d28e05' },
  waiting: { label: 'Waiting to move', light: '#ee7fac', dark: '#e24d8b' },
};

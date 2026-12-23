// Virtual hospital time: whole minutes since 2026-03-01T00:00 (a Sunday).
// No Date object, so the core stays pure and free of time zones.
import type { ShiftName } from '../shared/types';

export const EPOCH = '2026-03-01';

// Days since 1970-01-01 <-> calendar date (H. Hinnant's algorithm: years start in March, so leap days fall last).
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * ((m + 9) % 12) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(days: number): [number, number, number] {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

const EPOCH_DAY = daysFromCivil(2026, 3, 1);
const pad = (n: number): string => String(n).padStart(2, '0');

export const dayIndex = (min: number): number => Math.floor(min / 1440);
export const minuteOfDay = (min: number): number => min - dayIndex(min) * 1440;
/** 0 = Sunday, which is the epoch's weekday. */
export const weekday = (min: number): number => ((dayIndex(min) % 7) + 7) % 7;

export function minToIso(min: number): string {
  const [y, m, d] = civilFromDays(EPOCH_DAY + dayIndex(min));
  const t = Math.floor(minuteOfDay(min));
  return `${y}-${pad(m)}-${pad(d)}T${pad(Math.floor(t / 60))}:${pad(t % 60)}:00`;
}

/** Accepts a date or a timestamp; seconds are dropped. */
export function isoToMin(iso: string): number {
  const p = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d))?/.exec(iso);
  if (!p) throw new Error(`Not a timestamp: ${iso}`);
  const days = daysFromCivil(Number(p[1]), Number(p[2]), Number(p[3])) - EPOCH_DAY;
  return days * 1440 + Number(p[4] ?? 0) * 60 + Number(p[5] ?? 0);
}

/** Shift 0 starts at 06:00 on day 0; the hours before it are the night shift -1. */
export const shiftIndex = (min: number): number => Math.floor((min - 360) / 480);

const SHIFTS: ShiftName[] = ['morning', 'evening', 'night'];
export const shiftName = (min: number): ShiftName => SHIFTS[((shiftIndex(min) % 3) + 3) % 3];

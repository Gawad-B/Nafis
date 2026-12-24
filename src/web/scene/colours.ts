// Every colour of the 3D scene, and the rules that turn hospital data into a colour.
import type { Acuity, BedLive, DeptCode, LiveState, RoomType, Zone } from '../../shared/types';

/** The bed colours: the same meaning everywhere in the product. */
export const BED_COLOURS = { available: '#00b894', occupied: '#257de0', cleaning: '#f2a600', waiting: '#ee7fac' } as const;
export const ZONE_COLOURS: Record<Zone, string> = { green: '#0aac23', yellow: '#fbb315', red: '#dc3c3d' };

/** The triage level of whoever is in the bed: the colours of the triage page. */
export const LEVEL_COLOURS: Record<Acuity, string> = { 1: '#dc3c3d', 2: '#f18a59', 3: '#fbb315', 4: '#00b894', 5: '#8794a0' };
/** A bed without a patient, in the Urgency view. */
export const NO_LEVEL = '#d9dcde';
/** The ring round a patient whom triage made more urgent than the real nurse did. */
export const RAISED = '#6d3fd1';

export type Mode = 'beds' | 'triage' | 'waiting' | 'zones' | 'equipment';

/** The `mode` of an address (#/?mode=zones): one of the five, anything else is the bed view. */
export const toMode = (value: string | null | undefined): Mode =>
  value === 'triage' || value === 'waiting' || value === 'zones' || value === 'equipment' ? value : 'beds';

/** Building materials: a handful, used everywhere. Muted, as a camera would see them. */
export const MAT = {
  concrete: '#cbc5b9',
  concreteShade: '#aba59a',
  stone: '#8b857b',
  zinc: '#80868b',
  bronze: '#7d6a58',
  frame: '#3a4046',
  roof: '#8d8b86',
  metal: '#b4b7ba',
  /** Light inside a room that is in use, and one that is not. */
  litRoom: '#ffe3bb',
  dimRoom: '#8d9094',
  wall: '#e6e3dd',
  cap: '#f7f5f0',
} as const;

/** Muted floor tints, one per department, so neighbours read apart on a cut floor. */
export const DEPT_TINTS: Record<DeptCode, string> = {
  ER: '#b58a7d', RAD: '#8793ab', OPD: '#ab9b7c', OR: '#80a39f', ICU: '#9a90ae', LAB: '#90a286',
  MED: '#94a3b5', SDU: '#ad919c', ISO: '#87a28a', SUR: '#b09782', PSY: '#9e9ab4', PHA: '#999ba0',
};

export const ROOM_NAMES: Record<RoomType, string> = {
  resus: 'Resuscitation room', triage: 'Triage', bay: 'Treatment bay', waiting: 'Waiting area', ct: 'CT scanner',
  mri: 'MRI scanner', control: 'Scanner control', office: 'Office', xray: 'X-ray', ultrasound: 'Ultrasound',
  reception: 'Reception', clinic: 'Clinic room', theatre: 'Operating theatre', prep: 'Preparation',
  recovery: 'Recovery', icu: 'Intensive care room', aiir: 'Airborne isolation room', station: 'Nurse station',
  store: 'Store', lab: 'Laboratory', coldstore: 'Cold store', ward: 'Ward room', single: 'Single room',
  therapy: 'Therapy room', dayroom: 'Day room', pharmacy: 'Pharmacy', meeting: 'Meeting room', server: 'Server room',
};

export type BedLook = keyof typeof BED_COLOURS;

/** What a bed shows: an occupant who needs another bed counts as waiting to move. */
export function bedLook(bed: Pick<BedLive, 'status' | 'boarding'> | undefined): BedLook {
  if (!bed) return 'available';
  if (bed.status === 'occupied' && bed.boarding) return 'waiting';
  return bed.status;
}

/** What the lamp at the triage desk shows, in a colour and in words. */
export function aiLamp(triage: Pick<NonNullable<LiveState['triage']>, 'ai' | 'silencedByWatch'>): { colour: string; words: string } {
  if (triage.ai === 0) return { colour: '#6b747c', words: 'Off' };
  if (triage.ai === 1) return triage.silencedByWatch
    ? { colour: '#f2a600', words: 'Silenced by the watch' }
    : { colour: '#a9b8c4', words: 'Silent: it reads and shows nothing' };
  return { colour: '#17c3b2', words: triage.ai === 2 ? 'Speaks after the nurse' : 'Speaks after the nurse, and first in a clear emergency' };
}

export function mix(a: string, b: string, t: number): string {
  const k = Math.min(1, Math.max(0, t));
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return '#' + [0, 1, 2]
    .map((i) => Math.round(channel(a, i) + (channel(b, i) - channel(a, i)) * k).toString(16).padStart(2, '0'))
    .join('');
}

/** 0 = nobody waiting, 1 = four or more requests and a wait of four hours or longer. */
export function waitingPressure(pending: number, longestWaitMin: number): number {
  if (pending <= 0) return 0;
  return 0.6 * Math.min(1, pending / 4) + 0.4 * Math.min(1, longestWaitMin / 240);
}

/** Neutral, then amber, then red. */
export function waitingColour(pressure: number): string {
  return pressure <= 0.5 ? mix('#868b93', '#e0a12e', pressure * 2) : mix('#e0a12e', '#d63f3c', (pressure - 0.5) * 2);
}

/** A fixed pseudo-random number in 0..1 for a whole number, so windows do not flicker between renders. */
export function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// What the Zones view says, worked out from the hospital and the live beds. No three.js, no React.
import { zoneNow } from '../../core/zones';
import type { HospitalModel, HospitalResponse, LiveState, RoomType, RoomZone, Zone } from '../../shared/types';
import { ROOM_NAMES } from './colours';

/** The five entries of the legend. A dynamic room belongs to "dynamic", whatever colour it has now. */
export type ZoneKey = Zone | 'dynamic' | 'transition';
export const ZONE_KEYS: ZoneKey[] = ['green', 'yellow', 'red', 'dynamic', 'transition'];
export const ZONE_NAMES: Record<ZoneKey, string> = {
  green: 'Green', yellow: 'Yellow', red: 'Red', dynamic: 'Dynamic', transition: 'Transition',
};
/** Purple marks a room that changes zone; slate marks a passage between two zones. */
export const DYNAMIC_COLOUR = '#7a5cc8';
export const TRANSITION_COLOUR = '#5b6b7f';

export interface RoomNow {
  room: RoomZone;
  /** The zone the room is in at this moment. */
  zone: Zone;
  key: ZoneKey;
  /** Why a dynamic room is red now, or null. */
  because: 'airborne' | 'contact' | null;
}

export function roomsNow(hospital: HospitalResponse, live: LiveState | null): Map<number, RoomNow> {
  const isolation = new Map(live?.beds.map((b) => [b.bedId, b.isolation]));
  return new Map(hospital.roomZones.map((room) => {
    const inRoom = hospital.model.beds.filter((b) => b.roomId === room.roomId).map((b) => isolation.get(b.id) ?? null);
    const zone = zoneNow(room, inRoom);
    const because = room.dynamic && zone === 'red'
      ? (inRoom.includes('airborne') ? 'airborne' : 'contact') : null;
    return [room.roomId, { room, zone, key: room.dynamic ? 'dynamic' : zone, because } as RoomNow];
  }));
}

/** Share of the whole floor area under each legend entry; anterooms are taken out of their red rooms. */
export function zoneShares(hospital: HospitalResponse): Record<ZoneKey, number> {
  const model: HospitalModel = hospital.model;
  const area: Record<ZoneKey, number> = { green: 0, yellow: 0, red: 0, dynamic: 0, transition: 0 };
  const zones = new Map(hospital.roomZones.map((z) => [z.roomId, z]));
  for (const room of model.rooms) {
    const z = zones.get(room.id);
    if (z) area[z.dynamic ? 'dynamic' : z.zone] += room.w * room.d;
  }
  for (const t of hospital.transitions) {
    area.transition += t.w * t.d;
    if (t.kind === 'anteroom') area.red -= t.w * t.d;
  }
  const floors = new Set(model.slots.map((s) => s.floor)).size;
  const total = floors * Math.max(...model.slots.map((s) => s.x + s.w)) * model.slots[0].d;
  for (const key of ZONE_KEYS) area[key] /= total;
  return area;
}

const plural = (name: string) => (name === 'Triage' || name === 'Ultrasound' ? name : name.endsWith('y') ? `${name.slice(0, -1)}ies` : `${name}s`);

/** What a run of neighbouring rooms is called: by name while there are at most two kinds of room in it. */
export function runName(types: RoomType[]): string {
  const kinds = [...new Set(types)];
  if (kinds.length > 2) return 'Rooms';
  const names = kinds.map((kind) => (types.filter((t) => t === kind).length > 1 ? plural(ROOM_NAMES[kind]) : ROOM_NAMES[kind]));
  if (names.length === 2) return `${names[0]} and ${names[1].charAt(0).toLowerCase()}${names[1].slice(1)}`;
  return types.length > 1 ? `${types.length} × ${ROOM_NAMES[kinds[0]].toLowerCase()}` : names[0];
}

/** Who may enter, and how the air and the cleaning are kept. */
export const ZONE_RULES: Record<Zone, { who: string; air: string; cleaning: string }> = {
  green: { who: 'Open to the public', air: 'General ventilation', cleaning: 'Routine cleaning' },
  yellow: { who: 'Patients, staff and visitors', air: 'Filtered supply air', cleaning: 'Scheduled disinfection' },
  red: {
    who: 'Authorised staff only',
    air: 'Positive pressure in theatres, negative in airborne isolation',
    cleaning: 'Terminal cleaning',
  },
};
export const TRANSITION_RULE = 'Hand hygiene and protective clothing on the way in, taken off on the way out';

/** "Dynamic, now red: a patient needs airborne isolation" */
export function zoneWords(now: RoomNow): string {
  if (!now.room.dynamic) return `${ZONE_NAMES[now.zone]} zone`;
  return now.because
    ? `Dynamic, now red: a patient needs ${now.because} isolation`
    : `Dynamic, ${now.zone} now: red while a patient needs isolation`;
}

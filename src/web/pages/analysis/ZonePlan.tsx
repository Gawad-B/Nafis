// The four floors with every room in the colour of its zone now. The words and rules are those of the 3D view.
import { useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import type { HospitalResponse, LiveState, Room, Slot, TransitionZone } from '../../../shared/types';
import { DEPT_NAMES } from '../../format';
import { ROOM_NAMES } from '../../scene/colours';
import { ZONE_NAMES, ZONE_RULES, roomsNow } from '../../scene/zoneFacts';
import type { RoomNow, ZoneKey } from '../../scene/zoneFacts';
import { anteroomRuns, floorName, placeTowards, planDept, roomReason, shortCode, transitionReason, zoneLetters } from './helpers';
import type { Direction } from './helpers';

const FLOORS = [3, 2, 1, 0];

interface Place {
  code: string; name: string; dept: string; zone: string; reason: string;
  /** Who may enter, the air and the cleaning of the zone it has now; a transition says its rule in `reason`. */
  rules?: string;
}

/** The words of a room's zone: those of its spoken name, and the zone line of the inspector. */
const zoneSaid = (now: RoomNow) => (now.room.dynamic ? `Dynamic, now ${now.zone}` : ZONE_NAMES[now.zone]);
const rulesId = (code: string) => `zone-rules-${code}`;

const spot = (slot: Slot, r: { x: number; z: number; w: number; d: number }): CSSProperties => ({
  left: `${(r.x / slot.w) * 100}%`, top: `${(r.z / slot.d) * 100}%`,
  width: `${(r.w / slot.w) * 100}%`, height: `${(r.d / slot.d) * 100}%`,
});

/** Which way one walks towards the higher zone. */
const arrowOf = (t: TransitionZone, side?: Room['side']) =>
  t.kind === 'screening' ? (t.x === 0 ? '→' : '←') : side === 'N' ? '↑' : '↓';

function RoomBox({ room, slot, now, ...rest }: { room: Room; slot: Slot; now: RoomNow; dim: boolean; place: Place; onPick(p: Place): void }) {
  const short = shortCode(room.code);
  const letters = zoneLetters(now);
  const classes = ['zp-room', `is-${now.room.zone}`, now.room.dynamic && 'dynamic', now.zone === 'red' && 'now-red', `side-${room.side}`]
    .filter(Boolean).join(' ');
  return (
    // The spoken name begins with what is on the plan, then says it in words.
    <Spot {...rest} says={`${short} ${letters}: ${ROOM_NAMES[room.type]}, ${zoneSaid(now)}`} className={classes} style={spot(slot, room)}>
      <span className="zp-words"><b>{short}</b><span>{letters}</span></span>
    </Spot>
  );
}

function Spot({ says, className, style, dim, place, onPick, children }: {
  /** The words on the plan: the spoken name begins with them, so that both kinds of reader mean the same thing. */
  says: string; className: string; style: CSSProperties; dim: boolean; place: Place; onPick(p: Place): void; children: ReactNode;
}) {
  const pick = () => onPick(place);
  return (
    <button
      type="button" tabIndex={-1} className={dim ? `${className} dim` : className} style={style} data-code={place.code}
      aria-label={`${says}. ${place.name}. ${place.reason}`}
      aria-describedby={place.rules && rulesId(place.code)} onPointerEnter={pick} onFocus={pick} onClick={pick}
    >
      {children}
    </button>
  );
}

function Floor({ floor, hospital, now, only }: {
  floor: number; hospital: HospitalResponse; now: Map<number, RoomNow>; only: ZoneKey | null;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const places = new Map<string, Place>();
  const add = (place: Place): Place => {
    places.set(place.code, place);
    return place;
  };
  const onPick = (p: Place) => setPicked(p.code);

  // One tab stop for a floor; the arrow keys go to the place on that side in the plan.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const last = all.length - 1;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? last
      : !e.key.startsWith('Arrow') ? undefined
        : at < 0 ? 0 : placeTowards(all.map((b) => b.getBoundingClientRect()), at, e.key.slice(5).toLowerCase() as Direction);
    if (to === undefined) return;
    e.preventDefault();
    all[to]?.focus();
  };

  const wings = hospital.model.slots.filter((s) => s.floor === floor).sort((a, b) => a.wing - b.wing).map((slot) => {
    const dept = hospital.model.departments.find((d) => d.slotId === slot.id)!;
    const scored = hospital.zones.find((z) => z.dept === dept.code);
    const rooms = hospital.model.rooms.filter((r) => r.dept === dept.code);
    const passages = hospital.transitions.filter((t) => t.dept === dept.code);
    const sideOf = (t: TransitionZone) => rooms.find((r) => r.id === t.roomId)?.side;
    return (
      <div key={slot.id} className="zp-wing">
        <h4>{planDept(dept.code)}</h4>
        <div className="zp-box">
          <div className="zp-corridor" style={spot(slot, { x: 0, z: 9, w: slot.w, d: 4 })} aria-hidden="true">Corridor</div>
          {rooms.map((room) => {
            const state = now.get(room.id);
            return state && (
              <RoomBox
                key={room.id} room={room} slot={slot} now={state} dim={only !== null && only !== state.key} onPick={onPick}
                place={add({
                  code: room.code, name: `${ROOM_NAMES[room.type]} ${room.code}`, dept: DEPT_NAMES[dept.code], zone: zoneSaid(state),
                  reason: roomReason(state, dept.code, scored),
                  rules: `Who: ${ZONE_RULES[state.zone].who}. Air: ${ZONE_RULES[state.zone].air}. Cleaning: ${ZONE_RULES[state.zone].cleaning}.`,
                })}
              />
            );
          })}
          {passages.map((t) => (
            <Spot
              key={t.code} says="Transition" className={`zp-pass ${t.kind}`} style={spot(slot, t)} dim={only !== null && only !== 'transition'} onPick={onPick}
              place={add({
                code: t.code, name: `${t.kind === 'screening' ? 'Screening point' : 'Anteroom'} ${t.code}`, dept: DEPT_NAMES[dept.code],
                zone: ZONE_NAMES.transition, reason: transitionReason(t),
              })}
            >
              {t.kind === 'screening' && <span aria-hidden="true">{arrowOf(t)}</span>}
            </Spot>
          ))}
          {/* The word stands beside a screening point, which is too narrow for it, and once across neighbouring anterooms. */}
          {passages.filter((t) => t.kind === 'screening').map((t) => (
            <span
              key={t.code} aria-hidden="true" className={t.x === 0 ? 'zp-word from-west' : 'zp-word from-east'}
              style={t.x === 0 ? { left: `${(t.w / slot.w) * 100}%` } : { right: `${(t.w / slot.w) * 100}%` }}
            >
              Transition
            </span>
          ))}
          {anteroomRuns(passages).map((run) => (
            <span key={run.first.code} aria-hidden="true" className="zp-run" style={spot(slot, run)}>
              <span>{arrowOf(run.first, sideOf(run.first))} Transition</span>
            </span>
          ))}
        </div>
        {/* On paper there is nothing to point at, so the rooms are named under their wing. */}
        <p className="zp-names">
          {rooms.map((room) => `${shortCode(room.code)} ${ROOM_NAMES[room.type]}`).join(', ')}
        </p>
      </div>
    );
  });

  return (
    <section className="zp-floor" aria-label={`${floorName(floor)}, zones`}>
      <h3>{floorName(floor)}</h3>
      {/* Every place lies in the same cell and only the chosen one is seen, so the box is as high as the longest
          from the start and pointing at a room never moves the plan. */}
      <div className={picked !== null && places.has(picked) ? 'zp-inspect on' : 'zp-inspect'}>
        <p className={picked !== null && places.has(picked) ? 'muted' : 'muted shown'}>Point at a room to see why it is in its zone.</p>
        {[...places.values()].map((p) => (
          <div key={p.code} className={p.code === picked ? 'shown' : undefined}>
            <p><strong>{p.name}</strong>, {p.dept}. Zone: {p.zone}.</p>
            <p>{p.reason}</p>
            {p.rules && <p id={rulesId(p.code)}>{p.rules}</p>}
          </div>
        ))}
      </div>
      <div
        className="zp-wings" role="group" aria-label={`Places on ${floorName(floor).toLowerCase()}. The arrow keys go to the place on that side.`}
        tabIndex={0} onKeyDown={onKey}
      >
        {wings.flatMap((wing, i) => (i === 0 ? [wing] : [<div key={`lift${i}`} className="zp-lifts" aria-hidden="true">Lifts and stairs</div>, wing]))}
      </div>
    </section>
  );
}

export function ZonePlan({ hospital, live, only }: { hospital: HospitalResponse; live: LiveState | null; only: ZoneKey | null }) {
  const now = roomsNow(hospital, live);
  return <div className="zone-plan">{FLOORS.map((floor) => <Floor key={floor} floor={floor} hospital={hospital} now={now} only={only} />)}</div>;
}

// The panel at the left: a department, a room with its beds, or one bed.
import { useRef } from 'react';
import type { ReactNode } from 'react';
import type {
  BedDetail, BedLive, DeptCode, EquipmentRow, HospitalModel, HospitalResponse, LiveState, PatientDetail, Room, TransitionZone,
} from '../../shared/types';
import { ACUITY_NAMES, BED_STATUS, DEPT_NAMES, fmtDateTime, fmtNum } from '../format';
import { Link } from '../router';
import { useApi } from '../useApi';
import { Button } from '../ui';
import { Icon } from '../ui/icons';
import { BED_COLOURS, ROOM_NAMES, aiLamp, bedLook } from './colours';
import { sinceIso } from './facts';
import { usePanelFocus } from './MovePanel';
import { TRANSITION_RULE, ZONE_NAMES, ZONE_RULES, roomsNow, zoneWords } from './zoneFacts';

export type Selection =
  | { kind: 'dept'; dept: DeptCode }
  | { kind: 'room'; roomId: number }
  | { kind: 'bed'; roomId: number; bedId: number }
  | { kind: 'transition'; code: string };

/** What whoever runs the beds may start from a bed. */
interface MoveActions { allowed: boolean; hint: string; start(caseId: number): void }

interface Props {
  move: MoveActions;
  selection: Selection;
  hospital: HospitalResponse;
  live: LiveState | null;
  onSelect(next: Selection): void;
  onClose(): void;
  /** Opens Operations at Triage; left out for who may not triage. */
  onTriage?(): void;
}

const PRESSURE = { positive: 'Positive pressure', negative: 'Negative pressure', neutral: 'Neutral pressure' };
const ISOLATION = { none: 'No isolation', contact: 'Contact isolation', airborne: 'Airborne isolation' };

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="hv-facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Status({ bed }: { bed: BedLive | undefined }) {
  const look = bedLook(bed);
  return (
    <span className="hv-status">
      <i style={{ background: BED_COLOURS[look] }} aria-hidden="true" />
      {BED_STATUS[look].label}
    </span>
  );
}

function zoneText(hospital: HospitalResponse, dept: DeptCode): string {
  const z = hospital.zones.find((row) => row.dept === dept);
  return z ? `${ZONE_NAMES[z.zone]}, score ${fmtNum(z.score, 2)}` : 'Not scored';
}

/** A room's zone at this moment, why it has it, who may enter, air and cleaning. */
function roomZoneFacts(room: Room, hospital: HospitalResponse, live: LiveState | null): [string, ReactNode][] {
  const now = roomsNow(hospital, live).get(room.id);
  if (!now) return [];
  const rules = ZONE_RULES[now.zone];
  const why = now.zone === 'green' ? 'Public or office room' : `Department score: ${zoneText(hospital, room.dept)}`;
  return [
    ['Zone', zoneWords(now)],
    ['Why', why],
    ['Who may enter', rules.who],
    ['Air', `${rules.air}. This room: ${PRESSURE[room.pressure].toLowerCase()}`],
    ['Cleaning', rules.cleaning],
  ];
}

const transitionName = (t: TransitionZone) => (t.kind === 'screening' ? `Screening point ${t.code}` : `Anteroom ${t.code}`);

function TransitionView({ zone }: { zone: TransitionZone }) {
  return (
    <Facts rows={[
      ['Zone', `Transition, from ${zone.from} to ${zone.to}`],
      ['Why', zone.kind === 'screening' ? 'Entrance of the department from a lift lobby' : 'Way into a high-risk room'],
      ['On the way', TRANSITION_RULE],
      ['Size', `${fmtNum(zone.w, 1)} m by ${fmtNum(zone.d, 1)} m`],
    ]} />
  );
}

function TransitionList({ list, onSelect }: { list: TransitionZone[]; onSelect(next: Selection): void }) {
  if (list.length === 0) return null;
  return (
    <>
      <h3>Transition zones</h3>
      <ul className="hv-rows">
        {list.map((t) => (
          <li key={t.code}>
            <button type="button" className="hv-row hv-row-head" onClick={() => onSelect({ kind: 'transition', code: t.code })}>
              <span><strong>{transitionName(t)}</strong></span>
              <span className="hv-muted">{t.from} to {t.to}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function BedRow({ bedId, code, live, onOpen }: { bedId: number; code: string; live: BedLive | undefined; onOpen(): void }) {
  const { data } = useApi<BedDetail>(live?.status === 'occupied' ? `/api/beds/${bedId}` : null, 10000);
  // Ignore an answer about the patient who had this bed a moment ago.
  const patient = data && data.bed.id === bedId && data.state.caseId === live?.caseId ? data.patient : null;
  return (
    <li>
      <button type="button" className="hv-row" onClick={onOpen}>
        <span className="hv-row-head">
          <strong>{code}</strong>
          <Status bed={live} />
        </span>
        {live?.status === 'occupied' && (
          <span className="hv-row-detail">
            {[
              patient?.code,
              live.acuity && `Triage ${live.acuity}`,
              live.isolation && live.isolation !== 'none' ? ISOLATION[live.isolation] : null,
              live.boarding ? 'Waiting for another bed' : null,
            ].filter(Boolean).join(' · ')}
          </span>
        )}
      </button>
    </li>
  );
}

function EquipmentList({ rows, empty }: { rows: EquipmentRow[]; empty: string }) {
  if (rows.length === 0) return <p className="hv-muted">{empty}</p>;
  return (
    <ul className="hv-plain">
      {rows.map((e) => (
        <li key={e.id}>
          <span>{e.type.charAt(0).toUpperCase() + e.type.slice(1)}</span>
          <span className="hv-muted">
            {e.tag} · {e.status === 'in_use' ? 'In use' : e.status === 'available' ? 'Available' : 'In maintenance'}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Who decides at the triage desk, how much the AI may do there, and what came of it. */
/** `open` is given to whoever runs triage: it opens the desk here, in Operations. */
function TriageDeskView({ live, open }: { live: LiveState; open?(): void }) {
  const triage = live.triage!;
  const lamp = aiLamp(triage);
  return (
    <>
      <h3>The triage desk</h3>
      <Facts rows={[
        ['Who decides', triage.mode === 'manual' ? 'A person at the desk' : 'The duty nurse (simulated)'],
        ['At the desk now', `${live.ed.atTriage ?? 0}`],
        ['The AI, as the lamp shows', <span className="hv-status hv-wrap"><i className="hv-lamp" style={{ background: lamp.colour }} aria-hidden="true" />{lamp.words}</span>],
        ['Raised at triage, still here', `${triage.raised.length}`],
      ]} />
      {triage.silencedByWatch && <p className="hv-muted">{triage.silencedByWatch}.</p>}
      <p className="hv-actions">
        {open && <button type="button" className="hv-link" onClick={open}>Open the triage desk</button>}
        <Link to="/triage">Open the full triage page</Link>
        <Link to="/ai">What the AI may do</Link>
      </p>
    </>
  );
}

/** The patient's triage in three lines; the record has all of it. */
function TriageLines({ caseId }: { caseId: number }) {
  const { data } = useApi<PatientDetail>(`/api/patients/${caseId}`);
  const t = data?.id === caseId ? data.triage : null;
  if (!t) return null;
  const { ai, answer } = t;
  return (
    <>
      <h3>How triage went</h3>
      <Facts rows={[
        ['The nurse', `Level ${t.nurseLevel}`],
        ['The AI', ai === null ? 'Off' : !ai.shown ? 'Silent' : answer !== null && ai.level !== null ? `Argued for level ${ai.level}` : 'No warning'],
        ...(answer === null ? [] : [['The answer', answer === 'accepted' ? 'Accepted' : answer === 'rejected' ? 'Turned down' : 'Nobody answered in time'] as [string, ReactNode]]),
        ['In force', t.finalLevel < t.nurseLevel ? <strong>Level {t.finalLevel}, more urgent than before</strong> : `Level ${t.finalLevel}`],
      ]} />
    </>
  );
}

function RoomEquipment({ room }: { room: Room }) {
  const { data, error } = useApi<EquipmentRow[]>(`/api/equipment?dept=${room.dept}`, 10000);
  return (
    <>
      <h3>Equipment in this room</h3>
      {!data && <p className="hv-muted">{error ?? 'Loading…'}</p>}
      {data && <EquipmentList rows={data.filter((e) => e.roomCode === room.code)} empty="No tracked equipment in this room." />}
    </>
  );
}

function RoomView({ room, hospital, live, onSelect, move, onTriage }: { room: Room } & Pick<Props, 'hospital' | 'live' | 'onSelect' | 'move' | 'onTriage'>) {
  const beds = hospital.model.beds.filter((b) => b.roomId === room.id);
  return (
    <>
      <Facts rows={[
        ['Department', (
          <button type="button" className="hv-link" onClick={() => onSelect({ kind: 'dept', dept: room.dept })}>
            {DEPT_NAMES[room.dept]}
          </button>
        )],
        ...roomZoneFacts(room, hospital, live),
      ]} />
      {room.type === 'triage' && live?.triage && <TriageDeskView live={live} open={onTriage} />}
      <TransitionList list={hospital.transitions.filter((t) => t.roomId === room.id)} onSelect={onSelect} />
      {beds.length === 1 ? (
        <>
          <h3>Bed {beds[0].code}</h3>
          <BedView key={beds[0].id} bedId={beds[0].id} live={live} move={move} />
        </>
      ) : beds.length > 1 ? (
        <>
          <h3>Beds</h3>
          <ul className="hv-rows">
            {beds.map((bed) => (
              <BedRow
                key={bed.id}
                bedId={bed.id}
                code={bed.code}
                live={live?.beds.find((l) => l.bedId === bed.id)}
                onOpen={() => onSelect({ kind: 'bed', roomId: room.id, bedId: bed.id })}
              />
            ))}
          </ul>
        </>
      ) : <RoomEquipment room={room} />}
    </>
  );
}

function BedView({ bedId, live, move }: { bedId: number; live: LiveState | null; move: MoveActions }) {
  const state = live?.beds.find((b) => b.bedId === bedId);
  const { data, error, reload } = useApi<BedDetail>(`/api/beds/${bedId}`, 5000);
  const detail = data?.bed.id === bedId ? data : null;
  // The record is polled and may be a moment old: the live state says who is in the bed now.
  const patient = detail && (!state || (state.status === 'occupied' && state.caseId === detail.state.caseId)) ? detail.patient : null;
  const since = state && live && state.status !== 'available'
    ? fmtDateTime(sinceIso(live.nowIso, live.nowMin, state.sinceMin))
    : null;

  return (
    <>
      <p><Status bed={state} />{since && <span className="hv-muted"> since {since}</span>}</p>
      {state?.status === 'occupied' && state.caseId !== null && (
        <div>
          <Button kind="primary" disabled={!move.allowed} onClick={() => move.start(state.caseId!)}>
            <Icon name="arrow" size={16} />Move patient
          </Button>
          {!move.allowed && <p className="hv-muted">{move.hint}</p>}
        </div>
      )}
      {!detail && (
        <p className="hv-muted">
          {error ?? 'Loading the bed record…'}{' '}
          {error && <button type="button" className="hv-link" onClick={reload}>Try again</button>}
        </p>
      )}
      {patient && (
        <>
          <h3>Patient {patient.code}</h3>
          <Facts rows={[
            ['Age and sex', `${patient.age}, ${patient.sex === 'F' ? 'female' : 'male'}`],
            ['Triage', patient.acuity === null ? 'Not triaged yet' : `${patient.acuity}, ${ACUITY_NAMES[patient.acuity]}${patient.acuityImputed ? ' (imputed)' : ''}`],
            ['Diagnosis code', patient.diagnosis ?? 'Not recorded'],
            ['Isolation', ISOLATION[patient.isolation]],
          ]} />
          <p className="hv-actions">
            <Link to={`/patients?id=${patient.id}`}>Open patient record</Link>
            {state?.boarding && <Link to="/queue">Waiting for another bed: open the bed queue</Link>}
          </p>
        </>
      )}
      {patient && live?.triage && <TriageLines key={patient.id} caseId={patient.id} />}
      {detail && (
        <>
          <h3>Equipment</h3>
          <EquipmentList rows={detail.equipment} empty="No equipment at this bed." />
          <h3>Nurses on shift</h3>
          <p className={detail.nurses.length ? undefined : 'hv-muted'}>{detail.nurses.join(', ') || 'None recorded.'}</p>
          <h3>Recent patients</h3>
          {detail.recent.length === 0 ? <p className="hv-muted">None yet.</p> : (
            <ul className="hv-plain">
              {detail.recent.map((r) => (
                <li key={`${r.patientCode}-${r.from}`}>
                  <span>{r.patientCode}</span>
                  <span className="hv-muted">{fmtDateTime(r.from)} to {r.to ? fmtDateTime(r.to) : 'now'}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function DeptView({ dept, hospital, live, onSelect }: { dept: DeptCode } & Pick<Props, 'hospital' | 'live' | 'onSelect'>) {
  const model: HospitalModel = hospital.model;
  const d = live?.departments.find((row) => row.code === dept);
  const rooms = model.rooms.filter((r) => r.dept === dept);
  const occupied = new Set(live?.beds.filter((b) => b.status === 'occupied').map((b) => b.bedId));
  return (
    <>
      <Facts rows={[
        ...(d && d.beds > 0 ? [
          ['Beds occupied', `${d.occupied} of ${d.beds}`],
          ['Free, cleaning', `${d.available} free, ${d.cleaning} cleaning`],
          ['Nurses on shift', `${d.nurses}, for up to ${d.nurseCapacity} patients`],
          ['Waiting for this unit', `${d.pending}`],
        ] as [string, ReactNode][] : []),
        ...(dept === 'ER' && live ? [
          ['In the waiting room', `${live.ed.waiting}`],
          ...(live.triage ? [['At the triage desk', `${live.ed.atTriage ?? 0}`] as [string, ReactNode]] : []),
          ['In the hallway', `${live.ed.hallway}`],
          ['Waiting for a ward bed', `${live.ed.boarding}`],
        ] as [string, ReactNode][] : []),
        ['Zone', zoneText(hospital, dept)],
      ]} />
      <TransitionList list={hospital.transitions.filter((t) => t.dept === dept && t.kind === 'screening')} onSelect={onSelect} />
      <h3>Rooms</h3>
      <ul className="hv-rows">
        {rooms.map((room) => {
          const beds = model.beds.filter((b) => b.roomId === room.id);
          return (
            <li key={room.id}>
              <button type="button" className="hv-row hv-row-head" onClick={() => onSelect({ kind: 'room', roomId: room.id })}>
                <span><strong>{room.code}</strong> {ROOM_NAMES[room.type]}</span>
                {beds.length > 0 && <span className="hv-muted">{beds.filter((b) => occupied.has(b.id)).length}/{beds.length}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function SidePanel({ selection, hospital, live, onSelect, onClose, move, onTriage }: Props) {
  const { model } = hospital;
  const panel = useRef<HTMLElement>(null);
  let title: string;
  let back: { label: string; to: Selection } | null = null;
  let body: ReactNode;

  if (selection.kind === 'dept') {
    title = DEPT_NAMES[selection.dept];
    body = <DeptView dept={selection.dept} hospital={hospital} live={live} onSelect={onSelect} />;
  } else if (selection.kind === 'transition') {
    const zone = hospital.transitions.find((t) => t.code === selection.code)!;
    title = transitionName(zone);
    back = { label: DEPT_NAMES[zone.dept], to: { kind: 'dept', dept: zone.dept } };
    body = <TransitionView zone={zone} />;
  } else {
    const room = model.rooms.find((r) => r.id === selection.roomId)!;
    if (selection.kind === 'room') {
      title = `${ROOM_NAMES[room.type]} ${room.code}`;
      back = { label: DEPT_NAMES[room.dept], to: { kind: 'dept', dept: room.dept } };
      body = <RoomView room={room} hospital={hospital} live={live} onSelect={onSelect} move={move} onTriage={onTriage} />;
    } else {
      title = `Bed ${model.beds.find((b) => b.id === selection.bedId)!.code}`;
      back = { label: `Room ${room.code}`, to: { kind: 'room', roomId: room.id } };
      body = <BedView key={selection.bedId} bedId={selection.bedId} live={live} move={move} />;
    }
  }

  // A new selection is a new block, so its parts enter in steps. Live data never changes the key.
  const shown = selection.kind === 'dept' ? selection.dept : selection.kind === 'transition' ? selection.code
    : selection.kind === 'room' ? `room ${selection.roomId}` : `bed ${selection.bedId}`;

  usePanelFocus(panel, shown);

  return (
    <aside className="hv-panel" aria-label={title} tabIndex={-1} ref={panel}>
      <header className="hv-panel-head">
        <div>
          {back && (
            <button type="button" className="hv-link" onClick={() => onSelect(back.to)}>
              <span aria-hidden="true">‹ </span>{back.label}
            </button>
          )}
          <h2>{title}</h2>
        </div>
        <Button onClick={onClose}><Icon name="close" size={16} />Close</Button>
      </header>
      <div className="hv-panel-body steps" key={shown}>{body}</div>
    </aside>
  );
}

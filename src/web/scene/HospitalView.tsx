// The 3D hospital page. The scene itself is plain three.js (createScene.ts); this component only
// draws the controls over it and passes the live data in.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Acuity, DeptCode, EquipmentRow, HospitalResponse, LiveState, Paged, PatientSummary, RequestView } from '../../shared/types';
import { ACUITY_NAMES, BED_STATUS, DEPT_NAMES, fmtMin, fmtNum } from '../format';
import { useLive } from '../live';
import { Link, useRoute } from '../router';
import { runsTriage, useRole } from '../role';
import { useApi } from '../useApi';
import { Button, Segmented } from '../ui';
import { Icon } from '../ui/icons';
import { BED_COLOURS, LEVEL_COLOURS, NO_LEVEL, RAISED, ROOM_NAMES, ZONE_COLOURS, toMode, waitingColour, waitingPressure } from './colours';
import type { Mode } from './colours';
import { createHospitalScene } from './createScene';
import type { HospitalScene, Marks, PinPosition, SceneCallbacks, Stats } from './createScene';
import { urgentIn, waitingFor } from './facts';
import { ConfirmCard, MoveList, OperationsPanel, QueuePanel, VIEWER_HINT, isManager } from './MovePanel';
import { floorCounts, whyNot } from './moves';
import { useMoves } from './useMoves';
import { RESTARTED, endedSpoken, endedWords } from './reset';
import { StartAgain, useCountdown } from './StartAgain';
import { DYNAMIC_COLOUR, TRANSITION_COLOUR, ZONE_KEYS, ZONE_NAMES, roomsNow, zoneShares } from './zoneFacts';
import type { ZoneKey } from './zoneFacts';
import { declutter, floorCount } from './geometry';
import type { PinBox } from './geometry';
import { SidePanel } from './SidePanel';
import { deskBadge, firstTab } from './TriagePanel';
import type { OpsTab } from './TriagePanel';
import type { Selection } from './SidePanel';
import './scene.css';

/** Used by the private test page only, to open the view in a given state. */
export interface SceneDebug {
  floor?: number;
  mode?: Mode;
  room?: string;
  bed?: string;
  dept?: DeptCode;
  tour?: boolean;
  instant?: boolean;
  onStats?(stats: Stats): void;
}

const MODES: { value: Mode; label: string }[] = [
  { value: 'beds', label: 'Beds' },
  { value: 'triage', label: 'Urgency' },
  { value: 'waiting', label: 'Waiting' },
  { value: 'zones', label: 'Zones' },
  { value: 'equipment', label: 'Equipment' },
];

const SHORT: Record<DeptCode, string> = {
  ER: 'Emergency', RAD: 'Radiology', OPD: 'Clinics', OR: 'Theatres', ICU: 'ICU', LAB: 'Laboratory',
  MED: 'Medical', SDU: 'Step-down', ISO: 'Isolation', SUR: 'Surgical', PSY: 'Mental health', PHA: 'Pharmacy',
};

const FLOOR_NAMES = ['Ground', 'Floor 1', 'Floor 2', 'Floor 3'];
const NARROW = 760;

/** The Zones legend is also the filter: press an entry to keep that zone bright, again to show all. */
function ZoneLegend({ hospital, live, focus, onFocus }: {
  hospital: HospitalResponse; live: LiveState | null; focus: ZoneKey | null; onFocus(next: ZoneKey | null): void;
}) {
  const shares = zoneShares(hospital);
  const redNow = [...roomsNow(hospital, live).values()].filter((r) => r.because).length;
  const colour: Record<ZoneKey, string> = { ...ZONE_COLOURS, dynamic: DYNAMIC_COLOUR, transition: TRANSITION_COLOUR };
  return (
    <ul className="hv-legend hv-zonekeys" aria-label="Zones: press one to show only that zone">
      {ZONE_KEYS.map((key) => (
        <li key={key}>
          <button type="button" aria-pressed={focus === key} onClick={() => onFocus(focus === key ? null : key)}>
            <i style={{ background: colour[key] }} className={key === 'dynamic' ? 'hv-striped' : undefined} aria-hidden="true" />
            {ZONE_NAMES[key]} <b>{fmtNum(shares[key] * 100, 0)}%</b>
            {key === 'dynamic' && <span className="hv-muted">{redNow} red now</span>}
          </button>
        </li>
      ))}
      {/* Not a zone, so nothing to press: it makes the shares add up to the whole floor area. */}
      <li className="hv-rest">Corridors and lifts <b>{fmtNum((1 - ZONE_KEYS.reduce((sum, key) => sum + shares[key], 0)) * 100, 0)}%</b></li>
    </ul>
  );
}

function Legend({ mode }: { mode: Mode }) {
  const key = (colour: string, label: string) => (
    <li key={label}><i style={{ background: colour }} aria-hidden="true" />{label}</li>
  );
  return (
    <ul className="hv-legend" aria-label="Legend">
      {mode === 'beds' && (Object.keys(BED_STATUS) as (keyof typeof BED_STATUS)[]).map((s) => key(BED_COLOURS[s], BED_STATUS[s].label))}
      {mode === 'triage' && [
        ...([1, 2, 3, 4, 5] as Acuity[]).map((a) => key(LEVEL_COLOURS[a], `${a} ${ACUITY_NAMES[a]}`)),
        key(RAISED, 'Ring: raised at triage'), key(NO_LEVEL, 'No patient'),
      ]}
      {mode === 'waiting' && [key(waitingColour(0), 'Nobody waiting'), key(waitingColour(0.5), 'Some waiting'), key(waitingColour(1), 'Many, waiting long')]}
      {mode === 'equipment' && [key('#1f9e8c', 'Equipment, and beds on a ventilator or monitor'), key('#c4c6c8', 'Everything else')]}
    </ul>
  );
}

/** What the scene needs beyond the live state, fetched only in the mode that uses it. */
function useModeData(mode: Mode, queue: boolean) {
  const requests = useApi<RequestView[]>(mode === 'waiting' || queue ? '/api/requests' : null, queue ? 5000 : 10000);
  const on = mode === 'equipment';
  const equipment = useApi<EquipmentRow[]>(on ? '/api/equipment' : null, 10000);
  // Equipment is assigned to a patient; these lists say which bed each patient is in.
  const inpatient = useApi<Paged<PatientSummary>>(on ? '/api/patients?status=inpatient&limit=200' : null, 10000);
  const boarding = useApi<Paged<PatientSummary>>(on ? '/api/patients?status=boarding&limit=200' : null, 10000);
  return { requests: requests.data, requestsError: requests.error, equipment: equipment.data, patients: [...(inpatient.data?.rows ?? []), ...(boarding.data?.rows ?? [])] };
}

const LIVING_KEY = 'hospital-people';

/** The switch "People and traffic", on unless this browser remembers otherwise. */
function useLiving(): [boolean, (on: boolean) => void] {
  const [living, setLiving] = useState(() => {
    try {
      return localStorage.getItem(LIVING_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  const change = (on: boolean) => {
    setLiving(on);
    try {
      localStorage.setItem(LIVING_KEY, on ? 'on' : 'off');
    } catch {
      // Storage can be blocked; the choice then lasts until reload.
    }
  };
  return [living, change];
}

export default function HospitalView({ debug }: { debug?: SceneDebug } = {}) {
  const { hospital, live, connected, change } = useLive();
  const root = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const scene = useRef<HospitalScene | null>(null);
  const pins = useRef(new Map<DeptCode, HTMLButtonElement>());
  const [ready, setReady] = useState(false);
  /** The scene has drawn its first picture. */
  const [drawn, setDrawn] = useState(false);
  /** Why there is no 3D view: this browser cannot draw it, or the graphics card gave it up. */
  const [trouble, setTrouble] = useState<'none' | 'lost' | null>(null);
  const [floor, setFloor] = useState<number | null>(null);
  // The address may name the mode, as the Zones page's "Show in 3D" does; it is followed when it changes.
  const asked = useRoute().params.get('mode');
  const [mode, setMode] = useState<Mode>(debug?.mode ?? toMode(asked));
  const [followed, setFollowed] = useState(asked);
  if (asked !== followed) {
    setFollowed(asked);
    setMode(toMode(asked));
  }
  const [selection, setSelection] = useState<Selection | null>(null);
  const [hover, setHover] = useState<{ roomId: number; bedId: number | null; x: number; y: number } | null>(null);
  const [card, setCard] = useState<DeptCode | null>(null);
  const [zoneFocus, setZoneFocus] = useState<ZoneKey | null>(null);
  const [tour, setTour] = useState<string | null>(null);
  /** The left panel, when it is not about a place: the waiting list or the hospital's settings. */
  const [tool, setTool] = useState<'queue' | 'operations' | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [living, showLiving] = useLiving();
  const [announcement, setAnnouncement] = useState('');
  /** The bed being dragged. */
  const dragged = useRef<number | null>(null);
  const confirmRef = useRef<HTMLFormElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const { role } = useRole();
  const manager = isManager(role);
  /** The tab of Operations, kept while the panel is closed. */
  const [pickedTab, setPickedTab] = useState<OpsTab | null>(null);
  const opsTab = pickedTab ?? firstTab(role);
  /** How often the triage desk was asked for, so that the focus goes to the panel each time. */
  const [deskAsked, setDeskAsked] = useState(0);
  // The list is also needed while a waiting patient is moved, to notice that the suggestion changed.
  const [watching, setWatching] = useState(false);
  const { requests, requestsError, equipment, patients } = useModeData(mode, tool === 'queue' || watching);
  const moves = useMoves({ model: hospital?.model ?? null, scene, live, requests, announce: setAnnouncement, change });
  const moving = moves.state.at !== 'idle';
  useEffect(() => setWatching(moving), [moving]);

  /** Puts the "Suggested" label and the confirm card beside their beds, without re-rendering. */
  const placeMarks = useCallback((marks: Marks) => {
    const tag = label.current;
    if (tag) {
      tag.style.visibility = marks.suggested.visible ? 'visible' : 'hidden';
      tag.style.transform = `translate(-50%, -100%) translate(${Math.round(marks.suggested.x)}px, ${Math.round(marks.suggested.y)}px)`;
    }
    const box = confirmRef.current;
    const el = root.current;
    if (!box || !el) return;
    // Beside the bed, kept inside the view and clear of the panel; a bed out of sight gives the middle.
    const x = marks.target.visible ? marks.target.x + 30 : el.clientWidth / 2;
    const y = marks.target.visible ? marks.target.y - 60 : el.clientHeight / 2 - 120;
    box.style.left = `${Math.round(Math.max(380, Math.min(x, el.clientWidth - box.offsetWidth - 190)))}px`;
    box.style.top = `${Math.round(Math.max(90, Math.min(y, el.clientHeight - box.offsetHeight - 120)))}px`;
  }, []);

  /**
   * Sizes of the pins and of the controls they must not cover. Measured again after React has drawn
   * something new, not on every frame.
   */
  const measured = useRef<{ stale: boolean; width: number; fixed: PinBox[]; boxes: Map<DeptCode, PinBox>; list: PinBox[]; shown: Set<string> }>(
    { stale: true, width: 0, fixed: [], boxes: new Map(), list: [], shown: new Set() },
  );

  /** Moves the pins each rendered frame, without re-rendering React or allocating. */
  const placePins = useCallback((positions: PinPosition[]) => {
    const el = root.current;
    if (!el) return;
    const m = measured.current;
    if (m.stale) {
      m.stale = false;
      const box = el.getBoundingClientRect();
      m.width = box.width;
      m.fixed = [...el.querySelectorAll('[data-obstacle]')].map((o, i) => {
        const r = o.getBoundingClientRect();
        return { id: `#${i}`, x: r.left - box.left + r.width / 2, y: r.top - box.top + r.height / 2, w: r.width, h: r.height, priority: 9 };
      });
      m.boxes.clear();
      for (const [dept, pin] of pins.current) {
        m.boxes.set(dept, { id: dept, x: 0, y: 0, w: pin.offsetWidth, h: pin.offsetHeight, priority: pin.matches(':hover, :focus') ? 2 : 1 });
      }
    }
    m.list.length = 0;
    for (const fixed of m.fixed) m.list.push(fixed);
    for (const p of positions) {
      const box = m.boxes.get(p.dept);
      if (!box || !p.visible || p.x - box.w / 2 < 4 || p.x + box.w / 2 > m.width - 4) continue;
      box.x = p.x;
      box.y = p.y;
      m.list.push(box);
    }
    declutter(m.list, 4, m.shown);
    for (const p of positions) {
      const pin = pins.current.get(p.dept);
      if (!pin) continue;
      pin.classList.toggle('hv-shown', m.shown.has(p.dept));
      const x = Math.round(p.x);
      const y = Math.round(p.y);
      if (pin.dataset.x === String(x) && pin.dataset.y === String(y)) continue;
      pin.dataset.x = String(x);
      pin.dataset.y = String(y);
      pin.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      pin.parentElement?.style.setProperty(`--${p.dept}-x`, `${x}px`);
      pin.parentElement?.style.setProperty(`--${p.dept}-y`, `${y}px`);
    }
  }, []);

  // Anything React drew may have changed a size.
  useEffect(() => {
    measured.current.stale = true;
  });

  /** Tells the scene what the side panel and the floor buttons cover. */
  const fitAroundPanel = useCallback((open: boolean) => {
    const el = root.current;
    if (!el) return;
    const wide = el.clientWidth > NARROW;
    // Shifting the picture under a dragged bed would throw it off the pointer.
    if (dragged.current !== null) return;
    if (!open) scene.current?.setInset(0, 0, 0);
    else if (wide) scene.current?.setInset(372, 170, 0);
    // On a phone the panel is a sheet: centre the room between the top bar and the sheet.
    else scene.current?.setInset(0, 0, Math.round(el.clientHeight * 0.45));
  }, []);

  // The scene is made once; what its callbacks do is read from here, so that it sees today's state.
  const handlers = useRef<Pick<SceneCallbacks, 'onPick' | 'canDrag' | 'onDrag'>>({ onPick: () => {}, canDrag: () => false, onDrag: () => {} });
  handlers.current = {
    onPick: (found) => {
      const s = scene.current;
      if (!s) return;
      if (moving) {
        // While a patient is being moved a click chooses a bed, or goes into a room.
        if (!found) return;
        if (found.bedId === null) s.focusRoom(found.roomId);
        // A bed that is not allowed says why, in the panel or in the open card.
        else moves.pick(found.bedId);
        return;
      }
      if (!found) {
        setSelection(null);
        return;
      }
      setTool(null);
      if (found.transition) {
        setSelection({ kind: 'transition', code: found.transition });
        fitAroundPanel(true);
        return;
      }
      if (found.bedId === null) {
        setSelection({ kind: 'room', roomId: found.roomId });
        fitAroundPanel(true);
        s.focusRoom(found.roomId);
      } else {
        setSelection({ kind: 'bed', roomId: found.roomId, bedId: found.bedId });
      }
    },
    canDrag: (bedId) => manager && moves.state.at !== 'sending' && live?.beds.find((b) => b.bedId === bedId)?.status === 'occupied',
    onDrag: (event) => {
      if (event.type === 'start') {
        const caseId = live?.beds.find((b) => b.bedId === event.bedId)?.caseId;
        if (caseId == null) return;
        dragged.current = event.bedId;
        moves.begin(caseId);
        return;
      }
      const from = dragged.current;
      dragged.current = null;
      // Let go over nothing, or put back. On any other bed the move goes on, also when that bed is refused: the panel says why.
      if (event.type === 'cancel' || event.bedId === null || event.bedId === from) moves.cancel();
      else moves.pick(event.bedId);
    },
  };

  useEffect(() => {
    const container = holder.current;
    if (!hospital || !container || trouble) return;
    const instant = debug?.instant ?? window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let created: HospitalScene;
    try {
      created = createHospitalScene(container, hospital, {
        onFloor: setFloor,
        onPick: (found) => handlers.current.onPick(found),
        canDrag: (bedId) => handlers.current.canDrag(bedId),
        onDrag: (event) => handlers.current.onDrag(event),
        onMarks: placeMarks,
        onHover: setHover,
        onPins: placePins,
        onTour: setTour,
        onStats: debug?.onStats,
        onReady: () => setDrawn(true),
        onContextLost: () => setTrouble('lost'),
      }, { instant });
    } catch (error) {
      console.error(error);
      setTrouble('none');
      return;
    }
    scene.current = created;
    setReady(true);
    return () => {
      scene.current = null;
      setReady(false);
      setDrawn(false);
      created.dispose();
    };
    // `debug` is only read once, by the test page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hospital, trouble, placePins, placeMarks, fitAroundPanel]);

  // The test page can open the view in a given state.
  useEffect(() => {
    const s = scene.current;
    if (!ready || !s || !hospital || !debug) return;
    const { model } = hospital;
    const bed = model.beds.find((b) => b.code === debug.bed);
    const room = model.rooms.find((r) => r.id === bed?.roomId || r.code === debug.room);
    if (debug.dept || room) fitAroundPanel(true);
    if (debug.floor !== undefined) s.setFloor(debug.floor);
    if (debug.dept) {
      s.focusDepartment(debug.dept);
      setSelection({ kind: 'dept', dept: debug.dept });
    }
    if (room) {
      s.focusRoom(room.id);
      setSelection(bed ? { kind: 'bed', roomId: room.id, bedId: bed.id } : { kind: 'room', roomId: room.id });
    }
    if (debug.tour) s.startTour();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (ready && live) scene.current?.setLive(live);
  }, [ready, live]);

  // A scene that is built anew, as after a lost graphics card, is told again.
  useEffect(() => {
    if (ready) scene.current?.setLiving(living);
  }, [ready, living]);

  useEffect(() => {
    if (ready) scene.current?.setMode(mode);
    if (mode !== 'zones') setZoneFocus(null);
  }, [ready, mode]);

  useEffect(() => {
    if (ready) scene.current?.setZoneFocus(zoneFocus);
  }, [ready, zoneFocus]);

  // The emergency department's waiting patients want other units, so there they are found by where they are.
  const longestWait = (dept: DeptCode) =>
    Math.max(0, ...(requests ?? []).filter((r) => (dept === 'ER' ? r.fromDept === 'ER' : r.unit === dept)).map((r) => r.waitMin));

  const patientKey = patients.map((p) => `${p.code}:${p.bedCode}`).join();
  useEffect(() => {
    if (!ready || !hospital) return;
    const waits: Partial<Record<DeptCode, number>> = {};
    for (const r of requests ?? []) {
      waits[r.unit] = Math.max(waits[r.unit] ?? 0, r.waitMin);
      if (r.fromDept === 'ER') waits.ER = Math.max(waits.ER ?? 0, r.waitMin);
    }
    const bedByCode = new Map(hospital.model.beds.map((b) => [b.code, b.id]));
    const bedByPatient = new Map(patients.map((p) => [p.code, p.bedCode]));
    const flagged = new Set<number>();
    for (const e of equipment ?? []) {
      if (e.status !== 'in_use' || !e.patientCode || !/ventilat|monitor/i.test(e.type)) continue;
      const id = bedByCode.get(bedByPatient.get(e.patientCode) ?? '');
      if (id !== undefined) flagged.add(id);
    }
    scene.current?.setData({ longestWait: waits, flagged });
    // `patients` is a new array each render; its contents are in patientKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hospital, requests, equipment, patientKey]);

  // Keep the overlay clear of the top bar, which wraps on narrow screens, and of the bottom controls.
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('.topbar');
    const bottom = root.current?.querySelector<HTMLElement>('.hv-bottom');
    const el = root.current;
    if (!el) return;
    const measure = () => {
      if (bar) el.style.setProperty('--overlay-top', `${bar.offsetHeight}px`);
      if (bottom) el.style.setProperty('--overlay-bottom', `${bottom.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    if (bar) observer.observe(bar);
    if (bottom) observer.observe(bottom);
    measure();
    return () => observer.disconnect();
  }, [hospital, trouble]);

  // Make room for the panel, and outline the chosen room.
  const panelOpen = moving || tool !== null || selection !== null;
  useEffect(() => {
    fitAroundPanel(panelOpen);
    scene.current?.select(!moving && tool === null && selection && (selection.kind === 'room' || selection.kind === 'bed') ? selection.roomId : null);
  }, [ready, selection, tool, moving, panelOpen, fitAroundPanel]);

  const open = useCallback((next: Selection) => {
    fitAroundPanel(true);
    setTool(null);
    setSelection(next);
    if (next.kind === 'room') scene.current?.focusRoom(next.roomId);
    if (next.kind === 'dept') scene.current?.focusDepartment(next.dept);
  }, [fitAroundPanel]);

  const left = useCountdown(live?.restartsAt);
  // Said once, not with every second.
  const spoken = live?.ended ? (live.restartsAt == null ? endedWords(live.nowIso, null) : endedSpoken(live.nowIso)) : null;
  useEffect(() => {
    if (spoken) setAnnouncement(spoken);
  }, [spoken]);
  // Said here and not in Operations, where it would be said again each time the tab is shown.
  const silenced = live?.triage?.silencedByWatch;
  useEffect(() => {
    if (silenced) setAnnouncement(`The watch has silenced the AI. ${silenced}.`);
  }, [silenced]);

  const { cancel, forget } = moves;
  // A viewer cannot move anybody, and a view that is gone has no beds to choose from.
  useEffect(() => {
    if (!manager || trouble) cancel();
  }, [manager, trouble, cancel]);
  // Another run of the hospital: forget what belonged to the old one.
  useEffect(() => {
    const onRestart = () => {
      scene.current?.restart();
      dragged.current = null;
      forget();
      setSelection(null);
      setTool(null);
      setChosen(null);
      setCard(null);
      setAnnouncement('');
    };
    window.addEventListener(RESTARTED, onRestart);
    return () => window.removeEventListener(RESTARTED, onRestart);
  }, [forget]);
  const startMove = useCallback((caseId: number) => {
    setSelection(null);
    moves.begin(caseId);
  }, [moves]);
  const showTool = (next: 'queue' | 'operations') => {
    cancel();
    setSelection(null);
    setTool(tool === next && !moving ? null : next);
  };
  /** Flies to a waiting patient; one without a bed is in the emergency hallway. */
  const showWaiting = (request: RequestView) => {
    setChosen(request.id);
    const bed = hospital?.model.beds.find((b) => b.id === request.fromBedId);
    if (bed) {
      scene.current?.focusRoom(bed.roomId);
      setAnnouncement(`${request.patientCode} is in bed ${bed.code}.`);
    } else {
      scene.current?.focusDepartment('ER');
      setAnnouncement(`${request.patientCode} is in the emergency hallway and holds no bed.`);
    }
  };

  /** Once, when the desk is opened or taken; nothing that happens at the desk moves the camera. */
  const flyToDesk = useCallback(() => {
    const room = hospital?.model.rooms.find((r) => r.type === 'triage');
    if (!room) return;
    fitAroundPanel(true);
    scene.current?.focusRoom(room.id);
  }, [hospital, fitAroundPanel]);
  const openTriage = () => {
    cancel();
    setSelection(null);
    setTool('operations');
    setPickedTab('triage');
    setDeskAsked((n) => n + 1);
    flyToDesk();
  };

  const chooseFloor = useCallback((next: number | null) => {
    setSelection(null);
    scene.current?.setFloor(next);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open dialog has the keyboard to itself.
      if (document.querySelector('dialog[open]')) return;
      const typing = (e.target as HTMLElement).closest?.('input, select, textarea');
      // Escape also leaves the reason box of a move; every other key stays with the field.
      if (e.ctrlKey || e.metaKey || e.altKey || (typing && e.key !== 'Escape')) return;
      // In Operations, Escape only leaves a field: the panel and what was entered stay.
      const field = e.key === 'Escape' ? (e.target as HTMLElement).closest?.('.hv-ops :is(input, select, textarea)') : null;
      if (field) {
        field.closest<HTMLElement>('.hv-ops')?.focus({ preventScroll: true });
        return;
      }
      // Home on a tab goes to the first tab, not to the whole building.
      if (e.key === 'Home' && e.defaultPrevented) return;
      // Enter and Space on a button are its click, which the button handles itself.
      if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).closest?.('button, a, summary')) return;
      if (tour !== null) {
        // Any key ends the tour; Tab still moves the focus.
        scene.current?.stopTour();
        if (e.key === 'Escape') return;
      }
      if (e.key === 'Escape') {
        scene.current?.cancelDrag();
        if (moving) cancel();
        else if (tool) setTool(null);
        else setSelection(null);
      }
      else if (e.key === 'Home' || e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        chooseFloor(null);
      } else if (/^[0-3gG]$/.test(e.key)) {
        chooseFloor(/[gG]/.test(e.key) ? 0 : Number(e.key));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tour, chooseFloor, moving, tool, cancel]);

  const departments = useMemo(
    () => (hospital ? [...hospital.model.departments].sort((a, b) => a.slotId - b.slotId) : []),
    [hospital],
  );
  const floors = hospital ? floorCount(hospital.model) : 0;

  const inpatient = departments.filter((d) => d.kind === 'inpatient').map((d) => live?.departments.find((row) => row.code === d.code));
  const occupied = inpatient.reduce((n, d) => n + (d?.occupied ?? 0), 0);
  const total = inpatient.reduce((n, d) => n + (d?.beds ?? 0), 0);

  const pinText = (code: DeptCode) => {
    const d = live?.departments.find((row) => row.code === code);
    if (mode === 'zones') {
      const z = hospital?.zones.find((row) => row.dept === code);
      return z ? `${ZONE_NAMES[z.zone]} ${fmtNum(z.score, 2)}` : '';
    }
    if (mode === 'waiting') return waitingFor(code, live) ? `${waitingFor(code, live)} waiting` : '';
    if (mode === 'triage') {
      const urgent = urgentIn(bedsOf.get(code) ?? new Set(), live);
      return urgent ? `${urgent} urgent` : '';
    }
    return d && d.beds > 0 ? `${d.occupied}/${d.beds}` : '';
  };

  const bedsOf = useMemo(() => {
    const sets = new Map<DeptCode, Set<number>>();
    for (const b of hospital?.model.beds ?? []) sets.set(b.dept, (sets.get(b.dept) ?? new Set()).add(b.id));
    return sets;
  }, [hospital]);
  const cardRow = card ? live?.departments.find((d) => d.code === card) : undefined;
  const hovered = hover && hospital?.model.rooms.find((r) => r.id === hover.roomId);
  const hoveredBed = moving && hover ? moves.options?.beds.find((b) => b.bedId === hover.bedId) : undefined;
  /** In the Urgency view a bed says its patient's level, so that nobody has to tell colours apart. */
  const hoveredLive = !moving && mode === 'triage' && hover?.bedId != null ? live?.beds.find((b) => b.bedId === hover.bedId) : undefined;
  const hoveredLevel = hoveredLive && {
    code: hospital?.model.beds.find((b) => b.id === hoveredLive.bedId)?.code,
    words: hoveredLive.status !== 'occupied' || hoveredLive.acuity === null ? 'No patient'
      : `Level ${hoveredLive.acuity}, ${ACUITY_NAMES[hoveredLive.acuity].toLowerCase()}${live?.triage?.raised.includes(hoveredLive.caseId ?? -1) ? '. Raised at triage' : ''}`,
  };
  const raised = live?.triage?.raised.length ?? 0;
  const atDesk = live?.triage?.mode === 'manual' && !live.ended ? live.ed.atTriage ?? 0 : 0;
  const badge = deskBadge(live?.triage?.mode, atDesk, role);
  const deskShown = tool === 'operations' && opsTab === 'triage' && !moving;
  const counts = hospital && moves.options && moves.options.kind !== 'none' ? floorCounts(moves.options, hospital.model, floors) : null;

  if (trouble) {
    return (
      <div className="hv hv-message" ref={root} role="alert">
        <h1>{trouble === 'lost' ? 'The 3D view has stopped' : 'The 3D view cannot run here'}</h1>
        <p>
          {trouble === 'lost'
            ? 'The graphics card took its memory back, as it does after a driver restart or when it has too much to do. The hospital itself goes on.'
            : 'This browser did not give the page a WebGL context.'}
          {' '}Everything in the hospital is also on the dashboards.
        </p>
        <p><Button kind="primary" onClick={() => { setFloor(null); setTour(null); setTrouble(null); }}>Load the 3D view again</Button></p>
        <p><Link to="/overview">Open the dashboards</Link></p>
      </div>
    );
  }

  return (
    <div className={`hv${panelOpen ? ' hv-with-panel' : ''}${tour !== null ? ' hv-touring' : ''}${moving ? ' hv-moving' : ''}`} ref={root}>
      <div className="hv-canvas" ref={holder} />

      {!drawn && (
        <p className="hv-loading" role="status">
          {hospital || connected ? 'Loading the hospital…' : 'Cannot reach the server yet. The hospital appears as soon as it answers.'}
        </p>
      )}

      {hospital && (
        <>
          <div className="hv-title" data-obstacle>
            <h1>Nafis</h1>
            <p className="hv-place">{hospital.name}</p>
            <p className="hv-live">
              {live ? (
                <>
                  <span><b>{occupied}</b> of {total} beds occupied</span>
                  <span><b>{live.kpis.pending}</b> waiting for a bed</span>
                  {live.kpis.pending > 0 && <span>longest wait <b>{fmtMin(live.kpis.longestWaitMin)}</b></span>}
                  {raised > 0 && <span><b>{raised}</b> raised at triage</span>}
                </>
              ) : 'Waiting for the live data…'}
            </p>
            <p className="hv-note">Virtual hospital. Patients are drawn from real, de-identified survey records.</p>
          </div>

          <div className="hv-pins">
            {departments.map((d) => {
              const zone = hospital.zones.find((z) => z.dept === d.code)?.zone;
              const pending = waitingFor(d.code, live);
              return (
                <button
                  key={d.code}
                  type="button"
                  className="hv-pin"
                  ref={(el) => {
                    if (el) pins.current.set(d.code, el);
                    else pins.current.delete(d.code);
                  }}
                  onClick={() => open({ kind: 'dept', dept: d.code })}
                  onPointerEnter={() => setCard(d.code)}
                  onPointerLeave={() => setCard(null)}
                  onFocus={() => setCard(d.code)}
                  onBlur={() => setCard(null)}
                >
                  {mode === 'zones' && zone && <i style={{ background: ZONE_COLOURS[zone] }} aria-hidden="true" />}
                  {mode === 'waiting' && (
                    <i style={{ background: waitingColour(waitingPressure(pending, longestWait(d.code))) }} aria-hidden="true" />
                  )}
                  <span>{SHORT[d.code]}</span>
                  <b>{pinText(d.code)}</b>
                </button>
              );
            })}
            {card && (
              <div className="hv-card" role="tooltip" style={{ left: `var(--${card}-x)`, top: `var(--${card}-y)` }}>
                <strong>{DEPT_NAMES[card]}</strong>
                {cardRow && cardRow.beds > 0 ? (
                  <dl>
                    <dt>Occupied</dt><dd>{cardRow.occupied} of {cardRow.beds}</dd>
                    <dt>Free</dt><dd>{cardRow.available}</dd>
                    <dt>Cleaning</dt><dd>{cardRow.cleaning}</dd>
                    <dt>Nurses on shift</dt><dd>{cardRow.nurses}</dd>
                    <dt>Waiting</dt><dd>{waitingFor(card, live)}</dd>
                  </dl>
                ) : card === 'ER' && live ? (
                  <dl>
                    <dt>In the waiting room</dt><dd>{live.ed.waiting}</dd>
                    {live.triage && <><dt>At the triage desk</dt><dd>{live.ed.atTriage ?? 0}</dd></>}
                    <dt>In the hallway</dt><dd>{live.ed.hallway}</dd>
                    <dt>Waiting for a bed</dt><dd>{live.ed.boarding}</dd>
                  </dl>
                ) : <span className="hv-muted">No beds. Select to see its rooms.</span>}
              </div>
            )}
          </div>

          {/* The same access as the pins, for keyboard and screen reader users; shown when focused. */}
          <nav className="hv-deptlist" aria-label="Departments">
            <ul>
              {departments.map((d) => (
                <li key={d.code}>
                  <button type="button" onClick={() => open({ kind: 'dept', dept: d.code })}>
                    {DEPT_NAMES[d.code]}, {FLOOR_NAMES[hospital.model.slots[d.slotId].floor]} {pinText(d.code)}
                  </button>
                </li>
              ))}
            </ul>
          </nav>

          {hovered && !card && (
            <div
              className={`hv-card hv-roomtip${hover.x > (root.current?.clientWidth ?? 0) - 320 ? ' hv-flip' : ''}`}
              style={{ left: hover.x, top: hover.y }}
            >
              {hoveredBed ? (
                <>
                  <strong>{hospital.model.beds.find((b) => b.id === hoveredBed.bedId)?.code}</strong>
                  <span>{hoveredBed.reasons.length ? whyNot(hoveredBed.reasons) : 'This bed can take the patient.'}</span>
                </>
              ) : (
                <>
                  <strong>{hoveredLevel ? hoveredLevel.code : hovered.code}</strong>
                  <span>{hoveredLevel ? hoveredLevel.words : ROOM_NAMES[hovered.type]}</span>
                </>
              )}
            </div>
          )}

          <span className="hv-suggested" ref={label} aria-hidden="true">Suggested</span>

          <nav className="hv-floors" aria-label="Floors" data-obstacle style={{ '--at': floor === null ? 0 : floors - floor } as CSSProperties}>
            <span className="hv-thumb" aria-hidden="true" />
            <button type="button" aria-pressed={floor === null} onClick={() => chooseFloor(null)}>
              <kbd>H</kbd><span>Whole building</span>
            </button>
            {Array.from({ length: floors }, (_, i) => floors - 1 - i).map((f) => (
              <button type="button" key={f} aria-pressed={floor === f} onClick={() => chooseFloor(f)}>
                <kbd>{f}</kbd><span>{FLOOR_NAMES[f] ?? `Floor ${f}`}</span>
                {counts && <em className="hv-count">{counts[f]}<span className="sr-only"> beds can take the patient</span></em>}
              </button>
            ))}
          </nav>

          <div className="hv-bottom" data-obstacle>
            <div className="hv-modes">
              <Button aria-pressed={tool === 'queue'} onClick={() => showTool('queue')}>
                <Icon name="queue" />Bed queue {live && <b>{live.kpis.pending}</b>}
              </Button>
              <Segmented<Mode> label="Colour the hospital by" value={mode} options={MODES} onChange={(m) => setMode(m)} />
              <Button onClick={() => chooseFloor(null)}><Icon name="building" />Home</Button>
              <Button aria-pressed={tool === 'operations'} onClick={() => showTool('operations')}><Icon name="simulation" />Operations {badge !== null && <><b>{badge}</b><span className="sr-only"> at the triage desk</span></>}</Button>
              <Button
                onClick={() => {
                  setSelection(null);
                  setTool(null);
                  cancel();
                  if (tour === null) scene.current?.startTour();
                  else scene.current?.stopTour();
                }}
              >
                <Icon name={tour === null ? 'arrow' : 'close'} />{tour === null ? 'Fly through' : 'Stop the tour'}
              </Button>
            </div>
            {mode === 'zones'
              ? <ZoneLegend hospital={hospital} live={live} focus={zoneFocus} onFocus={setZoneFocus} />
              : <Legend mode={mode} />}
          </div>

          {tour !== null && <p className="hv-caption" role="status">{tour}</p>}

          {tour === null && live?.ended && (
            <div className="hv-ended" data-obstacle>
              <p className="countdown">{endedWords(live.nowIso, left)}</p>
              {manager && <StartAgain hint={VIEWER_HINT} now={left !== null} />}
            </div>
          )}

          {tour === null && atDesk > 0 && !deskShown && (
            <div className="hv-ended" data-obstacle>
              <p>{atDesk === 1 ? 'A patient is' : `${atDesk} patients are`} at {runsTriage(role) ? 'your' : 'the'} triage desk.{live?.triage?.holding ? ` The clock waits for ${runsTriage(role) ? 'you' : 'a decision'}.` : ''}</p>
              {runsTriage(role) && <Button kind="primary" onClick={openTriage}>Open the triage desk</Button>}
            </div>
          )}

          {moving ? <MoveList model={hospital.model} moves={moves} />
            : tool === 'queue' ? (
              <QueuePanel
                model={hospital.model}
                requests={requests}
                error={requestsError}
                chosen={chosen}
                onChoose={showWaiting}
                onMove={startMove}
                onClose={() => setTool(null)}
              />
            ) : tool === 'operations' ? (
              <OperationsPanel
                living={living} onLiving={showLiving} onClose={() => setTool(null)}
                tab={opsTab} onTab={setPickedTab} onTake={flyToDesk} focusKey={`operations ${deskAsked}`}
              />
            )
              : selection && (
                <SidePanel
                  selection={selection}
                  hospital={hospital}
                  live={live}
                  onSelect={open}
                  onClose={() => setSelection(null)}
                  move={{ allowed: manager, hint: VIEWER_HINT, start: startMove }}
                  onTriage={runsTriage(role) ? openTriage : undefined}
                />
              )}

          {(moves.state.at === 'confirm' || moves.state.at === 'sending') && (
            <ConfirmCard key={moves.state.bedId} model={hospital.model} moves={moves} cardRef={confirmRef} />
          )}

          {(moves.note || moves.problem) && (
            <div className="hv-toast">
              {moves.note && (
                <p role="status">
                  <Icon name="check" size={16} />{moves.note.text} <Link to={`/patients?id=${moves.note.caseId}`}>Open patient</Link>
                  <Button onClick={moves.closeNote}>Dismiss</Button>
                </p>
              )}
              {moves.problem && (
                <p role="alert">
                  <Icon name="alert" size={16} />{moves.problem}
                  <Button onClick={moves.closeProblem}>Dismiss</Button>
                </p>
              )}
            </div>
          )}
          <p className="sr-only" role="status">{announcement}</p>
        </>
      )}
    </div>
  );
}

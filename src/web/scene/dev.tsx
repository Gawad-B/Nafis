// Test page only: the real shell and view, with the server replaced by invented data.
// URL parameters: ended=1 (the data has run out), floor=0..3, mode=beds|waiting|zones|equipment, room=MED-N1, bed=ICU-N1-1,
// dept=MED, tour=1, freeze=1 (no flights), stats=1, real=1 (live data from the server on 4310).
import { DEPT_RISK, zoneReport } from '../../core/zones';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/hanken-grotesk/index.css';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/ui.css';
import '../styles/motion.css';
import { HOSPITAL_NAME, buildHospital } from '../../core/building';
import type {
  Acuity, BedDetail, BedLive, BlockReason, DeptCode, EquipmentRow, HospitalResponse, LiveState, MoveOptions, PatientSummary,
  RequestView, UnitCode,
} from '../../shared/types';
import { LiveProvider } from '../live';
import { HospitalShell } from '../shell';
import { hash01 } from './colours';
import type { Mode } from './colours';
import HospitalView from './HospitalView';
import { lifeDebug } from './life/debug';
import { minToIso } from '../../core/time';
import { START_MIN } from './reset';

const model = buildHospital();
const NOW_MIN = START_MIN + 100;
const NOW_ISO = '2026-04-05T09:40:00.000Z';

const beds: BedLive[] = model.beds.map((bed) => {
  const k = hash01(bed.id * 3 + 1);
  // Two patients who need isolation, so that two dynamic rooms show their red state.
  const isolated = bed.code === 'ER-N4-2' ? 'airborne' : bed.code === 'SDU-S4-1' ? 'contact' : null;
  const status = isolated ? 'occupied' : k < 0.82 ? 'occupied' : k < 0.88 ? 'cleaning' : 'available';
  const occupied = status === 'occupied';
  return {
    bedId: bed.id,
    status,
    caseId: occupied ? 1000 + bed.id : null,
    sinceMin: NOW_MIN - Math.floor(hash01(bed.id + 9) * 3000),
    cleaningUntilMin: status === 'cleaning' ? NOW_MIN + 25 : null,
    acuity: occupied ? ((1 + Math.floor(hash01(bed.id + 4) * 5)) as Acuity) : null,
    isolation: occupied ? isolated ?? (bed.dept === 'ISO' ? 'airborne' : 'none') : null,
    sex: occupied ? (hash01(bed.id + 2) > 0.5 ? 'F' : 'M') : null,
    boarding: occupied && (bed.dept === 'ER' ? hash01(bed.id + 7) > 0.68 : bed.dept === 'ICU' && hash01(bed.id + 7) > 0.8),
  };
});

const PENDING: Partial<Record<DeptCode, number>> = { MED: 5, ICU: 2, SDU: 1, SUR: 3, ISO: 0, PSY: 1 };
const code = (caseId: number) => `P-${String(caseId).padStart(5, '0')}`;
const bedOf = (bedId: number) => beds[bedId - 1];

let live: LiveState = {
  nowIso: NOW_ISO,
  nowMin: NOW_MIN,
  running: true,
  speed: 10,
  mode: 'auto',
  policy: 'optimiser',
  ended: false,
  run: '1',
  restartsAt: null,
  beds,
  departments: model.departments.map((d) => {
    const own = model.beds.filter((b) => b.dept === d.code).map((b) => bedOf(b.id));
    return {
      code: d.code,
      beds: own.length,
      occupied: own.filter((b) => b.status === 'occupied').length,
      cleaning: own.filter((b) => b.status === 'cleaning').length,
      available: own.filter((b) => b.status === 'available').length,
      nurses: Math.ceil(own.length / (d.nurseRatio ?? 6)),
      nurseCapacity: Math.ceil(own.length / (d.nurseRatio ?? 6)) * (d.nurseRatio ?? 0),
      pending: PENDING[d.code] ?? 0,
    };
  }),
  ed: { waiting: 6, inBays: 22, hallway: 1, boarding: 8 },
  kpis: {
    occupancy: 0.85, pending: 12, longestWaitMin: 214, meanWait24hMin: 62,
    ventilatorsInUse: 5, ventilatorsTotal: 12, admissions24h: 17, discharges24h: 15,
  },
};

// The same report the server computes.
const zones = zoneReport(model, DEPT_RISK);
const hospital: HospitalResponse = {
  name: HOSPITAL_NAME,
  model,
  zones: zones.rows.map((r) => ({ dept: r.dept, score: r.total, zone: r.zone })),
  roomZones: zones.rooms,
  transitions: zones.transitions,
};

const patient = (b: BedLive): PatientSummary => {
  const bed = model.beds[b.bedId - 1];
  return {
    id: b.caseId!, code: code(b.caseId!), age: 20 + Math.floor(hash01(b.bedId) * 65), sex: b.sex!,
    acuity: b.acuity!, acuityImputed: false, diagnosis: 'J18.9', isolation: b.isolation!,
    arrivedAt: NOW_ISO, status: b.boarding ? 'boarding' : 'inpatient', dept: bed.dept, bedCode: bed.code,
  };
};

const equipment: EquipmentRow[] = model.rooms.flatMap((room, i) => {
  const types: Partial<Record<typeof room.type, string>> = {
    ct: 'CT scanner', mri: 'MRI scanner', xray: 'X-ray unit', ultrasound: 'Ultrasound', theatre: 'Anaesthetic machine',
    icu: 'Ventilator', aiir: 'Patient monitor', resus: 'Defibrillator', lab: 'Analyser',
  };
  const type = types[room.type];
  if (!type) return [];
  const bed = model.beds.find((b) => b.roomId === room.id);
  const state = bed && bedOf(bed.id);
  return [{
    id: i + 1, tag: `EQ-${100 + i}`, type, riskClass: 'IIb' as const, dept: room.dept, roomCode: room.code,
    status: state?.status === 'occupied' ? ('in_use' as const) : ('available' as const),
    patientCode: state?.caseId ? code(state.caseId) : null, nextServiceOn: '2026-05-01',
  }];
});

function answer(url: string): unknown {
  const path = url.split('?')[0];
  if (path === '/api/hospital') return hospital;
  if (path === '/api/live' || path === '/api/clock') return live;
  if (path === '/api/equipment') {
    const dept = new URLSearchParams(url.split('?')[1]).get('dept');
    return dept ? equipment.filter((e) => e.dept === dept) : equipment;
  }
  if (path === '/api/patients') return { rows: beds.filter((b) => b.caseId).map(patient), total: 0 };
  if (path === '/api/requests') return requests();
  const match = path.match(/^\/api\/beds\/(\d+)$/);
  if (match) {
    const bed = model.beds[Number(match[1]) - 1];
    const state = bedOf(bed.id);
    const room = model.rooms.find((r) => r.id === bed.roomId)!;
    const detail: BedDetail = {
      bed, room, state, patient: state.caseId ? patient(state) : null,
      equipment: equipment.filter((e) => e.roomCode === room.code),
      nurses: ['N-014', 'N-022'],
      recent: [{ patientCode: 'P-00871', from: '2026-04-02T11:00:00.000Z', to: '2026-04-04T16:30:00.000Z' }],
    };
    return detail;
  }
  const moves = path.match(/^\/api\/patients\/(\d+)\/moves$/);
  if (moves) return movesFor(Number(moves[1]));
  return null;
}

/** A made-up answer in the shape of the server's: waiting patients and settled ones. */
function movesFor(caseId: number): MoveOptions | null {
  const waiting = requests().find((r) => r.caseId === caseId);
  const from = beds.find((b) => b.caseId === caseId)?.bedId ?? waiting?.fromBedId ?? null;
  if (!waiting && from === null) return null;
  const home = from === null ? null : model.beds[from - 1];
  const unit = (waiting?.unit ?? home!.dept) as UnitCode;
  return {
    caseId, patientCode: code(caseId), kind: waiting ? 'request' : 'transfer', requestId: waiting?.id ?? null,
    fromBedId: from, unit, suggestedBedId: waiting?.suggestion.bedId ?? null, why: null,
    beds: model.beds.filter((b) => !['ER'].includes(b.dept) && b.id !== from).map((b) => {
      const reasons: BlockReason[] = [];
      if (bedOf(b.id).status !== 'available') reasons.push('bed_unavailable');
      if (b.dept !== unit && !['MED', 'SUR', 'SDU'].includes(b.dept)) reasons.push('unit_not_allowed');
      const offUnit = b.dept === unit ? 0 : 6;
      const distance = home && home.dept !== b.dept ? 9.5 : 0;
      return { bedId: b.id, reasons, cost: reasons.length ? null : { offUnit, aiir: 0, single: 0, distance, total: offUnit + distance / 10 } };
    }),
  };
}

/** Waiting patients: some in an emergency bay, one in the hallway. */
function requests(): RequestView[] {
  const bays = beds.filter((b) => b.boarding);
  const units: UnitCode[] = ['MED', 'MED', 'ICU', 'SUR', 'SDU', 'MED'];
  return units.map((unit, i) => {
    const bay = i === 1 ? undefined : bays[i];
    const caseId = bay?.caseId ?? 5000 + i;
    const free = model.beds.find((b) => b.dept === unit && bedOf(b.id).status === 'available');
    const score = { acuity: 30, wait: 20, context: 0, total: 50 };
    return {
      id: i + 1, caseId, patientCode: code(caseId), requestedMin: NOW_MIN - 214 + i * 30, unit, isolation: 'none' as const,
      sex: 'F' as const, acuity: (2 + (i % 3)) as Acuity, fromBedId: bay?.bedId ?? null,
      fromDept: bay ? model.beds[bay.bedId - 1].dept : ('ER' as const), age: 40 + i, diagnosis: 'J18.9',
      waitMin: 214 - i * 30, targetMin: 120,
      suggestion: { requestId: i + 1, bedId: free?.id ?? null, policy: 'optimiser' as const, score, cost: null, alternatives: [], blocked: {} },
    };
  }).filter((r) => !moved.has(r.caseId));
}

/** What the server would do, so that the roll can be tried without one. */
const moved = new Set<number>();
function assign(caseId: number, bedId: number) {
  const from = beds.find((b) => b.caseId === caseId);
  const next = [...live.beds];
  next[bedId - 1] = { ...(from ?? beds.find((b) => b.status === 'occupied')!), bedId, caseId, status: 'occupied', boarding: false };
  if (from) {
    next[from.bedId - 1] = { ...from, status: 'cleaning', caseId: null, acuity: null, isolation: null, sex: null, boarding: false };
  }
  moved.add(caseId);
  beds.splice(0, beds.length, ...next);
  live = { ...live, beds: next };
  streams.forEach((send) => send({ data: JSON.stringify(live) }));
  return live;
}
const streams: ((e: { data: string }) => void)[] = [];

const atStart = { beds: [...beds], live };
// dev.html?ended=1: the patient data has run out.
if (new URLSearchParams(window.location.search).has('ended')) {
  live = { ...live, ended: true, running: false, restartsAt: Date.now() + 20_000 };
  // And, as the server does, it starts again by itself.
  setTimeout(() => reset(), 20_000);
}
let runs = 1;
/** POST /api/reset: the starting hospital again. */
function reset() {
  moved.clear();
  beds.splice(0, beds.length, ...atStart.beds);
  // The clock goes back to the start, as on the real server.
  // The clock always runs afterwards, also when it was paused.
  live = { ...atStart.live, nowMin: START_MIN, nowIso: minToIso(START_MIN), running: true, ended: false, run: String(++runs), restartsAt: null };
  streams.forEach((send) => send({ data: JSON.stringify(live) }));
  return live;
}

const real = new URLSearchParams(window.location.search).has('real');
const serverFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  if (real) return serverFetch(input, { ...init, method: 'GET', body: undefined });
  const post = String(input).match(/^\/api\/(requests|patients)\/(\d+)\/(decision|transfer)$/);
  let body: unknown;
  if (String(input) === '/api/reset' && init?.method === 'POST') body = reset();
  else
  if (post && init?.method === 'POST') {
    const sent = JSON.parse(String(init.body)) as { bedId: number };
    const caseId = post[1] === 'requests' ? requests().find((r) => r.id === Number(post[2]))!.caseId : Number(post[2]);
    body = assign(caseId, sent.bedId);
  } else body = answer(String(input));
  return new Response(JSON.stringify(body ?? { error: 'Not in the test data.' }), { status: body ? 200 : 404 });
};
class StillStream {
  static CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  addEventListener(_: string, send: (e: { data: string }) => void) {
    streams.push(send);
  }
  close() {}
}
if (!real) window.EventSource = StillStream as unknown as typeof EventSource;

const q = new URLSearchParams(window.location.search);
const stats = q.has('stats') ? document.body.appendChild(document.createElement('pre')) : null;
if (stats) stats.style.cssText = 'position:fixed;right:8px;bottom:0;z-index:9;margin:0;font:11px monospace;color:#1b2733;background:#fff';

// This page can show made-up readings, so it says when it does.
// (Not on a phone, where it would cover the legend.)
if (!real && window.innerWidth >= 760) {
  const note = document.body.appendChild(document.createElement('p'));
  note.textContent = 'Development page: the data shown is invented.';
  note.style.cssText = 'position:fixed;left:8px;bottom:6px;z-index:9;margin:0;padding:2px 8px;border-radius:6px;font:11px sans-serif;color:#1b2733;background:#fff';
}

// life_t=seconds lived on top; life_watch=distance,azimuth,elevation[,height] looks at somebody walking.
const lifeQuery = new URLSearchParams(window.location.search);
lifeDebug.at = Number(lifeQuery.get('life_t') ?? 0);
const watching = lifeQuery.get('life_watch')?.split(',').map(Number);
if (watching) lifeDebug.watch = { distance: watching[0], azimuth: watching[1], elevation: watching[2], height: watching[3] };
lifeDebug.of = lifeQuery.get('life_of') ?? undefined;

let peak = { calls: 0, triangles: 0 };
const debug = {
  floor: q.has('floor') ? Number(q.get('floor')) : undefined,
  mode: (q.get('mode') ?? undefined) as Mode | undefined,
  room: q.get('room') ?? undefined,
  bed: q.get('bed') ?? undefined,
  dept: (q.get('dept') ?? undefined) as DeptCode | undefined,
  tour: q.has('tour'),
  instant: q.has('freeze') ? true : undefined,
  onStats(s: { calls: number; triangles: number }) {
    // The highest counts include the frames that also redraw the static shadow map.
    peak = { calls: Math.max(peak.calls, s.calls), triangles: Math.max(peak.triangles, s.triangles) };
    const shown = { ...s, peak };
    (window as unknown as { __scene: object }).__scene = shown;
    if (stats) stats.textContent = JSON.stringify(shown);
  },
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LiveProvider>
      <HospitalShell>
        <HospitalView debug={debug} />
      </HospitalShell>
    </LiveProvider>
  </StrictMode>,
);

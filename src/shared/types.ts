// The contract between core, etl, server and web. Types only, no logic.
// Time inside the engine is whole minutes since the hospital epoch (a midnight).

export type DeptCode =
  | 'ER' | 'RAD' | 'OPD' | 'OR' | 'ICU' | 'LAB'
  | 'MED' | 'SDU' | 'ISO' | 'SUR' | 'PSY' | 'PHA';
export type UnitCode = 'ICU' | 'SDU' | 'MED' | 'SUR' | 'PSY' | 'ISO';
export type Acuity = 1 | 2 | 3 | 4 | 5;
export type Isolation = 'none' | 'contact' | 'airborne';
export type Sex = 'F' | 'M';
export type BedStatus = 'available' | 'occupied' | 'cleaning';
export type Policy = 'fcfs' | 'priority' | 'optimiser';
export type Zone = 'green' | 'yellow' | 'red';
export type Role = 'viewer' | 'bed_manager';

// ---------- Building ----------

export interface Slot { id: number; floor: number; wing: number; x: number; z: number; w: number; d: number }

export interface Department {
  code: DeptCode;
  name: string;
  kind: 'inpatient' | 'emergency' | 'support';
  slotId: number;
  /** Patients one nurse may look after; null where there are no beds. */
  nurseRatio: number | null;
}

export type RoomType =
  | 'resus' | 'triage' | 'bay' | 'waiting' | 'ct' | 'mri' | 'control' | 'office' | 'xray' | 'ultrasound'
  | 'reception' | 'clinic' | 'theatre' | 'prep' | 'recovery' | 'icu' | 'aiir' | 'station' | 'store'
  | 'lab' | 'coldstore' | 'ward' | 'single' | 'therapy' | 'dayroom' | 'pharmacy' | 'meeting' | 'server';

export interface Room {
  id: number;
  dept: DeptCode;
  /** e.g. "MED-N1": side and position from the west. */
  code: string;
  type: RoomType;
  side: 'N' | 'S';
  /** Metres, relative to the slot origin. */
  x: number; z: number; w: number; d: number;
  pressure: 'positive' | 'negative' | 'neutral';
}

export interface Bed {
  id: number;
  /** e.g. "MED-N1-2". */
  code: string;
  roomId: number;
  dept: DeptCode;
  /** Centre of the bed in metres, relative to the slot origin. */
  x: number; z: number;
}

export interface HospitalModel { slots: Slot[]; departments: Department[]; rooms: Room[]; beds: Bed[] }

// ---------- Cases and engine ----------

export interface CasePhase { unit: UnitCode; minutes: number }

/** One emergency visit. `phases` is empty when the patient went home. */
export interface CareCase {
  id: number;
  arrivalMin: number;
  /** First contact with a provider: the patient enters a bay. */
  roomedMin: number;
  /** Not admitted: when they leave. Admitted: when the bed is requested. */
  edEndMin: number;
  acuity: Acuity;
  sex: Sex;
  age: number;
  isolation: Isolation;
  needsVentilator: boolean;
  phases: CasePhase[];
}

export interface NurseRoster {
  /** Nurses on the morning (06-14), evening (14-22) and night (22-06) shift. */
  base: Partial<Record<DeptCode, [number, number, number]>>;
  /** Key `${dept}:${shiftIndex}`, shiftIndex = floor((minute - 360) / 480). */
  overrides: Record<string, number>;
}

export interface EngineConfig { policy: Policy; mode: 'auto' | 'manual'; cleaningMinutes: number }

export interface PendingRequest {
  id: number;
  caseId: number;
  requestedMin: number;
  unit: UnitCode;
  isolation: Isolation;
  sex: Sex;
  acuity: Acuity;
  /** The bed held while waiting: an emergency bay, an ICU bed, or null (hallway). */
  fromBedId: number | null;
  fromDept: DeptCode;
}

export type BlockReason =
  | 'bed_unavailable' | 'unit_not_allowed' | 'needs_aiir' | 'needs_single' | 'sex_mismatch' | 'nurse_capacity';

export interface ScoreParts { acuity: number; wait: number; context: number; total: number }
export interface CostParts { offUnit: number; aiir: number; single: number; distance: number; total: number }

export interface Suggestion {
  requestId: number;
  /** null: keep waiting. */
  bedId: number | null;
  policy: Policy;
  score: ScoreParts;
  cost: CostParts | null;
  /** Other allowed beds, cheapest first, at most 5. */
  alternatives: { bedId: number; cost: CostParts }[];
  /** When bedId is null: how many beds each rule excluded. */
  blocked: Partial<Record<BlockReason, number>>;
}

export type EngineEvent =
  | { t: number; kind: 'ed_arrive'; caseId: number }
  | { t: number; kind: 'ed_roomed'; caseId: number; bedId: number | null }
  | { t: number; kind: 'ed_leave'; caseId: number; bedId: number | null }
  | { t: number; kind: 'request'; request: PendingRequest }
  | {
      t: number; kind: 'assign'; requestId: number; caseId: number; unit: UnitCode; bedId: number;
      fromBedId: number | null; offUnit: boolean; waitMin: number;
      method: Policy | 'manual'; decidedBy: string; override: boolean; reason: string | null;
    }
  | {
      /** The bed manager moved a settled patient. It answers no bed request, so it never counts as a wait. */
      t: number; kind: 'transfer'; caseId: number; unit: UnitCode; bedId: number; fromBedId: number;
      offUnit: boolean; decidedBy: string; reason: string;
    }
  | { t: number; kind: 'cleaning'; bedId: number; untilMin: number }
  | { t: number; kind: 'bed_ready'; bedId: number }
  | { t: number; kind: 'discharge'; caseId: number; bedId: number };

export interface BedState {
  bedId: number;
  status: BedStatus;
  caseId: number | null;
  sinceMin: number;
  cleaningUntilMin: number | null;
}

/** Plain JSON. Restoring it must continue exactly as if the engine had never stopped. */
export interface EngineSnapshot { version: 1; nowMin: number; config: EngineConfig; data: unknown }

// ---------- API: live hospital ----------

export interface BedLive extends BedState {
  acuity: Acuity | null;
  isolation: Isolation | null;
  sex: Sex | null;
  /** The occupant is waiting for another bed. */
  boarding: boolean;
}

export interface DeptLive {
  code: DeptCode;
  beds: number; occupied: number; cleaning: number; available: number;
  nurses: number; nurseCapacity: number;
  /** Requests whose home unit is this department. */
  pending: number;
}

export interface LiveState {
  nowIso: string;
  nowMin: number;
  running: boolean;
  /** Virtual minutes per real second. */
  speed: number;
  mode: 'auto' | 'manual';
  policy: Policy;
  /** The generated timeline has run out. */
  ended: boolean;
  /** Real time (epoch ms) at which an ended hospital starts again by itself; null while the timeline runs. */
  restartsAt?: number | null;
  /** One run of the hospital: another value after every restart, and when the server finds another saved hospital. */
  run?: string;
  beds: BedLive[];
  departments: DeptLive[];
  ed: { waiting: number; inBays: number; hallway: number; boarding: number };
  kpis: {
    /** Inpatient beds only, 0..1. */
    occupancy: number;
    pending: number;
    longestWaitMin: number;
    /** Bed waits completed in the last 24 virtual hours. */
    meanWait24hMin: number | null;
    ventilatorsInUse: number; ventilatorsTotal: number;
    admissions24h: number; discharges24h: number;
  };
}

export interface HospitalResponse {
  name: string;
  model: HospitalModel;
  zones: { dept: DeptCode; score: number; zone: Zone }[];
  roomZones: RoomZone[];
  transitions: TransitionZone[];
}

export interface RequestView extends PendingRequest {
  patientCode: string;
  age: number;
  diagnosis: string | null;
  waitMin: number;
  /** Target wait for this triage level, minutes. */
  targetMin: number;
  suggestion: Suggestion;
}

export interface DecisionBody { action: 'accept' | 'override'; bedId: number; reason?: string }

/** Where one patient may go right now, for choosing a bed by hand. */
export interface MoveOptions {
  caseId: number;
  patientCode: string;
  /** request: waiting for a bed (use the decision route). transfer: settled in a bed. none: cannot be moved, see `why`. */
  kind: 'request' | 'transfer' | 'none';
  requestId: number | null;
  fromBedId: number | null;
  /** The care unit the patient needs. */
  unit: UnitCode | null;
  suggestedBedId: number | null;
  /** In plain words, when kind is none. */
  why: string | null;
  /** Every inpatient bed except the one the patient holds. No reasons means allowed; only then is there a cost. */
  beds: { bedId: number; reasons: BlockReason[]; cost: CostParts | null }[];
}

export interface TransferBody { bedId: number; reason: string }

export interface ClockBody {
  running?: boolean; speed?: number; mode?: 'auto' | 'manual'; policy?: Policy;
}

export interface PatientSummary {
  id: number; code: string; age: number; sex: Sex;
  acuity: Acuity; acuityImputed: boolean; diagnosis: string | null; isolation: Isolation;
  arrivedAt: string;
  status: 'waiting' | 'in_ed' | 'boarding' | 'inpatient' | 'discharged' | 'left_ed';
  dept: DeptCode | null; bedCode: string | null;
}

export interface PatientDetail extends PatientSummary {
  vitals: { tempC: number | null; pulse: number | null; resp: number | null; sbp: number | null; dbp: number | null; spo2: number | null };
  /** Simulated: arrival to first provider in this hospital. null: not seen yet. */
  providerWaitMin: number | null;
  /** The source record had no waiting time, so a typical one was filled in. */
  waitImputed: boolean;
  /** Minutes this patient really boarded in the source hospital. */
  realBoardedMin: number | null;
  losDays: number | null; losImputed: boolean;
  stays: { bedCode: string; dept: DeptCode; from: string; to: string | null; method: string; waitMin: number | null; override: boolean; transfer: boolean; reason: string | null }[];
}

export interface Paged<T> { rows: T[]; total: number }

export interface EquipmentRow {
  id: number; tag: string; type: string; riskClass: 'I' | 'IIa' | 'IIb' | 'III';
  dept: DeptCode; roomCode: string | null;
  status: 'in_use' | 'available' | 'maintenance';
  patientCode: string | null; nextServiceOn: string;
}

export interface BedDetail {
  bed: Bed; room: Room; state: BedLive; patient: PatientSummary | null;
  equipment: EquipmentRow[];
  nurses: string[];
  recent: { patientCode: string; from: string; to: string | null }[];
}

// ---------- API: resources ----------

export type ShiftName = 'morning' | 'evening' | 'night';

export interface StaffRow {
  id: number; code: string; role: 'nurse' | 'doctor'; dept: DeptCode;
  onShift: boolean; shift: ShiftName | 'off' | 'absent';
}

/** Nurses for the current virtual day. gapPct = max(0, required - present) / required * 100. */
export interface StaffingGap {
  dept: DeptCode; shift: ShiftName; required: number; rostered: number; present: number; gapPct: number;
}

// ---------- API: analytics ----------

export interface OccupancyPoint { hour: string; dept: UnitCode; occupied: number; beds: number }

export interface WaitStats {
  /** Patients placed on each virtual day, oldest first. A day on which nobody was placed has no row. */
  daily: { day: string; n: number; meanMin: number; p90Min: number }[];
  byAcuity: { acuity: Acuity; n: number; meanMin: number; p90Min: number; targetMin: number;
    /** null while no outcome is decided yet. */
    withinTarget: number | null }[];
  byDept: { dept: UnitCode; n: number; meanMin: number; p90Min: number }[];
  /** All patients waiting for a bed right now, in the emergency department or in a ward. byAcuity and byDept count them with their wait so far. */
  stillWaiting: { n: number; meanMin: number; longestMin: number; overTarget: number };
  /** Boarding time recorded in the source hospitals, for comparison. */
  realBoarding: { n: number; meanMin: number; medianMin: number; p90Min: number };
}

export interface UtilisationRow { resource: string; group: string; used: number; capacity: number; ratio: number }

export interface GapRow {
  indicator: string; target: number; unit: string; lowerIsBetter: boolean;
  /** All three are null when nothing was measured in the last 7 days. */
  current: number | null; gapPct: number | null; met: boolean | null;
}

export interface QualityReport {
  process: 'provider_wait' | 'bed_wait';
  title: string;
  uslMin: number;
  /** Of the units: patients still waiting who are already past the limit. */
  stillWaiting: number;
  units: number; defects: number; dpmo: number; yield: number; sigmaLevel: number;
  mean: number; sd: number; cpk: number;
  chart: { label: string; value: number; outOfControl: boolean }[];
  centre: number; ucl: number; lcl: number;
  pareto: { cause: string; count: number; cumulative: number }[];
}

export interface AuditRow { id: number; at: string; actor: string; action: string; entity: string; detail: string }

// ---------- API: zones and layout ----------

export type RiskFactor = 'infection' | 'air' | 'access' | 'equipment' | 'training';

export interface ZoneRow {
  dept: DeptCode; name: string;
  scores: Record<RiskFactor, number>;
  total: number; zone: Zone;
  /** The factor with the largest weighted contribution. */
  top: RiskFactor;
  areaM2: number;
  /** Smallest single-factor change that moves the department to another zone, if any. */
  flip: { factor: RiskFactor; from: number; to: number; zone: Zone } | null;
}
/** The zone of one room: public and office rooms are green whatever their department is. */
export interface RoomZone {
  roomId: number;
  /** For a dynamic room: its zone while nobody in it needs isolation. */
  zone: Zone;
  /** The room changes zone with its patients: red while one of them needs isolation. */
  dynamic: boolean;
}
/**
 * A place that people pass through between two zones.
 * screening: at the entrance of a department, green to yellow. anteroom: inside the door of a high-risk room, yellow to red.
 */
export interface TransitionZone {
  /** e.g. "ICU-E1" for a screening point, "ICU-N1-A" for the anteroom of room ICU-N1. */
  code: string;
  kind: 'screening' | 'anteroom';
  dept: DeptCode;
  /** The room an anteroom belongs to; null for a screening point. */
  roomId: number | null;
  from: Zone; to: Zone;
  /** Metres, relative to the slot origin, as for rooms. */
  x: number; z: number; w: number; d: number;
}
export interface ZoneReport {
  rooms: RoomZone[];
  transitions: TransitionZone[];
  weights: Record<RiskFactor, number>;
  rows: ZoneRow[];
  area: { label: string; m2: number; share: number }[];
}

export type LayoutMethod = 'local_search' | 'annealing' | 'genetic';
export interface FlowRow { a: DeptCode; b: DeptCode; trips: number }
export interface LayoutResult {
  method: LayoutMethod;
  /** layout[slotId] = department */
  layout: DeptCode[];
  cost: number;
  convergence: { evaluations: number; best: number }[];
  ms: number;
}
export interface LayoutReport {
  current: { layout: DeptCode[]; cost: number };
  flows: FlowRow[];
  distances: number[][];
}

// ---------- API: experiments ----------

export interface RunMetrics {
  urgentWaitMin: number; meanWaitMin: number; p90WaitMin: number;
  occupancy: number; offUnitShare: number; over4hShare: number; dpmo: number; sigmaLevel: number;
  nurseUtilisation: number; ventilatorUtilisation: number;
  placed: number; stillWaiting: number;
}

export interface ExperimentConfig { replicates: number; days: number; warmupDays: number; demand: number; seed: number }

export interface PolicyResult {
  policy: Policy;
  mean: RunMetrics;
  /** 95% half-widths over replicates. */
  ci: RunMetrics;
  /** Paired difference against fcfs in urgentWaitMin; null for fcfs. */
  urgentDiff: { mean: number; lo: number; hi: number } | null;
  /** urgentWaitMin of each replicate, in seed order. */
  urgentByReplicate: number[];
}

export interface ExperimentResult {
  id: number; createdAt: string; config: ExperimentConfig; results: PolicyResult[]; ms: number;
}

export interface DataSourceInfo {
  name: string; kind: 'real' | 'derived' | 'generated'; rows: number; note: string; url: string | null;
}

export interface ApiError { error: string; reasons?: BlockReason[] }

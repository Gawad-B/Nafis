// The contract between core, etl, server and web. Types only, no logic.
// Time inside the engine is whole minutes since the hospital epoch (a midnight).
import type { TriageFacts } from '../core/triage/facts';
import type { Reading } from '../core/triage/model';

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
export type Role = 'viewer' | 'triage_nurse' | 'bed_manager' | 'clinical_lead';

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
  /** Left out in tests and studies of the beds alone: the patient then keeps `acuity`. */
  triage?: TriageCase;
}

/** What the triage desk can know about a visit, and what became of the patient, which no desk can know. */
export interface TriageCase {
  facts: TriageFacts;
  /** Group of the patient's real hospital, 0 to 4: picks the version of the AI that never saw it. */
  fold: number;
  /** A real nurse gave `acuity`. false: that hospital wrote none down, and it was copied from a similar patient. */
  nurseKnown: boolean;
  /** Intensive care or death. Only for scoring, after the decision. */
  critical: boolean;
  outcome: 'died' | 'intensive_care' | 'admitted' | 'home';
}

/** 0 off, 1 silent (reads, shows nothing), 2 second reading after the nurse, 3 the same and an alarm in a clear emergency. */
export type AiAuthority = 0 | 1 | 2 | 3;
/** Breakdowns that can be switched on to see whether the watch notices them. */
export type AiFault = 'oximeter' | 'cuff' | 'thermometer' | 'dead';
export interface TriageConfig {
  /** auto: the duty nurse gives the level that the real nurse gave. manual: a person at the triage page decides. */
  mode: 'auto' | 'manual';
  ai: AiAuthority;
  /** Share of the AI's warnings that the duty nurse accepts, 0..1. */
  accept: number;
  fault: AiFault | null;
}
/** unanswered: the duty nurse took over before the person at the desk had answered. */
export type TriageAnswer = 'accepted' | 'rejected' | 'unanswered';
export interface TriageNote {
  nurseLevel: Acuity; nurseBy: string; nurseMin: number;
  /** null: the AI was off. `shown` is false when it was silent. */
  ai: (Reading & { shown: boolean }) | null;
  /** null: there was no warning to answer. */
  answer: TriageAnswer | null;
  reason: string | null;
  /** A senior nurse or doctor agreed to turn the warning down. */
  senior: boolean;
  finalLevel: Acuity; finalBy: string;
}

export interface NurseRoster {
  /** Nurses on the morning (06-14), evening (14-22) and night (22-06) shift. */
  base: Partial<Record<DeptCode, [number, number, number]>>;
  /** Key `${dept}:${shiftIndex}`, shiftIndex = floor((minute - 360) / 480). */
  overrides: Record<string, number>;
}

export interface EngineConfig {
  policy: Policy; mode: 'auto' | 'manual'; cleaningMinutes: number;
  /** Left out: there is no triage desk, and every patient keeps the level of the source. */
  triage?: TriageConfig;
}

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
  | { t: number; kind: 'triage'; caseId: number; note: TriageNote }
  /** The AI's authority changed: by a person, or by the watch, which can only lower it. */
  | { t: number; kind: 'ai'; from: AiAuthority; to: AiAuthority; by: string; reason: string }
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

// ---------- API: triage ----------

/** One patient at the desk. The AI's reading is there only after the nurse has chosen, and only if it warns. */
export interface TriagePatient {
  caseId: number; code: string; age: number; sex: Sex;
  ambulance: boolean | null;
  arrivedAt: string; waitedMin: number;
  /** Minutes until the duty nurse takes over; null while the duty nurse does the triage anyway. */
  dutyNurseInMin: number | null;
  /** Reasons for the visit in words, the main one first. */
  complaints: string[];
  vitals: { resp: number | null; spo2: number | null; sbp: number | null; pulse: number | null; temp: number | null; pain: number | null };
  conditions: number;
  nurseLevel: Acuity | null;
  /** Who chose that level; null until somebody has. */
  nurseBy: string | null;
  warning: Reading | null;
  alarm: string[] | null;
}
export interface TriageDesk {
  mode: TriageConfig['mode']; ai: AiAuthority;
  queue: TriagePatient[];
  /** The last 8 finished triages, newest first. */
  latest: TriageLine[];
}
/** One finished triage in short, without what became of the patient. */
export interface TriageLine {
  caseId: number; code: string; at: string; nurseLevel: Acuity; nurseBy: string;
  /** null: the AI was off or silent. `level` only when it argued or agreed. */
  ai: { state: Reading['state']; level: Acuity | null } | null;
  answer: TriageAnswer | null; finalLevel: Acuity; finalBy: string;
}
/** After the final decision: what the real nurse chose, and what became of the real patient. */
export interface TriageTruth { nurseLevel: Acuity | null; outcome: TriageCase['outcome']; critical: boolean }
export type TriageStep =
  | { done: false; warning: Reading }
  | { done: true; note: TriageNote; truth: TriageTruth | null };
export interface DeskBody { mode: TriageConfig['mode']; hold?: boolean }
export interface LevelBody { level: Acuity }
export interface AnswerBody { accept: boolean; reason?: string; senior?: boolean }
export interface AuthorityBody { to: AiAuthority; reason: string }
export interface AiSettingsBody { accept?: number; fault?: AiFault | null }

export interface Tally { patients: number; critical: number; missed: number; overcalled: number }
export interface TriageRecord {
  /** Finished triages of patients who have a real nurse level. */
  nurse: Tally; final: Tally;
  warnings: { shown: number; accepted: number; rejected: number; unanswered: number; criticalAccepted: number; criticalRejected: number };
  watch: {
    expected: number; limit: number; window: number;
    /** Share of warnings in a moving window, oldest first. */
    points: { at: string; share: number }[];
  };
  changes: { at: string; actor: string; detail: string }[];
}
/** The nurse alone, or the nurse with the AI's second reading and the share of warnings accepted. */
export type StudyArm = 'nurse' | 'accept5' | 'accept50' | 'accept100';
export type StudyConfig = ExperimentConfig;
export interface StudyMetrics {
  patients: number; critical: number;
  missedShare: number; overcalledShare: number;
  doctorCriticalMin: number; doctorOverlookedMin: number; doctorOthersMin: number;
  bedCriticalMin: number; bedOverlookedMin: number; bedOthersMin: number;
  /** Caught: overlooked by the nurse, and the AI warns about them. The rest: all other critical patients. */
  caught: number; doctorCaughtMin: number; bedCaughtMin: number; bedCriticalRestMin: number;
  warningsPerDay: number;
}
export interface StudyResult {
  arm: StudyArm;
  mean: StudyMetrics; ci: StudyMetrics;
  /** Paired difference to the nurse alone, 95% interval; null for the nurse alone. */
  diff: Record<keyof StudyMetrics, { mean: number; lo: number; hi: number }> | null;
}
// ---------- API: practice ----------

export type PracticeCondition = 'ai_first' | 'nurse_first';
/** What the AI says in a practice case: its warning, or that it has none. */
export interface PracticeAdvice { level: 1 | 2 | null; reasons: string[] }
export interface PracticeCase {
  position: number; total: number; condition: PracticeCondition;
  patient: Pick<TriagePatient, 'age' | 'sex' | 'ambulance' | 'complaints' | 'vitals' | 'conditions'>;
  committed: Acuity | null;
  /** null while it is sealed: the person has to choose first. */
  advice: PracticeAdvice | null;
}
export interface PracticeOutcome {
  position: number; condition: PracticeCondition; complaint: string;
  committed: Acuity | null; final: Acuity; nurse: Acuity; advice: PracticeAdvice; outcome: TriageCase['outcome']; critical: boolean;
}
/** The next case, or everything that happened when there is none left. */
export type PracticeStep = { code: string; next: PracticeCase; result: null } | { code: string; next: null; result: PracticeOutcome[] };
export interface PracticeTally {
  condition: PracticeCondition;
  /** Critical patients with a right warning, and how many of them ended at level 1 or 2. */
  rightWarnings: number; rightFollowed: number;
  /** Patients who were not critical, with a false alarm, and how many of them ended at level 1 or 2. */
  falseAlarms: number; falseFollowed: number;
  /** Critical patients about whom the AI had no warning, and how many of them ended at level 1 or 2. */
  silent: number; silentCaught: number;
  seconds: number;
}
export interface PracticeSummary {
  approval: { by: string; details: string; at: string } | null;
  people: number; needed: number;
  /** null until enough people have finished. */
  tallies: PracticeTally[] | null;
  /** Nurse first: warnings after a level of 3 to 5, and how many were accepted. */
  accepted: { warnings: number; accepted: number } | null;
}

export interface ExperimentJob { running: boolean; done: number; total: number; error: string | null; resultId: number | null }
export interface StoredStudy { id: number; createdAt: string; config: StudyConfig; results: StudyResult[]; ms: number }

export interface LogCheck { rows: number; brokenAt: number | null; lastSeal: string | null }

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
  ed: { waiting: number; inBays: number; hallway: number; boarding: number; atTriage?: number };
  /** Left out where the hospital has no triage desk. */
  triage?: {
    mode: TriageConfig['mode']; ai: AiAuthority; accept: number; fault: AiFault | null;
    /** Does the clock wait while a patient is at a desk with a person? And does it wait right now? */
    hold: boolean; holding: boolean;
    /** Patients whom triage made more urgent than the nurse's first level, and who are still in the hospital. */
    raised: number[];
    /** The last change of the AI's authority was made by the watch, and nobody has given it back. */
    silencedByWatch: string | null;
  };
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
  /** The level now in force; null while the patient is at the triage desk. */
  acuity: Acuity | null; acuityImputed: boolean; diagnosis: string | null; isolation: Isolation;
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
  /** Left out while the level is not final, and where the hospital has no triage desk. */
  triage?: (TriageNote & { nurseAt: string; finalAt: string; truth: TriageTruth | null }) | null;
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

/** First inpatient bed of the patients triaged in the last 28 full days and today. */
export interface TriagePaths {
  /** All finished triages in the window. */
  patients: number;
  /** Left the emergency department without an inpatient bed. */
  notAdmitted: { patients: number; urgent: number; raised: number };
  /** Still in the emergency department, whether or not they will need a bed. */
  inEd: number;
  /** By department of the first inpatient bed, most patients first. urgent: final level 1 or 2. raised: a warning of the AI was accepted. */
  rows: { dept: DeptCode; patients: number; urgent: number; raised: number }[];
}
export interface TriageSide {
  /** Critical patients at level 3 to 5, and others at level 1 or 2. */
  missed: number; overcalled: number;
  /** Missed per million critical patients, and over-called per million others, each with its sigma level. */
  missedDpmo: number; missedSigma: number; overcalledDpmo: number; overcalledSigma: number;
}
/** What the AI did about a critical patient who was still overlooked. */
export type OverlookedCause = 'ai_off' | 'quiet' | 'unsure' | 'unreadable' | 'rejected' | 'unanswered';
export interface TriageQuality {
  /** Finished triages of patients with a real nurse level who were not dead on arrival: the last 28 full days and today. */
  patients: number; critical: number;
  nurse: TriageSide; final: TriageSide;
  /** Share (0 to 1) of these triages a day whose final level was wrong in either way. Full days only. */
  chart: { label: string; value: number; outOfControl: boolean }[];
  centre: number; ucl: number; lcl: number;
  pareto: { cause: OverlookedCause; count: number; cumulative: number }[];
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

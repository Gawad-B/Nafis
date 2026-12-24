// npm run db:seed: loads the real files, builds the virtual hospital and simulates its first 35 days.
// Everything happens in one transaction, so a failed run leaves the database as it was.
import type { PoolClient } from 'pg';
import { buildHospital } from '../core/building';
import { BASE_ARRIVALS_PER_DAY, generateCases, prepareVisits, type PreparedVisit } from '../core/cases';
import { makeRoster } from '../core/roster';
import { minToIso } from '../core/time';
import { toSourceVisit, type RawVisit } from '../core/visits';
import { insertRows } from '../db/insert';
import { loadIcuShare } from '../db/load';
import { pool, tx } from '../db/pool';
import { emptyTables, isBusy, runStart } from '../db/start';
import type { CareCase, HospitalModel, NurseRoster } from '../shared/types';
import {
  flowRows, generateEquipment, generateStaff, KPI_TARGETS, LIVE_START_MIN, riskRows, SEED, TIMELINE_DAYS,
} from './generate';
import { readIcuStays } from './mimic';
import { readNhamcs } from './nhamcs';
import { factsOf, isCritical, readTriage } from './nhamcs-triage';

const started = Date.now();
const log = (text: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);

// Everything the seed writes, the warehouse facts that point at it included.
const TABLES = `raw.nhamcs_ed, raw.nhamcs_triage, raw.mimic_icu_stay, ops.data_source, ops.slot, ops.department, ops.room, ops.bed,
  ops.patient, ops.ed_visit, ops.care_phase, ops.bed_request, ops.bed_assignment, ops.admission, ops.staff,
  ops.shift_assignment, ops.equipment, ops.department_risk, ops.department_flow, ops.kpi_target,
  ops.triage, ops.triage_study, ops.audit_log, ops.engine_state, ops.experiment, dw.fact_ed_visit, dw.fact_bed_assignment`;
const GIVE_UP_S = 60;

async function loadBuilding(c: PoolClient, model: HospitalModel): Promise<void> {
  await insertRows(c, 'ops.slot', model.slots);
  await insertRows(c, 'ops.department', model.departments.map((d) => ({
    code: d.code, name: d.name, kind: d.kind, slot_id: d.slotId, nurse_ratio: d.nurseRatio,
  })));
  await insertRows(c, 'ops.room', model.rooms);
  await insertRows(c, 'ops.bed', model.beds.map((b) => ({
    id: b.id, code: b.code, room_id: b.roomId, dept: b.dept, x: b.x, z: b.z,
  })));
}

// One patient per visit, with the same number as the visit.
async function loadTimeline(
  c: PoolClient, cases: CareCase[], source: Map<number, PreparedVisit>, sourceIds: number[],
): Promise<void> {
  const visitOf = (i: number): PreparedVisit => source.get(sourceIds[i])!;
  await insertRows(c, 'ops.patient', cases.map((k, i) => ({
    id: k.id, code: `P-${String(k.id).padStart(5, '0')}`, age: k.age, sex: k.sex, source_visit_id: sourceIds[i],
  })));
  await insertRows(c, 'ops.ed_visit', cases.map((k, i) => {
    const v = visitOf(i);
    return {
      id: k.id, patient_id: k.id, arrival_at: minToIso(k.arrivalMin), planned_room_at: minToIso(k.roomedMin),
      planned_end_at: minToIso(k.edEndMin), acuity: k.acuity, nurse_acuity: k.acuity, acuity_imputed: v.imputed.acuity,
      wait_imputed: v.imputed.wait, los_imputed: v.imputed.los, diagnosis: v.diagnosis, isolation: k.isolation,
      needs_ventilator: k.needsVentilator, admitted: v.admitted, los_days: v.admitted ? v.losDays : null,
    };
  }));
  await insertRows(c, 'ops.care_phase', cases.flatMap((k) =>
    k.phases.map((p, seq) => ({ visit_id: k.id, seq, unit: p.unit, minutes: p.minutes }))));
}

async function loadResources(c: PoolClient, model: HospitalModel, roster: NurseRoster): Promise<void> {
  const { staff, shifts } = generateStaff(model, roster);
  await insertRows(c, 'ops.staff', staff);
  await insertRows(c, 'ops.shift_assignment', shifts);
  await insertRows(c, 'ops.equipment', generateEquipment(model));
  await insertRows(c, 'ops.department_risk', riskRows());
  await insertRows(c, 'ops.department_flow', flowRows());
  await insertRows(c, 'ops.kpi_target', KPI_TARGETS);
}

async function describeSources(c: PoolClient, prepared: PreparedVisit[]): Promise<void> {
  const count = async (tables: string[]): Promise<number> => {
    const sql = tables.map((t) => `(SELECT count(*) FROM ${t})`).join(' + ');
    return (await c.query<{ n: number }>(`SELECT ${sql} AS n`)).rows[0].n;
  };
  const fields = ['acuity', 'wait', 'lov', 'boarded', 'los'] as const;
  const perField = fields.map((f) => `${f} ${prepared.filter((v) => v.imputed[f]).length}`).join(', ');

  const rows = [
    {
      name: 'CDC NHAMCS 2022 emergency department file', kind: 'real', row_count: await count(['raw.nhamcs_ed']),
      note: 'CDC/NCHS public-use file, one row per visit. Statistical analysis only; no attempt to identify anyone.',
      url: 'https://www.cdc.gov/nchs/nhamcs/',
    },
    {
      name: 'MIMIC-IV demo 2.2', kind: 'real', row_count: await count(['raw.mimic_icu_stay']),
      note: 'Admissions with intensive care; used only for the share of a stay spent there. Licence ODbL 1.0.',
      url: 'https://physionet.org/content/mimic-iv-demo/2.2/',
    },
    {
      name: 'Imputed values', kind: 'derived',
      row_count: prepared.filter((v) => fields.some((f) => v.imputed[f])).length,
      note: `Gaps filled from a random real visit of the same admitted flag and age band, among ${prepared.length} ` +
        `visits aged 16 or over. Values filled per field: ${perField}. Rows: visits with at least one.`,
      url: null,
    },
    {
      name: 'Patients and visits', kind: 'derived', row_count: await count(['ops.ed_visit']),
      note: `Real CDC visits drawn onto ${TIMELINE_DAYS} generated days (seed ${SEED}); care units and stays by rule.`,
      url: null,
    },
    {
      name: 'Building', kind: 'generated', row_count: await count(['ops.department', 'ops.room', 'ops.bed']),
      note: 'Fictional hospital: departments, rooms, inpatient beds and emergency bays.', url: null,
    },
    {
      name: 'Staff and shifts', kind: 'generated', row_count: await count(['ops.staff', 'ops.shift_assignment']),
      note: 'Staff codes and rosters; no real people. Staff members and shift rows.', url: null,
    },
    {
      name: 'Equipment', kind: 'generated', row_count: await count(['ops.equipment']),
      note: 'Invented inventory with risk classes in the style of EU MDR.', url: null,
    },
    {
      name: 'Bed requests and stays', kind: 'generated',
      row_count: await count(['ops.bed_request', 'ops.bed_assignment', 'ops.admission']),
      note: `Simulated by the engine (priority method, automatic) up to ${minToIso(LIVE_START_MIN)}.`, url: null,
    },
    {
      name: 'Triage readings', kind: 'derived', row_count: await count(['ops.triage']),
      note: 'What the triage AI said about each patient, computed from the real values by a version that never saw the hospital of that patient.',
      url: null,
    },
    {
      name: 'Risk scores and department flows', kind: 'generated',
      row_count: await count(['ops.department_risk', 'ops.department_flow']),
      note: 'Chosen for the zoning and layout exercises; not measured.', url: null,
    },
    {
      name: 'KPI targets', kind: 'generated', row_count: await count(['ops.kpi_target']),
      note: 'Targets chosen for the gap analysis.', url: null,
    },
  ];
  await insertRows(c, 'ops.data_source', rows);
}

async function seed(c: PoolClient): Promise<void> {
  const raw: RawVisit[] = readNhamcs();
  // The number of the hospital is used to group the visits and then left behind.
  const triage = readTriage().map(({ hospital: _, ...row }) => row);
  const icuStays = readIcuStays();
  log(`read ${raw.length} CDC visits and ${icuStays.length} MIMIC admissions`);

  await emptyTables(c, TABLES, {
    giveUpMs: GIVE_UP_S * 1000,
    onSlow: () => log(`another program is reading the database, waiting for it (at most ${GIVE_UP_S} s)`),
  });
  await insertRows(c, 'raw.nhamcs_ed', raw);
  await insertRows(c, 'raw.nhamcs_triage', triage);
  await insertRows(c, 'raw.mimic_icu_stay', icuStays);
  log('raw data loaded');

  const model = buildHospital();
  const roster = makeRoster({ days: TIMELINE_DAYS, seed: SEED, model });
  const prepared = prepareVisits(raw.map(toSourceVisit), SEED);
  const generated = generateCases(prepared, {
    days: TIMELINE_DAYS, perDay: BASE_ARRIVALS_PER_DAY, seed: SEED, icuShare: await loadIcuShare(c),
  });
  const cases = generated.map((g): CareCase => {
    const [visit, extra] = [raw[g.sourceId - 1], triage[g.sourceId - 1]];
    return {
      ...g.case,
      triage: {
        facts: factsOf(visit, extra), fold: extra.fold, critical: isCritical(extra.outcome), outcome: extra.outcome,
        nurseKnown: toSourceVisit(visit).acuity !== null,
      },
    };
  });
  await loadBuilding(c, model);
  await loadTimeline(c, cases, new Map(prepared.map((v) => [v.id, v])), generated.map((g) => g.sourceId));
  await loadResources(c, model, roster);
  log(`virtual hospital: ${model.beds.length} beds and bays, ${cases.length} visits over ${TIMELINE_DAYS} days`);

  await runStart(c, model, cases, roster);
  log(`history simulated to ${minToIso(LIVE_START_MIN)}, warehouse built`);

  await describeSources(c, prepared);
  log('data sources written');
}

try {
  await tx(seed);
  // Fresh statistics, so the first queries of the server are planned well.
  await pool.query('ANALYZE');
  log('done');
} catch (e) {
  console.error(isBusy(e)
    ? `Another program was still using the database after ${GIVE_UP_S} s. Nothing was changed: close it and try again.`
    : e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await pool.end();
}

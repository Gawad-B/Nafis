// The patient list filters, against PostgreSQL, and the words for diagnosis codes. The hospital lives in schemas with
// names of its own, inside one transaction that is rolled back at the end.
import { readdirSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertRows } from '../src/db/insert';
import { pool } from '../src/db/pool';
import type { LiveHospital } from '../src/server/live-hospital';
import { recordRoutes } from '../src/server/records';
import type { Paged, PatientSummary } from '../src/shared/types';
import { describeDiagnosis } from '../src/web/pages/core/diagnosis';
import { tinyModel } from './helpers';

const ready = await pool.query('SELECT 1').then(() => true, () => false);
if (!ready) console.warn('ui-lists.test: no PostgreSQL (npm run db:start), route tests skipped');
afterAll(() => pool.end());

const MIGRATIONS = new URL('../db/migrations/', import.meta.url);

describe('the words for a diagnosis code', () => {
  it('give the category where it is held, and always the chapter', () => {
    expect(describeDiagnosis('R074')).toEqual({ category: 'Pain in throat and chest', chapter: 'Symptoms and abnormal findings' });
    expect(describeDiagnosis('r07')).toEqual(describeDiagnosis('R074'));
    expect(describeDiagnosis('Q99')).toEqual({ category: null, chapter: 'Congenital conditions' });
    for (const code of ['ZZZ0', '', '7']) expect(describeDiagnosis(code)).toEqual({ category: null, chapter: 'Unknown' });
  });
});

describe.skipIf(!ready)('filters of the patient list', () => {
  // Beds: 1-2 emergency bays; 3-4 medical ward; 5 intensive care.
  const model = tinyModel([
    { dept: 'ER', type: 'bay', beds: 2 },
    { dept: 'MED', type: 'ward', beds: 2 },
    { dept: 'ICU', type: 'icu', beds: 1 },
  ]);
  const at = (hour: number) => `2026-03-01T${String(hour).padStart(2, '0')}:00:00`;
  // Patient 1 waits, 2 is in a bay, 3 is in a medical bed, 4 in intensive care, 5 has gone home, 6 has not arrived yet.
  const patients = [
    { acuity: 1, diagnosis: 'R07' }, { acuity: 3, diagnosis: 'J18', roomed_at: at(3), bay_bed_id: 1 },
    { acuity: 3, diagnosis: 'R10' }, { acuity: 2, diagnosis: 'I21' }, { acuity: 3, diagnosis: null }, { acuity: 3, diagnosis: 'R07' },
  ];

  let client: PoolClient;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = await pool.connect();
    await client.query('BEGIN');
    const own = (sql: string): string => sql.replace(/\b(raw|ops|dw)(?=\.[a-z_])/g, 'test_lists_$1');
    const db = { query: (sql: string, args?: unknown[]) => client.query(own(sql), args) } as unknown as PoolClient;
    for (const name of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
      await db.query(readFileSync(new URL(name, MIGRATIONS), 'utf8').replace(/CREATE SCHEMA (raw|ops|dw);/, 'CREATE SCHEMA test_lists_$1;'));
    }
    await insertRows(db, 'raw.nhamcs_ed', [{
      id: 1, month: 1, weekday: 1, age: 40, sex: 'F', admitted: true, weight: 1, boarded_min: 90, temp_f: 98.6,
      ct: true, mri: false, xray: false, ultrasound: true,
    }]);
    await insertRows(db, 'ops.slot', model.slots);
    await insertRows(db, 'ops.department', model.departments.map((d) => ({
      code: d.code, name: d.name, kind: d.kind, slot_id: d.slotId, nurse_ratio: d.nurseRatio,
    })));
    await insertRows(db, 'ops.room', model.rooms);
    await insertRows(db, 'ops.bed', model.beds.map((b) => ({ id: b.id, code: b.code, room_id: b.roomId, dept: b.dept, x: b.x, z: b.z })));
    await insertRows(db, 'ops.patient', patients.map((_, i) => ({ id: i + 1, code: `P-0000${i + 1}`, age: 40, sex: 'F', source_visit_id: 1 })));
    for (const [i, p] of patients.entries()) {
      const arrival = i === 5 ? '2026-03-05T00:00:00' : at(i + 1);
      // One row at a time: the columns differ from patient to patient.
      await insertRows(db, 'ops.ed_visit', [{
        id: i + 1, patient_id: i + 1, arrival_at: arrival, planned_room_at: arrival, planned_end_at: arrival,
        acuity_imputed: false, wait_imputed: false, los_imputed: false, isolation: 'none', needs_ventilator: false, admitted: false,
        ...p,
      }]);
    }
    // The first row names the columns for all of them.
    await insertRows(db, 'ops.admission', [
      { visit_id: 3, admitted_at: at(4), discharged_at: null },
      { visit_id: 4, admitted_at: at(5), discharged_at: null },
      { visit_id: 5, admitted_at: at(6), discharged_at: at(7) },
    ]);
    // A transfer is a stay without a bed request.
    await insertRows(db, 'ops.bed_assignment', [[3, 3], [4, 5]].map(([visit, bed]) => ({
      visit_id: visit, bed_id: bed, assigned_at: at(8), off_unit: false, method: 'manual', decided_by: 'ann',
      is_override: false, reason: 'moved here', is_transfer: true,
    })));

    app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
    recordRoutes(app, { state: () => ({ nowIso: '2026-03-02T00:00:00' }), triageQueue: async () => [] } as unknown as LiveHospital, db as unknown as Pool);
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await client.query('ROLLBACK');
    client.release();
  });

  const list = async (query: string): Promise<{ ids: number[]; total: number }> => {
    const res = await app.inject({ url: `/api/patients${query}` });
    expect(res.statusCode, `${query} ${res.body}`).toBe(200);
    const { rows, total }: Paged<PatientSummary> = res.json();
    return { ids: rows.map((r) => r.id), total };
  };

  it('keeps one triage level, newest arrival first', async () => {
    expect(await list('?acuity=3')).toEqual({ ids: [5, 3, 2], total: 3 });
    expect(await list('?acuity=4')).toEqual({ ids: [], total: 0 });
  });

  it('keeps the patients who are in one department now', async () => {
    expect(await list('?dept=ER')).toEqual({ ids: [2, 1], total: 2 });
    expect(await list('?dept=MED')).toEqual({ ids: [3], total: 1 });
    expect(await list('?dept=ICU')).toEqual({ ids: [4], total: 1 });
    expect(await list('?dept=LAB')).toEqual({ ids: [], total: 0 });
  });

  it('adds up with the status and the search, and counts the whole filtered list', async () => {
    expect(await list('')).toMatchObject({ total: 5 });
    expect(await list('?dept=ER&acuity=1&status=waiting')).toEqual({ ids: [1], total: 1 });
    expect(await list('?dept=MED&acuity=3&q=R')).toEqual({ ids: [3], total: 1 });
    expect(await list('?dept=MED&q=J')).toEqual({ ids: [], total: 0 });
    expect(await list('?acuity=3&limit=1&offset=1')).toEqual({ ids: [3], total: 3 });
  });

  it('refuses wrong values', async () => {
    for (const query of ['acuity=0', 'acuity=6', 'acuity=2.5', 'acuity=two', 'acuity=', 'dept=XYZ', 'dept=med', 'dept=', "dept=ER'--"]) {
      expect((await app.inject({ url: `/api/patients?${query}` })).statusCode, query).toBe(400);
    }
  });
});

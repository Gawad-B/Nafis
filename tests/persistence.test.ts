// What the seeded database holds, checked against the engine restored from it. Read only, and in one snapshot of the
// database, so a hospital that is running meanwhile changes nothing here. Writes are tested in server.test.ts.
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHospital } from '../src/core/building';
import { HospitalEngine } from '../src/core/engine';
import { makeRoster } from '../src/core/roster';
import { isoToMin, minToIso } from '../src/core/time';
import { loadSnapshot } from '../src/db/apply-events';
import { loadCases, loadHospital, loadIcuShare, loadPreparedVisits, loadRoster } from '../src/db/load';
import { pool } from '../src/db/pool';
import { SEED, TIMELINE_DAYS } from '../src/etl/generate';

const seeded = await pool.query('SELECT revision FROM ops.engine_state').then((r) => r.rowCount === 1, () => false);
if (!seeded) console.warn('persistence tests skipped: no seeded database with every migration (npm run db:up, db:migrate, db:seed)');

describe.skipIf(!seeded)('seeded database', () => {
  let c: PoolClient;
  let engine: HospitalEngine;

  beforeAll(async () => {
    c = await pool.connect();
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { snapshot } = (await loadSnapshot(c))!;
    engine = HospitalEngine.restore(await loadHospital(c), await loadCases(c), await loadRoster(c), snapshot);
  });
  afterAll(async () => {
    await c?.query('ROLLBACK');
    c?.release();
    await pool.end();
  });

  const rows = async <T extends object>(sql: string): Promise<T[]> => (await c.query<T>(sql)).rows;

  it('matches the restored engine', async () => {
    const beds = await rows<{ id: number; status: string; visit_id: number | null; since: string; cleaning_until: string | null }>(
      'SELECT id, status, visit_id, since, cleaning_until FROM ops.bed ORDER BY id',
    );
    expect(beds).toEqual(engine.bedStates().sort((a, b) => a.bedId - b.bedId).map((b) => ({
      id: b.bedId, status: b.status, visit_id: b.caseId, since: minToIso(b.sinceMin),
      cleaning_until: b.cleaningUntilMin === null ? null : minToIso(b.cleaningUntilMin),
    })));

    const pending = await rows(
      `SELECT id, visit_id, unit, isolation, requested_at, from_bed_id, from_dept
       FROM ops.bed_request WHERE status = 'pending' ORDER BY id`,
    );
    expect(pending).toEqual(engine.pending().map((r) => ({
      id: r.id, visit_id: r.caseId, unit: r.unit, isolation: r.isolation, requested_at: minToIso(r.requestedMin),
      from_bed_id: r.fromBedId, from_dept: r.fromDept,
    })));

    // Every occupied inpatient bed has exactly one open stay, for the same visit.
    const open = await rows(
      'SELECT bed_id AS id, visit_id FROM ops.bed_assignment WHERE ended_at IS NULL ORDER BY bed_id',
    );
    const inpatient = await rows(
      `SELECT id, visit_id FROM ops.bed WHERE status = 'occupied' AND dept <> 'ER' ORDER BY id`,
    );
    expect(open).toEqual(inpatient);
  });

  it('gives back the same building, roster and source data', async () => {
    const model = buildHospital();
    expect(await loadHospital(c)).toEqual(model);
    expect(await loadRoster(c)).toEqual(makeRoster({ days: TIMELINE_DAYS, seed: SEED, model }));
    expect(await loadIcuShare(c)).toBeCloseTo(0.388, 3);
    expect((await loadPreparedVisits(c)).every((v) => v.age >= 16)).toBe(true);
  });

  it('counts hourly occupancy like a direct count', async () => {
    const facts = await rows<{ hour: string; dept: string; occupied: number }>(
      'SELECT hour, dept, occupied FROM dw.fact_occupancy_hourly',
    );
    const stays = await rows<{ dept: string; assigned_at: string; ended_at: string | null }>(
      'SELECT b.dept, a.assigned_at, a.ended_at FROM ops.bed_assignment a JOIN ops.bed b ON b.id = a.bed_id',
    );
    const sample = facts.filter((_, i) => i % 97 === 0);
    expect(sample.length).toBeGreaterThan(20);
    for (const f of sample) {
      const hour = isoToMin(f.hour);
      const direct = stays.filter((s) => s.dept === f.dept && isoToMin(s.assigned_at) <= hour &&
        (s.ended_at === null || isoToMin(s.ended_at) > hour)).length;
      expect({ ...f, occupied: direct }).toEqual(f);
    }
  });

  it('never gives a visit two stays at once', async () => {
    const overlaps = await rows(
      `SELECT a.id FROM ops.bed_assignment a JOIN ops.bed_assignment b ON b.visit_id = a.visit_id AND b.id > a.id
       WHERE tsrange(a.assigned_at, a.ended_at) && tsrange(b.assigned_at, b.ended_at)`,
    );
    expect(overlaps).toEqual([]);
  });
});

// The start of the hospital: from the epoch, with every bed empty, to the minute at which people take over.
// `npm run db:seed` and POST /api/reset both use it, so they always give the same hospital.
import type { PoolClient } from 'pg';
import { HospitalEngine } from '../core/engine';
import { minToIso } from '../core/time';
import { DEFAULT_TRIAGE } from '../core/triage/desk';
import { LIVE_START_MIN } from '../etl/generate';
import type { CareCase, EngineSnapshot, HospitalModel, NurseRoster } from '../shared/types';
import { applyEvents, saveSnapshot } from './apply-events';

export interface LockLimits {
  /** For the locks taken here and for every wait after them, until the transaction ends. */
  giveUpMs: number;
  /** Called once when the locks are not free after 5 seconds. */
  onSlow?: () => void;
}

/** Another program kept using the tables for the whole waiting time. */
export class BusyError extends Error {}

const LOCK_NOT_AVAILABLE = '55P03';
/** Did the work fail because another program kept something locked? */
export const isBusy = (e: unknown): boolean =>
  e instanceof BusyError || (e as { code?: string } | null)?.code === LOCK_NOT_AVAILABLE;

// Tables that a start writes besides the ones that are emptied. Another program may hold single rows of them, and each
// row would be waited for on its own. This lock waits for all of them at once; people who only read are not stopped.
const WRITTEN = 'ops.bed, ops.ed_visit, dw.fact_ed_visit, dw.fact_occupancy_hourly, dw.dim_date';
const SLOW_MS = 5000;

/**
 * Empties tables while a server may be running. Locks are taken in one order, so neither can wait for the other in a
 * circle: first the lock of the warehouse refresh, then the saved engine, which every save claims before it writes
 * anything, then the tables. Throws BusyError when that takes too long; the transaction must then be rolled back.
 * What is left of the time stays the limit for the statements that follow: `isBusy` knows their error too.
 */
export async function emptyTables(c: PoolClient, tables: string, { giveUpMs, onSlow }: LockLimits): Promise<void> {
  const began = Date.now();
  let told = false;
  // Dashboard queries read the tables in any order. So no try waits long while it holds some of them: it gives up well
  // before PostgreSQL looks for deadlocks (1 s), lets the query finish and tries again.
  await c.query(`SET LOCAL lock_timeout = '200ms'`);
  for (const step of [
    `SELECT pg_advisory_xact_lock(hashtext('dw.refresh'))`,
    'LOCK TABLE ops.engine_state IN ACCESS EXCLUSIVE MODE',
    `LOCK TABLE ${WRITTEN} IN EXCLUSIVE MODE`,
    `TRUNCATE ${tables} RESTART IDENTITY`,
  ]) {
    for (let done = false; !done;) {
      await c.query('SAVEPOINT before_lock');
      try {
        await c.query(step);
        done = true;
      } catch (e) {
        if (!isBusy(e)) throw e;
        await c.query('ROLLBACK TO before_lock');
      }
      await c.query('RELEASE before_lock');
      const waited = Date.now() - began;
      if (!done && waited >= giveUpMs) throw new BusyError('another program is using the database');
      if (!done && waited >= SLOW_MS && !told) {
        told = true;
        onSlow?.();
      }
    }
  }
  // Never 0, which would mean no limit.
  await c.query(`SET LOCAL lock_timeout = ${Math.max(1, Math.round(giveUpMs - (Date.now() - began)))}`);
}

/** Takes away everything the flow of patients has written. Building, patients, staff and experiments stay. */
export async function emptyFlow(c: PoolClient, limits: LockLimits): Promise<void> {
  await emptyTables(c, 'ops.bed_request, ops.bed_assignment, ops.admission, ops.triage, ops.audit_log, dw.fact_bed_assignment', limits);
  await c.query(
    `UPDATE ops.bed SET status = DEFAULT, visit_id = DEFAULT, since = DEFAULT, cleaning_until = DEFAULT`,
  );
  await c.query(
    `UPDATE ops.ed_visit SET roomed_at = NULL, left_ed_at = NULL, bay_bed_id = NULL, acuity = nurse_acuity
     WHERE roomed_at IS NOT NULL OR left_ed_at IS NOT NULL OR bay_bed_id IS NOT NULL OR acuity <> nurse_acuity`,
  );
}

/** Runs an empty hospital to the live start, stores what happened and rebuilds the warehouse. */
export async function runStart(
  c: PoolClient, model: HospitalModel, cases: CareCase[], roster: NurseRoster,
): Promise<{ snapshot: EngineSnapshot; revision: string }> {
  const engine = new HospitalEngine(model, cases, roster, {
    policy: 'priority', mode: 'auto', cleaningMinutes: 60, triage: DEFAULT_TRIAGE,
  });
  // All days in one write: each row is written once, in its final state, which is more than twice as fast as day by day.
  await applyEvents(c, engine.advanceTo(LIVE_START_MIN));
  const snapshot = engine.snapshot();
  const revision = await saveSnapshot(c, snapshot);
  await c.query('SELECT dw.refresh($1)', [minToIso(LIVE_START_MIN)]);
  return { snapshot, revision };
}

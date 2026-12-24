// The real persistence of the live hospital: PostgreSQL.
import type { PoolClient } from 'pg';
import { WATCH_ACTOR } from '../core/triage/desk';
import { isoToMin, minToIso } from '../core/time';
import { applyEvents, claimRevision, loadSnapshot, saveSnapshot } from '../db/apply-events';
import { loadCases, loadHospital, loadRoster } from '../db/load';
import { tx } from '../db/pool';
import { emptyFlow, runStart } from '../db/start';
import { LiveHospital, type AuditEntry, type LiveStore, type Recent } from './live-hospital';

/** The last 24 virtual hours, so the headline numbers are right from the first second. */
async function loadRecent(c: PoolClient, nowMin: number): Promise<Recent> {
  const since = [minToIso(nowMin - 1440)];
  const waits = await c.query<{ at: string; wait_min: number }>(
    'SELECT assigned_at AS at, wait_min FROM ops.bed_assignment WHERE assigned_at > $1 AND NOT is_transfer', since,
  );
  const admissions = await c.query<{ at: string }>('SELECT admitted_at AS at FROM ops.admission WHERE admitted_at > $1', since);
  const discharges = await c.query<{ at: string }>(
    'SELECT discharged_at AS at FROM ops.admission WHERE discharged_at > $1', since,
  );
  const { rows: [ai] } = await c.query<{ actor: string; detail: string }>(
    `SELECT actor, detail FROM ops.audit_log WHERE action = 'ai_authority' ORDER BY id DESC LIMIT 1`,
  );
  return {
    silenced: ai?.actor === WATCH_ACTOR ? ai.detail.split('Reason: ')[1] : null,
    waits: waits.rows.map((r) => ({ t: isoToMin(r.at), waitMin: r.wait_min })),
    admissions: admissions.rows.map((r) => isoToMin(r.at)),
    discharges: discharges.rows.map((r) => isoToMin(r.at)),
  };
}

async function writeAudit(c: PoolClient, audit: AuditEntry[]): Promise<void> {
  for (const a of audit) {
    await c.query(
      `INSERT INTO ops.audit_log (at, actor, action, entity, detail) VALUES ($1, $2, $3, 'clock', $4)`,
      [a.at, a.actor, a.action, a.detail],
    );
  }
}

/** `inTx` runs a function in one transaction; tests pass one that they roll back. */
export const makeStore = (inTx: typeof tx): LiveStore => ({
  save: (events, snapshot, audit, revision) =>
    inTx(async (c) => {
      await claimRevision(c, revision);
      await applyEvents(c, events);
      await writeAudit(c, audit);
      return saveSnapshot(c, snapshot);
    }),
  load: () =>
    inTx(async (c) => {
      const state = await loadSnapshot(c);
      if (!state) throw new Error('The database has no saved hospital.');
      return {
        model: await loadHospital(c), cases: await loadCases(c), roster: await loadRoster(c),
        ...state, recent: await loadRecent(c, state.snapshot.nowMin),
      };
    }),
  reset: (audit, giveUpMs, revision) =>
    inTx(async (c) => {
      await emptyFlow(c, { giveUpMs });
      // Not before the locks: they are taken in one order everywhere. What was emptied comes back with the rollback.
      if (revision !== undefined) await claimRevision(c, revision);
      // Read here, not taken from memory: another program may have written other patients since.
      const model = await loadHospital(c);
      const cases = await loadCases(c);
      const roster = await loadRoster(c);
      const state = await runStart(c, model, cases, roster);
      await writeAudit(c, audit);
      return { model, cases, roster, ...state, recent: await loadRecent(c, state.snapshot.nowMin) };
    }),
});

export const dbStore = makeStore(tx);

/** Reads the whole hospital. Throws when the database is unreachable or not seeded. */
export async function loadLive(store: LiveStore = dbStore): Promise<LiveHospital> {
  return new LiveHospital(store, await store.load());
}

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { PoolClient } from 'pg';
import { onConnectionLost, pool } from '../db/pool';

const DIR = fileURLToPath(new URL('../../db/migrations/', import.meta.url));
const LOCK = "hashtext('schema_migration')";

interface Migration { name: string; sql: string; sha256: string }

async function readMigrations(): Promise<Migration[]> {
  const names = (await readdir(DIR)).filter((n) => n.endsWith('.sql')).sort();
  if (names.length === 0) throw new Error(`no migration files in ${DIR}`);
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(DIR + name, 'utf8');
      return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

async function inTransaction(c: PoolClient, fn: () => Promise<void>): Promise<void> {
  await c.query('BEGIN');
  try {
    await fn();
    await c.query('COMMIT');
  } catch (e) {
    // Report the original error. If this fails too, closing the connection rolls back.
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  }
}

async function reset(c: PoolClient): Promise<void> {
  await inTransaction(c, async () => {
    await c.query('DROP SCHEMA IF EXISTS dw, ops, raw CASCADE');
    await c.query('DROP TABLE IF EXISTS public.schema_migration');
  });
  console.log('reset: dropped schemas raw, ops, dw and table schema_migration');
}

async function apply(c: PoolClient, files: Migration[]): Promise<void> {
  await c.query(`CREATE TABLE IF NOT EXISTS public.schema_migration (
    name text PRIMARY KEY,
    sha256 text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  await c.query("COMMENT ON TABLE public.schema_migration IS 'Generated: which migration files have been applied.'");

  const { rows } = await c.query<{ name: string; sha256: string }>('SELECT name, sha256 FROM public.schema_migration');
  const applied = new Map(rows.map((r) => [r.name, r.sha256]));

  // Check every applied file before changing anything.
  for (const [name, sha256] of applied) {
    const file = files.find((f) => f.name === name);
    if (!file) throw new Error(`applied migration ${name} is missing from ${DIR}`);
    if (file.sha256 !== sha256) {
      throw new Error(`applied migration ${name} has changed; add a new file, or run with --reset to rebuild a local database`);
    }
  }

  let count = 0;
  for (const f of files) {
    if (applied.has(f.name)) continue;
    try {
      await inTransaction(c, async () => {
        await c.query(f.sql);
        await c.query('INSERT INTO public.schema_migration (name, sha256) VALUES ($1, $2)', [f.name, f.sha256]);
      });
    } catch (e) {
      throw new Error(`${f.name} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    console.log(`applied ${f.name}`);
    count += 1;
  }
  console.log(count === 0 ? 'nothing to apply' : `applied ${count} migration(s)`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.find((a) => a !== '--reset');
  if (unknown !== undefined) throw new Error(`unknown argument ${unknown}; the only option is --reset`);
  const doReset = args.includes('--reset');

  if (doReset) {
    // Ask pg which host it would really use: a connection string can override it with ?host=.
    const { host } = new pg.Client({ connectionString: pool.options.connectionString });
    if (host !== '127.0.0.1' && host !== 'localhost') {
      throw new Error(`--reset is only allowed on 127.0.0.1 or localhost, not ${host}`);
    }
  }

  const files = await readMigrations();
  const c = await pool.connect();
  c.on('error', onConnectionLost);
  try {
    await c.query(`SELECT pg_advisory_lock(${LOCK})`);
    try {
      if (doReset) await reset(c);
      await apply(c, files);
    } finally {
      // A failure here must not replace the error from above; the lock ends with the connection anyway.
      await c.query(`SELECT pg_advisory_unlock(${LOCK})`).catch(() => {});
    }
  } finally {
    c.off('error', onConnectionLost);
    c.release();
  }
}

/** Message only: the error object could carry connection details. A refused connection can be an AggregateError with just a code. */
function describe(e: unknown): string {
  return e instanceof Error ? e.message || (e as NodeJS.ErrnoException).code || e.name : String(e);
}

try {
  await main();
} catch (e) {
  console.error(`migration failed: ${describe(e)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}

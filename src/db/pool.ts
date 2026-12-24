import pg from 'pg';
import type { PoolClient } from 'pg';

const { Pool, types } = pg;

// Virtual time has no time zone: keep it as text so no Date can shift it. 'YYYY-MM-DD HH:MM:SS[.f]' -> ISO, whole seconds.
const timestampText = (v: string): string => v.replace(' ', 'T').slice(0, 19);
types.setTypeParser(1114, timestampText);
types.setTypeParser(1082, (v) => v);
// The same for timestamp[] and date[], split by pg's own text[] parser. Typed `number` because pg's enum has no array types.
const TEXT_ARRAY: number = 1009;
const TIMESTAMP_ARRAY: number = 1115;
const DATE_ARRAY: number = 1182;
const parseTextArray: (v: string) => (string | null)[] = types.getTypeParser(TEXT_ARRAY);
types.setTypeParser(TIMESTAMP_ARRAY, (v) => parseTextArray(v).map((t) => (t === null ? null : timestampText(t))));
types.setTypeParser(DATE_ARRAY, parseTextArray);
// numeric and int8 values here are small enough for a JS number.
types.setTypeParser(1700, Number);
types.setTypeParser(20, Number);

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://hospital:hospital@127.0.0.1:5436/hospital',
  max: 6,
});

/**
 * A client that loses its connection emits `error`, and without a listener that ends the process.
 * The pool listens only while a client is idle, so code that checks one out attaches this until release.
 * Queries on the lost client reject, and the pool replaces it.
 */
export function onConnectionLost(e: Error): void {
  console.error(`database connection lost: ${e.message}`);
}

pool.on('error', onConnectionLost);

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  c.on('error', onConnectionLost);
  let broken = false;
  try {
    await c.query('BEGIN');
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (e) {
    // Report the original error; a client that cannot roll back is thrown away.
    await c.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw e;
  } finally {
    c.off('error', onConnectionLost);
    c.release(broken);
  }
}

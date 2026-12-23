// Many rows in one statement: the rows travel as one JSON parameter and PostgreSQL unpacks them.
import type { PoolClient } from 'pg';

const CHUNK = 5000; // keeps a single parameter small
const IDENTIFIER = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/;

/**
 * Inserts rows whose keys are the column names; columns not named keep their default.
 * `table` and the keys must come from code constants, never from input.
 */
export async function insertRows(c: PoolClient, table: string, rows: object[], suffix = ''): Promise<void> {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]);
  for (const name of [table, ...columns]) {
    if (!IDENTIFIER.test(name)) throw new Error(`not a column or table name: ${name}`);
  }
  const list = columns.join(', ');
  const sql = `INSERT INTO ${table} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${table}, $1::json) ${suffix}`;
  for (let i = 0; i < rows.length; i += CHUNK) {
    await c.query(sql, [JSON.stringify(rows.slice(i, i + CHUNK))]);
  }
}

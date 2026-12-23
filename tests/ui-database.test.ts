// The Database tab of "Data and method": its diagram, its data against the real database (read only) and its text.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { BOXES, DatabaseSchema, links } from '../src/web/pages/analysis/DatabaseSchema';
import { DB_TABLES } from '../src/web/pages/analysis/dbSchema';

type Point = [number, number];
type Segment = [Point, Point];

const lines = links();
const segments = (points: Point[]): Segment[] => points.slice(1).map((p, i) => [points[i], p]);
const range = (a: number, b: number) => [Math.min(a, b), Math.max(a, b)];
/** For level and upright segments their bounds are the segments themselves: meeting bounds mean crossing, touching or sharing. */
const meet = ([a, b]: Segment, [c, d]: Segment) => [0, 1].every((axis) => {
  const [p, q] = range(a[axis], b[axis]);
  const [r, s] = range(c[axis], d[axis]);
  return p <= s && r <= q;
});
const name = (l: (typeof lines)[number]) => `${l.from}.${l.column} ${l.to}`;

describe('database diagram', () => {
  it('has one connector for every foreign key of the data', () => {
    const refs = DB_TABLES.flatMap((t) => t.columns.filter((c) => c.refs).map((c) => `${t.name} ${c.refs!.split('.')[1]}`));
    expect(lines.map((l) => `${l.from} ${l.to}`).sort()).toEqual(refs.sort());
    expect(lines).toHaveLength(24);
  });

  it('shows every table with a link, and the raw visits', () => {
    const linked = new Set([...lines.flatMap((l) => [l.from, l.to]), 'nhamcs_ed']);
    expect(BOXES.map((b) => b.name).sort()).toEqual([...linked].sort());
  });

  it('runs only across and down', () => {
    for (const [a, b] of lines.flatMap((l) => segments(l.points))) {
      expect((a[0] === b[0]) !== (a[1] === b[1])).toBe(true);
    }
  });

  it('never meets another connector', () => {
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const hit = segments(lines[i].points).some((s) => segments(lines[j].points).some((t) => meet(s, t)));
        expect(hit, `${name(lines[i])} and ${name(lines[j])}`).toBe(false);
      }
    }
  });

  it('goes through no box', () => {
    for (const line of lines) {
      for (const [a, b] of segments(line.points)) {
        const [x1, x2] = range(a[0], b[0]);
        const [y1, y2] = range(a[1], b[1]);
        for (const box of BOXES) {
          expect(x2 > box.left && x1 < box.right && y2 > box.top && y1 < box.bottom, `${name(line)} in ${box.name}`).toBe(false);
        }
      }
    }
  });

  it('starts on the table with the key and ends on its target', () => {
    const on = (table: string, [x, y]: Point) => {
      const box = BOXES.find((b) => b.name === table)!;
      return ((x === box.left || x === box.right) && y > box.top && y < box.bottom)
        || ((y === box.top || y === box.bottom) && x > box.left && x < box.right);
    };
    for (const line of lines) {
      expect(on(line.from, line.points[0]), name(line)).toBe(true);
      expect(on(line.to, line.points.at(-1)!), name(line)).toBe(true);
    }
  });

  it('keeps boxes apart', () => {
    for (let i = 0; i < BOXES.length; i++) {
      for (let j = i + 1; j < BOXES.length; j++) {
        const a = BOXES[i];
        const b = BOXES[j];
        expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, `${a.name} and ${b.name}`).toBe(false);
      }
    }
  });
});

const ready = await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'ops' AND column_name = 'is_transfer'`)
  .then((r) => r.rowCount === 1, () => false);
if (!ready) console.warn('database schema tests skipped: no database with every migration (npm run db:up, db:migrate)');

interface Constraint { contype: 'p' | 'f' | 'u'; schema: string; name: string; columns: string[]; target: string | null; targets: string[] | null }

describe.skipIf(!ready)('database schema data', () => {
  afterAll(() => pool.end());

  /** Reads the catalogs in one read-only transaction. */
  async function read() {
    const c = await pool.connect();
    try {
      await c.query('BEGIN READ ONLY');
      const columns = (await c.query<{ table: string; name: string; type: string; nullable: boolean }>(
        `SELECT table_schema || '.' || table_name AS table, column_name AS name, udt_name AS type, is_nullable = 'YES' AS nullable
         FROM information_schema.columns WHERE table_schema IN ('raw', 'ops', 'public')
         ORDER BY table_schema, table_name, ordinal_position`)).rows;
      const names = (rel: string, keys: string) =>
        `(SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(${keys}) WITH ORDINALITY k(n, i)
          JOIN pg_attribute a ON a.attrelid = ${rel} AND a.attnum = k.n)`;
      const constraints = (await c.query<Constraint>(
        `SELECT x.contype, n.nspname AS schema, t.relname AS name, ${names('x.conrelid', 'x.conkey')} AS columns,
           fn.nspname || '.' || f.relname AS target, ${names('x.confrelid', 'x.confkey')} AS targets
         FROM pg_constraint x
         JOIN pg_class t ON t.oid = x.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_class f ON f.oid = x.confrelid
         LEFT JOIN pg_namespace fn ON fn.oid = f.relnamespace
         WHERE n.nspname IN ('raw', 'ops', 'public') AND x.contype IN ('p', 'f', 'u')`)).rows;
      return { columns, constraints };
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
  }

  it('matches tables, columns, types, keys and links', async () => {
    const { columns, constraints } = await read();
    const short: Record<string, string> = { int4: 'integer', int2: 'smallint', bool: 'boolean' };
    const real = [...new Set(columns.map((c) => c.table))];
    expect(DB_TABLES.map((t) => `${t.schema}.${t.name}`).sort()).toEqual(real.sort());

    for (const t of DB_TABLES) {
      const full = `${t.schema}.${t.name}`;
      const own = constraints.filter((c) => `${c.schema}.${c.name}` === full);
      const expected = columns.filter((c) => c.table === full).map((c) => {
        const pk = own.some((k) => k.contype === 'p' && k.columns.includes(c.name));
        // A column of two foreign keys (bed.dept) names the target of the one that has it alone.
        const fk = own.filter((k) => k.contype === 'f' && k.columns.includes(c.name)).sort((a, b) => a.columns.length - b.columns.length)[0];
        return {
          name: c.name, type: short[c.type] ?? c.type, nullable: c.nullable,
          key: pk && fk ? 'PK FK' : pk ? 'PK' : fk ? 'FK' : undefined,
          refs: fk && `${fk.target}.${fk.targets![fk.columns.indexOf(c.name)]}`,
        };
      });
      expect(t.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, key: c.key, refs: c.refs })), full).toEqual(expected);
    }
  });

  it('draws every foreign key with the right ends', async () => {
    const { columns, constraints } = await read();
    const expected = constraints.filter((k) => k.contype === 'f').map((k) => {
      const table = `${k.schema}.${k.name}`;
      const unique = constraints.some((u) => u.contype !== 'f' && `${u.schema}.${u.name}` === table && u.columns.every((c) => k.columns.includes(c)));
      const optional = columns.some((c) => c.table === table && k.columns.includes(c.name) && c.nullable);
      return `${k.name}.${k.columns.join(', ')} ${k.target!.split('.')[1]} ${unique} ${optional}`;
    });
    expect(lines.map((l) => `${name(l)} ${l.unique} ${l.optional}`).sort()).toEqual(expected.sort());
  });
});

describe('database tab', () => {
  const out = renderToStaticMarkup(createElement(DatabaseSchema));

  it('names every table', () => {
    for (const t of DB_TABLES) expect(out).toContain(`${t.schema}.${t.name}`);
    expect(DB_TABLES).toHaveLength(23);
    expect(out).toContain('Tables with no links: ');
  });

  it('describes every link in words', () => {
    for (const l of lines) expect(out).toContain(`${l.from}.${l.column} points to ${l.to}`);
  });
});

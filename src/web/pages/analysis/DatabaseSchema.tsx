// The "Database" tab of Data and method: a picture of the foreign keys and every table of dbSchema.ts.
// The connectors run only across and down and no two meet; the boxes are placed by hand to allow that.
import { Disclosure, Panel, Stat, Table } from '../../ui';
import { DB_TABLES } from './dbSchema';
import type { DbColumn } from './dbSchema';

type Point = [number, number];

// Left to right: what hangs off a visit, the visit, the bed side, the department, what hangs off a department.
const BOX_LIST: { name: string; x: number; y: number; w: number; h?: number; lines: string[] }[] = [
  { name: 'nhamcs_triage', x: 2, y: 10, w: 132, lines: ['visit_id PK FK', 'outcome, reasons'] },
  { name: 'nhamcs_ed', x: 2, y: 104, w: 132, lines: ['id PK', 'age, sex, triage'] },
  { name: 'patient', x: 2, y: 198, w: 132, lines: ['id PK', 'source_visit_id FK', 'code, age'] },
  { name: 'care_phase', x: 2, y: 300, w: 132, lines: ['visit_id PK FK', 'seq PK', 'unit, minutes'] },
  { name: 'admission', x: 2, y: 400, w: 132, lines: ['id PK', 'visit_id FK', 'admitted_at'] },
  { name: 'ed_visit', x: 168, y: 10, w: 126, h: 490, lines: ['id PK', 'patient_id FK', 'bay_bed_id FK', 'arrival_at', 'acuity'] },
  { name: 'triage', x: 168, y: 536, w: 126, lines: ['visit_id PK FK', 'nurse_level', 'ai_level, answer', 'final_level'] },
  { name: 'bed_request', x: 334, y: 10, w: 200, lines: ['id PK', 'visit_id FK', 'from_bed_id FK', 'from_dept FK', 'status'] },
  { name: 'bed_assignment', x: 334, y: 156, w: 140, lines: ['id PK', 'request_id FK', 'visit_id FK', 'bed_id FK', 'assigned_at'] },
  { name: 'bed', x: 334, y: 302, w: 200, lines: ['id PK', 'room_id + dept FK', 'dept FK', 'visit_id FK', 'code, status'] },
  { name: 'room', x: 396, y: 450, w: 138, lines: ['id PK', 'dept FK', 'code, type'] },
  { name: 'equipment', x: 334, y: 566, w: 200, lines: ['id PK', 'dept FK', 'room_id FK', 'bed_id FK', 'tag, type'] },
  { name: 'department', x: 572, y: 10, w: 104, h: 668, lines: ['code PK', 'slot_id FK', 'name, kind'] },
  { name: 'slot', x: 706, y: 10, w: 132, lines: ['id PK', 'floor, wing'] },
  { name: 'staff', x: 706, y: 110, w: 132, lines: ['id PK', 'dept FK', 'role'] },
  { name: 'shift_assignment', x: 706, y: 222, w: 132, lines: ['staff_id PK FK', 'day, shift PK', 'present'] },
  { name: 'department_risk', x: 706, y: 340, w: 132, lines: ['dept PK FK', 'factor PK', 'score'] },
  { name: 'department_flow', x: 706, y: 460, w: 132, lines: ['a PK FK', 'b PK FK', 'trips'] },
];

const height = (lines: number) => 32 + 16 * lines;

export const BOXES = BOX_LIST.map((b) => ({ name: b.name, left: b.x, right: b.x + b.w, top: b.y, bottom: b.y + (b.h ?? height(b.lines.length)) }));

/**
 * One row for each foreign key: the table that holds it, its column, the table it points to, and its straight way.
 * `unique`: at most one row may point to a target. `optional`: the column may be empty.
 */
const KEYS: { from: string; column: string; to: string; points: [Point, Point]; unique?: true; optional?: true }[] = [
  { from: 'patient', column: 'source_visit_id', to: 'nhamcs_ed', points: [[68, 198], [68, 168]] },
  { from: 'nhamcs_triage', column: 'visit_id', to: 'nhamcs_ed', points: [[68, 74], [68, 104]], unique: true },
  { from: 'triage', column: 'visit_id', to: 'ed_visit', points: [[231, 536], [231, 500]], unique: true },
  { from: 'ed_visit', column: 'patient_id', to: 'patient', points: [[168, 238], [134, 238]] },
  { from: 'care_phase', column: 'visit_id', to: 'ed_visit', points: [[134, 340], [168, 340]] },
  { from: 'admission', column: 'visit_id', to: 'ed_visit', points: [[134, 440], [168, 440]], unique: true },
  { from: 'bed_request', column: 'visit_id', to: 'ed_visit', points: [[334, 66], [294, 66]] },
  { from: 'bed_assignment', column: 'visit_id', to: 'ed_visit', points: [[334, 212], [294, 212]] },
  { from: 'bed', column: 'visit_id', to: 'ed_visit', points: [[334, 334], [294, 334]], unique: true, optional: true },
  { from: 'ed_visit', column: 'bay_bed_id', to: 'bed', points: [[294, 386], [334, 386]], optional: true },
  { from: 'bed_assignment', column: 'request_id', to: 'bed_request', points: [[404, 156], [404, 122]], unique: true, optional: true },
  { from: 'bed_assignment', column: 'bed_id', to: 'bed', points: [[404, 268], [404, 302]] },
  { from: 'bed_request', column: 'from_bed_id', to: 'bed', points: [[504, 122], [504, 302]], optional: true },
  { from: 'bed_request', column: 'from_dept', to: 'department', points: [[534, 66], [572, 66]] },
  { from: 'bed', column: 'dept', to: 'department', points: [[534, 358], [572, 358]] },
  { from: 'bed', column: 'room_id, dept', to: 'room', points: [[465, 414], [465, 450]] },
  { from: 'room', column: 'dept', to: 'department', points: [[534, 490], [572, 490]] },
  { from: 'equipment', column: 'bed_id', to: 'bed', points: [[366, 566], [366, 414]], optional: true },
  { from: 'equipment', column: 'room_id', to: 'room', points: [[465, 566], [465, 530]], optional: true },
  { from: 'equipment', column: 'dept', to: 'department', points: [[534, 622], [572, 622]] },
  { from: 'department', column: 'slot_id', to: 'slot', points: [[676, 42], [706, 42]], unique: true },
  { from: 'staff', column: 'dept', to: 'department', points: [[706, 150], [676, 150]] },
  { from: 'shift_assignment', column: 'staff_id', to: 'staff', points: [[772, 222], [772, 190]] },
  { from: 'department_risk', column: 'dept', to: 'department', points: [[706, 380], [676, 380]] },
  { from: 'department_flow', column: 'a', to: 'department', points: [[706, 485], [676, 485]] },
  { from: 'department_flow', column: 'b', to: 'department', points: [[706, 515], [676, 515]] },
];

/** One connector for every foreign key, from the table that holds it to the table it points to. */
export function links(): { from: string; to: string; points: Point[]; column: string; unique: boolean; optional: boolean }[] {
  return KEYS.map((k) => ({ ...k, unique: !!k.unique, optional: !!k.optional }));
}

/** The mark at one end of a connector. `at` is on the box and `next` is the other end. */
function Mark({ at, next, kind }: { at: Point; next: Point; kind: 'one' | 'many' | 'none-or-one' }) {
  const ux = Math.sign(next[0] - at[0]);
  const uy = Math.sign(next[1] - at[1]);
  // `far` steps along the line away from the box, `side` steps across it.
  const p = (far: number, side = 0) => `${at[0] + ux * far - uy * side} ${at[1] + uy * far + ux * side}`;
  if (kind === 'many') return <path d={`M${p(0, 6)} L${p(10)} L${p(0, -6)}`} />;
  const bar = `M${p(6, 5)} L${p(6, -5)}`;
  if (kind === 'one') return <path d={bar} />;
  return (
    <g>
      <path d={bar} />
      <circle cx={at[0] + ux * 12} cy={at[1] + uy * 12} r="3.5" />
    </g>
  );
}

const spoken = () => links().map((l) =>
  `${l.from}.${l.column} points to ${l.to}${l.unique ? ', at most one row each' : ', many rows each'}${l.optional ? ', may be empty' : ''}`).join('. ');

function Diagram() {
  return (
    <svg className="star db" viewBox="0 0 840 690" role="img" aria-label={`Relationships between the tables. ${spoken()}.`}>
      {links().map((l) => (
        <g key={`${l.from} ${l.column}`}>
          <polyline points={l.points.join(' ')} />
          <Mark at={l.points[0]} next={l.points[1]} kind={l.unique ? 'none-or-one' : 'many'} />
          <Mark at={l.points[l.points.length - 1]} next={l.points[l.points.length - 2]} kind={l.optional ? 'none-or-one' : 'one'} />
        </g>
      ))}
      {BOX_LIST.map((b, i) => {
        const middle = b.x + b.w / 2;
        return (
          <g key={b.name}>
            <rect x={b.x} y={b.y} width={b.w} height={BOXES[i].bottom - b.y} rx="6" />
            <text className="head" x={middle} y={b.y + 20}>{b.name}</text>
            {b.lines.map((line, n) => <text key={line} x={middle} y={b.y + 40 + 16 * n}>{line}</text>)}
          </g>
        );
      })}
    </svg>
  );
}

const GROUPS = [...new Set(DB_TABLES.map((t) => t.group))];
const fullName = (t: (typeof DB_TABLES)[number]) => `${t.schema}.${t.name}`;
const linked = new Set(KEYS.flatMap((k) => [k.from, k.to]));
const UNLINKED = DB_TABLES.filter((t) => !linked.has(t.name));
const SCHEMAS = [...new Set(DB_TABLES.map((t) => t.schema))];
const FOREIGN_KEYS = DB_TABLES.flatMap((t) => t.columns).filter((c) => c.refs).length;
const perSchema = SCHEMAS.map((s) => `${DB_TABLES.filter((t) => t.schema === s).length} in ${s}`).join(', ');

const keyText = (c: DbColumn) => (c.refs ? `${c.key === 'PK FK' ? 'PK, FK' : 'FK'} → ${c.refs}` : c.key ?? '');

const RULES = [
  'A bed never has two overlapping stays, and neither does a visit. A stay may start at the moment the one before ends.',
  'A visit is in at most one bed.',
  'A visit has at most one pending bed request.',
  'A bed is occupied exactly when it has a patient. A cleaning end time exists only while the bed is being cleaned.',
  'A stay cannot end before it starts.',
  'An override and a transfer must have a written reason.',
  'A stay answers a bed request and has a waiting time, unless it is a transfer. Then it has neither.',
  'The AI can only make a patient more urgent. A level that differs from the nurse’s needs a warning that was accepted.',
  'Turning down a warning of the AI needs a written reason, and the final level is never set by the AI.',
  'Every row of the log is sealed with a fingerprint of itself and of the row before it, so a later change shows.',
  'Every save of the engine state gets a new revision, whichever program saves it.',
  'Risk scores are 1 to 5. There is at most one saved engine state.',
];

export function DatabaseSchema() {
  return (
    <>
      <div className="stats">
        <Stat label="Tables on this tab" value={DB_TABLES.length} icon="data" tile="blue" detail={`${perSchema}. The warehouse tables are not counted.`} />
        <Stat label="Foreign keys" value={FOREIGN_KEYS} icon="quality" tile="lavender" detail="Links from one of these tables to another" />
        <Stat label="Schemas on this tab" value={SCHEMAS.length} icon="simulation" tile="peach" detail={`${SCHEMAS.join(', ')}. The warehouse is a fourth, dw.`} />
      </div>

      <Panel
        title="How the tables are linked"
        note="PostgreSQL holds the running hospital in the schema ops. PK marks a primary key and FK a foreign key. The warehouse tables (schema dw) are on the Warehouse tab."
      >
        <div className="schema-box" role="region" aria-label="Relationship diagram, scrolls sideways on a narrow screen" tabIndex={0}>
          <Diagram />
        </div>
        <p className="note">
          The mark at the end of a line says how many rows of that table belong to one row of the other: a bar means exactly one,
          a circle with a bar means one or none, and a crow’s foot means any number.
          Boxes show only some columns. The link from bed to room uses two columns, room_id and dept.
        </p>
        <p className="note">Tables with no links: {UNLINKED.map(fullName).join(', ')}.</p>
      </Panel>

      <Panel title="All tables and columns" note="Open a table to see its columns.">
        {GROUPS.map((group) => (
          <div key={group} className="schema-group">
            <h3>{group}</h3>
            {DB_TABLES.filter((t) => t.group === group).map((t) => (
              <Disclosure key={t.name} summary={fullName(t)} note={`${t.holds} ${t.columns.length} columns.`}>
                <div className="stack columns">
                  <Table
                    columns={[
                      { key: 'name', label: 'Column', render: (c: DbColumn) => c.name },
                      { key: 'type', label: 'Type', render: (c) => c.type },
                      { key: 'key', label: 'Key', render: keyText },
                      { key: 'empty', label: 'Empty allowed', render: (c) => (c.nullable ? 'Yes' : 'No') },
                      { key: 'holds', label: 'What it holds', render: (c) => c.holds },
                    ]}
                    rows={t.columns}
                    keyOf={(c) => c.name}
                    empty="No columns."
                  />
                </div>
              </Disclosure>
            ))}
          </div>
        ))}
      </Panel>

      <Panel title="Rules the database enforces" note="The database itself refuses or corrects data that breaks these.">
        <ul className="prose">
          {RULES.map((rule) => <li key={rule}>{rule}</li>)}
        </ul>
        <p className="prose">
          Some of these are checked when the change is saved as a whole, because moving a patient changes two rows.
          Clinical rules such as isolation rooms, one sex per shared room and nurse numbers are checked by the program, not by the database.
        </p>
      </Panel>
    </>
  );
}

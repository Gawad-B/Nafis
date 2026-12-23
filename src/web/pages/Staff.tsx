// Nurses required and present today, and who is on shift.
import { useState } from 'react';
import type { DeptCode, StaffRow, StaffingGap } from '../../shared/types';
import { DEPT_NAMES, fmtNum, fmtPct } from '../format';
import { useLive } from '../live';
import { Button, Icon, Page, Panel, Pill, Stat, Table } from '../ui';
import type { Column } from '../ui';
import { useFits } from '../ui/fit';
import { useApi } from '../useApi';
import { BREACH_TONE, breach } from './core/breach';
import { SHIFT_HOURS, byShift, nursesShort, plural, rosterEnded, staffingSummary } from './core/helpers';
import { Disconnected, Remote, ShowMore } from './core/parts';
import './staff.css';

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const DEPTS = Object.keys(DEPT_NAMES) as DeptCode[];
const byDept = (a: DeptCode, b: DeptCode) => DEPTS.indexOf(a) - DEPTS.indexOf(b);
const ROLE_NAMES = { nurse: 'Nurse', doctor: 'Doctor' } as const;

function shiftWords(s: StaffRow) {
  if (s.shift === 'off') return <span className="muted">Day off</span>;
  if (s.shift === 'absent') return <Pill tone="warning">Absent today</Pill>;
  const hours = SHIFT_HOURS[s.shift];
  if (s.onShift) return <Pill tone="good">On now, {hours}</Pill>;
  return <span className="nowrap">{`${capital(s.shift)}, ${hours}`}</span>;
}

/** Severe from half of the required nurses missing: `breach` of nurses present against nurses required. */
const severe = (g: StaffingGap) => breach(g.present, g.required, false) === 'severe';
const gapTone = (g: StaffingGap) => BREACH_TONE[breach(g.present, g.required, false)];

/** One table, one group of rows for each ward. A group is open while somebody is short, until the reader chooses. */
function Gaps({ gaps }: { gaps: StaffingGap[] }) {
  const depts = [...new Set(gaps.map((g) => g.dept))].sort(byDept);
  const [chosen, setChosen] = useState<Partial<Record<DeptCode, boolean>>>({});
  const fits = useFits();
  const all = (open: boolean) => setChosen(Object.fromEntries(depts.map((d) => [d, open])));
  return (
    <>
      <div className="gap-tools">
        <Button onClick={() => all(true)}>Expand all</Button>
        <Button onClick={() => all(false)}>Collapse all</Button>
      </div>
      <div className="table-box" ref={fits}>
        <table className="compact gaps">
          <thead>
            <tr>
              <th scope="col">Shift</th>
              <th scope="col" className="num">Required</th>
              <th scope="col" className="num">Rostered</th>
              <th scope="col" className="num">Present</th>
              <th scope="col">Gap</th>
            </tr>
          </thead>
          {depts.map((dept) => {
            const shifts = gaps.filter((g) => g.dept === dept).sort(byShift);
            const short = shifts.filter((g) => nursesShort(g) > 0);
            const open = chosen[dept] ?? short.length > 0;
            return (
              <tbody key={dept}>
                <tr>
                  <th scope="rowgroup" colSpan={5} className="group">
                    <button type="button" className="ward" aria-expanded={open} onClick={() => setChosen({ ...chosen, [dept]: !open })}>
                      <Icon name="arrow" size={12} className={open ? 'arrow-down' : undefined} />
                      <span>{DEPT_NAMES[dept]}:</span>
                      {short.length === 0 ? <span className="muted">no shift short</span> : short.map((g) => (
                        <Pill key={g.shift} tone={gapTone(g)}>
                          {capital(g.shift)}, {nursesShort(g)} short{severe(g) ? ', severe' : ''}
                        </Pill>
                      ))}
                    </button>
                  </th>
                </tr>
                {shifts.map((g) => (
                  <tr key={g.shift} hidden={!open} className={nursesShort(g) > 0 ? (severe(g) ? 'deficit severe' : 'deficit') : undefined}>
                    <th scope="row" className="nowrap">{capital(g.shift)}<span className="sub">{SHIFT_HOURS[g.shift]}</span></th>
                    <td className="num">{g.required}</td>
                    <td className="num">{g.rostered}</td>
                    <td className="num">{g.present}</td>
                    <td className="nowrap">
                      {nursesShort(g) > 0
                        ? <Pill tone={gapTone(g)}>{nursesShort(g)} short ({fmtPct(g.gapPct / 100)}){severe(g) ? ', severe' : ''}</Pill>
                        : <span className="muted">None</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
      <p className="note">Amber: the shift is short of nurses. Red, marked severe: half or more of the required nurses are missing.</p>
    </>
  );
}

/** Today in four figures: nurses over all shifts, and who is at work this moment. */
function Summary({ gaps, staff }: { gaps: StaffingGap[] | null; staff: StaffRow[] | null }) {
  const sum = (pick: (g: StaffingGap) => number) => gaps?.reduce((total, g) => total + pick(g), 0);
  const short = gaps?.filter((g) => nursesShort(g) > 0).length;
  return (
    <div className="stats tight">
      <Stat label="Nurse shifts filled today" icon="check" value={`${fmtNum(sum((g) => g.present))} of ${fmtNum(sum((g) => g.required))}`} detail="Present against required, all shifts" />
      <Stat
        label="Department shifts short" icon="alert" value={fmtNum(short)}
        tone={short === undefined ? undefined : gaps?.some(severe) ? 'critical' : short > 0 ? 'warning' : 'good'}
        detail={short === 0 ? 'Every shift is covered' : `${fmtNum(sum(nursesShort))} nurses missing in all`}
      />
      <Stat label="People on shift now" icon="staff" value={fmtNum(staff?.filter((s) => s.onShift).length)} detail="Nurses and doctors" />
      <Stat label="Absent today" icon="clock" value={fmtNum(staff?.filter((s) => s.shift === 'absent').length)} detail="Rostered but not here" />
    </div>
  );
}

/** Without a roster nobody is short, absent or on a day off: there is only the list of people. */
const COLUMNS: Column<StaffRow>[] = [
  { key: 'code', label: 'Code', render: (s) => <span className="nowrap">{s.code}</span> },
  { key: 'role', label: 'Role', render: (s) => ROLE_NAMES[s.role] },
  { key: 'dept', label: 'Department', render: (s) => DEPT_NAMES[s.dept] },
  { key: 'shift', label: 'Shift today', render: shiftWords },
];

export default function Staff() {
  const { live } = useLive();
  const [dept, setDept] = useState<'all' | DeptCode>('all');
  const [onlyNow, setOnlyNow] = useState(false);
  const [shown, setShown] = useState(20);
  const gaps = useApi<StaffingGap[]>('/api/staffing', 10_000);
  const staff = useApi<StaffRow[]>('/api/staff', 10_000);
  const lastDay = live && rosterEnded(live.nowIso);
  // The figures come a little after the clock: while they still show a rostered day, that day is shown.
  const ended = lastDay && !gaps.data?.some((g) => g.rostered > 0) && !staff.data?.some((s) => s.shift !== 'off') ? lastDay : null;
  return (
    <Page title="Staff" tag="generated" asOf={live?.nowIso} intro="Whether each department has the nurses it needs today, and who is working.">
      <Disconnected />
      {ended ? (
        <p className="roster-end">
          <Icon name="clock" size={18} />
          <span>
            <strong>The roster ends on {ended}.</strong> There are no shifts to show after it. The simulation goes on with the usual
            number of nurses on every shift and no absences.
          </span>
        </p>
      ) : (
        <>
          <Summary gaps={gaps.data} staff={staff.data} />
          {gaps.data && <p className="lead">{staffingSummary(gaps.data)}</p>}
        </>
      )}
      <div className={ended ? 'flow' : 'grid-2 flow staff-split'}>
        {!ended && (
          <Panel title="Nurses by department and shift, today" note="Required follows the patient to nurse ratio. Present leaves out absences.">
            <Remote state={gaps} height={400}>
              {(data) => (data.length === 0 ? <p className="empty">No staffing figures for today.</p> : <Gaps gaps={data} />)}
            </Remote>
          </Panel>
        )}
        <Panel title="Staff list" note={ended ? 'Nurses and doctors.' : 'Nurses and doctors with their shift for today. People on shift are listed first.'}>
          <div className="toolbar">
            <label className="field">
              Department
              <select value={dept} onChange={(e) => { setDept(e.target.value as 'all' | DeptCode); setShown(20); }}>
                <option value="all">All departments</option>
                {DEPTS.map((d) => <option key={d} value={d}>{DEPT_NAMES[d]}</option>)}
              </select>
            </label>
            {!ended && (
              <label className="check">
                <input type="checkbox" checked={onlyNow} onChange={(e) => { setOnlyNow(e.target.checked); setShown(20); }} />
                Only people on shift now
              </label>
            )}
          </div>
          <Remote state={staff} height={400}>
            {(data) => {
              const own = data.filter((s) => dept === 'all' || s.dept === dept);
              const working = own.filter((s) => s.onShift).length;
              const rows = own
                .filter((s) => ended || !onlyNow || s.onShift)
                .sort((a, b) => Number(b.onShift) - Number(a.onShift) || byDept(a.dept, b.dept) || a.code.localeCompare(b.code));
              return (
                <>
                  <p className="note" role="status">
                    {ended ? `${plural(own.length, 'person', 'people')}.` : `${plural(working, 'person', 'people')} on shift now, of ${fmtNum(own.length)}.`}
                  </p>
                  <div className="stack people">
                    <Table<StaffRow>
                      rows={rows.slice(0, shown)}
                      keyOf={(s) => s.id}
                      empty="Nobody matches this filter."
                      columns={ended ? COLUMNS.filter((c) => c.key !== 'shift') : COLUMNS}
                    />
                  </div>
                  <ShowMore shown={shown} total={rows.length} step={20} onMore={setShown} />
                </>
              );
            }}
          </Remote>
        </Panel>
      </div>
    </Page>
  );
}

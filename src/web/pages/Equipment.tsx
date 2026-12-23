// Devices: how many of each are free, where they are and when they are next serviced.
import { useRef, useState } from 'react';
import type { DeptCode, EquipmentRow } from '../../shared/types';
import { Gauge } from '../charts';
import { DEPT_NAMES, fmtDateTime, fmtNum } from '../format';
import { useLive } from '../live';
import { Page, Panel, Pill, Stat, StatusBadge, Table } from '../ui';
import { useApi } from '../useApi';
import { plural, serviceState } from './core/helpers';
import { Disconnected, Remote, ShowMore } from './core/parts';
import './equipment.css';

const STATUS_WORDS: Record<EquipmentRow['status'], string> = { in_use: 'In use', available: 'Free', maintenance: 'In maintenance' };
const STATUS_TONES = { in_use: 'neutral', available: 'good', maintenance: 'warning' } as const;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

interface Summary { type: string; inUse: number; free: number; maintenance: number; total: number }

/** Every device in four figures, for the chosen department and type. */
function Figures({ rows, nowIso }: { rows: EquipmentRow[] | null; nowIso: string | undefined }) {
  const tones = rows && nowIso ? rows.map((r) => serviceState(r.nextServiceOn, nowIso).tone) : undefined;
  const count = (tone: 'critical' | 'warning') => tones?.filter((t) => t === tone).length;
  const overdue = count('critical');
  const soon = count('warning');
  return (
    <div className="stats tight">
      <Stat label="Devices" icon="equipment" value={fmtNum(rows?.length)} detail={`${fmtNum(rows?.filter((r) => r.status === 'in_use').length)} in use now`} />
      <Stat label="In maintenance" icon="clock" value={fmtNum(rows?.filter((r) => r.status === 'maintenance').length)} detail="Not available" />
      <Stat
        label="Overdue for service" icon="alert" value={fmtNum(overdue)}
        tone={overdue === undefined ? undefined : overdue > 0 ? 'critical' : 'good'}
        detail={overdue ? 'Past the service date' : 'Nothing is late'}
      />
      <Stat
        label="Due within 14 days" icon="check" value={fmtNum(soon)}
        tone={soon === undefined ? undefined : soon > 0 ? 'warning' : 'good'}
        detail={soon ? 'Plan the service' : 'Nothing coming up'}
      />
    </div>
  );
}

function summarise(rows: EquipmentRow[]): Summary[] {
  return [...new Set(rows.map((r) => r.type))].sort().map((type) => {
    const own = rows.filter((r) => r.type === type);
    const count = (status: EquipmentRow['status']) => own.filter((r) => r.status === status).length;
    return { type, inUse: count('in_use'), free: count('available'), maintenance: count('maintenance'), total: own.length };
  });
}

export default function Equipment() {
  const { live } = useLive();
  const state = useApi<EquipmentRow[]>('/api/equipment', 10_000);
  const [dept, setDept] = useState<'all' | DeptCode>('all');
  const [type, setType] = useState('all');
  const [shown, setShown] = useState(25);
  const count = useRef<HTMLParagraphElement>(null);
  const choose = (next: string) => { setType(next); setShown(25); };

  const all = state.data ?? [];
  const depts = (Object.keys(DEPT_NAMES) as DeptCode[]).filter((d) => all.some((r) => r.dept === d));
  const types = [...new Set(all.map((r) => r.type))].sort();
  const inDept = (rows: EquipmentRow[]) => rows.filter((r) => dept === 'all' || r.dept === dept);
  const filtered = (rows: EquipmentRow[]) => inDept(rows).filter((r) => type === 'all' || r.type === type);

  return (
    <Page title="Equipment" tag="generated" asOf={live?.nowIso} intro="Shared devices, where they are and when they are due for service.">
      <Disconnected />
      <div className="toolbar">
        <label className="field">
          Department
          <select value={dept} onChange={(e) => { setDept(e.target.value as 'all' | DeptCode); setShown(25); }}>
            <option value="all">All departments</option>
            {depts.map((d) => <option key={d} value={d}>{DEPT_NAMES[d]}</option>)}
          </select>
        </label>
        <label className="field">
          Type of device
          <select value={type} onChange={(e) => choose(e.target.value)}>
            <option value="all">All types</option>
            {types.map((t) => <option key={t} value={t}>{capital(t)}</option>)}
          </select>
        </label>
      </div>
      <Figures rows={state.data && filtered(state.data)} nowIso={live?.nowIso} />
      <Panel title="In use by type" note="How many of each device are in use, free or being serviced, in the chosen department. Select a card to show only that type below; select it again to show all types.">
        <Remote state={state} height={300}>
          {(data) => {
            // Every type of the department stays, so that another card can be chosen.
            const cards = summarise(inDept(data));
            return cards.length === 0 ? <p className="empty">No devices match these filters.</p> : (
              <ul className="devices">
                {cards.map((t) => (
                  <li key={t.type} className="device">
                    <button type="button" aria-pressed={type === t.type} onClick={() => choose(type === t.type ? 'all' : t.type)}>
                      <Gauge inline value={t.inUse} max={t.total} label={`${capital(t.type)} in use`} />
                      <span className="note">{t.free} free, {t.maintenance} in maintenance</span>
                    </button>
                  </li>
                ))}
              </ul>
            );
          }}
        </Remote>
      </Panel>
      <div className="flow stack device-list">
      <Panel
        title="All devices"
        note="Sorted by next service date. Risk class is the European medical device class: I is the lowest risk, III the highest."
      >
        <Remote state={state} height={400}>
          {(data) => {
            const rows = filtered(data)
              .sort((a, b) => a.nextServiceOn.localeCompare(b.nextServiceOn) || a.tag.localeCompare(b.tag));
            const services = new Map(rows.map((r) => [r.id, live ? serviceState(r.nextServiceOn, live.nowIso) : null]));
            return (
              <>
                {type !== 'all' && (
                  <p className="showing">
                    Showing: {type}.{' '}
                    {/* The button goes with the filter, so the focus is handed to the count under it. */}
                    <button type="button" className="pick" onClick={() => { choose('all'); count.current?.focus(); }}>Show all types</button>
                  </p>
                )}
                <p className="note" role="status" tabIndex={-1} ref={count}>{plural(rows.length, 'device')}.</p>
                <Table<EquipmentRow>
                  rows={rows.slice(0, shown)}
                  keyOf={(r) => r.id}
                  empty="No devices match these filters."
                  columns={[
                    { key: 'tag', label: 'Tag', render: (r) => <strong>{r.tag}</strong> },
                    { key: 'type', label: 'Type', render: (r) => capital(r.type) },
                    { key: 'dept', label: 'Department', render: (r) => `${DEPT_NAMES[r.dept]}${r.roomCode ? `, ${r.roomCode}` : ''}` },
                    { key: 'risk', label: 'Risk class', render: (r) => r.riskClass },
                    { key: 'status', label: 'Status', render: (r) => (
                      <Pill tone={STATUS_TONES[r.status]} icon={r.status === 'in_use' ? 'patient' : undefined}>
                        {STATUS_WORDS[r.status]}{r.patientCode ? ` by ${r.patientCode}` : ''}
                      </Pill>
                    ) },
                    {
                      key: 'service', label: 'Next service', render: (r) => {
                        const service = services.get(r.id);
                        return (
                          <>
                            {fmtDateTime(r.nextServiceOn)}
                            {service && (
                              <span className="sub">
                                {service.tone ? <StatusBadge tone={service.tone} label={service.words} /> : service.words}
                              </span>
                            )}
                          </>
                        );
                      },
                    },
                  ]}
                />
                <ShowMore shown={shown} total={rows.length} step={25} onMore={setShown} />
              </>
            );
          }}
        </Remote>
      </Panel>
      </div>
    </Page>
  );
}

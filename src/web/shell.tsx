// Top bar, clock, demo role switch, navigation and the error boundary.
import { Component, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ClockBody } from '../shared/types';
import { REFUSED, ofOtherRun } from './api';
import { fmtDateTime, fmtNum } from './format';
import { newsAfter, newsMs, useLive } from './live';
import type { News } from './live';
import { getRole, ROLE_NAMES, ROLES, useRole } from './role';
import { RESTARTED, endedShort, endedSpoken } from './scene/reset';
import { StartAgain, useCountdown } from './scene/StartAgain';
import { Link, navigate, useRoute } from './router';
import { Button, ErrorNote, Icon, Loading, Segmented } from './ui';
import type { IconName } from './ui';
import { useSlidingMark } from './ui/motion';

const SPEEDS = [1, 10, 30, 60].map((v) => ({ value: v, label: `${v}` }));
const VIEWER_HINT = 'Viewers cannot control the clock. Switch the demo role to any other role.';
const RESET_HINT = 'Only the bed manager or the clinical lead can start the hospital again. Switch the demo role to Bed manager or Clinical lead.';

const NAV: { id: string; title: string; items: [string, string, IconName][] }[] = [
  {
    id: 'nav-operations',
    title: 'Operations',
    items: [['/overview', 'Overview', 'overview'], ['/triage', 'Triage', 'triage'], ['/queue', 'Bed queue', 'queue'], ['/patients', 'Patients', 'patient'], ['/staff', 'Staff', 'staff'], ['/equipment', 'Equipment', 'equipment']],
  },
  {
    id: 'nav-ai',
    title: 'Human and AI',
    items: [['/ai', 'AI control', 'ai'], ['/practice', 'Practice', 'practice']],
  },
  {
    id: 'nav-analysis',
    title: 'Analysis and system',
    items: [['/simulation', 'Simulation', 'simulation'], ['/zones', 'Zones', 'zones'], ['/layout', 'Layout', 'layout'], ['/quality', 'Quality', 'quality'], ['/data', 'Data and method', 'data']],
  },
];

/** Counts the runs of the hospital. */
function useRestarts(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const onRestart = () => setCount((n) => n + 1);
    window.addEventListener(RESTARTED, onRestart);
    return () => window.removeEventListener(RESTARTED, onRestart);
  }, []);
  return count;
}

/** Says for a few seconds that a new run has begun, or in the server's words that a write came too late for the old one. */
function useNews(): News | null {
  const [news, setNews] = useState<News | null>(null);
  useEffect(() => {
    const hear = (refused: boolean) => (e: Event) =>
      setNews((shown) => newsAfter(shown, { text: (e as CustomEvent<string>).detail, refused }));
    const onRestart = hear(false);
    const onRefused = hear(true);
    window.addEventListener(RESTARTED, onRestart);
    window.addEventListener(REFUSED, onRefused);
    return () => {
      window.removeEventListener(RESTARTED, onRestart);
      window.removeEventListener(REFUSED, onRefused);
    };
  }, []);
  useEffect(() => {
    if (!news) return;
    const timer = setTimeout(() => setNews(null), newsMs(news));
    return () => clearTimeout(timer);
  }, [news]);
  return news;
}

/** `scene`: the 3D view, which says itself when the data has ended. */
function Controls({ scene }: { scene?: boolean }) {
  const news = useNews();
  const { live, connected, clock } = useLive();
  const left = useCountdown(live?.restartsAt);
  const { role, setRole } = useRole();
  const [error, setError] = useState<string | null>(null);
  const viewer = role === 'viewer';
  const locked = viewer || !live;

  const send = async (body: ClockBody) => {
    setError(null);
    try {
      await clock(body);
    } catch (e) {
      if (!ofOtherRun(e)) setError(e instanceof Error ? e.message : 'The clock could not be changed.');
    }
  };

  return (
    <div className="controls">
      <div className="bar-messages" aria-live="polite">
        {!connected && <span>{live ? 'Cannot reach the server. Showing the last data.' : 'Cannot reach the server.'}</span>}
        {connected && live?.ended && !scene && (
          <>
            {/* The numbers are for the eye; read out it is one sentence. */}
            <span className="countdown" aria-hidden="true">{endedShort(left)}</span>
            <span className="sr-only">{live.restartsAt == null ? endedShort(null) : endedSpoken(live.nowIso)}</span>
          </>
        )}
        {news && <span className={news.refused ? 'bar-error' : undefined}>{news.text}</span>}
        {error && <span className="bar-error">{error}</span>}
      </div>
      {/* The tooltip sits on the wrapper: disabled buttons do not show their own. */}
      <div className="clock" role="group" aria-label="Simulation clock" title={viewer ? VIEWER_HINT : undefined}>
        <span className="clock-time" title="Virtual hospital time">{live ? fmtDateTime(live.nowIso) : 'Connecting…'}</span>
        <Button disabled={locked} onClick={() => void send({ running: !live?.running })}>
          {live?.running ? 'Pause' : 'Play'}
        </Button>
        <StartAgain hint={RESET_HINT} />
        <span className="speed" title={viewer ? VIEWER_HINT : 'Virtual minutes per real second'}>
          <span className="bar-label">Min per second</span>
          <Segmented label="Speed, virtual minutes per real second" value={live?.speed ?? 0} options={SPEEDS} disabled={locked} onChange={(speed) => void send({ speed })} />
        </span>
        {viewer && <span className="sr-only">{VIEWER_HINT}</span>}
      </div>
      <div className="role" title="A demo switch, not a login">
        <label className="bar-label" htmlFor="demo-role">Demo role</label>
        <select id="demo-role" value={role} onChange={(e) => { setError(null); setRole(ROLES.find((r) => r === e.target.value) ?? getRole()); }}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_NAMES[r]}</option>)}
        </select>
      </div>
    </div>
  );
}

/** Any page or the 3D scene can fail without taking the rest of the app with it. */
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    // A reload, because React.lazy remembers a failed download.
    return <ErrorNote message="This view could not be shown." onRetry={() => window.location.reload()} />;
  }
}

function Guarded({ children, fresh = 0 }: { children: ReactNode; fresh?: number }) {
  const { path } = useRoute();
  // A new `fresh` number builds the page anew, so that everything it had fetched is fetched again.
  return (
    <Boundary key={`${path} ${fresh}`}>
      <Suspense fallback={<Loading />}>{children}</Suspense>
    </Boundary>
  );
}

export function HospitalShell({ children }: { children: ReactNode }) {
  return (
    <div className="hospital">
      <main className="hospital-canvas">
        <Guarded>{children}</Guarded>
      </main>
      <header className="topbar topbar-clear">
        <Button className="float-home" onClick={() => navigate('/overview')}><Icon name="overview" />Dashboards</Button>
        <HospitalName />
        <Controls scene />
      </header>
    </div>
  );
}

/** The product, then the hospital it shows. */
function HospitalName() {
  const { hospital } = useLive();
  return (
    <span className="hospital-name">
      <strong className="product">Nafis</strong>{hospital && <> <span className="place">{hospital.name}</span></>}
    </span>
  );
}

export function DashboardShell({ children }: { children: ReactNode }) {
  const { path } = useRoute();
  const { live } = useLive();
  const pending = live?.kpis.pending ?? 0;
  // Patients at the desk are work for a person only while a person sits there.
  const atDesk = live?.triage?.mode === 'manual' ? live.ed.atTriage ?? 0 : 0;
  const bar = useRef<HTMLElement>(null);
  const content = useRef<HTMLElement>(null);
  const nav = useSlidingMark<HTMLElement>('a[aria-current="page"]');
  const restarts = useRestarts();

  // On a wide window the content scrolls, not the window. A new page starts at its top, and
  // the focus moves there so that arrow and page keys scroll it.
  useLayoutEffect(() => {
    content.current?.scrollTo(0, 0);
    content.current?.focus({ preventScroll: true });
  }, [path]);

  // The bar wraps on narrow windows, so what sticks under it needs its real height.
  useEffect(() => {
    const header = bar.current;
    if (!header) return;
    // On the root too: below 1024 px the window scrolls, and its scroll padding needs the height.
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      header.parentElement?.style.setProperty('--bar-now', `${header.offsetHeight}px`);
      root.style.setProperty('--bar-now', `${header.offsetHeight}px`);
    });
    observer.observe(header);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--bar-now');
    };
  }, []);
  return (
    <div className="dashboard">
      <div className="sheet">
        <header className="topbar" ref={bar}>
          <Button kind="primary" onClick={() => navigate('/')}><Icon name="building" />3D hospital</Button>
          <HospitalName />
          <Controls />
        </header>
        <nav className="nav" aria-label="Dashboards" ref={nav}>
          <span className="slide-mark" aria-hidden="true" />
          {NAV.map((group) => (
            <div className="nav-group" key={group.id}>
              <h2 className="nav-head" id={group.id}>{group.title}</h2>
              <ul aria-labelledby={group.id}>
                {group.items.map(([to, label, icon]) => (
                  <li key={to}>
                    <Link to={to} aria-current={path === to ? 'page' : undefined}>
                      <Icon name={icon} />
                      {label}
                      {to === '/triage' && atDesk > 0 && <span className="nav-count nav-now">{fmtNum(atDesk)}<span className="sr-only"> at the desk</span></span>}
                      {to === '/queue' && live && <span className="nav-count">{fmtNum(pending)}<span className="sr-only"> waiting</span></span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <main className="content" ref={content} tabIndex={-1}>
          <Guarded fresh={restarts}>{children}</Guarded>
        </main>
      </div>
    </div>
  );
}

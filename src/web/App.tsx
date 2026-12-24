import { lazy, useEffect } from 'react';
import type { ComponentType } from 'react';
import { LiveProvider } from './live';
import { Link, useRoute } from './router';
import { DashboardShell, HospitalShell } from './shell';
import { Page } from './ui';

// Each page is its own download, so three.js is fetched only for the hospital page.
const HospitalView = lazy(() => import('./scene/HospitalView'));
const PAGES: Record<string, ComponentType> = {
  '/overview': lazy(() => import('./pages/Overview')),
  '/triage': lazy(() => import('./pages/Triage')),
  '/queue': lazy(() => import('./pages/Queue')),
  '/patients': lazy(() => import('./pages/Patients')),
  '/staff': lazy(() => import('./pages/Staff')),
  '/equipment': lazy(() => import('./pages/Equipment')),
  '/ai': lazy(() => import('./pages/AiControl')),
  '/practice': lazy(() => import('./pages/Practice')),
  '/simulation': lazy(() => import('./pages/Simulation')),
  '/zones': lazy(() => import('./pages/Zones')),
  '/layout': lazy(() => import('./pages/Layout')),
  '/quality': lazy(() => import('./pages/Quality')),
  '/data': lazy(() => import('./pages/DataMethod')),
};

function NotFound() {
  return (
    <Page title="Page not found">
      <p>There is no page at this address. <Link to="/overview">Go to the overview</Link>.</p>
    </Page>
  );
}

function Routes() {
  const { path } = useRoute();

  useEffect(() => {
    if (path === '/') document.title = '3D hospital · Nafis';
    window.scrollTo(0, 0);
  }, [path]);

  if (path === '/') {
    return (
      <HospitalShell>
        <HospitalView />
      </HospitalShell>
    );
  }
  const Current = PAGES[path] ?? NotFound;
  return (
    <DashboardShell>
      <Current />
    </DashboardShell>
  );
}

export function App() {
  return (
    <LiveProvider>
      <Routes />
    </LiveProvider>
  );
}

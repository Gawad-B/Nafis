// Hash routing: '#/patients?q=ab' is path '/patients' with params q=ab.
import { createElement, useMemo, useSyncExternalStore } from 'react';
import type { AnchorHTMLAttributes, ReactElement } from 'react';

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

const hrefFor = (to: string) => (to.startsWith('#') ? to : `#${to}`);

export function useRoute(): { path: string; params: URLSearchParams } {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return useMemo(() => {
    const [path, query = ''] = hash.slice(1).split('?');
    return { path: path || '/', params: new URLSearchParams(query) };
  }, [hash]);
}

export function navigate(to: string): void {
  window.location.hash = hrefFor(to);
}

export function Link({ to, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>): ReactElement {
  return createElement('a', { ...rest, href: hrefFor(to) });
}

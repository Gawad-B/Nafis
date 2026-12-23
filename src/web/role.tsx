// A demo switch, not a login: the chosen role is only remembered in this browser.
import { useSyncExternalStore } from 'react';
import type { Role } from '../shared/types';

const KEY = 'hospital-role';
const listeners = new Set<() => void>();

function stored(): Role {
  try {
    return localStorage.getItem(KEY) === 'bed_manager' ? 'bed_manager' : 'viewer';
  } catch {
    return 'viewer';
  }
}

let role: Role = stored();

export function getRole(): Role {
  return role;
}

export function setRole(next: Role): void {
  role = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Storage can be blocked; the choice then lasts until reload.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useRole(): { role: Role; setRole(r: Role): void } {
  return { role: useSyncExternalStore(subscribe, getRole), setRole };
}

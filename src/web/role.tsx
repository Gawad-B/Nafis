// A demo switch, not a login: the chosen role is only remembered in this browser.
import { useSyncExternalStore } from 'react';
import type { Role } from '../shared/types';

const KEY = 'hospital-role';
export const ROLE_NAMES: Record<Role, string> = {
  viewer: 'Viewer', triage_nurse: 'Triage nurse', bed_manager: 'Bed manager', clinical_lead: 'Clinical lead',
};
export const ROLES = Object.keys(ROLE_NAMES) as Role[];
/** The clinical lead may do the work of both the bed manager and the triage nurse. */
export const runsBeds = (r: Role): boolean => r === 'bed_manager' || r === 'clinical_lead';
export const runsTriage = (r: Role): boolean => r === 'triage_nurse' || r === 'clinical_lead';
/** Who the records may name as having acted. */
export const ACTOR_NAMES: Record<string, string> = {
  system: 'System', duty_nurse: 'Duty nurse (simulated)', triage_nurse: 'Triage nurse', bed_manager: 'Bed manager',
  clinical_lead: 'Clinical lead', watch: 'The watch',
};
const listeners = new Set<() => void>();

function stored(): Role {
  try {
    const kept = localStorage.getItem(KEY);
    return ROLES.find((r) => r === kept) ?? 'viewer';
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

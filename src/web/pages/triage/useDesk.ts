// What the triage desk holds, apart from how it looks. The Triage page and the 3D view both use it, so both feed the same record.
import { useEffect, useState } from 'react';
import type { Acuity, DeskBody, TriageDesk, TriagePatient, TriageStep } from '../../../shared/types';
import { api, ofOtherRun } from '../../api';
import { useLive } from '../../live';
import { runsTriage, useRole } from '../../role';
import { useApi } from '../../useApi';
import { useRestart } from '../core/parts';
import { pruneDrafts } from './draft';
import { turnOf } from './turn';

type Done = Extract<TriageStep, { done: true }>;
export interface Finished { patient: TriagePatient; step: Done }

// ---------- Your record in this run ----------

export interface Kept { run: string | undefined; list: { first: Acuity; final: Acuity; nurse: Acuity | null; critical: boolean }[] }
const KEY = 'triage-record';
export function keptFor(run: string | undefined): Kept {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    if (kept?.run === run && Array.isArray(kept?.list)) return kept;
  } catch {
    // Blocked or spoiled storage: begin again.
  }
  return { run, list: [] };
}

// ---------- The desk ----------

/** `on` false: the desk is out of sight. Nothing is asked for, and what was last seen is kept. */
export function useDesk(on = true) {
  const { live, change } = useLive();
  const { role } = useRole();
  const state = useApi<TriageDesk>(on ? '/api/triage' : null, 4000);
  const { reload } = state;
  // Coming back into sight, the old list is shown until the new one is here: a half-written reason stays.
  const [seen, setSeen] = useState<TriageDesk | null>(null);
  if (state.data && state.data !== seen) setSeen(state.data);
  const data = state.data ?? seen;
  const [chosen, setChosen] = useState<number | null>(null);
  const [finished, setFinished] = useState<Finished | null>(null);
  /** What is on its way to the server. */
  const [sending, setSending] = useState<'desk' | 'level' | 'answer' | null>(null);
  const busy = sending !== null;
  const [error, setError] = useState<string | null>(null);
  const triage = live?.triage;
  const canTriage = runsTriage(role);
  const manual = triage?.mode === 'manual';

  useRestart(() => { setChosen(null); setFinished(null); setError(null); setSeen(null); });
  // With the desk handed back, by whomever, the last decision is over too. A lost connection is no hand-back.
  const handedBack = triage?.mode === 'auto';
  useEffect(() => { if (handedBack) { setFinished(null); setChosen(null); } }, [handedBack]);
  // The list follows the hospital, not only its own timer.
  useEffect(() => reload(), [live?.nowMin, live?.ed.atTriage, triage?.mode, triage?.ai, reload]);

  useEffect(() => { if (state.data) pruneDrafts(live?.run, state.data.queue.map((p) => p.caseId)); }, [state.data, live?.run]);

  const queue = data?.queue ?? [];
  const current = queue.find((p) => p.caseId === chosen) ?? queue[0];
  const left = queue.filter((p) => p.caseId !== finished?.patient.caseId).length;
  const turn = turnOf({
    mode: triage?.mode ?? 'auto', ai: triage?.ai ?? 0, role, running: live?.running ?? false,
    // A decided patient who is still on the screen is nobody's turn.
    patient: finished ? null : current ?? null,
    decided: finished && left,
  });

  const act = async (what: 'desk' | 'level' | 'answer', work: () => Promise<void>) => {
    if (busy) return;
    setSending(what);
    setError(null);
    try {
      await work();
    } catch (e) {
      if (!ofOtherRun(e)) setError(e instanceof Error ? e.message : 'This could not be saved.');
    }
    setSending(null);
    reload();
  };
  const setDesk = (body: DeskBody) => act('desk', async () => {
    await change('/api/triage/desk', body);
  });
  const send = (patient: TriagePatient, what: 'level' | 'answer', body: object) => act(what, async () => {
    const step = await api.post<TriageStep>(`/api/triage/${patient.caseId}/${what}`, body);
    setChosen(patient.caseId);
    if (!step.done) return;
    const { note, truth } = step;
    if (truth) {
      const kept = keptFor(live?.run);
      kept.list.push({ first: note.nurseLevel, final: note.finalLevel, nurse: truth.nurseLevel, critical: truth.critical });
      try {
        sessionStorage.setItem(KEY, JSON.stringify(kept));
      } catch {
        // The record then lasts as long as nothing, which is no harm.
      }
    }
    setFinished({ patient, step });
  });

  return {
    run: live?.run, state, data, triage, canTriage, manual, queue, current, chosen, finished, left, turn, busy, sending, error, setDesk,
    sendLevel: (patient: TriagePatient, level: Acuity) => send(patient, 'level', { level }),
    sendAnswer: (patient: TriagePatient, accept: boolean, reason?: string, senior?: boolean) =>
      send(patient, 'answer', accept ? { accept } : { accept, reason, ...(senior ? { senior } : {}) }),
    choose: (caseId: number) => { setChosen(caseId); setFinished(null); },
    next: () => { setFinished(null); setChosen(null); },
  };
}

export type Desk = ReturnType<typeof useDesk>;

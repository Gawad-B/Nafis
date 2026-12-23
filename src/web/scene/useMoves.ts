// Carries one move through: loads where the patient may go, keeps the scene's rings up to date,
// follows the hospital while it changes underneath, and sends the decision once.
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { HospitalModel, LiveState, MoveOptions, RequestView } from '../../shared/types';
import { ApiFailure, api, ofOtherRun } from '../api';
import type { HospitalScene } from './createScene';
import { IDLE, allowedBed, bedsKey, listDiffers, moveRequest, reduceMove, refusalWords, withLive } from './moves';

export interface MoveNote { caseId: number; text: string }

interface Inputs {
  model: HospitalModel | null;
  scene: RefObject<HospitalScene | null>;
  live: LiveState | null;
  requests: RequestView[] | null;
  announce(text: string): void;
  /** Sends a write and shows the state it is answered with (live.tsx). */
  change(path: string, body: unknown, first?: () => void): Promise<void>;
}

interface Loading {
  /** What to tell the person along with the new options. */
  notice?: string;
  /** Behind an open list or card: it stays as it is until the answer is here, or if there is none. */
  quiet?: boolean;
  /** The bed of a move whose answer never came: if the patient is there, it was done. */
  sentTo?: number;
}

export function useMoves({ model, scene, live, requests, announce, change }: Inputs) {
  const [state, dispatch] = useReducer(reduceMove, IDLE);
  const [note, setNote] = useState<MoveNote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Lives here and not in the card, so that it outlasts a refusal. */
  const [reason, setReason] = useState('');
  /** Only the answer to the newest question counts. */
  const asked = useRef(0);
  const loading = useRef(false);
  const sending = useRef(false);
  /** Counts the runs of the hospital: whatever began in an earlier one is over. */
  const run = useRef(0);
  /** The run that is drawn. Between the start of another run and its first drawing the buttons still show the old one. */
  const drawn = run.current;
  const latest = useRef({ live, model, drawn });
  latest.current = { live, model, drawn };
  /** The beds as they were when the present options were asked for. */
  const seen = useRef('');

  const moved = useCallback((options: MoveOptions, bedId: number) => {
    const text = `${options.patientCode} was moved to ${latest.current.model?.beds.find((b) => b.id === bedId)?.code ?? 'the bed'}.`;
    setNote({ caseId: options.caseId, text });
    announce(text);
    dispatch({ type: 'done' });
  }, [announce]);

  const load = useCallback(async (caseId: number, { notice, quiet, sentTo }: Loading = {}) => {
    const ticket = ++asked.current;
    const before = latest.current.live;
    loading.current = true;
    try {
      const options = await api.get<MoveOptions>(`/api/patients/${caseId}/moves`);
      if (ticket !== asked.current) return;
      loading.current = false;
      if (sentTo !== undefined && options.fromBedId === sentTo) {
        moved(options, sentTo);
        return;
      }
      seen.current = before ? bedsKey(options, before) : '';
      const now = latest.current.live;
      dispatch({ type: 'loaded', options: now ? withLive(options, now) : options, notice });
    } catch (error) {
      if (ticket !== asked.current) return;
      loading.current = false;
      const gone = error instanceof ApiFailure && error.status === 404;
      if (quiet && !gone) return;
      const text = gone ? 'That patient is no longer in the hospital.' : error instanceof Error ? error.message : 'The beds could not be loaded.';
      dispatch({ type: 'cancel' });
      setProblem(notice ? `${notice} ${text}` : text);
    }
  }, [moved]);

  /** Whatever is still being loaded is not wanted any more. */
  const stopLoading = () => {
    asked.current += 1;
    loading.current = false;
  };

  const begin = useCallback((caseId: number) => {
    // The number of a patient of the run before may be somebody else's now.
    if (sending.current || run.current !== latest.current.drawn) return;
    setNote(null);
    setProblem(null);
    setReason('');
    dispatch({ type: 'begin', caseId });
    void load(caseId);
  }, [load]);

  const cancel = useCallback(() => {
    if (sending.current) return;
    stopLoading();
    setProblem(null);
    dispatch({ type: 'cancel' });
  }, []);

  /** Another run of the hospital has begun: nothing of the old one stays, not even a move that is being sent. */
  const forget = useCallback(() => {
    run.current += 1;
    sending.current = false;
    stopLoading();
    setNote(null);
    setProblem(null);
    dispatch({ type: 'restarted' });
  }, []);

  const pick = useCallback((bedId: number) => dispatch({ type: 'pick', bedId }), []);
  const back = useCallback(() => dispatch({ type: 'back' }), []);

  const send = async () => {
    const over = () => run.current !== drawn;
    // A double click arrives before the state has changed, so the flag is checked as well. A card of the run before is
    // no longer there: only its last picture is.
    if (state.at !== 'confirm' || sending.current || over()) return;
    const { options, bedId } = state;
    const request = moveRequest(live ? withLive(options, live) : options, bedId, reason);
    if (!request) return;
    sending.current = true;
    stopLoading();
    dispatch({ type: 'send' });
    announce('Sending…');
    try {
      // The bed rolls first, while it still looks as before; then the new state is shown.
      await change(request.path, request.body, () => {
        if (options.fromBedId !== null && !over()) scene.current?.roll(options.fromBedId, bedId);
      });
      if (!over()) moved(options, bedId);
    } catch (error) {
      if (ofOtherRun(error)) {
        // The top bar shows the server's words. The patient's number may be somebody else's now, so nothing is loaded again.
        if (!over()) {
          announce('');
          dispatch({ type: 'restarted' });
        }
        return;
      }
      const failure = error instanceof ApiFailure ? error : null;
      const status = failure?.status ?? 0;
      const words = refusalWords(status, failure?.message ?? 'The patient could not be moved.', failure?.reasons);
      if (over()) {
        // The patient and the list belong to the old hospital, so only the words are left to say.
        setProblem(words);
        return;
      }
      announce(words);
      // A 400 is about the request itself, so the person can correct the text and try again.
      if (status === 400) {
        dispatch({ type: 'rejected', notice: words });
      } else {
        dispatch({ type: 'refused' });
        void load(options.caseId, { notice: words, sentTo: status === 0 || status >= 500 ? bedId : undefined });
      }
    } finally {
      if (!over()) sending.current = false;
    }
  };

  // The rings and dimmed beds follow the move.
  const options = state.at === 'choosing' || state.at === 'confirm' || state.at === 'sending' ? state.options : null;
  const target = state.at === 'confirm' || state.at === 'sending' ? state.bedId : null;
  useEffect(() => {
    scene.current?.setTargets(options && options.kind !== 'none' ? {
      allowed: options.beds.filter((b) => b.reasons.length === 0).map((b) => b.bedId),
      blocked: options.beds.filter((b) => b.reasons.length > 0).map((b) => b.bedId),
      suggested: options.suggestedBedId !== null && allowedBed(options, options.suggestedBedId) ? options.suggestedBedId : null,
      source: options.fromBedId,
    } : null);
  }, [scene, options]);
  useEffect(() => {
    scene.current?.setTarget(target);
  }, [scene, target]);

  // What was written is about one bed. The same bed again, after a refusal, finds it still there.
  const writtenFor = useRef<number | null>(null);
  useEffect(() => {
    if (target === null || target === writtenFor.current) return;
    writtenFor.current = target;
    setReason('');
  }, [target]);

  const open = state.at === 'choosing' || state.at === 'confirm';
  // Each new state of the hospital: a bed that somebody else took is off the list at once.
  useEffect(() => {
    if (live) dispatch({ type: 'live', live });
  }, [live]);
  // New options when a bed that matters has changed, also while the last ones were on their way.
  useEffect(() => {
    if (!live || !open || !options || loading.current || bedsKey(options, live) === seen.current) return;
    void load(options.caseId, { quiet: true });
  }, [live, open, options, load]);
  // Once for each list that arrives, so a list older than the options cannot make this go on for ever.
  useEffect(() => {
    if (!requests || !open || !options || loading.current || !listDiffers(options, requests)) return;
    void load(options.caseId, { quiet: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests]);

  return {
    state, options, target, note, problem, reason, setReason, begin, pick, back, cancel, forget, send,
    closeNote: () => setNote(null),
    closeProblem: () => setProblem(null),
  };
}

export type Moves = ReturnType<typeof useMoves>;

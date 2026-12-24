// Shown wherever somebody gives a triage level: on the Triage page and in the practice.
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Acuity, Sex, TriageCase, TriagePatient } from '../../../shared/types';
import { ACUITY_NAMES, fmtNum, fmtPct } from '../../format';
import { Icon } from '../../ui';
import { SEX_NAMES } from '../core/helpers';
import './triage.css';

/** What each level means, in the words of the Emergency Severity Index. */
export const LEVEL_MEANING: Record<Acuity, string> = {
  1: 'Dies without help now',
  2: 'High risk, must not wait',
  3: 'Stable, needs several tests',
  4: 'Needs one test or treatment',
  5: 'Needs no test',
};
export const LEVELS: Acuity[] = [1, 2, 3, 4, 5];

type Shown = Pick<TriagePatient, 'age' | 'sex' | 'ambulance' | 'complaints' | 'vitals' | 'conditions'>;

/** `low` and `high` are the band that gives no points in the National Early Warning Score 2. */
const VITALS: { key: keyof Omit<TriagePatient['vitals'], 'pain'>; label: string; unit: string; low: number; high: number; from: number; to: number; digits?: number }[] = [
  { key: 'resp', label: 'Breathing rate', unit: 'a minute', low: 12, high: 20, from: 4, to: 40 },
  { key: 'spo2', label: 'Oxygen saturation', unit: '%', low: 96, high: 100, from: 80, to: 100 },
  { key: 'sbp', label: 'Systolic pressure', unit: 'mmHg', low: 111, high: 219, from: 50, to: 240 },
  { key: 'pulse', label: 'Pulse', unit: 'a minute', low: 51, high: 90, from: 30, to: 170 },
  { key: 'temp', label: 'Temperature', unit: '°C', low: 36.1, high: 38, from: 34, to: 41, digits: 1 },
];

function VitalRow({ row, value }: { row: (typeof VITALS)[number]; value: number | null }) {
  const at = (v: number) => `${(Math.min(1, Math.max(0, (v - row.from) / (row.to - row.from))) * 100).toFixed(1)}%`;
  const out = value !== null && (value < row.low || value > row.high);
  return (
    <div className={out ? 'vital out' : 'vital'}>
      <dt>{row.label}</dt>
      <dd>
        {value === null ? <span className="muted">Not measured</span> : <><strong>{fmtNum(value, row.digits)}</strong> {row.unit}</>}
        {out && <span className="vital-word">{value < row.low ? 'low' : 'high'}</span>}
      </dd>
      <dd className="vital-band" aria-hidden="true">
        <i className="usual" style={{ left: at(row.low), right: `calc(100% - ${at(row.high)})` }} />
        {value !== null && <i className="now" style={{ left: at(value) }} />}
      </dd>
    </div>
  );
}

/** What a nurse knows at the door. Nothing of the visit's end is in here. */
export function PatientFacts({ patient }: { patient: Shown }) {
  const [main, ...more] = patient.complaints;
  const { pain } = patient.vitals;
  return (
    <div className="at-door">
      <p className="complaint">{main ?? 'Reason not recorded'}</p>
      {more.length > 0 && <p className="muted">Also: {more.join('; ')}</p>}
      <p className="who">
        {SEX_NAMES[patient.sex as Sex]}, {patient.age} years.{' '}
        {patient.ambulance === null ? 'How they came is not recorded' : patient.ambulance ? 'Came by ambulance' : 'Walked in'}.{' '}
        {patient.conditions === 0 ? 'No long-term condition known' : `${patient.conditions} long-term ${patient.conditions === 1 ? 'condition' : 'conditions'}`}.{' '}
        {pain === null ? 'Pain not recorded' : `Pain ${pain} of 10`}.
      </p>
      <dl className="vitals">
        {VITALS.map((row) => <VitalRow key={row.key} row={row} value={patient.vitals[row.key]} />)}
      </dl>
      <p className="note">The band on each line is the usual range of an adult, from the National Early Warning Score 2.</p>
    </div>
  );
}

export interface Mark { level: Acuity; who: string; tone: 'you' | 'ai' | 'nurse' }

/** The five levels as one scale. First the person chooses on it, then every other opinion is marked on the same scale. */
export function LevelScale({ marks, final, disabled, onChoose }: {
  marks: Mark[];
  /** The level in force, once it is decided. */
  final?: Acuity;
  disabled?: boolean;
  /** Left out when there is nothing to choose any more. */
  onChoose?(level: Acuity, detail: number): void;
}) {
  return (
    <div className="scale" role="group" aria-label="Triage level">
      {LEVELS.map((level) => {
        const own = marks.filter((m) => m.level === level);
        const inside = (
          <>
            <b>{level}</b>
            <span className="scale-name">{ACUITY_NAMES[level]}</span>
            <span className="scale-means">{LEVEL_MEANING[level]}</span>
          </>
        );
        return (
          <div key={level} className={`step level-${level}${final === level ? ' in-force' : ''}`}>
            {onChoose
              ? <button type="button" aria-disabled={disabled || undefined} onClick={(e) => { if (!disabled) onChoose(level, e.detail); }}>{inside}</button>
              : <div className="step-face">{inside}</div>}
            <div className="step-marks">
              {own.map((m) => <span key={m.who} className={`mark mark-${m.tone}`}>{m.who}</span>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Keys 1 to 5 choose a level while nobody is typing. */
export function useLevelKeys(on: boolean, choose: (level: Acuity) => void): void {
  const latest = useRef(choose);
  useEffect(() => { latest.current = choose; });
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target.closest('input:not([type="checkbox"]), select, textarea, dialog, [role="tablist"]')) return;
      const level = LEVELS.find((l) => `${l}` === e.key);
      if (level) latest.current(level);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on]);
}

/** The AI's second reading: sealed, or opened. `quiet`: the page itself tells a screen reader about it. */
export function Slip({ open, title, quiet, children }: { open: boolean; title: string; quiet?: boolean; children?: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  // It opens under the scale, which can be below the edge of the window.
  useEffect(() => { if (open) box.current?.scrollIntoView({ block: 'nearest' }); }, [open]);
  return (
    <section className={open ? 'slip open' : 'slip'} aria-live={quiet ? undefined : 'polite'} ref={box}>
      <h3><Icon name={open ? 'ai' : 'sealed'} />{title}</h3>
      {children}
    </section>
  );
}

export const Reasons = ({ reasons, risk }: { reasons: string[]; risk?: number | null }) => (
  <>
    {reasons.length > 0 && <ul className="slip-reasons">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
    {risk != null && <p className="note">Estimated chance of intensive care or death: {risk < 0.01 ? 'under 1%' : fmtPct(risk)}.</p>}
  </>
);

export const OUTCOMES: Record<TriageCase['outcome'], string> = {
  died: 'died', intensive_care: 'went to intensive care', admitted: 'was admitted to a ward', home: 'went home',
};

/**
 * One sentence on a finished decision. `ai`: what the person heard from the AI, null when it was off or silent.
 * `chooser`: who chose the first level, when that was not the reader.
 */
export function verdictOf({ first, final, critical, outcome, ai, chooser }: {
  first: Acuity; final: Acuity; critical: boolean; outcome: TriageCase['outcome']; ai: 'warned' | 'quiet' | null; chooser?: string;
}): { tone: 'good' | 'even' | 'bad'; text: string } {
  if (critical) {
    const who = chooser ? `The ${chooser.toLowerCase()}` : 'You';
    if (first <= 2) return { tone: 'good', text: `${who} recognised a critical patient ${chooser ? 'without the AI' : 'on your own'}.` };
    if (final <= 2) return { tone: 'good', text: `${who} overlooked a critical patient at first, and the warning you accepted corrected it.` };
    return { tone: 'bad', text: {
      warned: 'This patient was critical. The AI warned, and the warning was turned down.',
      quiet: 'This patient was critical, and neither you nor the AI noticed.',
      none: 'This patient was critical, and the level does not show it.',
    }[ai ?? 'none'] };
  }
  if (final > 2 && outcome === 'admitted') {
    // Levels 4 and 5 say "one test or none". Nobody is admitted to a ward on that.
    if (final > 3) return { tone: 'bad', text: `Not critical, but ill enough for a ward bed: level ${final} was too low.` };
    return ai === 'warned'
      ? { tone: 'even', text: 'Not critical, so level 3 held. But the patient needed a ward bed: the warning had a point.' }
      : { tone: 'good', text: 'Right: not critical, and level 3 fits a patient who needs a ward bed.' };
  }
  if (final > 2) return { tone: 'good', text: ai === 'warned' ? 'You were right to turn this warning down.' : 'Right: this patient was not critical.' };
  return outcome === 'admitted'
    ? { tone: 'even', text: 'Not critical in the end, but ill enough for a ward bed: a careful level.' }
    : { tone: 'bad', text: 'Called urgent without need. Another patient waited a little longer for it.' };
}

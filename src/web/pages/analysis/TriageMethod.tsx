// How a patient is triaged, what the AI reads, and what the test of the AI found. The rules are in core/triage.
import evaluation from '../../../core/triage/evaluation.json';
import { fmtNum, fmtPct } from '../../format';
import { Link } from '../../router';
import { DataTag, Panel, Table } from '../../ui';

const DESK = [
  'The nurse chooses a level first, from 1 (most urgent) to 5. Until then the AI’s reading is sealed: the server does not send it. The one exception is the alarm, at the highest step of authority.',
  'Then the AI reads the patient. It may argue for more urgency, never for less.',
  'The AI never changes the level. The nurse accepts the warning or keeps the level. With nobody at the desk, the nurse is simulated.',
  'Turning a warning down needs a written reason.',
  'If the gap is two levels or more, a second person must agree. The clinical lead counts as that person.',
];

const STEPS = [
  ['Off', 'the AI reads nothing.'],
  ['Silent', 'it reads and is measured, and shows nothing.'],
  ['Second reading', 'it speaks after the nurse has chosen.'],
  ['Alarm', 'the same, and it also speaks before the nurse when a fixed safety rule is broken.'],
];

const PARTS = [
  [
    'Fixed rules',
    'points for breathing rate, oxygen, blood pressure, pulse and temperature, after the National Early Warning Score 2. Seven points or more, or a patient who came unconscious or without breathing or heartbeat, is always a warning.',
  ],
  [
    'A small logistic regression',
    'the chance of intensive care or death, from the same points, age, ambulance, pulse divided by blood pressure, number of long-term conditions and the reason for the visit. It warns above a fixed chance, and the screen names the inputs that raised it most.',
  ],
];

const LIMITS = [
  'There is no clinical evidence. The patients are real, the hospital is virtual and no real nurses took part. It must not be used for care.',
  'The visits come from United States hospitals in 2022. Nothing was tested on Egyptian patients.',
  'The survey does not record consciousness, oxygen therapy or how the patient looks. A real nurse sees all of that.',
  'Intensive care or death is only a rough sign that a patient should have been urgent.',
  `Only ${evaluation.missed.nurseCount} overlooked patients are in the test, so the intervals are wide. The groups by sex and age are too small to prove that the AI is fair.`,
  'How many warnings nurses accept is an assumption, not a measurement.',
];

const SOURCES = [
  { text: 'Royal College of Physicians. National Early Warning Score (NEWS) 2, 2017.', url: 'https://www.rcp.ac.uk/improving-care/resources/national-early-warning-score-news-2/' },
  { text: 'Raita Y, et al. Emergency department triage prediction of clinical outcomes using machine learning models. Critical Care, 2019.', url: 'https://doi.org/10.1186/s13054-019-2351-7' },
  { text: 'Dratsch T, et al. Automation bias in mammography. Radiology, 2023.', url: 'https://doi.org/10.1148/radiol.222176' },
  { text: 'Fogliato R, et al. Who goes first? Influences of human-AI workflow on decision making in clinical imaging. FAccT, 2022.', url: 'https://arxiv.org/abs/2205.09696' },
];

type Figure = { value: number; lo: number; hi: number };

function Interval({ of: { value, lo, hi }, format }: { of: Figure; format(v: number): string }) {
  return <>{format(value)}<div className="note">95% interval {format(lo)} to {format(hi)}</div></>;
}

const share = (v: number) => fmtPct(v, 1);
const area = (v: number) => fmtNum(v, 2);

const ERRORS = [
  { what: 'Critical patients at level 3 to 5', ...evaluation.missed },
  { what: 'Others at level 1 or 2', ...evaluation.overcalled },
];
const AREAS = [
  { who: 'The AI', figure: evaluation.auc.ai },
  { who: 'Real nurse’s level', figure: evaluation.auc.nurse },
  { who: 'Early warning score alone', figure: evaluation.auc.earlyWarningScore },
];

export function TriageMethod() {
  const { nurseCount, caught } = evaluation.missed;
  return (
    <Panel title="How a patient is triaged" note={<>People decide how much the AI may do on the <Link to="/ai">AI control</Link> page.</>}>
      <h3>At the desk</h3>
      <ol className="step-cards">
        {DESK.map((step) => <li key={step}>{step}</li>)}
      </ol>

      <h3>The four steps of the AI’s authority</h3>
      <ol className="step-cards">
        {STEPS.map(([name, text]) => <li key={name}><strong>{name}:</strong> {text}</li>)}
      </ol>
      <p>Results can take authority away. Only a person gives it back, one step at a time. Without the AI, triage goes on.</p>

      <h3>What the AI reads</h3>
      <p>
        Age, arrival by ambulance, breathing rate, oxygen saturation, blood pressure, pulse, temperature, the number of long-term
        conditions and up to three reasons for the visit.
      </p>
      <p>
        It does not read sex, the pain score, the diagnosis, tests, admission or outcome. It gives a level only: it does not decide
        about isolation or beds.
      </p>

      <h3>Two parts, both can be checked by hand</h3>
      <ol className="step-cards">
        {PARTS.map(([name, text]) => <li key={name}><strong>{name}:</strong> {text}</li>)}
      </ol>
      <p>It says “not sure” when a case is near the line or one value is dangerous, and “could not read” when too little was measured.</p>

      <h3>Tested on hospitals it never saw</h3>
      <p>
        <DataTag kind="real" /> {fmtNum(evaluation.visits)} real adult visits in {evaluation.hospitals} hospitals. Five versions of the model
        exist, each trained without one fifth of the hospitals, and a patient is always read by the version that never saw their hospital.
        Both tables use the {fmtNum(evaluation.triaged.visits)} visits with a real nurse’s level, {evaluation.triaged.critical} of them critical.
        “All accepted” means the real nurse’s level with every warning of the AI accepted.
      </p>
      <Table
        columns={[
          { key: 'what', label: 'Measure', render: (r: (typeof ERRORS)[number]) => r.what },
          { key: 'nurse', label: 'Nurse alone', render: (r) => <Interval of={r.nurse} format={share} /> },
          { key: 'ai', label: 'All accepted', render: (r) => <Interval of={r.withAi} format={share} /> },
        ]}
        rows={ERRORS}
        keyOf={(r) => r.what}
        empty="No results."
      />
      <p>Of {nurseCount} critical patients whom the nurses overlooked, the AI warns about {caught}. The other {nurseCount - caught} stay overlooked.</p>
      <p>How well each tells critical patients from others: the area under the curve, where 0.5 is a coin and 1 is perfect.</p>
      <Table
        columns={[
          { key: 'who', label: 'Who', render: (r: (typeof AREAS)[number]) => r.who },
          { key: 'area', label: 'Area under the curve', render: (r) => <Interval of={r.figure} format={area} /> },
        ]}
        rows={AREAS}
        keyOf={(r) => r.who}
        empty="No results."
      />

      <h3>What the level does in the hospital</h3>
      <ul className="prose">
        <li>
          Doctor: when triage makes a patient more urgent, to level 1 or 2, they take the turn of the next less urgent patient, who gets
          theirs in exchange.
        </li>
        <li>Bed: the level after triage is worth up to 50 of the 100 points of the priority score, and sets the target wait.</li>
      </ul>

      <h3>The watch</h3>
      <p>
        The AI’s quality is only known weeks later, so a watch counts how often it warns. When that is far from usual, or the AI receives
        impossible values, the watch takes its voice away and tells everybody why.
      </p>

      <h3>Limits</h3>
      <ul className="prose">
        {LIMITS.map((limit) => <li key={limit}>{limit}</li>)}
      </ul>

      <h3>Sources</h3>
      <ul className="prose">
        {SOURCES.map((s) => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.text}</a></li>)}
      </ul>
    </Panel>
  );
}

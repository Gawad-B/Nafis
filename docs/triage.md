# Triage: people and AI together

BIF 412 final project, Idea 3, joined with the hospital of Idea 1. Every patient of the hospital now passes a triage desk.
A nurse chooses the level, an AI gives a second reading, and a person has the last word. With nobody at the
desk that person is simulated, and the screens say so. A person works at the desk on the Triage page or in the 3D view, under Operations. The level decides who gets a
doctor first and who gets a bed first, so it runs through the whole hospital.

## 1. How the work is divided

| Rule | Why |
|---|---|
| The nurse chooses first. Until then the AI's reading is sealed: the server does not send it | People who see an answer first tend to follow it, right or wrong (Dratsch 2023, below) |
| The AI may argue for more urgency, never for less | A mistake of the AI then costs time, but cannot send a sick patient to the back |
| Only a person changes the level | Somebody must answer for the decision. The database refuses a final level without a person's name |
| Turning a warning down needs a written reason, and a second person when the gap is two levels or more (the clinical lead counts as that person) | A warning should not be clicked away |
| Results can take the AI's authority away. Only a person gives it back, one step at a time | Trust is earned with evidence and lost quickly |
| Without the AI, triage goes on | A broken computer must not close the emergency department |

**The four steps of authority:** off, silent (reads and is measured, shows nothing), second reading, alarm (also speaks before
the nurse when a fixed safety rule is broken).

These rules are in `src/core/triage/desk.ts` and, once more, as constraints in `db/migrations/005_triage.sql`. A screen cannot go around them.

## 2. The AI

Two parts, and both can be checked by hand:

1. **Fixed rules** (`rules.ts`). Points for breathing rate, oxygen, blood pressure, pulse and temperature after the National Early
   Warning Score 2. Seven points or more, or a patient who came unconscious or without breathing or heartbeat, is always a warning.
2. **A small logistic regression** (`model.ts`, `train.ts`) of the chance of intensive care or death, from the same points, age,
   ambulance, pulse divided by blood pressure, number of long-term conditions and the reason for the visit. It may interrupt at
   most 5% of the patients whom the nurse called level 3 to 5. The reasons on the screen are the inputs that raised this patient's risk most.

A small model was chosen on purpose: every reading can be repeated and explained. It says "not sure" between half of the
warning risk and the warning, or when one value is dangerous, and "could not read" when too little was measured.

**Data.** 12,990 real adult visits in 188 hospitals (CDC NHAMCS 2022), 388 of them critical: intensive care or death. 8,408 have
the level that a real nurse gave, and 263 of these were critical.

**Honest test.** Five versions exist, each trained without one fifth of the hospitals. A patient is always read by the version that
never saw their hospital, in the test and in the running hospital. Intervals come from drawing whole hospitals again.

| Measure (95% interval) | Real nurse alone | With every warning accepted |
|---|---|---|
| Critical patients at level 3 to 5 | 37.3% (28.5 to 45.6) | 25.1% (18.5 to 31.6) |
| Others at level 1 or 2 | 17.2% (15.4 to 19.0) | 21.9% (20.1 to 23.6) |

| Telling critical patients from others | Area under the curve |
|---|---|
| The AI | 0.83 (0.80 to 0.86) |
| Real nurse's level | 0.78 (0.74 to 0.82) |
| Early warning score alone | 0.68 (0.63 to 0.74) |

- Of 98 critical patients whom the nurses overlooked, the AI warns about 32. The other 66 stay overlooked.
- Of its 417 warnings about level 3 to 5 patients, 32 were critical and 169 more needed a ward bed. About half were neither.
- According to PubMed, a deep neural network on the same survey (2007 to 2015) reached 0.86 for critical care, against 0.74 for the triage level
  (Raita et al., 2019, <https://doi.org/10.1186/s13054-019-2351-7>). Our simple model is in the same range.

**One dangerous value is a note, not a warning.** If every single dangerous value were a warning too, there would be 189 more warnings (606
instead of 417) and 4 more critical patients caught (36 instead of 32). We found that too expensive. This choice was made after
looking at results of the test, so the test is a little kind to it.

Repeat it with `npm run triage:train`.

## 3. The watch

The AI's quality in real use is only known weeks later, when patients leave. A fault must show sooner. So the watch counts something that is known at
once: how often the AI warns. It is a control chart, as on the Quality page. When the AI warns about more than 18.9% of the last 120 patients (8.7% is usual), about nobody
in 120, or receives impossible values, the watch takes its voice away and tells everybody why.

On the **AI control** page four faults can be switched on. The nurses still see the true values; only what the AI receives is wrong.

| Fault | Noticed after (half of the runs) | After (95% of the runs) |
|---|---|---|
| Temperature sent in Fahrenheit | 4 patients | 5 patients |
| Oxygen sensor reads 8% too low | 106 patients, 0.9 days | 265 patients, 2.2 days |
| AI no longer answers | 114 patients, 0.9 days | 120 patients, 1.0 days |
| Cuff reads 40 mmHg too low | 210 patients, 1.7 days | 741 patients, 6.1 days |

A healthy AI is silenced for nothing about once a year. The settings were chosen from these measurements. Repeat them with `npm run triage:watch`.

## 4. Does it help the hospital?

This is the question that neither project could answer alone. The same patients, beds and nurses go through the hospital four times: with the nurse
alone, and with 5%, half or all of the warnings accepted. 200 simulated hospitals of 42 days, the first 14 not counted, seed 412.

| Measure | Nurse alone | 5% accepted | Half | All | Difference, all to nurse (95% interval) |
|---|---|---|---|---|---|
| Critical patients overlooked | 37.5% | 36.9% | 31.6% | 25.2% | -12.3 points (-13.0 to -11.6) |
| Others called urgent | 17.3% | 17.5% | 19.3% | 21.5% | +4.1 points (4.0 to 4.3) |
| To the doctor, caught by the AI | 41 min | 40 min | 27 min | 13 min | -28 min (-33 to -23) |
| To the doctor, everybody else | 34.9 min | 34.9 min | 35.0 min | 35.1 min | +0.2 min |
| To a bed, caught by the AI | 39 h | 38 h | 30 h | 17 h | -22 h (-27 to -17) |
| To a bed, the other critical patients | 19 h | 19 h | 22 h | 26 h | +7 h (5 to 9) |
| To a bed, all critical patients | 22 h | 22 h | 23 h | 25 h | **+2.8 h (1.7 to 4.0)** |
| Warnings to answer a day | 0 | 6 | 6 | 6 | |

- **Better triage clearly helps up to the doctor.** The patients whom the AI catches reach one 28 minutes sooner, and the others hardly notice.
- **It does not help everybody up to the bed.** The ten intensive care beds are nearly always full. Whoever moves up moves somebody else down, and
  over all critical patients the wait even grows.
- **So the two projects need each other.** Triage decides who comes first. Only beds, and the way they are assigned, shorten the queue.
- **It all depends on the nurses.** At 5% accepted almost nothing changes.

**Why does the wait grow?** We looked afterwards (`npm run triage:why`, 120 hospitals). False alarms are not the main reason: without a single one the wait
still grows by 2.5 h (1.2 to 3.9), against 3.0 h with them. A likely reason is the length of stay. The patients whom the AI catches need intensive care for 3.0 days, and the critical
patients whom both miss for 1.7 days. When the long stays go first, a full queue moves more slowly on average. Only 29 real visits stand behind the
first number, so this is an explanation, not a proof.

**What would more beds do?** This was also run afterwards (`npm run triage:beds`, the same 200 hospitals). Average hours of critical patients from the bed request to the bed, and the change
against 10 beds with the nurse alone:

| Intensive care beds | Nurse alone | Every warning accepted |
|---|---|---|
| 10, as built | 22.1 | 24.9 (+2.8; 1.7 to 4.0) |
| 11 | 12.8 (-9.3; -10.7 to -7.9) | 14.1 (-8.0; -9.3 to -6.6) |
| 12 | 8.2 (-13.9; -15.7 to -12.1) | 8.7 (-13.4; -15.2 to -11.5) |

One more bed, with its nurses, does more for critical patients as a whole than any change at the desk.

**What was planned and what came later.** The first run had 40 hospitals. The two groups of critical patients were added after it, to explain its result. With 40 the effect on
all critical patients was unclear (-1 min to +4 h 53 min), so the study was run again with 200. Three more seeds pointed the same way. The intervals hold the chance of
who arrives when. They do not hold the chance in the CDC sample itself; section 2 does. A patient still waiting at the end counts with the wait so far.

Repeat it with `npm run triage:study -- --replicates 200`, or on the AI control page.

**Nothing of the hospital was changed for this.** With the AI off, the joined hospital does exactly the same, event for event, as the hospital of Idea 1 (a test checks
it), and the three bed experiments give the figures of [evaluation.md](evaluation.md) again.

## 5. The practice experiment

How many warnings will nurses accept, and does it matter who speaks first? We found no measurement for triage nurses, so the **Practice** page can make one. Each person judges twelve
real patients, six with the AI first and six choosing first. The AI is wrong in six of the twelve (four false alarms, two critical patients it does not notice), and
nobody is told which. The two halves are swapped for the next person. Answers carry a random code and no name, and can be deleted with it.

Until somebody records an approval on the page, everything is a try-out and is not counted. Results appear from five complete sets on. **It has not been run with
volunteers.** That needs the instructor's approval, and a clinician should look at the twelve cases first. They are half critical, which is far from real life, and
students are not triage nurses, so it measures the way of working and not the profession.

## 6. The log

Every decision, warning, answer and change of authority is a row of `ops.audit_log`. Each row carries a seal made from its own text and the seal before it. If
somebody changes, removes or inserts a row later, the chain breaks there, and the AI control page shows where. Cutting off the end is only noticed by somebody who
noted the last seal.

## 7. What it costs

Five years, 44,165 visits a year, constant late-2026 Egyptian pounds, compared with the nurse alone (`npm run triage:cost`). The effects come from the test on real visits in section 2, the
prices from `src/core/triage/cost-inputs.json`, where each has a range and a reason. Many are our own assumptions.

| Warnings accepted | Critical patients noticed a year | Spent a year | For each patient noticed (80% of random prices) |
|---|---|---|---|
| 5% | 8 | 854,000 | 103,600 (82,900 to 148,000) |
| Half | 82 | 1,515,000 | 18,400 (14,100 to 28,800) |
| All | 165 | 2,250,000 | 13,700 (9,700 to 23,000) |

- **It buys safety and does not save money.** With EGP 5,000 as the average hospital cost of an overlooked patient, half of the warnings avoid 0.4 million a year and cost 1.5 million. It saves money in 8% of the random draws.
- False alarms are the largest part: 3.2 of the 6.6 million over five years, as extra tests and monitored bed hours. Both are in today's value (later years discounted by 5% a year); "spent a year" in the table spreads the total back over the five years. The 169 warnings about patients who needed a ward bed are counted as false alarms here, which is
  strict on the AI.
- The first version of the triage project did show a saving. Its patients were simulated, and one in five was critical. Among the real visits it is one in 32.
- No price is put on a death or on pain.

## 8. Limits

- **No clinical evidence.** Real patients, but a virtual hospital and no real nurses. It must not be used for care.
- The visits come from United States hospitals in 2022. Nothing here was tested on Egyptian patients.
- The survey does not record consciousness, oxygen therapy or how the patient looks. A real nurse sees all of that.
- Intensive care or death is a rough sign of "should have been urgent". Some patients got worse later, and some went to intensive care for observation.
- Only 98 overlooked patients are in the test, so the intervals are wide. For groups by sex and age there are too few to prove that the AI is fair.
- That half of the warnings are accepted is an assumption. The nearest measurement we found is lower: veterinary radiologists who judged X-rays first and then saw the AI changed 5% of the
  findings on which it disagreed (Fogliato 2022). They had to give no reason for that.
- Five minutes from the door to the end of triage is an assumption; the survey does not record it.

## Sources

- Royal College of Physicians. *National Early Warning Score (NEWS) 2*, 2017.
- Raita Y, et al. Emergency department triage prediction of clinical outcomes using machine learning models. *Critical Care*, 2019. PubMed. <https://doi.org/10.1186/s13054-019-2351-7>
- Dratsch T, et al. Automation bias in mammography. *Radiology*, 2023. PubMed 37129490. <https://doi.org/10.1148/radiol.222176>
- Fogliato R, et al. Who goes first? Influences of human-AI workflow on decision making in clinical imaging. *FAccT*, 2022. <https://arxiv.org/abs/2205.09696>. 19 veterinary radiologists, 8 of them in the "choose first" group.
- The data and their terms: [data/README.md](../data/README.md).

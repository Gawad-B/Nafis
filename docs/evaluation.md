# Evaluation

## Question

Does assigning beds by priority rules, or by optimising all patients and beds together, shorten the wait of the most
urgent patients compared with first come, first served? And what does it do to the use of resources?

## Method

- One virtual hospital: 111 inpatient beds, 28 emergency bays, nurses by shift, 8 ventilators.
- Patients are drawn at random from 12,795 real adult emergency visits (CDC NHAMCS 2022: 12,999 adult visits, less 204 without an arrival time), about 121 arrivals a day.
- 30 replicates of 42 days for each demand level. The hospital starts empty, so the first 14 days are not counted.
- In each replicate all three methods get **exactly the same** patients and nurse rosters. Differences are therefore paired.
- Demand levels: 85%, 100% and 115% of normal arrivals. Seed 412.
- Primary measure: average minutes from bed request to bed for triage levels 1 and 2. A patient still waiting at the end counts
  with the wait so far.
- The measures, demand levels, number of days and number of replicates were fixed before these runs. Two things had been seen by then: one
  short trial (4 replicates, seed 7) and the first 35 days of the live hospital (seed 412). No rule, weight or bed count was changed after them.

Repeat it with `npm run experiment -- --replicates 30 --days 42 --warmup 14 --demand 1 --seed 412`. The same seed gives the same numbers.

## Result 1: urgent patients

Average wait of urgent patients, in minutes, and the paired difference from first come, first served with its 95%
confidence interval.

| Demand | First come, first served | Priority rules | Difference | Optimiser | Difference |
|---|---|---|---|---|---|
| 85% | 114 | 72 | -42 (-75 to -10) | 76 | -38 (-72 to -5) |
| 100% | 534 | 226 | **-308 (-463 to -153)** | 207 | **-328 (-491 to -164)** |
| 115% | 1564 | 467 | -1097 (-1402 to -791) | 480 | -1084 (-1391 to -778) |

Both methods shorten the wait of urgent patients at every demand level, and the fuller the hospital, the more they help. At 100%
and 115% demand they were better in 30 of 30 replicates. At 85% the effect is small and uneven: better in 23 (priority rules) and
22 (optimiser) of 30, and one crowded replicate makes up about a third of the total difference. The typical (median) gain there is about 10 minutes.

**Optimiser against priority rules**, paired in the same way:

| Demand | Difference (95% interval) |
|---|---|
| 85% | 4 (-4 to 12) |
| 100% | -19 (-38 to -1) |
| 115% | 12 (-12 to 37) |

There is no consistent winner. At normal demand the optimiser is about 19 minutes better and the interval only just excludes
zero; at the other two levels there is no clear difference. This comparison was not the planned main question, so it is weak evidence.
The simpler priority rules get nearly all of the benefit.

## Result 2: everyone, and the use of resources (100% demand)

Average over 30 replicates ± half the width of the 95% interval.

| Measure | First come, first served | Priority rules | Optimiser |
|---|---|---|---|
| Average wait, all patients (min) | 437 ± 181 | 470 ± 205 | 444 ± 194 |
| 90th percentile wait (min) | 1689 ± 847 | 1040 ± 474 | 993 ± 418 |
| Waited over 4 hours | 19.4% ± 4.1% | 17.4% ± 3.5% | 17.6% ± 3.8% |
| Sigma level | 2.44 ± 0.16 | 2.51 ± 0.15 | 2.51 ± 0.16 |
| Bed occupancy | 80.1% ± 1.4% | 79.9% ± 1.4% | 80.1% ± 1.4% |
| Placed outside their own unit | 26.6% ± 2.1% | 26.2% ± 2.2% | 25.4% ± 1.7% |
| Nurse utilisation | 78.3% ± 1.3% | 78.1% ± 1.3% | 78.3% ± 1.3% |
| Ventilator utilisation | 37.7% ± 4.1% | 36.6% ± 4.0% | 37.0% ± 4.0% |

- **The average wait does not clearly change.** The methods change who waits, not how much waiting there is. They create no beds.
- **Resource use is almost the same** for all three, because the same patients stay for the same time.
- At 115% demand the optimiser puts fewer patients outside their own unit: 28.5% ± 1.1%, against 34.2% ± 1.9% and 35.1% ± 2.0%.

## Result 3: where the waiting comes from

At normal demand, four out of five beds are in use on average, and still some patients wait for hours. The first 35 days
of the live hospital (priority rules) show why:

| Unit | Mean occupancy from day 14 | Mean wait (min) |
|---|---|---|
| Intensive care (10 beds) | 90% | 412 |
| Isolation (8 beds) | 89% | 446 (only 22 requests) |
| Step-down (18 beds) | 87% | 56 |
| Medical ward (37 beds) | 89% | 5 |
| Surgical ward (30 beds) | 81% | 4 |
| Mental health (8 beds) | 46% | 0 |

Intensive care and isolation are small and have few or no alternatives, so when they are full their patients wait. Large wards
with alternatives at the same occupancy hardly make anyone wait. But small size is only part of the cause. In the live hospital
**70% of the isolation unit's bed hours (2,535 of 3,644) went to ward patients who needed no isolation**, because the table of allowed
units lets the medical, surgical and step-down wards overflow into it.

### What if the overflow were not allowed?

This was run after the results above were known, so it is a lead for the next experiment and not a tested conclusion. Same 30 replicates,
100% demand, priority rules, only the table of allowed units changed. Average waits in minutes, with the paired difference and its 95% interval.

| Change | Isolation | Intensive care | Urgent patients | All patients |
|---|---|---|---|---|
| As built | 774 | 1993 | 226 | 470 |
| Medical and surgical patients may not use isolation | 194 (-580; -940 to -220) | 1892 (-100; -244 to 43) | 221 (-5; -23 to 12) | 507 (+37; -2 to 75) |
| And step-down patients may not use intensive care | 223 (-550; -909 to -191) | 1535 (-458; -703 to -212) | 201 (-25; -46 to -5) | 440 (-30; -76 to 16) |

So keeping scarce beds free for the patients who can go nowhere else matters more for those two units than the choice between the priority
rules and the optimiser. Neither method looks ahead: both give away the last isolation bed if somebody can use it now. The software was
left as built, because changing the rule after seeing the results would make the comparison above worthless. Intensive care patients
still wait about a day in every version, so its number of beds stays a real limit. Repeat it with `npx tsx src/etl/what-if-units.ts`.

For comparison, the real admitted adults in the CDC file who have a recorded value waited 204 minutes on average for their bed
(median 38, 90th percentile 504). The virtual hospital was not fitted to these numbers.

## Checks on the simulation

- With one unit, random (exponential) stays and no extra rules, the engine gives an average wait of 550 minutes. The queueing formula
  for M/M/c gives 554.
- Every hard rule (free bed, allowed unit, isolation, one sex per shared room, nurse capacity) is checked by tests for all three methods.
- The database refuses a bed with two patients or a patient in two beds, whatever the program does.

## Limits

- The hospital is virtual and its patients come from many US hospitals. No real hospital is described.
- Building, staff, equipment, cleaning time and nurse ratios are assumptions. Other values would give other waiting times.
- There are no planned admissions, no patients under 16 and no transfers to other hospitals. A real hospital would send some patients
  elsewhere instead of letting them wait a day.
- Waits are strongly skewed and the intervals for waiting times are wide. The sigma level assumes a bell-shaped spread, so it is only a guide.
- The results describe the software. They are not evidence of a clinical benefit.

# Nafis, Smart Hospital Resource Management System: design

BIF 412 final project, Idea 1. The triage desk and its AI (Idea 3) were added later and have their own document: [triage](triage.md).

## 1. What it is

A working prototype for one **virtual** 139-bed adult hospital ("Meridian Teaching Hospital", fictional).
Real patients flow through it on a virtual clock. The system suggests a bed for each patient who needs
one, a bed manager or the clinical lead accepts or overrides, and everything is visible in a live 3D building and in normal
dashboards. A simulation compares three bed-assignment methods on identical patients.

| The brief asks for | Where it is |
|---|---|
| Database for patients, admissions, beds, departments, resources | `db/migrations`, PostgreSQL |
| Rule-based or optimisation-based bed assignment | `src/core/assign`: both, plus a baseline |
| Dashboard: occupancy, waiting time, utilisation | `src/web/pages` and the 3D view |
| Test on a sample or simulated dataset | `src/core/experiment.ts`, Simulation page |
| Evaluation of resource utilisation | Simulation page and `docs/evaluation.md` |

## 2. Data: what is real and what is generated

**Real.** CDC/NCHS NHAMCS 2022 emergency department public-use file: 16,025 visits, 188 hospitals,
2,121 hospitalised. Used per visit: month, weekday, arrival time, wait to first provider (`WAITTIME`),
length of visit (`LOV`), triage (`IMMEDR`), vitals, ICD-10 diagnosis, admitting unit (`ADMIT`), hospital
length of stay (`LOS`), minutes boarded waiting for a bed (`BOARDED`), survey weight (`PATWT`).
MIMIC-IV demo 2.2 (100 patients) calibrates the share of a hospital stay spent in intensive care: median
0.388 over 128 admissions. The MIMIC-IV-ED demo was downloaded and is not used: NHAMCS already has those fields.

**Generated**, because no source has it: the building, rooms and bed numbers, staff and shifts, equipment,
calendar dates, department risk scores and flows, cleaning time (60 min).

**Derived with a rule:** care unit from `ADMIT` plus diagnosis; isolation need from ICD-10; missing triage
and stay length by hot-deck imputation (always flagged in an `*_imputed` column).

Limits that must be stated wherever results are shown: the visits come from many US hospitals, so this is a
virtual hospital; every patient comes through the emergency department, with no planned admissions; patients under 16 are left out;
the simulation shows how the software behaves, not a clinical benefit.

CDC terms: statistical analysis only, no attempt to identify anyone. No names are invented for patients
or staff; patients are `P-00001`, staff `N-014` / `D-006`.

## 3. The building

Four floors, three wings each: 12 slots, 12 departments, one department per slot. The layout optimiser may move
departments between slots. Metres; x runs along the building, z across it, y up.

- Wing: 30 (x) by 22 (z). Wing origins x = 0, 36, 72. Lift/stair cores fill x 30..36 and 66..72.
- Floor height 4.2. Corridor z 9..13. North rooms z 0..9, south rooms z 13..22.
- Slot id = floor * 3 + wing (0..11). Room x/z are **relative to the slot origin**.

| Slot | Floor | Code | Department | Beds | Nurse ratio |
|---|---|---|---|---|---|
| 0 | 0 | ER | Emergency | 28 bays | 1:4 |
| 1 | 0 | RAD | Radiology | 0 | |
| 2 | 0 | OPD | Reception and outpatients | 0 | |
| 3 | 1 | OR | Operating theatres | 0 | |
| 4 | 1 | ICU | Intensive care | 10 | 1:2 |
| 5 | 1 | LAB | Laboratory | 0 | |
| 6 | 2 | MED | Medical ward | 37 | 1:6 |
| 7 | 2 | SDU | Step-down and cardiac | 18 | 1:4 |
| 8 | 2 | ISO | Isolation unit | 8 | 1:4 |
| 9 | 3 | SUR | Surgical ward | 30 | 1:6 |
| 10 | 3 | PSY | Mental health | 8 | 1:6 |
| 11 | 3 | PHA | Pharmacy and administration | 0 | |

111 inpatient beds + 28 emergency bays. Ward sizes were fitted to the load measured in the CDC file (survey-weighted)
at 16 admissions a day: about 95 beds needed, 86% of 111.

Rooms, west to east, `type:width[xbeds]`, each side sums to 30:

```
ER  N: resus:6x2 resus:6x2 triage:6 bay:6x4 bay:6x4            S: bay:6x4 bay:6x4 bay:6x4 bay:6x4 waiting:6
RAD N: ct:8 mri:10 control:6 office:6                          S: xray:8 ultrasound:6 ultrasound:6 waiting:10
OPD N: reception:14 clinic:4 clinic:4 clinic:4 clinic:4        S: clinic:4 clinic:4 clinic:4 clinic:4 clinic:4 waiting:10
OR  N: theatre:8 theatre:8 theatre:8 prep:6                    S: theatre:8 theatre:8 theatre:8 recovery:6
ICU N: icu:4x1 (six) station:6                                 S: icu:4x1 icu:4x1 aiir:4x1 aiir:4x1 store:6 office:8
LAB N: lab:14 lab:8 lab:8                                      S: lab:12 coldstore:8 reception:10
MED N: ward:6x4 (five)                                         S: ward:6x4 (four) single:3x1 station:3
SDU N: ward:5x2 (five) station:5                               S: ward:5x2 (three) single:4x1 single:4x1 store:7
ISO N: aiir:5x1 (five) station:5                               S: aiir:5x1 single:5x1 single:5x1 store:5 office:10
SUR N: ward:6x4 (four) station:6                               S: ward:6x4 (three) single:3.5x1 single:3.5x1 store:5
PSY N: ward:5x2 ward:5x2 station:6 therapy:14                    S: single:4x1 (four) dayroom:14
PHA N: pharmacy:14 coldstore:6 office:10                       S: meeting:10 office:6 office:6 server:8
```

Air pressure: `aiir` negative, `theatre` positive, everything else neutral.

## 4. Care units and isolation

- `ADMIT` 1 to ICU; 2 and 5 to SDU; 4 to PSY; 3 to SUR; 6 or unknown to SUR (surgical, digestive, urology) when the
  ICD-10 chapter is S, T, M, O, K or N, otherwise MED.
- Airborne isolation (needs an `aiir` room): A15..A19, B01, B05, U07. Contact/droplet isolation (needs a
  single-bed room of any kind): J09..J11, A04, A08, A09, B02.
- Airborne isolation makes ISO the home unit, except for ICU and SDU patients.
- ICU cases have two phases: ICU first (0.388 of the stay), then SDU for heart and lung diagnoses (I, J), otherwise the
  ward their diagnosis points to.

## 5. Bed assignment

**Hard rules** (never broken, by any method and by a human override too):
1. bed is `available`;
2. unit is allowed: ICU: ICU. PSY: PSY. SDU: SDU, ICU, ISO. MED: MED, SDU, SUR, ISO. SUR: SUR, MED, SDU, ISO. ISO: ISO, ICU.
   No method moves a patient who already holds an inpatient bed within the same department. Only the bed manager or the clinical lead may, as a transfer;
3. airborne needs `aiir`; contact needs a single-bed room;
4. a shared room holds one sex at a time;
5. nurse capacity: occupied beds in the department after the move <= nurses on shift x ratio.

An `aiir` room may take a non-airborne patient, at a cost, because it is scarce.

**Methods.**
- `fcfs`: longest-waiting first; first free allowed bed, home unit first, by bed id.
- `priority`: highest priority score first; cheapest allowed bed for that patient.
- `optimiser`: all waiting patients and free beds together, as a min-cost flow
  (patient, bed, department nurse capacity, sink), with "keep waiting" as a priced alternative. In an empty
  shared room only one bed is offered per round, and rounds repeat until nothing more is placed, so the
  same-sex rule holds. A round commits only the placements on the patient's own unit (all of them if it
  has none), so nobody is sent off-unit while a second bed of a home room is still to be offered.

**Priority score** (0..100): `50*acuity + 35*wait + 15*context`; acuity = 1, .75, .5, .25, 0 for triage 1..5;
wait = min(1, hours waited / target hours), targets 1, 2, 4, 6, 8 h for triage 1..5; context = 1 when the patient
holds an ICU bed someone else is waiting for, else .5 for airborne isolation, else 0.

**Bed cost** (points): off-unit 30; scarce `aiir` used without need 25; single room used without need 8; distance from the
patient's current department, 0.1 per metre. Leaving a patient waiting costs `20 + score` points in the optimiser.

**Autonomy level 2** (course: "act with approval"). In manual mode the system proposes and explains, the bed manager or clinical lead accepts or
overrides with a written reason. They can also **transfer** a settled patient to another bed, with a reason, under the same hard rules; the
simulations never do this. All of this works in the dashboards' queue and in the 3D view (transfer: 3D view only). In auto mode suggestions are applied and logged as `system`.
The 3D view's Operations panel also has the triage desk and the controls of its AI, with the same parts as the pages.
Everything goes to `ops.audit_log`, and each row there is sealed with the one before it ([triage](triage.md), the log).

## 6. Engine

One deterministic engine (`src/core/engine.ts`) drives both the live hospital and the experiments. Time is integer
minutes since the epoch. It is pure: no I/O, no `Date`, no `Math.random`. The server persists the events it returns and a
snapshot in one transaction. The live view and suggestions come from the engine; every analysis reads PostgreSQL.

Life of an admitted patient: ED arrival, triage (5 min, or when a person at the desk decides), provider contact (bay), bed request at `arrival + LOV - BOARDED`, assignment,
stay, (ICU: second request while holding the ICU bed), discharge, 60 min cleaning, bed available. The first stay starts at
assignment. The second phase starts at its request, because recovery goes on while the patient waits for the ward bed.

## 7. Evaluation, fixed before the 30-replicate runs

- Same cases for all three methods in each replicate (paired). 30 replicates, 42 days, first 14 discarded.
- **Primary:** mean minutes from bed request to assignment, triage 1-2 patients. Reported as the paired difference
  against `fcfs` with a 95% confidence interval.
- **Secondary:** mean and 90th percentile wait for everyone, occupancy, off-unit placements, share waiting over 4 h (as DPMO and sigma
  level), nurse and ventilator utilisation.
- Demand levels 85%, 100%, 115%.
- Engine check: with one unit, exponential stays and no extra rules it must reproduce the M/M/c formula.

## 8. Course extras

Zones: `R = sum(w*R)`, weights .30 infection, .20 air, .25 access, .15 equipment, .10 training; Green < 2.5 <= Yellow < 4.0 <= Red.
The score classes a department. Each room then has its own zone: reception, waiting, office, meeting and day rooms are green, all others take their department's zone.
**Dynamic zones** change between two zones (lecture: "Zones are dynamic. Wards can be re-designated as case load changes"). A room is dynamic when it is in a yellow department and may hold a patient who needs isolation:
emergency bays, resuscitation and single rooms. It is red while a patient in it needs airborne or contact isolation, and yellow otherwise. The live data decides, not a person.
**Transitions** are the places one passes through between two zones (lecture: green, transition, yellow, transition, red): a screening point (hand hygiene, gowning) of 2.5 m of corridor where a department meets a lift lobby,
green to yellow; and an anteroom, 2 m deep inside the corridor side of every theatre, laboratory, intensive care, airborne isolation and single room of a red department, yellow to red. No bed, bed rule or result depends on them.
Layout: QAP over 12 slots, by swap local search, simulated annealing and genetic algorithm; ER and OPD stay on the ground floor. Quality: DPMO, sigma level
(+1.5 shift), individuals control chart, Cpk, Pareto, gap analysis. Warehouse: star schema in schema `dw`.

## 9. Stack

TypeScript everywhere, PostgreSQL 17 (its own private copy, or in Docker), Three.js. Added: React (dashboard screens), Fastify (API), Vite (build), `pg` (raw SQL,
so queries stay visible), Vitest. No ORM and no chart library.

Server binds to 127.0.0.1. The role switch (viewer / triage nurse / bed manager / clinical lead, who may do the work of both) is enforced on the server but is a demo
switch, not a login; the interface says so.

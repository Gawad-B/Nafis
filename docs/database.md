# Database

PostgreSQL 17. The schema is in `db/migrations`. `npm run hospital` applies it; so does `npm run db:migrate` alone.

| Schema | Holds |
|---|---|
| `raw` | Source data as imported |
| `ops` | The running virtual hospital |
| `dw` | A star schema for analysis, rebuilt from `ops` |

The visits are real. The building, staff, equipment and calendar dates are invented, and the bed movements are simulated.

## Operational schema (`ops`)

Only key columns are shown. `NHAMCS_ED` is in schema `raw`.

```mermaid
erDiagram
    SLOT ||--o| DEPARTMENT : holds
    DEPARTMENT ||--o{ ROOM : contains
    ROOM ||--o{ BED : contains
    NHAMCS_ED ||--o{ PATIENT : "source of"
    PATIENT ||--o{ ED_VISIT : makes
    ED_VISIT |o--o| BED : "occupies now"
    BED |o--o{ ED_VISIT : "bay used"
    ED_VISIT ||--o{ CARE_PHASE : "needs"
    ED_VISIT ||--o{ BED_REQUEST : raises
    BED_REQUEST |o--o| BED_ASSIGNMENT : "answered by"
    BED ||--o{ BED_ASSIGNMENT : hosts
    ED_VISIT ||--o| ADMISSION : "becomes"
    DEPARTMENT ||--o{ STAFF : employs
    STAFF ||--o{ SHIFT_ASSIGNMENT : works
    DEPARTMENT ||--o{ EQUIPMENT : owns
    DEPARTMENT ||--o{ DEPARTMENT_RISK : scored
    DEPARTMENT ||--o{ DEPARTMENT_FLOW : "trips from"
    DEPARTMENT ||--o{ DEPARTMENT_FLOW : "trips to"
    DEPARTMENT ||--o{ BED : "ward of"
    DEPARTMENT ||--o{ BED_REQUEST : "asked from"
    BED |o--o{ BED_REQUEST : "moves from"
    ED_VISIT ||--o{ BED_ASSIGNMENT : "stays as"
    ROOM |o--o{ EQUIPMENT : "holds"
    BED |o--o{ EQUIPMENT : "placed at"

    SLOT { int id PK }
    DEPARTMENT { text code PK
                 int slot_id FK }
    ROOM { int id PK
           text dept FK }
    BED { int id PK
          int room_id FK
          text dept FK
          text status
          int visit_id FK }
    NHAMCS_ED { int id PK }
    PATIENT { int id PK
              int source_visit_id FK }
    ED_VISIT { int id PK
               int patient_id FK
               timestamp arrival_at
               int bay_bed_id FK }
    CARE_PHASE { int visit_id PK
                 int seq PK
                 text unit }
    BED_REQUEST { int id PK
                  int visit_id FK
                  int from_bed_id FK
                  text from_dept FK
                  timestamp requested_at
                  text status }
    BED_ASSIGNMENT { int id PK
                     int request_id FK
                     int visit_id FK
                     int bed_id FK
                     bool is_transfer
                     timestamp assigned_at
                     timestamp ended_at }
    ADMISSION { int id PK
                int visit_id FK }
    STAFF { int id PK
            text dept FK }
    SHIFT_ASSIGNMENT { int staff_id PK
                       date day PK
                       text shift PK }
    EQUIPMENT { int id PK
                text dept FK
                int room_id FK
                int bed_id FK }
    DEPARTMENT_RISK { text dept PK
                      text factor PK }
    DEPARTMENT_FLOW { text a PK
                      text b PK }
```

### Rules the database enforces

- A bed never has two overlapping stays, and neither does a patient. A stay may start at the moment the previous one ends.
- A patient is in at most one bed.
- A patient has at most one pending bed request.
- A bed is `occupied` exactly when it has a patient. A cleaning end time exists only while the bed is being cleaned.
- A stay cannot end before it starts.
- An override and a transfer must have a written reason. So does turning down a warning of the AI at triage.
- The AI at triage can only raise a level, the level changes only when a person accepts, and the final level carries a person's name.
- A stay answers a bed request and has a waiting time, unless it is a transfer: then it has neither.
- Every save of the engine state gets a new `revision`, whichever program saves it.
- Risk scores are 1 to 5. There is at most one saved engine state.

Some of these are checked when the transaction commits, not after each statement, because moving a patient changes two rows.
The pending request rule is checked at once, so the old request must be closed before the next one is inserted.
Clinical rules such as isolation rooms, one sex per shared room and nurse capacity are enforced by the application, not the database.

### Transfers and the revision

A transfer (`ops.bed_assignment.is_transfer`) is a settled patient whom the bed manager or the clinical lead moved to another bed. It is a stay like any
other, so it counts in the occupancy, but nobody waited for it: every waiting-time, off-unit and override figure leaves it out.

The server names the `ops.engine_state.revision` it loaded each time it saves. If another program has saved since, for example
a new `npm run db:seed`, nothing is written: the server loads the database again and pauses the clock.

The seed can therefore run while the server is up. It takes its locks in a fixed order: the lock of `dw.refresh`, then
`ops.engine_state`, then the tables it empties. A save under way is finished first and a new one waits. When another program
keeps reading, the seed says so after 5 seconds and stops after 60, and then nothing has changed.

### Starting again

`POST /api/reset` brings the hospital back to its first live minute, in one transaction and with the locks in the same order. It empties
`ops.bed_request`, `ops.bed_assignment`, `ops.admission` and `ops.audit_log`, clears the state of `ops.bed` and the room, bay and leave
columns of `ops.ed_visit`, runs the first 35 days again and rebuilds the warehouse. The seed uses the same code (`src/db/start.ts`), so
the rows are the same as after `npm run db:seed`, plus one log entry `reset`. Building, patients, staff, equipment and `ops.experiment`
stay. It gives up after 10 seconds when another program keeps the tables or single rows of them busy, and then nothing has changed.
The 10 seconds include the wait for a save that is under way.

The live hospital ends at the first midnight after the last arrival, also when patients are still in bed. 20 seconds later the server does the same by itself. The log entry then has the actor `system`.
This automatic start names the revision it loaded, like a save: of two servers only one starts the hospital again, and the other loads it.

A decision, transfer or clock change that was sent before the new start does not reach the new hospital: it is refused. When the answer to
the commit gets lost, the server reads the database again and answers by what is there.

## Star schema (`dw`)

```mermaid
erDiagram
    DIM_DATE ||--o{ FACT_ED_VISIT : ""
    DIM_ACUITY ||--o{ FACT_ED_VISIT : ""
    DIM_DIAGNOSIS ||--o{ FACT_ED_VISIT : ""
    DIM_DATE ||--o{ FACT_BED_ASSIGNMENT : ""
    DIM_DEPARTMENT ||--o{ FACT_BED_ASSIGNMENT : "bed and unit"
    DIM_ACUITY ||--o{ FACT_BED_ASSIGNMENT : ""
    DIM_DIAGNOSIS ||--o{ FACT_BED_ASSIGNMENT : ""
    DIM_DEPARTMENT ||--o{ FACT_OCCUPANCY_HOURLY : ""

    DIM_DATE { date date_key PK
               int month
               int weekday
               bool is_weekend }
    DIM_DEPARTMENT { text dept PK
                     text name }
    DIM_ACUITY { int level PK
                 int target_wait_min }
    DIM_DIAGNOSIS { text chapter PK
                    text name }
    FACT_ED_VISIT { int visit_id PK
                    date date_key FK
                    int acuity FK
                    text chapter FK
                    int provider_wait_min
                    int ed_minutes
                    int source_boarded_min }
    FACT_BED_ASSIGNMENT { int assignment_id PK
                          date date_key FK
                          text dept FK
                          text unit FK
                          int wait_min
                          int stay_minutes }
    FACT_OCCUPANCY_HOURLY { timestamp hour PK
                            text dept PK
                            int occupied
                            int beds }
```

`dw.refresh(as_of)` rebuilds the three fact tables and `dim_date` from `ops`, showing the hospital as of that virtual time.
The date of a bed assignment is the day the bed was given. Transfers are not in
`fact_bed_assignment`, because they answer no request. Occupancy is counted at the start of each hour, over every stay.

## Tables

Real: taken from CDC or MIMIC. Derived: computed from real values by a stated rule. Generated: invented or simulated.

| Table | Purpose | Rows |
|---|---|---|
| `raw.nhamcs_ed` | Emergency visits from the CDC file | Real |
| `raw.nhamcs_triage` | More of the CDC file for triage: pain, long-term conditions, reasons for the visit, outcome, and the group of the hospital for testing. The hospital number itself is not kept | Real |
| `raw.mimic_icu_stay` | Intensive care share of hospital stays; above 1 when the recorded ICU out-time is after discharge | Real |
| `ops.data_source` | Describes each data set | Generated |
| `ops.slot` | Wing positions in the building | Generated |
| `ops.department` | Departments and where they are | Generated |
| `ops.room` | Rooms | Generated |
| `ops.bed` | Beds and emergency bays, with current state | Generated |
| `ops.patient` | Age and sex under a patient code | Derived |
| `ops.ed_visit` | Emergency visit timeline | Derived |
| `ops.care_phase` | Units and minutes of an admitted stay | Derived |
| `ops.bed_request` | Requests for a bed | Generated |
| `ops.bed_assignment` | Who had which bed, and why | Generated |
| `ops.admission` | Admission and discharge times | Generated |
| `ops.staff` | Nurses and doctors (codes only) | Generated |
| `ops.shift_assignment` | Roster and attendance | Generated |
| `ops.equipment` | Equipment inventory | Generated |
| `ops.department_risk` | Risk scores for zoning | Generated |
| `ops.department_flow` | Trips between departments | Generated |
| `ops.kpi_target` | Targets for gap analysis | Generated |
| `ops.triage` | One row per finished triage: the nurse's level, what the AI said and why, the answer, the level in force | Generated |
| `ops.triage_study` | Results of the study of triage in the whole hospital | Derived |
| `ops.practice_answer` | Anonymous answers from the Practice page | Generated |
| `ops.practice_approval` | Who approved collecting answers for a study | Generated |
| `ops.audit_log` | Record of actions. Each row is sealed with the one before it | Generated |
| `ops.engine_state` | Saved simulation state and its revision | Generated |
| `ops.experiment` | Experiment settings and results | Derived |
| `dw.dim_date` | Virtual days | Derived |
| `dw.dim_department` | Departments | Generated |
| `dw.dim_acuity` | Triage levels and target waits | Derived |
| `dw.dim_diagnosis` | ICD-10 chapters | Derived |
| `dw.fact_ed_visit` | One row per arrived visit | Derived |
| `dw.fact_bed_assignment` | One row per answered bed request | Derived |
| `dw.fact_occupancy_hourly` | Occupied beds per unit per hour | Derived |
| `public.schema_migration` | Applied migration files | Generated |

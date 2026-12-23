-- Operational schema. Virtual hospital time is `timestamp` without time zone; real wall-clock time is `timestamptz`.

CREATE SCHEMA ops;

-- Lets a GiST exclusion constraint compare bed_id and visit_id with "=".
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE ops.data_source (
  name      text PRIMARY KEY,
  kind      text NOT NULL CHECK (kind IN ('real', 'derived', 'generated')),
  row_count integer NOT NULL CHECK (row_count >= 0),
  note      text NOT NULL,
  url       text
);

-- ---------- Building ----------

CREATE TABLE ops.slot (
  id    integer PRIMARY KEY CHECK (id BETWEEN 0 AND 11),
  floor smallint NOT NULL CHECK (floor BETWEEN 0 AND 3),
  wing  smallint NOT NULL CHECK (wing BETWEEN 0 AND 2),
  x     numeric NOT NULL,
  z     numeric NOT NULL,
  w     numeric NOT NULL CHECK (w > 0),
  d     numeric NOT NULL CHECK (d > 0),
  UNIQUE (floor, wing)
);

CREATE TABLE ops.department (
  code        text PRIMARY KEY CHECK (code IN ('ER', 'RAD', 'OPD', 'OR', 'ICU', 'LAB', 'MED', 'SDU', 'ISO', 'SUR', 'PSY', 'PHA')),
  name        text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('inpatient', 'emergency', 'support')),
  -- Deferred so that two departments can swap slots in one transaction.
  slot_id     integer NOT NULL REFERENCES ops.slot (id) UNIQUE DEFERRABLE INITIALLY DEFERRED,
  nurse_ratio integer CHECK (nurse_ratio > 0)
);

CREATE TABLE ops.room (
  id       integer PRIMARY KEY,
  dept     text NOT NULL REFERENCES ops.department (code),
  code     text NOT NULL UNIQUE,
  type     text NOT NULL CHECK (type IN (
             'resus', 'triage', 'bay', 'waiting', 'ct', 'mri', 'control', 'office', 'xray', 'ultrasound',
             'reception', 'clinic', 'theatre', 'prep', 'recovery', 'icu', 'aiir', 'station', 'store',
             'lab', 'coldstore', 'ward', 'single', 'therapy', 'dayroom', 'pharmacy', 'meeting', 'server')),
  side     text NOT NULL CHECK (side IN ('N', 'S')),
  x        numeric NOT NULL,
  z        numeric NOT NULL,
  w        numeric NOT NULL CHECK (w > 0),
  d        numeric NOT NULL CHECK (d > 0),
  pressure text NOT NULL CHECK (pressure IN ('positive', 'negative', 'neutral')),
  -- Target of the bed foreign key, so a bed cannot claim another department than its room.
  UNIQUE (id, dept)
);

-- visit_id gets its foreign key after ops.ed_visit exists.
CREATE TABLE ops.bed (
  id             integer PRIMARY KEY,
  code           text NOT NULL UNIQUE,
  room_id        integer NOT NULL,
  dept           text NOT NULL REFERENCES ops.department (code),
  x              numeric NOT NULL,
  z              numeric NOT NULL,
  status         text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'occupied', 'cleaning')),
  visit_id       integer,
  since          timestamp NOT NULL DEFAULT '2026-03-01 00:00:00',
  cleaning_until timestamp,
  FOREIGN KEY (room_id, dept) REFERENCES ops.room (id, dept),
  -- One patient in one bed. Deferred because a move touches two beds in one transaction.
  CONSTRAINT bed_one_per_visit UNIQUE (visit_id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT bed_occupied_has_visit CHECK ((status = 'occupied') = (visit_id IS NOT NULL)),
  CONSTRAINT bed_cleaning_until_only_cleaning CHECK (cleaning_until IS NULL OR status = 'cleaning')
);

-- ---------- Patients and visits ----------

CREATE TABLE ops.patient (
  id              integer PRIMARY KEY,
  code            text NOT NULL UNIQUE,
  age             integer NOT NULL CHECK (age BETWEEN 0 AND 130),
  sex             text NOT NULL CHECK (sex IN ('F', 'M')),
  source_visit_id integer NOT NULL REFERENCES raw.nhamcs_ed (id)
);

CREATE TABLE ops.ed_visit (
  id               integer PRIMARY KEY,
  patient_id       integer NOT NULL REFERENCES ops.patient (id),
  arrival_at       timestamp NOT NULL,
  planned_room_at  timestamp NOT NULL,
  planned_end_at   timestamp NOT NULL,
  roomed_at        timestamp,
  left_ed_at       timestamp,
  bay_bed_id       integer REFERENCES ops.bed (id),
  acuity           smallint NOT NULL CHECK (acuity BETWEEN 1 AND 5),
  acuity_imputed   boolean NOT NULL,
  wait_imputed     boolean NOT NULL,
  los_imputed      boolean NOT NULL,
  diagnosis        text,
  isolation        text NOT NULL CHECK (isolation IN ('none', 'contact', 'airborne')),
  needs_ventilator boolean NOT NULL,
  admitted         boolean NOT NULL,
  los_days         numeric CHECK (los_days >= 0),
  CHECK (planned_room_at >= arrival_at),
  CHECK (planned_end_at >= arrival_at),
  CHECK (roomed_at >= arrival_at),
  CHECK (left_ed_at >= arrival_at)
);

ALTER TABLE ops.bed
  ADD CONSTRAINT bed_visit_fk FOREIGN KEY (visit_id) REFERENCES ops.ed_visit (id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE ops.care_phase (
  visit_id integer NOT NULL REFERENCES ops.ed_visit (id) ON DELETE CASCADE,
  seq      smallint NOT NULL CHECK (seq >= 0),
  unit     text NOT NULL CHECK (unit IN ('ICU', 'SDU', 'MED', 'SUR', 'PSY', 'ISO')),
  minutes  integer NOT NULL CHECK (minutes > 0),
  PRIMARY KEY (visit_id, seq)
);

-- ---------- Bed requests and stays ----------

CREATE TABLE ops.bed_request (
  id           integer PRIMARY KEY,
  visit_id     integer NOT NULL REFERENCES ops.ed_visit (id),
  unit         text NOT NULL CHECK (unit IN ('ICU', 'SDU', 'MED', 'SUR', 'PSY', 'ISO')),
  isolation    text NOT NULL CHECK (isolation IN ('none', 'contact', 'airborne')),
  requested_at timestamp NOT NULL,
  from_bed_id  integer REFERENCES ops.bed (id),
  from_dept    text NOT NULL REFERENCES ops.department (code),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'assigned', 'cancelled')),
  closed_at    timestamp,
  CONSTRAINT request_closed_iff_not_pending CHECK ((status = 'pending') = (closed_at IS NULL)),
  CHECK (closed_at >= requested_at)
);

CREATE TABLE ops.bed_assignment (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id  integer NOT NULL UNIQUE REFERENCES ops.bed_request (id),
  visit_id    integer NOT NULL REFERENCES ops.ed_visit (id),
  bed_id      integer NOT NULL REFERENCES ops.bed (id),
  assigned_at timestamp NOT NULL,
  ended_at    timestamp,
  wait_min    integer NOT NULL CHECK (wait_min >= 0),
  off_unit    boolean NOT NULL,
  method      text NOT NULL CHECK (method IN ('fcfs', 'priority', 'optimiser', 'manual')),
  decided_by  text NOT NULL,
  is_override boolean NOT NULL DEFAULT false,
  reason      text,
  CONSTRAINT assignment_ends_after_start CHECK (ended_at >= assigned_at),
  CONSTRAINT assignment_override_needs_reason CHECK (NOT is_override OR (reason IS NOT NULL AND reason ~ '\S')),
  -- A bed never holds two stays at once. An open stay is an unbounded range.
  -- Deferred so that a batch may open the next stay before closing the previous one.
  CONSTRAINT assignment_no_overlap EXCLUDE USING gist (bed_id WITH =, tsrange(assigned_at, ended_at) WITH &&)
    DEFERRABLE INITIALLY DEFERRED,
  -- A patient never has two stays at once either. A move may end one stay and start the next at the same minute.
  CONSTRAINT assignment_visit_no_overlap EXCLUDE USING gist (visit_id WITH =, tsrange(assigned_at, ended_at) WITH &&)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE ops.admission (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  visit_id      integer NOT NULL UNIQUE REFERENCES ops.ed_visit (id),
  admitted_at   timestamp NOT NULL,
  discharged_at timestamp,
  CHECK (discharged_at >= admitted_at)
);

-- ---------- Resources ----------

CREATE TABLE ops.staff (
  id   integer PRIMARY KEY,
  code text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('nurse', 'doctor')),
  dept text NOT NULL REFERENCES ops.department (code)
);

CREATE TABLE ops.shift_assignment (
  staff_id integer NOT NULL REFERENCES ops.staff (id) ON DELETE CASCADE,
  day      date NOT NULL,
  shift    text NOT NULL CHECK (shift IN ('morning', 'evening', 'night')),
  present  boolean NOT NULL,
  PRIMARY KEY (staff_id, day, shift)
);

CREATE TABLE ops.equipment (
  id              integer PRIMARY KEY,
  tag             text NOT NULL UNIQUE,
  type            text NOT NULL,
  risk_class      text NOT NULL CHECK (risk_class IN ('I', 'IIa', 'IIb', 'III')),
  dept            text NOT NULL REFERENCES ops.department (code),
  room_id         integer REFERENCES ops.room (id),
  bed_id          integer REFERENCES ops.bed (id),
  in_maintenance  boolean NOT NULL DEFAULT false,
  next_service_on date NOT NULL
);

-- ---------- Course analyses ----------

CREATE TABLE ops.department_risk (
  dept   text NOT NULL REFERENCES ops.department (code),
  factor text NOT NULL CHECK (factor IN ('infection', 'air', 'access', 'equipment', 'training')),
  score  smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  PRIMARY KEY (dept, factor)
);

CREATE TABLE ops.department_flow (
  a     text NOT NULL REFERENCES ops.department (code),
  b     text NOT NULL REFERENCES ops.department (code),
  trips integer NOT NULL CHECK (trips >= 0),
  PRIMARY KEY (a, b),
  CHECK (a <> b)
);

CREATE TABLE ops.kpi_target (
  indicator       text PRIMARY KEY,
  target          numeric NOT NULL,
  unit            text NOT NULL,
  lower_is_better boolean NOT NULL
);

-- ---------- System ----------

CREATE TABLE ops.audit_log (
  id        integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at        timestamp NOT NULL,
  actor     text NOT NULL,
  action    text NOT NULL,
  entity    text NOT NULL,
  entity_id integer,
  detail    text NOT NULL DEFAULT ''
);

CREATE TABLE ops.engine_state (
  id       integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  now_min  integer NOT NULL CHECK (now_min >= 0),
  snapshot jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ops.experiment (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  config     jsonb NOT NULL,
  results    jsonb NOT NULL,
  ms         integer NOT NULL CHECK (ms >= 0)
);

-- ---------- Indexes ----------
-- Primary keys and unique constraints already cover the rest.

CREATE INDEX ed_visit_arrival_idx ON ops.ed_visit (arrival_at);
CREATE INDEX ed_visit_patient_idx ON ops.ed_visit (patient_id);
CREATE INDEX ed_visit_bay_idx ON ops.ed_visit (bay_bed_id);
CREATE INDEX patient_source_idx ON ops.patient (source_visit_id);
CREATE INDEX bed_room_idx ON ops.bed (room_id);
CREATE INDEX bed_dept_idx ON ops.bed (dept);
CREATE INDEX room_dept_idx ON ops.room (dept);
CREATE INDEX bed_request_pending_idx ON ops.bed_request (requested_at) WHERE status = 'pending';
-- One pending request per patient. Checked at once, not at commit: close the old request before inserting the next.
CREATE UNIQUE INDEX bed_request_one_pending_idx ON ops.bed_request (visit_id) WHERE status = 'pending';
CREATE INDEX bed_request_visit_idx ON ops.bed_request (visit_id);
CREATE INDEX bed_request_from_bed_idx ON ops.bed_request (from_bed_id);
CREATE INDEX assignment_visit_idx ON ops.bed_assignment (visit_id);
CREATE INDEX assignment_bed_idx ON ops.bed_assignment (bed_id);
CREATE INDEX assignment_assigned_at_idx ON ops.bed_assignment (assigned_at);
-- Not covered by assignment_bed_idx or the exclusion constraints: finds every open stay without reading the closed ones.
CREATE INDEX assignment_open_idx ON ops.bed_assignment (bed_id) WHERE ended_at IS NULL;
CREATE INDEX audit_at_idx ON ops.audit_log (at DESC);
CREATE INDEX staff_dept_idx ON ops.staff (dept);
CREATE INDEX shift_day_idx ON ops.shift_assignment (day, shift);
CREATE INDEX equipment_dept_idx ON ops.equipment (dept);
CREATE INDEX equipment_room_idx ON ops.equipment (room_id);
CREATE INDEX equipment_bed_idx ON ops.equipment (bed_id);

-- ---------- What the rows are ----------
-- Real: from CDC or MIMIC. Derived: computed from real values by a rule. Generated: invented or simulated.

COMMENT ON TABLE ops.data_source IS 'Generated: description of each data set in the database and whether it is real, derived or generated.';
COMMENT ON TABLE ops.slot IS 'Generated: the twelve wing positions of the fictional building.';
COMMENT ON TABLE ops.department IS 'Generated: departments of the fictional hospital and the slot each one occupies.';
COMMENT ON TABLE ops.room IS 'Generated: rooms, with positions in metres relative to their slot.';
COMMENT ON TABLE ops.bed IS 'Generated: inpatient beds and emergency bays. The status columns hold the simulated current state.';
COMMENT ON TABLE ops.patient IS 'Derived: age and sex of a real CDC visit under a generated patient code.';
COMMENT ON TABLE ops.ed_visit IS 'Derived: clinical values of real CDC visits (imputed ones flagged) on generated dates; room and leave times are simulated.';
COMMENT ON TABLE ops.care_phase IS 'Derived: care units and minutes of an admitted stay, by rule from the real admitting unit, diagnosis and stay length.';
COMMENT ON TABLE ops.bed_request IS 'Generated: bed requests raised by the simulation.';
COMMENT ON TABLE ops.bed_assignment IS 'Generated: bed stays decided in the simulation by a method or a bed manager.';
COMMENT ON TABLE ops.admission IS 'Generated: simulated admission, from first inpatient bed to discharge.';
COMMENT ON TABLE ops.staff IS 'Generated: staff codes; no real people.';
COMMENT ON TABLE ops.shift_assignment IS 'Generated: rostered shifts and attendance.';
COMMENT ON TABLE ops.equipment IS 'Generated: medical equipment inventory.';
COMMENT ON TABLE ops.department_risk IS 'Generated: risk score (1 to 5) per department and factor.';
COMMENT ON TABLE ops.department_flow IS 'Generated: trips between departments, used by the layout optimiser.';
COMMENT ON TABLE ops.kpi_target IS 'Generated: targets chosen for the gap analysis.';
COMMENT ON TABLE ops.audit_log IS 'Generated: who did what in the running simulation.';
COMMENT ON TABLE ops.engine_state IS 'Generated: the single saved snapshot of the simulation engine.';
COMMENT ON TABLE ops.experiment IS 'Derived: settings and results of simulation experiments.';

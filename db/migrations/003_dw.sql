-- Star schema for analysis. Dimensions that never change are seeded here; dw.refresh rebuilds the rest from ops.

CREATE SCHEMA dw;

-- ---------- Dimensions ----------

CREATE TABLE dw.dim_date (
  date_key   date PRIMARY KEY,
  day        integer NOT NULL CHECK (day BETWEEN 1 AND 31),
  month      smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  weekday    smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0 = Sunday
  is_weekend boolean NOT NULL
);

CREATE TABLE dw.dim_department (
  dept text PRIMARY KEY CHECK (dept IN ('ER', 'RAD', 'OPD', 'OR', 'ICU', 'LAB', 'MED', 'SDU', 'ISO', 'SUR', 'PSY', 'PHA')),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('inpatient', 'emergency', 'support'))
);

CREATE TABLE dw.dim_acuity (
  level           smallint PRIMARY KEY CHECK (level BETWEEN 1 AND 5),
  name            text NOT NULL,
  target_wait_min integer NOT NULL CHECK (target_wait_min > 0)
);

CREATE TABLE dw.dim_diagnosis (
  chapter text PRIMARY KEY, -- first letter of the ICD-10 code, or 'unknown'
  name    text NOT NULL
);

INSERT INTO dw.dim_department (dept, name, kind) VALUES
  ('ER', 'Emergency', 'emergency'),
  ('RAD', 'Radiology', 'support'),
  ('OPD', 'Reception and outpatients', 'support'),
  ('OR', 'Operating theatres', 'support'),
  ('ICU', 'Intensive care', 'inpatient'),
  ('LAB', 'Laboratory', 'support'),
  ('MED', 'Medical ward', 'inpatient'),
  ('SDU', 'Step-down and cardiac', 'inpatient'),
  ('ISO', 'Isolation unit', 'inpatient'),
  ('SUR', 'Surgical ward', 'inpatient'),
  ('PSY', 'Mental health', 'inpatient'),
  ('PHA', 'Pharmacy and administration', 'support');

INSERT INTO dw.dim_acuity (level, name, target_wait_min) VALUES
  (1, 'Immediate', 60),
  (2, 'Emergent', 120),
  (3, 'Urgent', 240),
  (4, 'Semi-urgent', 360),
  (5, 'Non-urgent', 480);

INSERT INTO dw.dim_diagnosis (chapter, name) VALUES
  ('A', 'Infectious and parasitic diseases'),
  ('B', 'Infectious and parasitic diseases'),
  ('C', 'Neoplasms'),
  ('D', 'Neoplasms and blood diseases'),
  ('E', 'Endocrine, nutritional and metabolic diseases'),
  ('F', 'Mental and behavioural disorders'),
  ('G', 'Nervous system'),
  ('H', 'Eye and ear'),
  ('I', 'Circulatory system'),
  ('J', 'Respiratory system'),
  ('K', 'Digestive system'),
  ('L', 'Skin'),
  ('M', 'Musculoskeletal system'),
  ('N', 'Genitourinary system'),
  ('O', 'Pregnancy and childbirth'),
  ('P', 'Perinatal conditions'),
  ('Q', 'Congenital conditions'),
  ('R', 'Symptoms and abnormal findings'),
  ('S', 'Injury'),
  ('T', 'Injury and poisoning'),
  ('U', 'Special purpose codes'),
  ('V', 'External causes'),
  ('W', 'External causes'),
  ('X', 'External causes'),
  ('Y', 'External causes'),
  ('Z', 'Factors influencing health status'),
  ('unknown', 'Unknown');

-- ---------- Facts ----------

CREATE TABLE dw.fact_ed_visit (
  visit_id           integer PRIMARY KEY REFERENCES ops.ed_visit (id) ON DELETE CASCADE,
  date_key           date NOT NULL REFERENCES dw.dim_date (date_key),
  acuity             smallint NOT NULL REFERENCES dw.dim_acuity (level),
  chapter            text NOT NULL REFERENCES dw.dim_diagnosis (chapter),
  admitted           boolean NOT NULL,
  provider_wait_min  integer, -- NULL until the patient is roomed
  ed_minutes         integer, -- NULL while still in the emergency department
  source_boarded_min integer  -- boarding recorded by the source hospital
);

CREATE TABLE dw.fact_bed_assignment (
  assignment_id integer PRIMARY KEY REFERENCES ops.bed_assignment (id) ON DELETE CASCADE,
  visit_id      integer NOT NULL REFERENCES ops.ed_visit (id) ON DELETE CASCADE,
  date_key      date NOT NULL REFERENCES dw.dim_date (date_key), -- day of the assignment
  request_hour  smallint NOT NULL CHECK (request_hour BETWEEN 0 AND 23),
  dept          text NOT NULL REFERENCES dw.dim_department (dept), -- department of the bed
  unit          text NOT NULL REFERENCES dw.dim_department (dept), -- requested unit
  acuity        smallint NOT NULL REFERENCES dw.dim_acuity (level),
  chapter       text NOT NULL REFERENCES dw.dim_diagnosis (chapter),
  wait_min      integer NOT NULL,
  off_unit      boolean NOT NULL,
  method        text NOT NULL CHECK (method IN ('fcfs', 'priority', 'optimiser', 'manual')),
  is_override   boolean NOT NULL,
  stay_minutes  integer -- NULL while the stay is open
);

CREATE TABLE dw.fact_occupancy_hourly (
  hour     timestamp NOT NULL,
  dept     text NOT NULL REFERENCES dw.dim_department (dept),
  occupied integer NOT NULL CHECK (occupied >= 0),
  beds     integer NOT NULL CHECK (beds >= 0),
  PRIMARY KEY (hour, dept)
);

-- dw.refresh deletes dim_date rows, and each delete looks for facts that still use the date.
CREATE INDEX fact_ed_visit_date_idx ON dw.fact_ed_visit (date_key);
CREATE INDEX fact_bed_assignment_date_idx ON dw.fact_bed_assignment (date_key);

-- ---------- Rebuild ----------

CREATE FUNCTION dw.refresh(as_of timestamp) RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  -- One rebuild at a time. Readers are not blocked and keep seeing the old rows until commit.
  PERFORM pg_advisory_xact_lock(hashtext('dw.refresh'));

  -- DELETE, not TRUNCATE: truncate would lock out readers.
  DELETE FROM dw.fact_occupancy_hourly;
  DELETE FROM dw.fact_bed_assignment;
  DELETE FROM dw.fact_ed_visit;
  DELETE FROM dw.dim_date;

  -- least() ignores NULLs, so an empty hospital still gets the as_of day.
  INSERT INTO dw.dim_date (date_key, day, month, weekday, is_weekend)
  SELECT g.d::date,
         extract(day FROM g.d)::integer,
         extract(month FROM g.d)::smallint,
         extract(dow FROM g.d)::smallint,
         extract(dow FROM g.d) IN (0, 6)
  FROM generate_series(
         date_trunc('day', least(
           (SELECT min(v.arrival_at) FROM ops.ed_visit v),
           (SELECT min(a.assigned_at) FROM ops.bed_assignment a),
           as_of)),
         date_trunc('day', as_of),
         interval '1 day') AS g(d);

  INSERT INTO dw.fact_ed_visit
    (visit_id, date_key, acuity, chapter, admitted, provider_wait_min, ed_minutes, source_boarded_min)
  SELECT v.id,
         v.arrival_at::date,
         v.acuity,
         coalesce(x.chapter, 'unknown'),
         v.admitted,
         CASE WHEN v.roomed_at <= as_of THEN floor(extract(epoch FROM v.roomed_at - v.arrival_at) / 60)::integer END,
         CASE WHEN v.left_ed_at <= as_of THEN floor(extract(epoch FROM v.left_ed_at - v.arrival_at) / 60)::integer END,
         r.boarded_min
  FROM ops.ed_visit v
  JOIN ops.patient p ON p.id = v.patient_id
  JOIN raw.nhamcs_ed r ON r.id = p.source_visit_id
  LEFT JOIN dw.dim_diagnosis x ON x.chapter = upper(left(v.diagnosis, 1))
  WHERE v.arrival_at <= as_of;

  INSERT INTO dw.fact_bed_assignment
    (assignment_id, visit_id, date_key, request_hour, dept, unit, acuity, chapter,
     wait_min, off_unit, method, is_override, stay_minutes)
  SELECT a.id,
         a.visit_id,
         a.assigned_at::date,
         extract(hour FROM q.requested_at)::smallint,
         b.dept,
         q.unit,
         v.acuity,
         coalesce(x.chapter, 'unknown'),
         a.wait_min,
         a.off_unit,
         a.method,
         a.is_override,
         CASE WHEN a.ended_at <= as_of THEN floor(extract(epoch FROM a.ended_at - a.assigned_at) / 60)::integer END
  FROM ops.bed_assignment a
  JOIN ops.bed_request q ON q.id = a.request_id
  JOIN ops.bed b ON b.id = a.bed_id
  JOIN ops.ed_visit v ON v.id = a.visit_id
  LEFT JOIN dw.dim_diagnosis x ON x.chapter = upper(left(v.diagnosis, 1))
  WHERE a.assigned_at <= as_of;

  -- Expand each stay into the hour starts it covers, then count. Much cheaper than joining every hour to every stay.
  WITH covered AS (
    SELECT b.dept, h.hour
    FROM ops.bed_assignment a
    JOIN ops.bed b ON b.id = a.bed_id
    CROSS JOIN LATERAL generate_series(
      -- first full hour at or after the start
      date_trunc('hour', a.assigned_at + interval '1 hour' - interval '1 microsecond'),
      -- the end is exclusive; least() ignores the NULL of an open stay
      least(a.ended_at - interval '1 microsecond', as_of),
      interval '1 hour') AS h(hour)
  ),
  counts AS (
    SELECT c.dept, c.hour, count(*)::integer AS occupied
    FROM covered c
    GROUP BY c.dept, c.hour
  ),
  capacity AS (
    SELECT d.dept, count(b.id)::integer AS beds
    FROM unnest(ARRAY['ICU', 'SDU', 'MED', 'SUR', 'PSY', 'ISO']) AS d(dept)
    LEFT JOIN ops.bed b ON b.dept = d.dept
    GROUP BY d.dept
  ),
  hours AS (
    -- No assignments gives a NULL start and therefore no rows.
    SELECT g.hour
    FROM generate_series(
      (SELECT date_trunc('day', min(a.assigned_at)) FROM ops.bed_assignment a),
      as_of,
      interval '1 hour') AS g(hour)
  )
  INSERT INTO dw.fact_occupancy_hourly (hour, dept, occupied, beds)
  SELECT h.hour, k.dept, coalesce(n.occupied, 0), k.beds
  FROM hours h
  CROSS JOIN capacity k
  LEFT JOIN counts n ON n.hour = h.hour AND n.dept = k.dept;
END;
$$;

COMMENT ON TABLE dw.dim_date IS 'Derived: one row per virtual day covered by the facts.';
COMMENT ON TABLE dw.dim_department IS 'Generated: departments of the fictional hospital.';
COMMENT ON TABLE dw.dim_acuity IS 'Derived: the five triage levels with the target bed wait chosen for this project.';
COMMENT ON TABLE dw.dim_diagnosis IS 'Derived: ICD-10 chapters by first letter, plus unknown.';
COMMENT ON TABLE dw.fact_ed_visit IS 'Derived: one row per arrived emergency visit, rebuilt from ops.';
COMMENT ON TABLE dw.fact_bed_assignment IS 'Derived: one row per bed assignment, rebuilt from ops.';
COMMENT ON TABLE dw.fact_occupancy_hourly IS 'Derived: occupied beds per inpatient unit at the start of each hour, rebuilt from ops.';

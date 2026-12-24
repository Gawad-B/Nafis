-- The triage desk and its AI: what the nurse knew, what the AI said, what a person decided, and a log that shows tampering.

-- ---------- Source ----------

CREATE TABLE raw.nhamcs_triage (
  visit_id        integer PRIMARY KEY REFERENCES raw.nhamcs_ed (id) ON DELETE CASCADE,
  fold            smallint NOT NULL CHECK (fold BETWEEN 0 AND 4),
  pain            smallint CHECK (pain BETWEEN 0 AND 10),
  conditions      smallint NOT NULL CHECK (conditions >= 0),
  reasons         integer[] NOT NULL,
  dead_on_arrival boolean NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('died', 'intensive_care', 'admitted', 'home'))
);
COMMENT ON TABLE raw.nhamcs_triage IS 'Real: more columns of the CDC file, for triage. fold groups the hospitals for testing the AI; the hospital number itself is not kept.';

-- ---------- The level that counts ----------

-- acuity is the level in force: every waiting list, chart and bed decision reads it. It starts as the level of the source
-- and changes when triage ends. nurse_acuity keeps the level of the source.
ALTER TABLE ops.ed_visit ADD COLUMN nurse_acuity smallint CHECK (nurse_acuity BETWEEN 1 AND 5);
UPDATE ops.ed_visit SET nurse_acuity = acuity;
ALTER TABLE ops.ed_visit ALTER COLUMN nurse_acuity SET NOT NULL;
CREATE FUNCTION ops.keep_nurse_acuity() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.nurse_acuity := coalesce(NEW.nurse_acuity, NEW.acuity);
  RETURN NEW;
END;
$$;
CREATE TRIGGER ed_visit_nurse_acuity BEFORE INSERT ON ops.ed_visit FOR EACH ROW EXECUTE FUNCTION ops.keep_nurse_acuity();
COMMENT ON COLUMN ops.ed_visit.acuity IS 'The triage level in force. Until triage ends, the level of the source.';
COMMENT ON COLUMN ops.ed_visit.nurse_acuity IS 'The level that the real nurse gave, or one filled in when the source had none.';

-- ---------- Triage ----------

CREATE TABLE ops.triage (
  visit_id    integer PRIMARY KEY REFERENCES ops.ed_visit (id) ON DELETE CASCADE,
  nurse_level smallint NOT NULL CHECK (nurse_level BETWEEN 1 AND 5),
  nurse_by    text NOT NULL,
  nurse_at    timestamp NOT NULL,
  -- NULL: the AI was off.
  ai_state    text CHECK (ai_state IN ('warning', 'unsure', 'quiet', 'unreadable')),
  ai_level    smallint CHECK (ai_level BETWEEN 1 AND 2),
  ai_risk     numeric CHECK (ai_risk BETWEEN 0 AND 1),
  ai_reasons  text[] NOT NULL DEFAULT '{}',
  ai_problems text[] NOT NULL DEFAULT '{}',
  -- false: the AI read the patient but was silent.
  ai_shown    boolean NOT NULL,
  answer      text CHECK (answer IN ('accepted', 'rejected', 'unanswered')),
  reason      text,
  senior      boolean NOT NULL DEFAULT false,
  final_level smallint NOT NULL CHECK (final_level BETWEEN 1 AND 5),
  final_by    text NOT NULL,
  final_at    timestamp NOT NULL,
  CHECK (final_at >= nurse_at),
  -- The rules of the desk, once more, so that no program can write around them.
  CONSTRAINT triage_rejection_needs_reason CHECK (answer IS DISTINCT FROM 'rejected' OR (reason IS NOT NULL AND reason ~ '\S')),
  CONSTRAINT triage_answer_needs_warning CHECK (answer IS NULL OR (ai_shown AND ai_level < nurse_level)),
  CONSTRAINT triage_ai_only_raises CHECK (final_level <= nurse_level),
  CONSTRAINT triage_level_changes_only_by_acceptance CHECK (final_level = nurse_level OR (answer = 'accepted' AND final_level = ai_level)),
  CONSTRAINT triage_a_person_decides CHECK (final_by NOT IN ('ai', 'system', 'watch'))
);
CREATE INDEX triage_final_at_idx ON ops.triage (final_at);
CREATE INDEX triage_answer_idx ON ops.triage (answer) WHERE answer IS NOT NULL;
COMMENT ON TABLE ops.triage IS 'Generated: one row per finished triage. The nurse level is real unless a person at the desk gave it; the AI reading is computed from real values.';

-- ---------- A log that shows tampering ----------

-- Every row carries a seal made from its own text and the seal of the row before it. Changing, removing or inserting a
-- row later breaks the chain from there on. Cutting off the end is only seen by who kept the last seal.
ALTER TABLE ops.audit_log ADD COLUMN seal text;

CREATE FUNCTION ops.seal_of(before text, r ops.audit_log) RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT encode(sha256(convert_to(concat_ws(chr(31), before, r.id, to_char(r.at, 'YYYY-MM-DD HH24:MI:SS'), r.actor, r.action,
    r.entity, coalesce(r.entity_id::text, '-'), r.detail), 'UTF8')), 'hex')
$$;

CREATE FUNCTION ops.seal_row() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Sees the rows that the same statement has inserted before this one.
  NEW.seal := ops.seal_of(coalesce((SELECT a.seal FROM ops.audit_log a ORDER BY a.id DESC LIMIT 1), 'start'), NEW);
  RETURN NEW;
END;
$$;

-- Rows from before this migration are sealed in their order.
DO $$
DECLARE
  r ops.audit_log;
  last text := 'start';
BEGIN
  FOR r IN SELECT * FROM ops.audit_log ORDER BY id LOOP
    last := ops.seal_of(last, r);
    UPDATE ops.audit_log SET seal = last WHERE id = r.id;
  END LOOP;
END;
$$;
ALTER TABLE ops.audit_log ALTER COLUMN seal SET NOT NULL;

CREATE TRIGGER audit_log_seal BEFORE INSERT ON ops.audit_log FOR EACH ROW EXECUTE FUNCTION ops.seal_row();

/* The first row whose seal does not fit, or no row when the whole log is intact. */
CREATE FUNCTION ops.audit_broken_at() RETURNS integer
LANGUAGE sql STABLE
AS $$
  SELECT min(x.id) FROM (
    SELECT a.id, a.seal, ops.seal_of(lag(a.seal, 1, 'start') OVER (ORDER BY a.id), a) AS should_be FROM ops.audit_log a
  ) x WHERE x.seal <> x.should_be
$$;
COMMENT ON COLUMN ops.audit_log.seal IS 'Fingerprint of this row and of the one before it. ops.audit_broken_at() checks the chain.';

-- ---------- Practice ----------

CREATE TABLE ops.practice_answer (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  -- A random code, no name. A person can delete their answers with it.
  participant text NOT NULL CHECK (participant ~ '^[A-Z0-9]{6}$'),
  -- false: a try-out. Only answers given after somebody recorded an approval count as a study.
  study       boolean NOT NULL,
  position    smallint NOT NULL CHECK (position BETWEEN 1 AND 40),
  source_visit_id integer NOT NULL,
  condition   text NOT NULL CHECK (condition IN ('ai_first', 'nurse_first')),
  committed   smallint CHECK (committed BETWEEN 1 AND 5),
  final       smallint NOT NULL CHECK (final BETWEEN 1 AND 5),
  seconds     numeric NOT NULL CHECK (seconds >= 0),
  UNIQUE (participant, position),
  CHECK ((condition = 'nurse_first') = (committed IS NOT NULL))
);
CREATE TABLE ops.practice_approval (
  id      integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  by_whom text NOT NULL,
  details text NOT NULL,
  at      timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE ops.practice_answer IS 'Generated: anonymous answers of people who tried triage on real visits.';
COMMENT ON TABLE ops.practice_approval IS 'Generated: who approved collecting answers for a study.';

-- ---------- Studies of triage in the whole hospital ----------

CREATE TABLE ops.triage_study (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  config     jsonb NOT NULL,
  results    jsonb NOT NULL,
  ms         integer NOT NULL CHECK (ms >= 0)
);
COMMENT ON TABLE ops.triage_study IS 'Derived: the same patients in the same hospital, with and without the AI at triage.';

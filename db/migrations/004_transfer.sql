-- Transfers of settled patients, and a revision that shows when another program has saved the engine.

-- A transfer is a stay like any other, but it answers no bed request, so nobody waited for it.
ALTER TABLE ops.bed_assignment
  ADD COLUMN is_transfer boolean NOT NULL DEFAULT false,
  ALTER COLUMN request_id DROP NOT NULL,
  ALTER COLUMN wait_min DROP NOT NULL,
  ADD CONSTRAINT assignment_transfer_has_no_request CHECK ((request_id IS NULL) = is_transfer AND (wait_min IS NULL) = is_transfer),
  ADD CONSTRAINT assignment_transfer_needs_reason CHECK (NOT is_transfer OR (reason IS NOT NULL AND reason ~ '\S'));

COMMENT ON COLUMN ops.bed_assignment.is_transfer IS 'The bed manager moved a settled patient. Left out of every waiting-time, off-unit and override figure.';

-- dw.refresh needs no change: it joins each stay to its request, so transfers never reach fact_bed_assignment,
-- and it counts hourly occupancy over every stay.
COMMENT ON TABLE dw.fact_bed_assignment IS 'Derived: one row per answered bed request (transfers are left out), rebuilt from ops.';

ALTER TABLE ops.engine_state ADD COLUMN revision uuid NOT NULL DEFAULT gen_random_uuid();

-- A trigger, so that the revision changes with every save, whichever program or version does it.
CREATE FUNCTION ops.new_revision() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.revision := gen_random_uuid();
  RETURN NEW;
END;
$$;

CREATE TRIGGER engine_state_revision BEFORE INSERT OR UPDATE ON ops.engine_state
  FOR EACH ROW EXECUTE FUNCTION ops.new_revision();

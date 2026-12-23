// The PostgreSQL schema of db/migrations (without the warehouse, which StarSchema shows), and the table of applied
// migrations. tests/ui-database.test.ts compares it with the database, so change both together with a migration.
export interface DbColumn { name: string; type: string; nullable: boolean; key?: 'PK' | 'FK' | 'PK FK'; refs?: string; holds: string }
export interface DbTable { schema: 'raw' | 'ops' | 'public'; name: string; group: string; holds: string; columns: DbColumn[] }

type Extra = { null?: boolean; pk?: boolean; refs?: string };
const col = (name: string, type: string, holds: string, { null: nullable = false, pk, refs }: Extra = {}): DbColumn => {
  const key = pk && refs ? 'PK FK' : pk ? 'PK' : refs ? 'FK' : undefined;
  return { name, type, nullable, ...(key && { key }), ...(refs && { refs }), holds };
};
const table = (schema: DbTable['schema'], name: string, group: string, holds: string, columns: DbColumn[]): DbTable =>
  ({ schema, name, group, holds, columns });

const FLOW = 'Patient flow';
const BUILDING = 'Building and beds';
const PEOPLE = 'Staff and equipment';
const PLANNING = 'Planning and targets';
const SYSTEM = 'System';
const SOURCE = 'Source data';

const VISIT = 'ops.ed_visit.id';
const DEPT = 'ops.department.code';
const BED = 'ops.bed.id';

export const DB_TABLES: DbTable[] = [
  table('ops', 'patient', FLOW, 'One patient, known only by a code.', [
    col('id', 'integer', 'Number of the patient.', { pk: true }),
    col('code', 'text', 'Made up code such as P-00001. Unique.'),
    col('age', 'integer', 'Age in years.'),
    col('sex', 'text', 'F or M.'),
    col('source_visit_id', 'integer', 'The real CDC visit the age and sex come from.', { refs: 'raw.nhamcs_ed.id' }),
  ]),
  table('ops', 'ed_visit', FLOW, 'One visit to the emergency department.', [
    col('id', 'integer', 'Number of the visit.', { pk: true }),
    col('patient_id', 'integer', 'Who came.', { refs: 'ops.patient.id' }),
    col('arrival_at', 'timestamp', 'Arrival, in virtual time.'),
    col('planned_room_at', 'timestamp', 'When a provider is planned to see the patient first.'),
    col('planned_end_at', 'timestamp', 'When the emergency care is planned to end.'),
    col('roomed_at', 'timestamp', 'When a provider first saw the patient, in a bay or in the hallway. Empty until then.', { null: true }),
    col('left_ed_at', 'timestamp', 'When the patient left the emergency department.', { null: true }),
    col('bay_bed_id', 'integer', 'The emergency bay used.', { null: true, refs: BED }),
    col('acuity', 'smallint', 'Triage level, 1 (immediate) to 5.'),
    col('acuity_imputed', 'boolean', 'The triage level was missing and was filled in.'),
    col('wait_imputed', 'boolean', 'The wait for a provider was missing and was filled in.'),
    col('los_imputed', 'boolean', 'The number of days in hospital was missing and was filled in.'),
    col('diagnosis', 'text', 'Diagnosis code.', { null: true }),
    col('isolation', 'text', 'none, contact or airborne.'),
    col('needs_ventilator', 'boolean', 'The patient needs a ventilator.'),
    col('admitted', 'boolean', 'The visit leads to a hospital stay.'),
    col('los_days', 'numeric', 'Days in hospital in the CDC record, or filled in. Empty if not admitted.', { null: true }),
  ]),
  table('ops', 'care_phase', FLOW, 'The care units of an admitted stay, in order.', [
    col('visit_id', 'integer', 'The visit.', { pk: true, refs: VISIT }),
    col('seq', 'smallint', 'Order of the step, from 0.', { pk: true }),
    col('unit', 'text', 'Care unit needed, such as ICU or MED.'),
    col('minutes', 'integer', 'How long the step lasts.'),
  ]),
  table('ops', 'bed_request', FLOW, 'A request for a bed.', [
    col('id', 'integer', 'Number of the request.', { pk: true }),
    col('visit_id', 'integer', 'Who needs the bed.', { refs: VISIT }),
    col('unit', 'text', 'Care unit asked for.'),
    col('isolation', 'text', 'none, contact or airborne.'),
    col('requested_at', 'timestamp', 'When it was asked.'),
    col('from_bed_id', 'integer', 'The bed held while waiting. Empty for a patient in the emergency hallway.', { null: true, refs: BED }),
    col('from_dept', 'text', 'Department that asks.', { refs: DEPT }),
    col('status', 'text', 'pending, assigned or cancelled.'),
    col('closed_at', 'timestamp', 'When it was answered or cancelled. Empty while pending.', { null: true }),
  ]),
  table('ops', 'bed_assignment', FLOW, 'One stay of a patient in an inpatient bed.', [
    col('id', 'integer', 'Number of the stay.', { pk: true }),
    col('request_id', 'integer', 'The request it answers. Empty for a transfer.', { null: true, refs: 'ops.bed_request.id' }),
    col('visit_id', 'integer', 'Who has the bed.', { refs: VISIT }),
    col('bed_id', 'integer', 'Which bed.', { refs: BED }),
    col('assigned_at', 'timestamp', 'Start of the stay.'),
    col('ended_at', 'timestamp', 'End of the stay. Empty while it lasts.', { null: true }),
    col('wait_min', 'integer', 'Minutes waited for the bed. Empty for a transfer.', { null: true }),
    col('off_unit', 'boolean', 'The bed is outside the unit the patient needs.'),
    col('method', 'text', 'fcfs (first come, first served), priority, optimiser or manual.'),
    col('decided_by', 'text', 'Who decided.'),
    col('is_override', 'boolean', 'The bed manager chose the bed by hand, with a reason.'),
    col('reason', 'text', 'Written reason. Needed for an override or a transfer.', { null: true }),
    col('is_transfer', 'boolean', 'A settled patient was moved to another bed.'),
  ]),
  table('ops', 'admission', FLOW, 'Admission and discharge of a visit.', [
    col('id', 'integer', 'Number of the admission.', { pk: true }),
    col('visit_id', 'integer', 'The visit. One admission at most.', { refs: VISIT }),
    col('admitted_at', 'timestamp', 'First inpatient bed.'),
    col('discharged_at', 'timestamp', 'Discharge. Empty while in hospital.', { null: true }),
  ]),

  table('ops', 'slot', BUILDING, 'The twelve wing positions of the building.', [
    col('id', 'integer', 'Number of the position, 0 to 11.', { pk: true }),
    col('floor', 'smallint', 'Floor, 0 to 3.'),
    col('wing', 'smallint', 'Wing, 0 to 2.'),
    col('x', 'numeric', 'Position across, in metres.'),
    col('z', 'numeric', 'Position in depth, in metres.'),
    col('w', 'numeric', 'Width in metres.'),
    col('d', 'numeric', 'Depth in metres.'),
  ]),
  table('ops', 'department', BUILDING, 'The departments and where they are.', [
    col('code', 'text', 'Short code such as ER or ICU.', { pk: true }),
    col('name', 'text', 'Full name.'),
    col('kind', 'text', 'inpatient, emergency or support.'),
    col('slot_id', 'integer', 'The wing position it occupies. One department each.', { refs: 'ops.slot.id' }),
    col('nurse_ratio', 'integer', 'Patients one nurse may look after.', { null: true }),
  ]),
  table('ops', 'room', BUILDING, 'The rooms.', [
    col('id', 'integer', 'Number of the room.', { pk: true }),
    col('dept', 'text', 'Its department.', { refs: DEPT }),
    col('code', 'text', 'Room code. Unique.'),
    col('type', 'text', 'What the room is for, such as ward or theatre.'),
    col('side', 'text', 'N or S side of the corridor.'),
    col('x', 'numeric', 'Position across, in metres from the corner of the wing.'),
    col('z', 'numeric', 'Position in depth, in metres from the corner of the wing.'),
    col('w', 'numeric', 'Width in metres.'),
    col('d', 'numeric', 'Depth in metres.'),
    col('pressure', 'text', 'Air pressure: positive, negative or neutral.'),
  ]),
  table('ops', 'bed', BUILDING, 'Inpatient beds and emergency bays, with their state now.', [
    col('id', 'integer', 'Number of the bed.', { pk: true }),
    col('code', 'text', 'Bed code. Unique.'),
    col('room_id', 'integer', 'Its room. Checked together with dept, so both match.', { refs: 'ops.room.id' }),
    col('dept', 'text', 'Its department, the same as the department of the room.', { refs: DEPT }),
    col('x', 'numeric', 'Centre of the bed across, in metres from the corner of the wing.'),
    col('z', 'numeric', 'Centre of the bed in depth, in metres from the corner of the wing.'),
    col('status', 'text', 'available, occupied or cleaning.'),
    col('visit_id', 'integer', 'Who is in the bed now.', { null: true, refs: VISIT }),
    col('since', 'timestamp', 'When the state began.'),
    col('cleaning_until', 'timestamp', 'When cleaning ends.', { null: true }),
  ]),

  table('ops', 'staff', PEOPLE, 'Nurses and doctors, as codes only.', [
    col('id', 'integer', 'Number of the person.', { pk: true }),
    col('code', 'text', 'Made up staff code. Unique.'),
    col('role', 'text', 'nurse or doctor.'),
    col('dept', 'text', 'Department they work in.', { refs: DEPT }),
  ]),
  table('ops', 'shift_assignment', PEOPLE, 'The roster and who was present.', [
    col('staff_id', 'integer', 'Who.', { pk: true, refs: 'ops.staff.id' }),
    col('day', 'date', 'Day the shift starts.', { pk: true }),
    col('shift', 'text', 'morning, evening or night.', { pk: true }),
    col('present', 'boolean', 'Present on the shift. Future shifts are filled in from the start.'),
  ]),
  table('ops', 'equipment', PEOPLE, 'Medical equipment and its next service.', [
    col('id', 'integer', 'Number of the item.', { pk: true }),
    col('tag', 'text', 'Inventory tag. Unique.'),
    col('type', 'text', 'Kind of equipment.'),
    col('risk_class', 'text', 'Medical device class: I, IIa, IIb or III.'),
    col('dept', 'text', 'Department that owns it.', { refs: DEPT }),
    col('room_id', 'integer', 'Its usual room.', { null: true, refs: 'ops.room.id' }),
    col('bed_id', 'integer', 'Bed it is at.', { null: true, refs: BED }),
    col('in_maintenance', 'boolean', 'Out of use for service.'),
    col('next_service_on', 'date', 'Date of the next service.'),
  ]),

  table('ops', 'department_risk', PLANNING, 'Risk scores of the departments, used for zoning.', [
    col('dept', 'text', 'The department.', { pk: true, refs: DEPT }),
    col('factor', 'text', 'infection, air, access, equipment or training.', { pk: true }),
    col('score', 'smallint', 'Score from 1 to 5.'),
  ]),
  table('ops', 'department_flow', PLANNING, 'Trips between pairs of departments, used by the layout optimiser.', [
    col('a', 'text', 'First department.', { pk: true, refs: DEPT }),
    col('b', 'text', 'Second department, not the same as the first.', { pk: true, refs: DEPT }),
    col('trips', 'integer', 'Number of trips per day.'),
  ]),
  table('ops', 'kpi_target', PLANNING, 'Targets for the gap analysis.', [
    col('indicator', 'text', 'Name of the measure.', { pk: true }),
    col('target', 'numeric', 'Value to reach.'),
    col('unit', 'text', 'Unit of the value.'),
    col('lower_is_better', 'boolean', 'A smaller value is better.'),
  ]),
  table('ops', 'experiment', PLANNING, 'Settings and results of simulation experiments.', [
    col('id', 'integer', 'Number of the experiment.', { pk: true }),
    col('created_at', 'timestamptz', 'When it was run, in real time.'),
    col('config', 'jsonb', 'The settings.'),
    col('results', 'jsonb', 'The results.'),
    col('ms', 'integer', 'Milliseconds it took.'),
  ]),

  table('ops', 'audit_log', SYSTEM, 'Who did what in the running simulation.', [
    col('id', 'integer', 'Number of the entry.', { pk: true }),
    col('at', 'timestamp', 'When, in virtual time.'),
    col('actor', 'text', 'Who did it.'),
    col('action', 'text', 'What was done.'),
    col('entity', 'text', 'Kind of thing it was done to.'),
    col('entity_id', 'integer', 'Its number. Not a foreign key, as it can point to any kind.', { null: true }),
    col('detail', 'text', 'More words about it.'),
  ]),
  table('ops', 'engine_state', SYSTEM, 'The one saved state of the simulation.', [
    col('id', 'integer', 'Always 1, so there is only one row.', { pk: true }),
    col('now_min', 'integer', 'Virtual minute reached.'),
    col('snapshot', 'jsonb', 'The saved state.'),
    col('saved_at', 'timestamptz', 'When it was saved, in real time.'),
    col('revision', 'uuid', 'Changes on every save.'),
  ]),
  table('ops', 'data_source', SYSTEM, 'A description of each data set.', [
    col('name', 'text', 'Name of the data set.', { pk: true }),
    col('kind', 'text', 'real, derived or generated.'),
    col('row_count', 'integer', 'Number of rows.'),
    col('note', 'text', 'What it is.'),
    col('url', 'text', 'Where it can be found.', { null: true }),
  ]),
  table('public', 'schema_migration', SYSTEM, 'Which migration files have been applied.', [
    col('name', 'text', 'Name of the file.', { pk: true }),
    col('sha256', 'text', 'Fingerprint of its content.'),
    col('applied_at', 'timestamptz', 'When it was applied.'),
  ]),

  table('raw', 'nhamcs_ed', SOURCE, 'Real emergency visits from the CDC file, one row per visit.', [
    col('id', 'integer', 'Number of the row.', { pk: true }),
    col('month', 'smallint', 'Month of the visit.'),
    col('weekday', 'smallint', 'Day of the week, 0 (Sunday) to 6.'),
    col('arrival_min', 'integer', 'Arrival time, in minutes of the day.', { null: true }),
    col('wait_min', 'integer', 'Minutes until a provider saw the patient.', { null: true }),
    col('lov_min', 'integer', 'Length of the visit in minutes.', { null: true }),
    col('age', 'integer', 'Age in years.'),
    col('sex', 'text', 'F or M.'),
    col('by_ambulance', 'boolean', 'Came by ambulance.', { null: true }),
    col('temp_f', 'numeric', 'Temperature in degrees Fahrenheit.', { null: true }),
    col('pulse', 'integer', 'Heart rate.', { null: true }),
    col('resp', 'integer', 'Breathing rate.', { null: true }),
    col('sbp', 'integer', 'Upper blood pressure.', { null: true }),
    col('dbp', 'integer', 'Lower blood pressure.', { null: true }),
    col('spo2', 'integer', 'Oxygen in the blood, in percent.', { null: true }),
    col('triage', 'smallint', 'Triage level 1 to 5, 0 for no triage, 7 when the hospital does none.', { null: true }),
    col('diagnosis', 'text', 'Diagnosis code in the emergency department.', { null: true }),
    col('hospital_diagnosis', 'text', 'Diagnosis code of the hospital stay.', { null: true }),
    col('xray', 'boolean', 'Had an X-ray.', { null: true }),
    col('ct', 'boolean', 'Had a CT scan.', { null: true }),
    col('ultrasound', 'boolean', 'Had an ultrasound.', { null: true }),
    col('mri', 'boolean', 'Had an MRI scan.', { null: true }),
    col('bpap', 'boolean', 'Had breathing support by mask.', { null: true }),
    col('intubated', 'boolean', 'Had a breathing tube.', { null: true }),
    col('admitted', 'boolean', 'Was admitted.'),
    col('admit_unit', 'smallint', 'Code of the unit admitted to.', { null: true }),
    col('los_days', 'numeric', 'Days in hospital.', { null: true }),
    col('boarded_min', 'integer', 'Minutes waited in the emergency department for a bed.', { null: true }),
    col('died', 'boolean', 'Died.', { null: true }),
    col('weight', 'numeric', 'How many US visits the row stands for.'),
  ]),
  table('raw', 'mimic_icu_stay', SOURCE, 'Real hospital and intensive care days per admission, from the MIMIC-IV demo.', [
    col('hadm_id', 'integer', 'Number of the admission.', { pk: true }),
    col('hospital_days', 'numeric', 'Days in hospital.'),
    col('icu_days', 'numeric', 'Days in intensive care.'),
    col('share', 'numeric', 'Intensive care days divided by hospital days.'),
  ]),
];

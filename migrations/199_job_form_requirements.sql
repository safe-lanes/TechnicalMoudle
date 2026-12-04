-- 199: Forms on the Job (Job form section A3) — Stage 2 of Forms on Jobs and Work Orders.
-- Requirement: Jeevan's Form Integration plan v8, Stage 2; decisions of Sahil and Jeevan of 2-Dec-2026.
--
-- One row = one form required on one vessel Job, with its level ("When needed") and the JOB'S OWN COPY of the form
-- file. The copy is taken from the Forms Master (mig 198) when the form is added to the Job; a new Forms Master
-- revision replaces the copy (new file key, the old file is not overwritten).
--
-- Synced office -> vessel (ONE_WAY_SHORE_TO_SHIP; the office writes, the vessel reads); the file bytes travel by the
-- existing file sync. The vessel has no Forms Master, so the Form ID and Form Name are kept on the row.
-- UUID identity from day one. No FKs (a vessel may receive this row before its Job in the same batch).
-- No CHECK constraints on synced text. Additive and idempotent: a second run is a no-op.

CREATE TABLE IF NOT EXISTS job_form_requirements (
  jfruuid            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  job_id             TEXT NOT NULL,                       -- jobs.juuid
  vessel_id          TEXT NOT NULL,                       -- vessels.vuuid: scope and sync key
  form_uuid          TEXT NOT NULL,                       -- pms_form_library.fluuid (office only)
  form_id            TEXT NOT NULL,                       -- copy of the Form ID, as shown to the user
  form_name          TEXT NOT NULL,                       -- copy of the Form Name
  section            TEXT NOT NULL,                       -- 'safety' (A3.2) | 'operational' (A3.3)
  when_needed        TEXT NOT NULL,                       -- 'office_approval' | 'attach_before_start' | 'attach_before_submit' | 'optional'
  display_order      INTEGER NOT NULL DEFAULT 0,          -- order added, within the section
  source_revision_no INTEGER NOT NULL,                    -- Forms Master revision the copy was taken from
  file_name          TEXT NOT NULL,                       -- <Job ID>_<Form ID>.docx / .xlsx
  file_key           TEXT NOT NULL,                       -- private storage key of the Job's own copy
  storage_backend    TEXT NOT NULL DEFAULT 'local',       -- 'local' | 'object'
  content_type       TEXT NOT NULL,
  file_size          INTEGER NOT NULL,
  sha256             TEXT NOT NULL,
  added_by_uuid      TEXT,
  added_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid    TEXT,
  updated_by_uuid    TEXT,
  is_deleted         BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync            BOOLEAN NOT NULL DEFAULT FALSE
);
-- A form can be on a Job only once at a time; a removed form can be added again.
CREATE UNIQUE INDEX IF NOT EXISTS uq_job_form_requirements_job_form_active
  ON job_form_requirements (job_id, form_uuid) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_job_form_requirements_job ON job_form_requirements (job_id, is_deleted);
CREATE INDEX IF NOT EXISTS idx_job_form_requirements_form ON job_form_requirements (form_uuid, is_deleted);
CREATE INDEX IF NOT EXISTS idx_job_form_requirements_vessel ON job_form_requirements (vessel_id);

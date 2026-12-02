-- 200: Forms on the Work Order (Work Order section B1) — Stages 3 to 5 of Forms on Jobs and Work Orders.
-- Requirement: Jeevan's Form Integration plan v8, Stages 3 and 4; plan of 30-Nov/1-Dec-2026 (edit in place, states
-- Blank / Draft / Completed); decisions of Sahil and Jeevan of 2-Dec-2026.
--
--   work_order_forms          one form on one Work Order: level, state, the current file, approval and override
--   work_order_form_versions  one row per COMPLETED version of a form (the version the office sees and decides on)
--   work_order_form_events    the history of a form: completed, reopened, discarded, approval decisions, override ...
--   work_order_form_saves     LOCAL save history of a form while it is being filled (drafts stay where they are made)
--   work_order_form_sessions  LOCAL edit sessions of the SAIL Form Helper (one editor at a time)
--
-- The first three are synced both ways (BOTH_EDITABLE, field-level, like work_orders); completed files travel by the
-- file sync. The last two are never synced. The form list of a Work Order is written when the Work Order is
-- generated, from the Job's forms (mig 199). A Blank form has no file of its own: it shows the Job's current copy.
-- UUID identity from day one. No FKs (rows of one batch may arrive in any order). No CHECK constraints on synced
-- text. Additive and idempotent: a second run is a no-op.

CREATE TABLE IF NOT EXISTS work_order_forms (
  wofuuid             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  work_order_id       TEXT NOT NULL,                      -- work_orders.wouuid
  vessel_id           TEXT NOT NULL,
  job_id              TEXT,                               -- jobs.juuid
  job_form_uuid       TEXT,                               -- job_form_requirements.jfruuid the row was taken from
  form_uuid           TEXT,                               -- pms_form_library.fluuid (office only)
  form_id             TEXT NOT NULL,
  form_name           TEXT NOT NULL,
  section             TEXT NOT NULL,                      -- 'safety' (B1.2) | 'operational' (B1.3)
  when_needed         TEXT NOT NULL,                      -- 'office_approval' | 'attach_before_start' | 'attach_before_submit' | 'optional'
  display_order       INTEGER NOT NULL DEFAULT 0,
  copy_no             INTEGER NOT NULL DEFAULT 1,         -- 1 = the form itself; 2, 3 ... = "Save as new copy"
  state               TEXT NOT NULL DEFAULT 'blank',      -- 'blank' | 'draft' | 'completed'
  source_revision_no  INTEGER,                            -- Forms Master revision the filled form started from (null while blank)
  file_name           TEXT,                               -- current file of the form: <Work Order ID>_<Form ID> (null while blank)
  file_key            TEXT,
  storage_backend     TEXT,
  content_type        TEXT,
  file_size           INTEGER,
  sha256              TEXT,
  save_no             INTEGER NOT NULL DEFAULT 0,         -- number of saves so far on the owning installation
  completed_version_no INTEGER NOT NULL DEFAULT 0,        -- number of the last completed version (0 = never completed)
  completed_at        TIMESTAMPTZ,
  completed_by_uuid   TEXT,
  completed_by_name   TEXT,
  approval_status     TEXT NOT NULL DEFAULT 'none',       -- 'none' | 'awaiting' | 'approved' | 'rejected' | 'revoked'
  approval_round      INTEGER NOT NULL DEFAULT 0,
  approval_version_no INTEGER,                            -- the completed version the request / decision is about
  decided_at          TIMESTAMPTZ,
  decided_by_name     TEXT,
  decision_remarks    TEXT,
  override_at         TIMESTAMPTZ,                        -- Master override (only for office_approval forms)
  override_by_uuid    TEXT,
  override_by_name    TEXT,
  override_reason     TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid     TEXT,
  updated_by_uuid     TEXT,
  is_deleted          BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync             BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_work_order_forms_wo ON work_order_forms (work_order_id, is_deleted);
CREATE INDEX IF NOT EXISTS idx_work_order_forms_vessel ON work_order_forms (vessel_id);
CREATE INDEX IF NOT EXISTS idx_work_order_forms_approval ON work_order_forms (approval_status) WHERE is_deleted = FALSE;

CREATE TABLE IF NOT EXISTS work_order_form_versions (
  wfvuuid             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  work_order_form_uuid TEXT NOT NULL,                     -- work_order_forms.wofuuid
  work_order_id       TEXT NOT NULL,
  vessel_id           TEXT NOT NULL,
  version_no          INTEGER NOT NULL,                   -- 1, 2, 3 ... per form
  file_name           TEXT NOT NULL,
  file_key            TEXT NOT NULL,                      -- its own stored file; never overwritten
  storage_backend     TEXT NOT NULL DEFAULT 'local',
  content_type        TEXT NOT NULL,
  file_size           INTEGER NOT NULL,
  sha256              TEXT NOT NULL,
  source_revision_no  INTEGER,
  completed_by_uuid   TEXT,
  completed_by_name   TEXT,
  completed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_deleted          BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync             BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_work_order_form_versions_no ON work_order_form_versions (work_order_form_uuid, version_no);
CREATE INDEX IF NOT EXISTS idx_work_order_form_versions_wo ON work_order_form_versions (work_order_id);

CREATE TABLE IF NOT EXISTS work_order_form_events (
  wfeuuid             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  work_order_form_uuid TEXT NOT NULL,
  work_order_id       TEXT NOT NULL,
  vessel_id           TEXT NOT NULL,
  event               TEXT NOT NULL,                      -- 'completed' | 'reopened' | 'discarded' | 'copy_added' | 'approval_requested' | 'approved' | 'rejected' | 'withdrawn' | 'revoked' | 'overridden' | 'returned_for_correction'
  version_no          INTEGER,
  approval_round      INTEGER,
  remarks             TEXT,                               -- reason / remarks where the action needs one
  actor_uuid          TEXT,
  actor_name          TEXT,
  actor_position      TEXT,
  occurred_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_deleted          BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync             BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_work_order_form_events_form ON work_order_form_events (work_order_form_uuid, occurred_at);
CREATE INDEX IF NOT EXISTS idx_work_order_form_events_wo ON work_order_form_events (work_order_id);

-- LOCAL (never synced): every save of a form while it is being filled, on the installation where it is filled.
CREATE TABLE IF NOT EXISTS work_order_form_saves (
  wfsuuid             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  work_order_form_uuid TEXT NOT NULL,
  save_no             INTEGER NOT NULL,
  via                 TEXT NOT NULL,                      -- 'helper' | 'upload'
  file_name           TEXT NOT NULL,
  file_key            TEXT NOT NULL,
  storage_backend     TEXT NOT NULL DEFAULT 'local',
  content_type        TEXT NOT NULL,
  file_size           INTEGER NOT NULL,
  sha256              TEXT NOT NULL,
  saved_by_uuid       TEXT,
  saved_by_name       TEXT,
  saved_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  discarded_at        TIMESTAMPTZ,                        -- set when the draft it belongs to was discarded
  discard_reason      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_work_order_form_saves_no ON work_order_form_saves (work_order_form_uuid, save_no);

-- LOCAL (never synced): edit sessions of the SAIL Form Helper. One open session per form.
CREATE TABLE IF NOT EXISTS work_order_form_sessions (
  session_uuid        TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  work_order_form_uuid TEXT NOT NULL,
  token_hash          TEXT NOT NULL,                      -- SHA-256 of the session code; the code itself is never stored
  user_uuid           TEXT,
  user_name           TEXT,
  user_position       TEXT,
  opened_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at           TIMESTAMPTZ,
  close_reason        TEXT                                -- 'finished' | 'completed' | 'submitted' | 'expired' | 'replaced' ...
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_work_order_form_sessions_token ON work_order_form_sessions (token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS uq_work_order_form_sessions_open ON work_order_form_sessions (work_order_form_uuid) WHERE closed_at IS NULL;

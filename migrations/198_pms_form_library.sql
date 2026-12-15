-- 198: Forms Master (reworked, 2-Dec-2026) — the form library of the Office Review and Forms task.
-- Requirement: Jeevan's Form Integration plan v8, Stage 1; decisions of Sahil and Jeevan of 2-Dec-2026.
--
-- NEW tables. The earlier catalogue (mig 192/193: pms_form_groups, pms_form_categories, pms_forms_master) is NOT
-- touched and stays hidden; these tables do not reference it.
--
--   pms_form_library_groups     optional grouping label (Label Configuration: groups only, keys A, B, C ...)
--   pms_form_library            one row per form: Form ID typed by the user, name, group, fixed category
--   pms_form_library_revisions  the form's Word or Excel file, one row per revision (Rev 0, 1, 2 ...); never deleted
--
-- OFFICE ONLY: the library is not synced to vessels (decision 2-Dec-2026: a vessel receives a form only through a
-- Job that uses it). The Job's own copy of the file is a later migration.
-- No CHECK constraints on text columns. No seed rows: there are no default forms. Additive and idempotent.

CREATE TABLE IF NOT EXISTS pms_form_library_groups (
  flguuid          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  group_key        TEXT NOT NULL,                    -- A, B, C ... assigned by the server; a key is never reused
  group_name       TEXT NOT NULL,
  display_order    INTEGER NOT NULL DEFAULT 0,
  is_deleted       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid  TEXT,
  updated_by_uuid  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_library_groups_key ON pms_form_library_groups (group_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_library_groups_name_active
  ON pms_form_library_groups (lower(btrim(group_name))) WHERE is_deleted = FALSE;

CREATE TABLE IF NOT EXISTS pms_form_library (
  fluuid           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  form_id          TEXT NOT NULL,                    -- typed by the user; unique among active forms
  form_name        TEXT NOT NULL,
  group_uuid       TEXT,                             -- pms_form_library_groups.flguuid; NULL = no group
  category         TEXT NOT NULL,                    -- 'safety' | 'operational' (decides Job section A3.2 or A3.3)
  form_type        TEXT NOT NULL DEFAULT 'file',     -- 'file' (File Attachment); Form Builder is not offered yet
  is_deleted       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid  TEXT,
  updated_by_uuid  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_library_form_id_active
  ON pms_form_library (lower(btrim(form_id))) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_form_library_group ON pms_form_library (group_uuid, is_deleted);
CREATE INDEX IF NOT EXISTS idx_form_library_category ON pms_form_library (category, is_deleted);

CREATE TABLE IF NOT EXISTS pms_form_library_revisions (
  flruuid          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  form_uuid        TEXT NOT NULL,                    -- pms_form_library.fluuid
  revision_no      INTEGER NOT NULL,                 -- 0 for the first file, then 1, 2, 3 ...
  revision_date    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  file_name        TEXT NOT NULL,                    -- safe display name (.docx or .xlsx)
  file_key         TEXT NOT NULL,                    -- private storage key (server-made), never a public URL
  storage_backend  TEXT NOT NULL DEFAULT 'local',    -- 'local' | 'object'
  content_type     TEXT NOT NULL,
  file_size        INTEGER NOT NULL,
  sha256           TEXT NOT NULL,                    -- content hash of the stored file
  is_current       BOOLEAN NOT NULL DEFAULT FALSE,   -- exactly one current revision per form
  uploaded_by_uuid TEXT,
  uploaded_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_library_revisions_no ON pms_form_library_revisions (form_uuid, revision_no);
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_library_revisions_current
  ON pms_form_library_revisions (form_uuid) WHERE is_current = TRUE;

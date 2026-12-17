-- 205: Critical Equipment Deactivation Permit — Step B (permit record, links, immutable submissions & office actions, waivers)
-- Rules:
--   - No status column (status is calculated, never stored).
--   - No UNIQUE constraints or foreign keys except PRIMARY KEY (safe for sync arrival).
--   - All timestamps are TIMESTAMPTZ (stored and shown in UTC).
--   - Immutability triggers on deactivation_permit_submissions and deactivation_permit_office_actions
--     refuse UPDATE and DELETE with error text containing "immutable" (recognised by sync).
-- Idempotent: safe to run twice on both office and vessel databases.

CREATE TABLE IF NOT EXISTS deactivation_permits (
  dpuuid TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  vessel_id TEXT NOT NULL,
  permit_no TEXT NOT NULL,
  component_id TEXT NOT NULL,
  voluntary BOOLEAN NOT NULL DEFAULT FALSE,
  contents JSONB NOT NULL DEFAULT '{}'::jsonb,
  window_from TIMESTAMPTZ,
  window_to TIMESTAMPTZ,
  last_submission_no INTEGER NOT NULL DEFAULT 0,
  shutdown_at TIMESTAMPTZ,
  shutdown_by_uuid TEXT,
  shutdown_by_name TEXT,
  reactivated_at TIMESTAMPTZ,
  reactivated_master_name TEXT,
  reactivated_ce_name TEXT,
  closed_unused_at TIMESTAMPTZ,
  closed_unused_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid TEXT,
  updated_by_uuid TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync BOOLEAN NOT NULL DEFAULT FALSE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_deactivation_permits_vessel ON deactivation_permits (vessel_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_deactivation_permits_component ON deactivation_permits (component_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS deactivation_permit_work_orders (
  dpwuuid TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  permit_uuid TEXT NOT NULL,
  work_order_id TEXT NOT NULL,
  vessel_id TEXT NOT NULL,
  is_origin BOOLEAN NOT NULL DEFAULT FALSE,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  linked_by_uuid TEXT,
  linked_by_name TEXT,
  unlinked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid TEXT,
  updated_by_uuid TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync BOOLEAN NOT NULL DEFAULT FALSE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_work_orders_permit ON deactivation_permit_work_orders (permit_uuid);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_work_orders_wo ON deactivation_permit_work_orders (work_order_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_work_orders_vessel ON deactivation_permit_work_orders (vessel_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS deactivation_permit_submissions (
  dpsuuid TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  permit_uuid TEXT NOT NULL,
  vessel_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'permit',
  submission_no INTEGER NOT NULL,
  snapshot JSONB NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_by_uuid TEXT,
  submitted_by_name TEXT,
  submitted_by_position TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid TEXT,
  updated_by_uuid TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync BOOLEAN NOT NULL DEFAULT FALSE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_submissions_permit ON deactivation_permit_submissions (permit_uuid);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_submissions_vessel ON deactivation_permit_submissions (vessel_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS deactivation_permit_office_actions (
  dpauuid TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  permit_uuid TEXT,
  submission_uuid TEXT,
  waiver_uuid TEXT,
  vessel_id TEXT NOT NULL,
  action TEXT NOT NULL,
  remarks TEXT,
  acted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_uuid TEXT,
  actor_name TEXT,
  actor_position TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid TEXT,
  updated_by_uuid TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync BOOLEAN NOT NULL DEFAULT FALSE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_office_actions_permit ON deactivation_permit_office_actions (permit_uuid);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_office_actions_waiver ON deactivation_permit_office_actions (waiver_uuid);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_office_actions_vessel ON deactivation_permit_office_actions (vessel_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS deactivation_permit_waivers (
  dpwvuuid TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  work_order_id TEXT NOT NULL,
  vessel_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  documents JSONB NOT NULL DEFAULT '[]'::jsonb,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  requested_by_uuid TEXT,
  requested_by_name TEXT,
  requested_by_position TEXT,
  withdrawn_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid TEXT,
  updated_by_uuid TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  is_sync BOOLEAN NOT NULL DEFAULT FALSE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_waivers_wo ON deactivation_permit_waivers (work_order_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_dp_waivers_vessel ON deactivation_permit_waivers (vessel_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_dp_submissions_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'deactivation_permit_submissions is immutable — rows cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prevent_dp_submissions_mutation ON deactivation_permit_submissions;
--> statement-breakpoint
CREATE TRIGGER prevent_dp_submissions_mutation
  BEFORE UPDATE OR DELETE ON deactivation_permit_submissions
  FOR EACH ROW EXECUTE FUNCTION prevent_dp_submissions_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_dp_office_actions_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'deactivation_permit_office_actions is immutable — rows cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS prevent_dp_office_actions_mutation ON deactivation_permit_office_actions;
--> statement-breakpoint
CREATE TRIGGER prevent_dp_office_actions_mutation
  BEFORE UPDATE OR DELETE ON deactivation_permit_office_actions
  FOR EACH ROW EXECUTE FUNCTION prevent_dp_office_actions_mutation();

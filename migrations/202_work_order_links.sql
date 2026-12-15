-- 202: Work Order Batching — the link between a Master work order and its Inherited work orders.
-- Requirement: Jeevan's plan "Work Order Batch Completion, Final 3.2" (17-Nov-2026) with his answers of
-- 7-Dec and 8-Dec-2026; build plan approved by Ghazi on 9-Dec-2026 (docs/output/WO-BATCHING-BUILD-PLAN-2026-12-08.md).
--
--   work_order_links   one row = one Inherited work order linked to one Master work order.
--
-- Whether a work order is a Master or an Inherited work order is read from this table only: nothing is
-- added to work_orders. A batch is "the Master + its active rows". Taking a work order out of a batch does
-- not delete the row (a deleted row would never reach the other side by sync): it is marked is_deleted with
-- the reason, and the planned date the work order had before linking is kept here so it can be put back.
-- Synced both ways (BOTH_EDITABLE, field-level, like work_orders). UUID identity from day one. No FKs (rows
-- of one sync batch may arrive in any order). No CHECK constraints on synced text. Additive and idempotent:
-- a second run is a no-op.

CREATE TABLE IF NOT EXISTS work_order_links (
  woluuid               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  vessel_id             TEXT NOT NULL,
  master_wo_id          TEXT NOT NULL,                    -- work_orders.wouuid of the Master work order
  inherited_wo_id       TEXT NOT NULL,                    -- work_orders.wouuid of the Inherited work order
  created_from          TEXT NOT NULL DEFAULT 'planner',  -- 'planner' | 'wo_form'
  had_planned_date      BOOLEAN NOT NULL DEFAULT FALSE,   -- the Inherited work order had its own planned date before linking
  previous_planned_date TEXT,                             -- that date (YYYY-MM-DD), put back when it leaves the batch
  linked_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  linked_by_uuid        TEXT,
  linked_by_name        TEXT,
  removed_reason        TEXT,                             -- 'removed' | 'batch_cancelled' | 'rejected' | 'form_rejected' (null while linked)
  removed_at            TIMESTAMPTZ,
  removed_by_uuid       TEXT,
  removed_by_name       TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_uuid       TEXT,
  updated_by_uuid       TEXT,
  is_deleted            BOOLEAN NOT NULL DEFAULT FALSE,   -- true = no longer part of the batch
  is_sync               BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_work_order_links_master ON work_order_links (master_wo_id, is_deleted);
CREATE INDEX IF NOT EXISTS idx_work_order_links_inherited ON work_order_links (inherited_wo_id, is_deleted);
CREATE INDEX IF NOT EXISTS idx_work_order_links_vessel ON work_order_links (vessel_id, is_deleted);

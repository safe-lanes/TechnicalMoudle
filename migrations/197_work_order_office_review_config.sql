-- 197 (was 186 before the merge with replit_dev): Work order "office review configuration" — the WO's OWN copy of its Job's Office Reviewer
-- roles and rule, taken when the work order is generated (Jeevan, 29-Oct-2026 and 19-Nov-2026).
--   { "roles": ["<role ruid>", ...], "rule": "any" | "all" }
--   NULL = no office review configuration on this work order: every work order generated before
--   this change, and any work order whose Job had no Office Reviewer roles when it was generated.
--   Such work orders keep the one-click office review.
-- Read by the approval workflow's "Job's Office Reviewers" approver, so a later change to the Job
-- affects only work orders generated afterwards. Synced with the work order row (additive
-- column, full-row sync). No CHECK constraint on a synced column; validated in the application.
-- Idempotent: ADD COLUMN IF NOT EXISTS; existing rows stay NULL (no backfill, by design).

ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS office_review_config JSONB;

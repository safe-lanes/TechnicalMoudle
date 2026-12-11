-- Migration 203: Add composite partial indexes for Defect Log active-status ordering
-- Covers both All Vessels (issue_date DESC, duuid ASC) and single-vessel (vessel_id, issue_date DESC, duuid ASC).
-- Strictly uses verified public.defects columns: status, vessel_id, issue_date, duuid.

CREATE INDEX IF NOT EXISTS idx_defects_active_log_order
  ON defects (issue_date DESC, duuid ASC)
  WHERE status IN ('Open', 'Pending', 'In-Progress', 'Awaiting Parts', 'Deferred');

CREATE INDEX IF NOT EXISTS idx_defects_vessel_active_log_order
  ON defects (vessel_id, issue_date DESC, duuid ASC)
  WHERE status IN ('Open', 'Pending', 'In-Progress', 'Awaiting Parts', 'Deferred');

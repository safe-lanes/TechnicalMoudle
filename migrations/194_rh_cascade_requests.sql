-- Instance-local retry receipts. NEVER sync or provision this table.
-- Reserved integration-branch numbers 192/193 are intentionally not reused.
-- Run by the pilot owner, not automatically by this task.
CREATE TABLE IF NOT EXISTS rh_cascade_requests (
  request_id text PRIMARY KEY,
  vessel_id text,
  parent_component_id text NOT NULL,
  payload_hash text NOT NULL,
  result jsonb NOT NULL,
  created_by_uuid text,
  created_at timestamp NOT NULL DEFAULT now()
);

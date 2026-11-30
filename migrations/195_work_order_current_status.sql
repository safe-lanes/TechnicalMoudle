-- 192/193 remain reserved on integration branches; 194 exists.
-- Observation only: no defaults, indexes, constraints or row rewrite.
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS current_status text;
--> statement-breakpoint
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS current_status_at timestamp with time zone;
--> statement-breakpoint
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS current_status_basis jsonb;

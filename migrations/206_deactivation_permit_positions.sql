-- 206: Critical Equipment Deactivation Permit — Step D (actor position & uuid columns for shutdown and reactivation)
-- Idempotent: safe to run twice on both office and vessel databases.

ALTER TABLE deactivation_permits ADD COLUMN IF NOT EXISTS shutdown_by_position TEXT;
--> statement-breakpoint
ALTER TABLE deactivation_permits ADD COLUMN IF NOT EXISTS reactivated_by_uuid TEXT;
--> statement-breakpoint
ALTER TABLE deactivation_permits ADD COLUMN IF NOT EXISTS reactivated_by_position TEXT;

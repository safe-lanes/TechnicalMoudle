-- Approved operator only; read-only. Supply the two actual pilot vessel UUIDs:
-- psql <approved-connection> -v pilot_1=<UUID> -v pilot_2=<UUID> -f <this-file>
-- Record results BEFORE pilot activation. This file never changes data.
BEGIN READ ONLY;
SHOW timezone;
SELECT vessel_id,
  count(*) AS total_work_orders,
  count(*) FILTER (WHERE submitted_date IS NULL OR submitted_date='') AS submission_fallback_rows,
  count(*) FILTER (WHERE (submitted_date IS NULL OR submitted_date='')
    AND lower(btrim(status)) IN ('completed','approved','closed','cancelled','canceled'))
    AS finalized_submission_fallback_rows,
  count(*) FILTER (WHERE (submitted_date IS NULL OR submitted_date='')
    AND is_execution IS DISTINCT FROM TRUE AND work_order_type IS DISTINCT FROM 'Unplanned'
    AND data_scope='vessel' AND is_deleted IS DISTINCT FROM TRUE
    AND lower(btrim(status)) NOT IN ('completed','approved','closed','cancelled','canceled'))
    AS open_nonexecution_fallback_upper_bound
FROM work_orders
WHERE vessel_id IN (:'pilot_1', :'pilot_2')
GROUP BY vessel_id ORDER BY vessel_id;
SELECT column_name,data_type,is_nullable,column_default
FROM information_schema.columns
WHERE table_schema='public' AND table_name='work_orders'
  AND column_name IN ('current_status','current_status_at','current_status_basis')
ORDER BY column_name;
ROLLBACK;

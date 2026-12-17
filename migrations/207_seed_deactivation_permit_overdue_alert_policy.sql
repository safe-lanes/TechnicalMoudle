-- Migration 207: Seed Critical Equipment Deactivation Permit Overdue Alert Policy
-- In the style of 125_seed_defect_cert_survey_alert_policies.sql:
-- fixed apuuid, enabled=true, in_app_enabled=true, email_enabled=false, idempotent.

INSERT INTO alert_policies (
  apuuid, alert_type, enabled, priority, email_enabled, in_app_enabled,
  thresholds, scope_filters, recipients, created_by, updated_by
)
SELECT
  'policy-deactivation-permit-overdue', 'deactivation_permit_overdue', true, 'high', false, true,
  '{}', '{}',
  '{"roles": ["Ship", "Office", "PMS Admin", "Sail Admin", "Super Admin", "Vessel Admin"]}',
  'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM alert_policies WHERE alert_type = 'deactivation_permit_overdue');

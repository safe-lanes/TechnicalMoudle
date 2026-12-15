-- 201: add Purchasing and My Files to Access Control as top-level, VIEW-ONLY menus.
-- Technical can only decide whether these screens are visible (their actions live in
-- Shipskart / the My Files server), so only can_view is ever granted for them.
--
-- muid is DETERMINISTIC (derived from the menu name, UUID-formatted md5), so shore and
-- every ship create the same muid when they run this migration — permission rows for
-- these menus then match across shore→ship sync instead of hitting the known
-- per-instance menu-id mismatch.
--
-- Same pattern as mig 154: name-based lookups, no hardcoded ids, idempotent (second run =
-- clean no-op). No schema change.

-- 1. Menu rows (top level: parent_menu NULL). sort_order after noon-report (60).
INSERT INTO adm_menumaster_ac
  (id, muid, name, display_name, route, parent_menu, is_active, sort_order, created_at, updated_at, is_deleted, is_sync)
SELECT
  (SELECT COALESCE(MAX(id), 0) + 1 FROM adm_menumaster_ac),
  (SELECT substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-' || substr(h, 13, 4) || '-' || substr(h, 17, 4) || '-' || substr(h, 21, 12)
     FROM (SELECT md5('adm_menumaster_ac:purchasing') AS h) x)::uuid,
  'purchasing', 'Purchasing', '/purchasing', NULL,
  true, 70, NOW(), NOW(), false, false
WHERE NOT EXISTS (SELECT 1 FROM adm_menumaster_ac WHERE name = 'purchasing');

INSERT INTO adm_menumaster_ac
  (id, muid, name, display_name, route, parent_menu, is_active, sort_order, created_at, updated_at, is_deleted, is_sync)
SELECT
  (SELECT COALESCE(MAX(id), 0) + 1 FROM adm_menumaster_ac),
  (SELECT substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-' || substr(h, 13, 4) || '-' || substr(h, 17, 4) || '-' || substr(h, 21, 12)
     FROM (SELECT md5('adm_menumaster_ac:my-files') AS h) x)::uuid,
  'my-files', 'My Files', '/my-files', NULL,
  true, 80, NOW(), NOW(), false, false
WHERE NOT EXISTS (SELECT 1 FROM adm_menumaster_ac WHERE name = 'my-files');

-- 2. View-only grants so nobody loses access on rollout: every role that has at least one
--    ACTIVE permission row today (those roles see Purchasing today) gets View on both menus.
--    Roles with no permission rows get nothing (no configuration = no access). Existing rows,
--    including ones an admin later removed (soft-deleted), are never touched.
INSERT INTO adm_role_menu_access (role_ruid, menu_muid, can_view, can_create, can_edit, can_delete, is_deleted, updated_at)
SELECT r.ruid, m.muid, true, false, false, false, false, NOW()
FROM adm_menumaster_ac m
CROSS JOIN admn_role_master r
WHERE m.name IN ('purchasing', 'my-files')
  AND EXISTS (
    SELECT 1 FROM adm_role_menu_access a
    WHERE a.role_ruid = r.ruid
      AND COALESCE(a.is_deleted, false) = false
      AND a.menu_muid NOT IN (SELECT muid FROM adm_menumaster_ac WHERE name IN ('purchasing', 'my-files'))
  )
ON CONFLICT (role_ruid, menu_muid) DO NOTHING;

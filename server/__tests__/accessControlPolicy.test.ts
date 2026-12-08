/**
 * Access Control: removals reach ships (soft-delete), no setup = no access (fail-closed,
 * Sail/PMS Admin excepted), and the view-only Purchasing / My Files menus.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  RBAC_BYPASS_ROLE_NAMES,
  VIEW_ONLY_MENU_NAMES,
  NO_ACCESS_CONFIGURED_MESSAGE,
  grantHasAnyFlag,
  isPermissionEnforced,
  isRbacBypassRole,
  isUnconfiguredDenied,
  isViewOnlyMenuName,
  normalizeViewOnlyGrants,
  planRoleMenuPermissionSave,
  type MenuGrant,
  type StoredMenuGrant,
} from "@shared/accessControlPolicy";
import { RBAC_BYPASS_ROLES } from "../middleware/auth";

const root = path.resolve(__dirname, "../..");
const source = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const grant = (menuMuid: string, flags: Partial<MenuGrant> = {}): MenuGrant => ({
  menuMuid, canView: false, canCreate: false, canEdit: false, canDelete: false, ...flags,
});
const row = (menuMuid: string, flags: Partial<StoredMenuGrant> = {}): StoredMenuGrant => ({
  menuMuid, canView: false, canCreate: false, canEdit: false, canDelete: false, isDeleted: false, ...flags,
});

describe("Part A — save plan keeps removals as soft-delete markers", () => {
  it("soft-deletes an active menu that is no longer submitted", () => {
    const plan = planRoleMenuPermissionSave(
      [row("m1", { canView: true }), row("m2", { canView: true, canEdit: true })],
      [grant("m1", { canView: true })],
    );
    expect(plan).toEqual({ insert: [], update: [], softDelete: ["m2"] });
  });

  it("treats a submitted grant with every box unticked as a removal", () => {
    const plan = planRoleMenuPermissionSave([row("m1", { canView: true })], [grant("m1")]);
    expect(plan.softDelete).toEqual(["m1"]);
    expect(plan.update).toEqual([]);
  });

  it("saving an empty list soft-deletes every active row and nothing else", () => {
    const plan = planRoleMenuPermissionSave(
      [row("m1", { canView: true }), row("m2", { canCreate: true }), row("m3", { isDeleted: true })],
      [],
    );
    expect(plan).toEqual({ insert: [], update: [], softDelete: ["m1", "m2"] });
  });

  it("leaves already soft-deleted rows untouched when still absent", () => {
    const plan = planRoleMenuPermissionSave([row("m1", { isDeleted: true }), row("m2", { canView: true })], [grant("m2", { canView: true })]);
    expect(plan).toEqual({ insert: [], update: [], softDelete: [] });
  });

  it("re-granting a removed menu reactivates the same row (update, never a duplicate insert)", () => {
    const plan = planRoleMenuPermissionSave([row("m1", { isDeleted: true })], [grant("m1", { canView: true })]);
    expect(plan).toEqual({ insert: [], update: [grant("m1", { canView: true })], softDelete: [] });
  });

  it("partial unticks are updates; new menus are inserts", () => {
    const plan = planRoleMenuPermissionSave(
      [row("m1", { canView: true, canEdit: true })],
      [grant("m1", { canView: true }), grant("m9", { canView: true, canCreate: true })],
    );
    expect(plan.update).toEqual([grant("m1", { canView: true })]);
    expect(plan.insert).toEqual([grant("m9", { canView: true, canCreate: true })]);
    expect(plan.softDelete).toEqual([]);
  });

  it("repeat save of identical grants is a no-op (updated_at does not move, sync does not resend)", () => {
    const plan = planRoleMenuPermissionSave(
      [row("m1", { canView: true, canEdit: true }), row("m2", { isDeleted: true })],
      [grant("m1", { canView: true, canEdit: true })],
    );
    expect(plan).toEqual({ insert: [], update: [], softDelete: [] });
  });

  it("collapses duplicate submitted menus (last wins) and treats NULL stored flags as false", () => {
    const plan = planRoleMenuPermissionSave(
      [row("m1", { canView: true, canCreate: null, canEdit: null, canDelete: null, isDeleted: null })],
      [grant("m1", { canEdit: true }), grant("m1", { canView: true })],
    );
    expect(plan).toEqual({ insert: [], update: [], softDelete: [] });
  });

  it("grantHasAnyFlag only counts explicit true", () => {
    expect(grantHasAnyFlag(grant("m"))).toBe(false);
    expect(grantHasAnyFlag(grant("m", { canDelete: true }))).toBe(true);
  });

  it("storage reader filters soft-deleted rows (NULL = active) and the save never hard-deletes", () => {
    const storage = source("server/postgresStorage.ts");
    const reader = storage.slice(storage.indexOf("  async getRoleMenuPermissions("), storage.indexOf("  async saveRoleMenuPermissions("));
    expect(reader).toContain("eq(admRoleMenuAccess.isDeleted, false)");
    expect(reader).toContain("isNull(admRoleMenuAccess.isDeleted)");
    const save = storage.slice(storage.indexOf("  async saveRoleMenuPermissions("), storage.indexOf("  async getApprovalWorkflowConfig("));
    expect(save).toContain("planRoleMenuPermissionSave(existing, permissions)");
    expect(save).not.toMatch(/\.delete\(/);
    expect(save).toContain("return { count: permissions.length }");
  });
});

describe("Part B — no setup means no access", () => {
  it("bypass list is exactly Sail Admin and PMS Admin, shared with the server guard", () => {
    expect([...RBAC_BYPASS_ROLE_NAMES]).toEqual(["Sail Admin", "PMS Admin"]);
    expect([...RBAC_BYPASS_ROLES]).toEqual(["Sail Admin", "PMS Admin"]);
    expect(isRbacBypassRole("Admin")).toBe(false);
    expect(isRbacBypassRole(null)).toBe(false);
  });

  it("unconfigured non-admin (incl. unknown role) is enforced = deny all, with the configured message", () => {
    for (const role of ["Vessel User", "External 1", "Unknown Role", null]) {
      expect(isPermissionEnforced("unconfigured", role)).toBe(true);
      expect(isUnconfiguredDenied("unconfigured", role)).toBe(true);
    }
    expect(NO_ACCESS_CONFIGURED_MESSAGE).toBe("No access has been configured for your role. Please contact your administrator.");
  });

  it("Sail Admin / PMS Admin keep allow-all when unconfigured", () => {
    for (const role of ["Sail Admin", "PMS Admin"]) {
      expect(isPermissionEnforced("unconfigured", role)).toBe(false);
      expect(isUnconfiguredDenied("unconfigured", role)).toBe(false);
    }
  });

  it("configured, error and loading states are unchanged for every role", () => {
    for (const role of ["Sail Admin", "PMS Admin", "Vessel User"]) {
      expect(isPermissionEnforced("configured", role)).toBe(true);
      expect(isPermissionEnforced("error", role)).toBe(true);
      expect(isPermissionEnforced("loading", role)).toBe(false);
      expect(isUnconfiguredDenied("configured", role)).toBe(false);
      expect(isUnconfiguredDenied("error", role)).toBe(false);
    }
  });

  it("frontend gates use the shared enforcement decision instead of status === configured/error", () => {
    const ctx = source("client/src/contexts/PermissionsContext.tsx");
    expect(ctx).toContain("isPermissionEnforced(status, currentUser?.role)");
    expect(ctx).toContain("if (isEnforced && !canViewRoute(location))");
    const tm = source("client/src/pages/TechnicalModule.tsx");
    expect(tm).toContain("{(permissionsEnforced && ");
    expect(tm).not.toContain('selectedSubModule !== "purchasing" && selectedSubModule !== "my-files"');
    const aw = source("client/src/pages/admin/ApprovalWorkflow.tsx");
    expect(aw).not.toMatch(/\bisConfigured\b/);
    expect(aw).toContain("if (!isEnforced) return APPROVAL_MODULES;");
  });
});

describe("Part C — view-only Purchasing and My Files menus", () => {
  it("names the two view-only menus in one shared place", () => {
    expect([...VIEW_ONLY_MENU_NAMES]).toEqual(["purchasing", "my-files"]);
    expect(isViewOnlyMenuName("purchasing")).toBe(true);
    expect(isViewOnlyMenuName("my-files")).toBe(true);
    expect(isViewOnlyMenuName("pms-dashboard")).toBe(false);
  });

  it("forces create/edit/delete false for view-only menus only", () => {
    const all = { canView: true, canCreate: true, canEdit: true, canDelete: true };
    const out = normalizeViewOnlyGrants([{ menuMuid: "p", ...all }, { menuMuid: "x", ...all }], new Set(["p"]));
    expect(out).toEqual([
      { menuMuid: "p", canView: true, canCreate: false, canEdit: false, canDelete: false },
      { menuMuid: "x", ...all },
    ]);
  });

  it("a view-only grant with only create/edit/delete ticked becomes a removal", () => {
    const [g] = normalizeViewOnlyGrants([grant("p", { canEdit: true })], new Set(["p"]));
    expect(planRoleMenuPermissionSave([row("p", { canView: true })], [g]).softDelete).toEqual(["p"]);
  });

  it("the save route normalizes before saving and records the normalized grants in the audit", () => {
    const routes = source("server/modules/access-control/routes.ts");
    expect(routes).toContain("normalizeViewOnlyGrants(permissions, viewOnlyMuids)");
    expect(routes).toContain("storage.saveRoleMenuPermissions(roleRuid, grants)");
    expect(routes).toContain("const afterGrants = grants.map(normGrant)");
  });

  it("top menu shows Purchasing on View, and My Files on View AND the My Files server check", () => {
    const bar = source("client/src/components/TopMenuBar.tsx");
    expect(bar).toContain('...(canViewMenu("purchasing") ? [{');
    expect(bar).toContain('...(canViewMyFiles && canViewMenu("my-files") ? [{');
    const ctx = source("client/src/contexts/PermissionsContext.tsx");
    expect(ctx).toContain('"/purchasing": "purchasing"');
    expect(ctx).toContain('"/my-files": "my-files"');
  });

  it("Access Control screen offers only View for view-only rows", () => {
    const ac = source("client/src/pages/admin/AccessControl.tsx");
    expect(ac).toContain('if (field !== "canView" && viewOnlyMuids.has(node.muid))');
    expect(ac).toContain("if (viewOnlyMuids.has(muid)) return p.canView;");
  });

  it("migration 201 is name-based, deterministic, idempotent and view-only", () => {
    const sql = source("migrations/201_seed_purchasing_my_files_menus.sql");
    expect(sql).toContain("WHERE NOT EXISTS (SELECT 1 FROM adm_menumaster_ac WHERE name = 'purchasing')");
    expect(sql).toContain("WHERE NOT EXISTS (SELECT 1 FROM adm_menumaster_ac WHERE name = 'my-files')");
    expect(sql).toContain("md5('adm_menumaster_ac:purchasing')");
    expect(sql).toContain("md5('adm_menumaster_ac:my-files')");
    expect(sql).toContain("SELECT r.ruid, m.muid, true, false, false, false, false, NOW()");
    expect(sql).toContain("ON CONFLICT (role_ruid, menu_muid) DO NOTHING");
    expect(sql).toContain("COALESCE(a.is_deleted, false) = false");
    expect(sql).not.toMatch(/ON CONFLICT \(id\)/i);
    expect(sql).not.toMatch(/\b(DELETE|UPDATE|ALTER|DROP)\b/);
  });
});

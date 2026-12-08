/**
 * Access Control policy shared by the server permission guard, the Access Control save
 * path and the frontend PermissionsProvider, so all three make the same decision.
 *
 * - Admin bypass: these role names keep full access while their role has NO active
 *   permission rows (they can never be locked out of the system or of Access Control).
 *   Once a bypass role has permission rows, the frontend evaluates those rows exactly as
 *   for any other role (unchanged behaviour); the server guard always lets them through.
 * - No configuration = no access: any other role with zero active permission rows, or a
 *   role name not found in the role master, is denied everything.
 * - View-only menus: Technical can only decide whether these screens are visible; their
 *   create/edit/delete actions live in other systems, so only canView is ever stored.
 */

export const RBAC_BYPASS_ROLE_NAMES = ["Sail Admin", "PMS Admin"] as const;

export function isRbacBypassRole(roleName: string | null | undefined): boolean {
  return !!roleName && (RBAC_BYPASS_ROLE_NAMES as readonly string[]).includes(roleName);
}

/** Menu names (adm_menumaster_ac.name) that offer only the View permission. */
export const VIEW_ONLY_MENU_NAMES = ["purchasing", "my-files"] as const;

export function isViewOnlyMenuName(menuName: string | null | undefined): boolean {
  return !!menuName && (VIEW_ONLY_MENU_NAMES as readonly string[]).includes(menuName);
}

export interface MenuGrant {
  menuMuid: string;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

/** Forces create/edit/delete to false for grants on view-only menus; other grants are unchanged. */
export function normalizeViewOnlyGrants<T extends MenuGrant>(grants: T[], viewOnlyMuids: ReadonlySet<string>): T[] {
  return grants.map((g) =>
    viewOnlyMuids.has(g.menuMuid) ? { ...g, canCreate: false, canEdit: false, canDelete: false } : g,
  );
}

/** True when the grant gives at least one permission. Grants with no ticked box mean "removed". */
export function grantHasAnyFlag(g: Partial<MenuGrant>): boolean {
  return g.canView === true || g.canCreate === true || g.canEdit === true || g.canDelete === true;
}

export interface StoredMenuGrant {
  menuMuid: string;
  canView: boolean | null;
  canCreate: boolean | null;
  canEdit: boolean | null;
  canDelete: boolean | null;
  isDeleted: boolean | null;
}

export interface RoleMenuSavePlan {
  /** Menus with no row yet for this role. */
  insert: MenuGrant[];
  /** Existing rows whose flags changed, or soft-deleted rows being granted again (reactivated). */
  update: MenuGrant[];
  /** Active rows whose menu is no longer granted: soft-delete with every flag false. */
  softDelete: string[];
}

/**
 * Plans a role's permission save without a hard delete, so removals stay visible to
 * shore→ship sync as soft-delete markers. Submitted grants with no ticked box count as
 * removed. Unchanged active rows and already soft-deleted, still-absent rows are left
 * untouched (their updated_at does not move, so sync does not re-send them).
 */
export function planRoleMenuPermissionSave(existing: StoredMenuGrant[], submitted: MenuGrant[]): RoleMenuSavePlan {
  const wanted = new Map<string, MenuGrant>();
  for (const g of submitted) {
    if (!g?.menuMuid) continue;
    const norm: MenuGrant = {
      menuMuid: g.menuMuid,
      canView: g.canView === true,
      canCreate: g.canCreate === true,
      canEdit: g.canEdit === true,
      canDelete: g.canDelete === true,
    };
    if (grantHasAnyFlag(norm)) wanted.set(norm.menuMuid, norm);
    else wanted.delete(norm.menuMuid);
  }
  const existingByMuid = new Map<string, StoredMenuGrant>();
  for (const row of existing) existingByMuid.set(row.menuMuid, row);

  const plan: RoleMenuSavePlan = { insert: [], update: [], softDelete: [] };
  wanted.forEach((g, muid) => {
    const row = existingByMuid.get(muid);
    if (!row) { plan.insert.push(g); return; }
    const changed = row.isDeleted === true ||
      (row.canView ?? false) !== g.canView || (row.canCreate ?? false) !== g.canCreate ||
      (row.canEdit ?? false) !== g.canEdit || (row.canDelete ?? false) !== g.canDelete;
    if (changed) plan.update.push(g);
  });
  existingByMuid.forEach((row, muid) => {
    if (row.isDeleted !== true && !wanted.has(muid)) plan.softDelete.push(muid);
  });
  return plan;
}

export type PermissionLoadStatus = "loading" | "unconfigured" | "configured" | "error";

/**
 * Whether permission checks are evaluated against the role's rows (true) or every check is
 * allowed (false). "loading" stays allow-all (unchanged). "unconfigured" is allow-all only for
 * the bypass roles; for every other role it is evaluated against an empty set = deny all.
 */
export function isPermissionEnforced(status: PermissionLoadStatus, roleName: string | null | undefined): boolean {
  if (status === "configured" || status === "error") return true;
  if (status === "unconfigured") return !isRbacBypassRole(roleName);
  return false;
}

/** True when a non-bypass role is denied because it has no permission configuration. */
export function isUnconfiguredDenied(status: PermissionLoadStatus, roleName: string | null | undefined): boolean {
  return status === "unconfigured" && !isRbacBypassRole(roleName);
}

export const NO_ACCESS_CONFIGURED_MESSAGE =
  "No access has been configured for your role. Please contact your administrator.";

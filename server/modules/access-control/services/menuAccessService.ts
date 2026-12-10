/**
 * Independent Technical menu-access service for SAIL's landing page and menu consumers.
 *
 * Reads active menus and role permissions via existing storage methods, preserves
 * Technical's exact routes and full recursive hierarchy, and mirrors shared Access
 * Control policy (parent child-access roll-up, view-only normalization, admin bypass
 * when unconfigured, fail-closed for unconfigured/unknown roles).
 */
import type { AdmMenumasterAc, AdmRoleMenuAccess } from '@shared/schema';
import {
  isPermissionEnforced,
  isViewOnlyMenuName,
  type PermissionLoadStatus,
} from '@shared/accessControlPolicy';
import { storage } from '../../../storage';

export type BinaryFlag = 0 | 1;

export interface TechnicalMenuAccessItem {
  menuId: string;
  menuName: string;
  shortCode: string;
  displayName: string;
  iconName: string | null;
  route: string | null;
  moduleId: number;
  isMain: BinaryFlag;
  sortOrder: number | null;
  view: BinaryFlag;
  create: BinaryFlag;
  edit: BinaryFlag;
  delete: BinaryFlag;
  children: TechnicalMenuAccessItem[];
}

export interface TechnicalModuleAccess {
  id: number;
  amuuid: string;
  modulename: string;
  shortname: string;
  isActive: 1;
  isMain: 0;
  url: null;
  iconName: string;
  sortOrder: number;
  hasAccess: boolean;
  menus: TechnicalMenuAccessItem[];
}

export interface TechnicalMenuAccessResponse {
  scope: 'technical';
  modules: TechnicalModuleAccess;
}

export const TECHNICAL_MODULE_META = {
  id: 6,
  amuuid: 'cd534c61-34c6-11f1-8b1c-067c10f01bd7',
  modulename: 'Technical',
  shortname: 'Technical',
  isActive: 1 as const,
  isMain: 0 as const,
  url: null,
  iconName: 'modTechnical',
  sortOrder: 6,
};

const DEFAULT_MAIN_MENU_NAME = 'pms';

/** Multi-page top-level parents whose visibility follows active descendant view access. */
const MULTI_PAGE_PARENT_MENU_NAMES = new Set([
  'pms',
  'defects',
  'cert-surveys',
  'admin',
]);

/** Menus currently disabled in Technical UI (mirrors NOON_MODULE_ENABLED = false). */
const DISABLED_MENU_NAMES = new Set(['noon-report']);

/**
 * Admin sub-menus that currently have parent_menu = null in adm_menumaster_ac.
 * Nested under the active "admin" parent in the response tree without mutating DB rows.
 */
const ORPHAN_ADMIN_MENU_NAMES = new Set([
  'admin-ranks',
  'admin-sync-conflicts',
]);

/** Static Lucide icon map matching TopMenuBar.tsx and SideMenuBar.tsx. */
const MENU_ICON_MAP: Readonly<Record<string, string>> = {
  // Top-level menus
  pms: 'Wrench',
  defects: 'AlertTriangle',
  'cert-surveys': 'FileCheck',
  admin: 'Shield',
  purchasing: 'ShoppingCart',
  'my-files': 'FolderOpen',
  'noon-report': 'Anchor',

  // PMS sub-menus & tabs
  'pms-dashboard': 'LayoutDashboard',
  'pms-components': 'Package',
  'pms-work-orders': 'ClipboardList',
  'pms-running-hrs': 'Clock',
  'pms-spares': 'Archive',
  'pms-stores': 'Store',
  'pms-stores-stores': 'Store',
  'pms-stores-lubes': 'Store',
  'pms-stores-chemicals': 'Store',
  'pms-stores-others': 'Store',
  'pms-reports': 'FileText',
  'pms-modify-pms': 'Settings2',
  'pms-admin': 'Settings',
  'change-requests': 'Settings2',

  // Defects sub-menus
  'defects-dashboard': 'LayoutDashboard',
  'defects-active': 'List',
  'defects-coc': 'Flag',
  'defects-recurring': 'RefreshCw',
  'defects-resolved': 'CheckCircle',
  'defects-reports': 'FileText',

  // Cert. & Surveys sub-menus
  'cert-certificates': 'FileSpreadsheet',
  'cert-surveys-page': 'ClipboardList',

  // Admin sub-menus & nested items
  'admin-masters': 'FileSpreadsheet',
  'admin-ships-certificates': 'Shield',
  'admin-ships-surveys': 'ClipboardCheck',
  'admin-ranks': 'UserCog',
  'admin-access-control': 'ShieldCheck',
  'admin-sync-dashboard': 'Cloud',
  'admin-sync-conflicts': 'GitPullRequest',
  'admin-sync-provisioning': 'HardDrive',
  'admin-sync-fleet': 'Globe',
  'admin-shipskart-catalogue': 'ShoppingCart',
  'admin-approval-workflow': 'Workflow',
  'approval-workflow-pms': 'Workflow',
  'approval-workflow-defects': 'Workflow',
  'admin-forms': 'ClipboardCheck',
};

type MenuInput = Pick<
  AdmMenumasterAc,
  'id' | 'muid' | 'name' | 'displayName' | 'route' | 'parentMenu' | 'sortOrder'
> & {
  isActive?: boolean | null;
  isDeleted?: boolean | null;
};

type PermissionInput = Pick<
  AdmRoleMenuAccess,
  'menuMuid' | 'canView' | 'canCreate' | 'canEdit' | 'canDelete'
> & {
  isDeleted?: boolean | null;
};

function toBinary(value: boolean | null | undefined): BinaryFlag {
  return value === true ? 1 : 0;
}

function compareMenuOrder(a: MenuInput, b: MenuInput): number {
  const aSort = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const bSort = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
  if (aSort !== bSort) return aSort - bSort;
  return a.id - b.id;
}

function hasAnyDescendantView(children: TechnicalMenuAccessItem[]): boolean {
  return children.some(
    (child) => child.view === 1 || hasAnyDescendantView(child.children),
  );
}

/**
 * Pure builder for Technical's menu-access payload. Exported for direct unit testing.
 */
export function buildTechnicalMenuAccessResponse(params: {
  roleName: string | null;
  menuItems: MenuInput[];
  permissions: PermissionInput[];
}): TechnicalMenuAccessResponse {
  const { roleName, menuItems, permissions } = params;

  // Defensive active/non-deleted filter (storage.getActiveMenuItems already filters)
  const activeMenus = menuItems.filter(
    (m) => m.isActive !== false && m.isDeleted !== true,
  );

  // Exclude disabled root menus and any descendants under them
  const disabledMuids = new Set<string>(
    activeMenus.filter((m) => DISABLED_MENU_NAMES.has(m.name)).map((m) => m.muid),
  );
  let expandedDisabled = true;
  while (expandedDisabled) {
    expandedDisabled = false;
    for (const m of activeMenus) {
      if (m.parentMenu && disabledMuids.has(m.parentMenu) && !disabledMuids.has(m.muid)) {
        disabledMuids.add(m.muid);
        expandedDisabled = true;
      }
    }
  }
  const visibleMenus = activeMenus.filter((m) => !disabledMuids.has(m.muid));

  // Active non-deleted permission rows for the resolved role
  const activePerms = permissions.filter((p) => p.isDeleted !== true);
  const status: PermissionLoadStatus =
    roleName && activePerms.length > 0 ? 'configured' : 'unconfigured';
  const enforced = isPermissionEnforced(status, roleName);

  const permsByMuid = new Map<string, PermissionInput>();
  for (const p of activePerms) {
    permsByMuid.set(p.menuMuid, p);
  }

  // Locate active "admin" muid so orphan Admin sub-menus nest cleanly under Admin
  const adminMenu = visibleMenus.find((m) => m.name === 'admin');
  const adminMuid = adminMenu?.muid ?? null;

  const menuByMuid = new Map<string, MenuInput>();
  for (const m of visibleMenus) {
    menuByMuid.set(m.muid, m);
  }

  // Group children by effective parent muid (null = top-level)
  const childrenByParent = new Map<string | null, MenuInput[]>();
  for (const m of visibleMenus) {
    let effectiveParent: string | null = m.parentMenu ?? null;
    if (!effectiveParent && adminMuid && ORPHAN_ADMIN_MENU_NAMES.has(m.name)) {
      effectiveParent = adminMuid;
    }
    // If a menu points to a parent that is not in the active visible set, keep as top-level
    if (effectiveParent && !menuByMuid.has(effectiveParent)) {
      effectiveParent = null;
    }
    const bucket = childrenByParent.get(effectiveParent) ?? [];
    bucket.push(m);
    childrenByParent.set(effectiveParent, bucket);
  }

  const evaluateDirectFlags = (
    menu: MenuInput,
  ): { view: BinaryFlag; create: BinaryFlag; edit: BinaryFlag; delete: BinaryFlag } => {
    const viewOnly = isViewOnlyMenuName(menu.name);

    // Unconfigured admin bypass role (Sail Admin / PMS Admin) gets full access
    if (!enforced) {
      return {
        view: 1,
        create: viewOnly ? 0 : 1,
        edit: viewOnly ? 0 : 1,
        delete: viewOnly ? 0 : 1,
      };
    }

    // Unconfigured non-admin or unknown/missing role fails closed
    if (status !== 'configured') {
      return { view: 0, create: 0, edit: 0, delete: 0 };
    }

    const perm = permsByMuid.get(menu.muid);
    if (!perm) {
      return { view: 0, create: 0, edit: 0, delete: 0 };
    }

    return {
      view: toBinary(perm.canView),
      create: viewOnly ? 0 : toBinary(perm.canCreate),
      edit: viewOnly ? 0 : toBinary(perm.canEdit),
      delete: viewOnly ? 0 : toBinary(perm.canDelete),
    };
  };

  const buildNode = (menu: MenuInput, visited: Set<string>): TechnicalMenuAccessItem => {
    const nextVisited = new Set(visited);
    nextVisited.add(menu.muid);

    const rawChildren = (childrenByParent.get(menu.muid) ?? [])
      .filter((child) => !nextVisited.has(child.muid))
      .sort(compareMenuOrder);

    const children = rawChildren.map((child) => buildNode(child, nextVisited));
    const flags = evaluateDirectFlags(menu);

    // Multi-page parent menus derive view from active descendants (mirrors hasAnyChildAccess)
    const effectiveView: BinaryFlag =
      MULTI_PAGE_PARENT_MENU_NAMES.has(menu.name) && children.length > 0
        ? hasAnyDescendantView(children)
          ? 1
          : 0
        : flags.view;

    return {
      menuId: menu.muid,
      menuName: menu.name,
      shortCode: menu.name,
      displayName: menu.displayName,
      iconName: MENU_ICON_MAP[menu.name] ?? null,
      route: menu.route ?? null,
      moduleId: TECHNICAL_MODULE_META.id,
      isMain: menu.name === DEFAULT_MAIN_MENU_NAME ? 1 : 0,
      sortOrder: menu.sortOrder ?? null,
      view: effectiveView,
      create: flags.create,
      edit: flags.edit,
      delete: flags.delete,
      children,
    };
  };

  const topLevelMenus = (childrenByParent.get(null) ?? [])
    .slice()
    .sort(compareMenuOrder)
    .map((m) => buildNode(m, new Set<string>()));

  const hasAccess = topLevelMenus.some((m) => m.view === 1);

  return {
    scope: 'technical',
    modules: {
      ...TECHNICAL_MODULE_META,
      hasAccess,
      menus: topLevelMenus,
    },
  };
}

/**
 * Load active menus and the caller role's active permissions from storage and return
 * the Technical menu-access response.
 */
export async function getTechnicalMenuAccess(
  roleName: string | null | undefined,
): Promise<TechnicalMenuAccessResponse> {
  const normalizedRole =
    typeof roleName === 'string' && roleName.trim() ? roleName.trim() : null;

  const [menuItems, role] = await Promise.all([
    storage.getActiveMenuItems(),
    normalizedRole ? storage.getRoleByName(normalizedRole) : Promise.resolve(undefined),
  ]);

  const permissions = role
    ? await storage.getRoleMenuPermissions(role.ruid)
    : [];

  return buildTechnicalMenuAccessResponse({
    roleName: normalizedRole,
    menuItems,
    permissions,
  });
}

/**
 * Load the Technical menu response for an already-resolved role.
 * The caller must resolve this UUID against active, non-deleted roles first.
 */
export async function getTechnicalMenuAccessForRole(
  roleRuid: string,
  roleName: string,
): Promise<TechnicalMenuAccessResponse> {
  const [menuItems, permissions] = await Promise.all([
    storage.getActiveMenuItems(),
    storage.getRoleMenuPermissions(roleRuid),
  ]);

  return buildTechnicalMenuAccessResponse({
    roleName,
    menuItems,
    permissions,
  });
}

export type PermissionFlag = "canView" | "canCreate" | "canEdit" | "canDelete";

export interface AccessControlTreeNode {
  muid: string;
  name: string;
  displayName: string;
  children: AccessControlTreeNode[];
}

export interface AccessControlPermission {
  menuMuid: string;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export type TriState = boolean | "indeterminate";

const EMPTY_PERMISSION = (menuMuid: string): AccessControlPermission => ({
  menuMuid,
  canView: false,
  canCreate: false,
  canEdit: false,
  canDelete: false,
});

/** Returns [node.muid, ...all nested descendant muids]. */
export function collectSubtreeMuids<T extends AccessControlTreeNode>(node: T): string[] {
  const ids: string[] = [node.muid];
  const walk = (children: AccessControlTreeNode[]) => {
    for (const child of children) {
      ids.push(child.muid);
      if (child.children.length > 0) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return ids;
}

/** Builds a map of muid -> [muid, ...all nested descendant muids] for every node in the tree. */
export function buildSubtreeMuidMap<T extends AccessControlTreeNode>(roots: T[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const walk = (nodes: AccessControlTreeNode[]) => {
    for (const node of nodes) {
      map.set(node.muid, collectSubtreeMuids(node));
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(roots);
  return map;
}

/**
 * Filters a nested menu tree by case-insensitive substring match on displayName or name.
 * - If a parent matches, keeps the parent and all its descendants, and marks the parent for expansion.
 * - If only a child/grandchild matches, keeps the ancestor chain down to the match and marks ancestors for expansion.
 * - If rawQuery is blank, returns the original tree and an empty autoExpandMuids set.
 */
export function filterMenuTree<T extends AccessControlTreeNode>(
  nodes: T[],
  rawQuery: string,
): { filteredTree: T[]; autoExpandMuids: Set<string> } {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return { filteredTree: nodes, autoExpandMuids: new Set() };
  }

  const autoExpandMuids = new Set<string>();

  const filterNode = (node: T): T | null => {
    const selfMatches =
      node.displayName.toLowerCase().includes(query) ||
      node.name.toLowerCase().includes(query);

    if (selfMatches) {
      if (node.children.length > 0) {
        autoExpandMuids.add(node.muid);
      }
      return node;
    }

    if (node.children.length === 0) {
      return null;
    }

    const matchedChildren: AccessControlTreeNode[] = [];
    for (const child of node.children) {
      const filteredChild = filterNode(child as T);
      if (filteredChild) {
        matchedChildren.push(filteredChild);
      }
    }

    if (matchedChildren.length === 0) {
      return null;
    }

    autoExpandMuids.add(node.muid);
    return { ...node, children: matchedChildren };
  };

  const filteredTree: T[] = [];
  for (const root of nodes) {
    const kept = filterNode(root);
    if (kept) {
      filteredTree.push(kept);
    }
  }

  return { filteredTree, autoExpandMuids };
}

/**
 * Applies a single permission flag to all muids in targetMuids, preserving all other entries in
 * effectivePermissions (so filtered-out menus are never dropped) and respecting view-only menus.
 */
export function applyPermissionFlagToSubtree(
  effectivePermissions: Record<string, AccessControlPermission>,
  targetMuids: readonly string[],
  field: PermissionFlag,
  value: boolean,
  viewOnlyMuids: ReadonlySet<string>,
): Record<string, AccessControlPermission> {
  const next: Record<string, AccessControlPermission> = { ...effectivePermissions };
  for (const muid of targetMuids) {
    const current = next[muid] ?? EMPTY_PERMISSION(muid);
    if (field !== "canView" && viewOnlyMuids.has(muid)) {
      next[muid] = {
        ...current,
        menuMuid: muid,
        canCreate: false,
        canEdit: false,
        canDelete: false,
      };
    } else {
      next[muid] = {
        ...current,
        menuMuid: muid,
        [field]: value,
      };
    }
  }
  return next;
}

/**
 * Applies Select All (checked/unchecked) to all muids in targetMuids, preserving all other entries
 * in effectivePermissions and keeping Create/Edit/Delete false on view-only menus.
 */
export function applySelectAllToSubtree(
  effectivePermissions: Record<string, AccessControlPermission>,
  targetMuids: readonly string[],
  checked: boolean,
  viewOnlyMuids: ReadonlySet<string>,
): Record<string, AccessControlPermission> {
  const next: Record<string, AccessControlPermission> = { ...effectivePermissions };
  for (const muid of targetMuids) {
    const viewOnly = viewOnlyMuids.has(muid);
    next[muid] = {
      menuMuid: muid,
      canView: checked,
      canCreate: viewOnly ? false : checked,
      canEdit: viewOnly ? false : checked,
      canDelete: viewOnly ? false : checked,
    };
  }
  return next;
}

/** Computes checked / indeterminate / false for Select All across a node and its descendants. */
export function getSubtreeSelectAllState(
  targetMuids: readonly string[],
  effectivePermissions: Record<string, AccessControlPermission>,
  viewOnlyMuids: ReadonlySet<string>,
): TriState {
  let totalSlots = 0;
  let checkedSlots = 0;

  for (const muid of targetMuids) {
    const p = effectivePermissions[muid];
    const viewOnly = viewOnlyMuids.has(muid);
    if (viewOnly) {
      totalSlots += 1;
      if (p?.canView) checkedSlots += 1;
    } else {
      totalSlots += 4;
      if (p?.canView) checkedSlots += 1;
      if (p?.canCreate) checkedSlots += 1;
      if (p?.canEdit) checkedSlots += 1;
      if (p?.canDelete) checkedSlots += 1;
    }
  }

  if (totalSlots === 0 || checkedSlots === 0) return false;
  if (checkedSlots === totalSlots) return true;
  return "indeterminate";
}

/** Computes checked / indeterminate / false for a single permission column across a node and its descendants. */
export function getSubtreeFieldState(
  targetMuids: readonly string[],
  field: PermissionFlag,
  effectivePermissions: Record<string, AccessControlPermission>,
  viewOnlyMuids: ReadonlySet<string>,
): TriState {
  let applicableCount = 0;
  let checkedCount = 0;

  for (const muid of targetMuids) {
    if (field !== "canView" && viewOnlyMuids.has(muid)) continue;
    applicableCount += 1;
    if (effectivePermissions[muid]?.[field]) {
      checkedCount += 1;
    }
  }

  if (applicableCount === 0 || checkedCount === 0) return false;
  if (checkedCount === applicableCount) return true;
  return "indeterminate";
}

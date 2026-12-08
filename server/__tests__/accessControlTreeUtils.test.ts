import { describe, it, expect } from "vitest";
import {
  applyPermissionFlagToSubtree,
  applySelectAllToSubtree,
  buildSubtreeMuidMap,
  collectSubtreeMuids,
  filterMenuTree,
  getSubtreeFieldState,
  getSubtreeSelectAllState,
  type AccessControlPermission,
  type AccessControlTreeNode,
} from "@/pages/admin/accessControlTreeUtils";

const sampleTree: AccessControlTreeNode[] = [
  {
    muid: "m-pms",
    name: "pms",
    displayName: "PMS",
    children: [
      { muid: "m-pms-dash", name: "pms-dashboard", displayName: "Dashboard", children: [] },
      {
        muid: "m-pms-stores",
        name: "pms-stores",
        displayName: "Stores",
        children: [
          { muid: "m-stores-stores", name: "pms-stores-stores", displayName: "Stores", children: [] },
          { muid: "m-stores-lubes", name: "pms-stores-lubes", displayName: "Lubes", children: [] },
          { muid: "m-stores-chem", name: "pms-stores-chemicals", displayName: "Chemicals", children: [] },
          { muid: "m-stores-others", name: "pms-stores-others", displayName: "Others", children: [] },
        ],
      },
    ],
  },
  {
    muid: "m-defects",
    name: "defects",
    displayName: "Defects",
    children: [
      { muid: "m-defects-log", name: "defects-active", displayName: "Defect Log", children: [] },
      { muid: "m-defects-coc", name: "defects-coc", displayName: "CoC", children: [] },
    ],
  },
  {
    muid: "m-purchasing",
    name: "purchasing",
    displayName: "Purchasing",
    children: [],
  },
];

const perm = (
  menuMuid: string,
  flags: Partial<AccessControlPermission> = {},
): AccessControlPermission => ({
  menuMuid,
  canView: false,
  canCreate: false,
  canEdit: false,
  canDelete: false,
  ...flags,
});

describe("accessControlTreeUtils — search filtering", () => {
  it("returns original tree and no auto-expanded nodes when query is blank", () => {
    const { filteredTree, autoExpandMuids } = filterMenuTree(sampleTree, "   ");
    expect(filteredTree).toBe(sampleTree);
    expect(autoExpandMuids.size).toBe(0);
  });

  it("keeps ancestor chain and auto-expands ancestors when a grandchild matches", () => {
    const { filteredTree, autoExpandMuids } = filterMenuTree(sampleTree, "lubes");
    expect(filteredTree).toHaveLength(1);
    expect(filteredTree[0].muid).toBe("m-pms");
    expect(filteredTree[0].children).toHaveLength(1);
    expect(filteredTree[0].children[0].muid).toBe("m-pms-stores");
    expect(filteredTree[0].children[0].children.map((c) => c.muid)).toEqual(["m-stores-lubes"]);
    expect([...autoExpandMuids].sort()).toEqual(["m-pms", "m-pms-stores"]);
  });

  it("keeps all descendants when a parent matches and auto-expands it", () => {
    const { filteredTree, autoExpandMuids } = filterMenuTree(sampleTree, "Stores");
    expect(filteredTree).toHaveLength(1);
    expect(filteredTree[0].muid).toBe("m-pms");
    expect(filteredTree[0].children).toHaveLength(1);
    const storesNode = filteredTree[0].children[0];
    expect(storesNode.muid).toBe("m-pms-stores");
    expect(storesNode.children.map((c) => c.muid)).toEqual([
      "m-stores-stores",
      "m-stores-lubes",
      "m-stores-chem",
      "m-stores-others",
    ]);
    expect([...autoExpandMuids].sort()).toEqual(["m-pms", "m-pms-stores"]);
  });

  it("returns empty tree when nothing matches", () => {
    const { filteredTree, autoExpandMuids } = filterMenuTree(sampleTree, "nonexistent-menu");
    expect(filteredTree).toEqual([]);
    expect(autoExpandMuids.size).toBe(0);
  });
});

describe("accessControlTreeUtils — 3-level recursive parent-to-child selection", () => {
  const subtreeMap = buildSubtreeMuidMap(sampleTree);

  it("collects self, children, and grandchildren recursively", () => {
    expect(collectSubtreeMuids(sampleTree[0])).toEqual([
      "m-pms",
      "m-pms-dash",
      "m-pms-stores",
      "m-stores-stores",
      "m-stores-lubes",
      "m-stores-chem",
      "m-stores-others",
    ]);
    expect(subtreeMap.get("m-pms-stores")).toEqual([
      "m-pms-stores",
      "m-stores-stores",
      "m-stores-lubes",
      "m-stores-chem",
      "m-stores-others",
    ]);
  });

  it("cascades Select All across 3 levels while preserving untouched menus outside the subtree", () => {
    const initial: Record<string, AccessControlPermission> = {
      "m-defects-log": perm("m-defects-log", { canView: true, canEdit: true }),
    };
    const pmsMuids = subtreeMap.get("m-pms")!;
    const afterCheck = applySelectAllToSubtree(initial, pmsMuids, true, new Set(["m-purchasing"]));

    for (const muid of pmsMuids) {
      expect(afterCheck[muid]).toEqual({
        menuMuid: muid,
        canView: true,
        canCreate: true,
        canEdit: true,
        canDelete: true,
      });
    }
    // Untouched menu (for example, hidden by an active search filter) is preserved intact.
    expect(afterCheck["m-defects-log"]).toEqual(initial["m-defects-log"]);

    const afterUncheck = applySelectAllToSubtree(afterCheck, pmsMuids, false, new Set(["m-purchasing"]));
    for (const muid of pmsMuids) {
      expect(afterUncheck[muid]).toEqual(perm(muid));
    }
    expect(afterUncheck["m-defects-log"]).toEqual(initial["m-defects-log"]);
  });

  it("cascades an individual permission column across 3 levels without changing other columns", () => {
    const initial: Record<string, AccessControlPermission> = {
      "m-pms-dash": perm("m-pms-dash", { canView: true }),
      "m-stores-lubes": perm("m-stores-lubes", { canView: true, canDelete: true }),
    };
    const pmsMuids = subtreeMap.get("m-pms")!;
    const updated = applyPermissionFlagToSubtree(initial, pmsMuids, "canEdit", true, new Set());

    for (const muid of pmsMuids) {
      expect(updated[muid].canEdit).toBe(true);
    }
    expect(updated["m-pms-dash"].canView).toBe(true);
    expect(updated["m-stores-lubes"].canDelete).toBe(true);
    expect(updated["m-stores-lubes"].canCreate).toBe(false);
  });

  it("never grants Create, Edit, or Delete to view-only menus during cascading toggles", () => {
    const viewOnly = new Set(["m-purchasing"]);
    const targets = ["m-pms", "m-purchasing"];

    const afterSelectAll = applySelectAllToSubtree({}, targets, true, viewOnly);
    expect(afterSelectAll["m-purchasing"]).toEqual(perm("m-purchasing", { canView: true }));
    expect(afterSelectAll["m-pms"]).toEqual(
      perm("m-pms", { canView: true, canCreate: true, canEdit: true, canDelete: true }),
    );

    const afterEdit = applyPermissionFlagToSubtree(afterSelectAll, targets, "canEdit", true, viewOnly);
    expect(afterEdit["m-purchasing"]).toEqual(perm("m-purchasing", { canView: true }));
  });
});

describe("accessControlTreeUtils — parent tri-state checkbox computation", () => {
  const subtreeMap = buildSubtreeMuidMap(sampleTree);
  const storesMuids = subtreeMap.get("m-pms-stores")!;

  it("reports false, indeterminate, and true for parent Select All", () => {
    expect(getSubtreeSelectAllState(storesMuids, {}, new Set())).toBe(false);

    const partial = applySelectAllToSubtree({}, ["m-stores-lubes"], true, new Set());
    expect(getSubtreeSelectAllState(storesMuids, partial, new Set())).toBe("indeterminate");

    const full = applySelectAllToSubtree({}, storesMuids, true, new Set());
    expect(getSubtreeSelectAllState(storesMuids, full, new Set())).toBe(true);
  });

  it("reports false, indeterminate, and true for parent individual column checkboxes", () => {
    expect(getSubtreeFieldState(storesMuids, "canView", {}, new Set())).toBe(false);

    const partial: Record<string, AccessControlPermission> = {
      "m-stores-lubes": perm("m-stores-lubes", { canView: true }),
    };
    expect(getSubtreeFieldState(storesMuids, "canView", partial, new Set())).toBe("indeterminate");
    expect(getSubtreeFieldState(storesMuids, "canEdit", partial, new Set())).toBe(false);

    const fullView = applyPermissionFlagToSubtree({}, storesMuids, "canView", true, new Set());
    expect(getSubtreeFieldState(storesMuids, "canView", fullView, new Set())).toBe(true);
  });
});

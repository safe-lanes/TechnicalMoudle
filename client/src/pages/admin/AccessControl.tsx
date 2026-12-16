import { useState, useMemo, useCallback, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Loader2, Save, ChevronRight, ChevronDown, ShieldCheck, ShoppingCart, MonitorCog, Lock, Search, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/contexts/AuthContext";
import { useSyncInstanceInfo } from "@/hooks/useSyncInstanceInfo";
import { isViewOnlyMenuName } from "@shared/accessControlPolicy";
import {
  applyPermissionFlagToSubtree,
  applySelectAllToSubtree,
  buildSubtreeMuidMap,
  filterMenuTree,
  getSubtreeFieldState,
  getSubtreeSelectAllState,
  type PermissionFlag,
} from "./accessControlTreeUtils";

interface Role {
  id: number;
  ruid: string;
  assignedRole: string;
  roletype: string;
  isActive: boolean;
  sortOrder: number | null;
}

interface MenuItem {
  id: number;
  muid: string;
  name: string;
  displayName: string;
  route: string | null;
  parentMenu: string | null;
  isActive: boolean;
  sortOrder: number | null;
}

interface MenuTreeNode extends MenuItem {
  children: MenuTreeNode[];
}

interface Permission {
  menuMuid: string;
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

export default function AccessControl() {
  const [selectedRoleRuid, setSelectedRoleRuid] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<Record<string, Permission>>({});
  const [expandedParents, setExpandedParents] = useState<Set<string>>(new Set());
  const [menuSearch, setMenuSearch] = useState("");
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(new Set());
  const [isDirty, setIsDirty] = useState(false);
  const { toast } = useToast();

  const rolesQuery = useQuery<Role[]>({
    queryKey: ['/technical/api/admin/roles'],
  });

  const menuItemsQuery = useQuery<MenuItem[]>({
    queryKey: ['/technical/api/admin/menu-items'],
  });

  const permissionsQuery = useQuery<any[]>({
    queryKey: ['/technical/api/admin/access-control', selectedRoleRuid],
    queryFn: async () => {
      const res = await fetch(`/technical/api/admin/access-control/${selectedRoleRuid}`);
      if (!res.ok) throw new Error('Failed to fetch permissions');
      return res.json();
    },
    enabled: !!selectedRoleRuid,
  });

  const menuTree = useMemo((): MenuTreeNode[] => {
    if (!menuItemsQuery.data) return [];
    const items = menuItemsQuery.data.filter((i) => i.name !== "admin-access-control");
    const buildChildren = (parentMuid: string): MenuTreeNode[] =>
      items
        .filter((i) => i.parentMenu === parentMuid)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        .map((item) => ({ ...item, children: buildChildren(item.muid) }));
    return items
      .filter((i) => !i.parentMenu)
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((parent) => ({ ...parent, children: buildChildren(parent.muid) }));
  }, [menuItemsQuery.data]);

  // Map each menu muid to [self, ...all nested descendant muids] on the full tree.
  const subtreeMuidsByMuid = useMemo(() => buildSubtreeMuidMap(menuTree), [menuTree]);

  const isSearching = menuSearch.trim().length > 0;
  const { filteredTree: displayedMenuTree, autoExpandMuids } = useMemo(
    () => filterMenuTree(menuTree, menuSearch),
    [menuTree, menuSearch],
  );

  // View-only menus (Purchasing, My Files): only the View permission can be granted.
  const viewOnlyMuids = useMemo(
    () => new Set((menuItemsQuery.data ?? []).filter((i) => isViewOnlyMenuName(i.name)).map((i) => i.muid)),
    [menuItemsQuery.data]
  );

  const loadPermissions = useCallback(
    (roleRuid: string) => {
      setSelectedRoleRuid(roleRuid);
      setIsDirty(false);
    },
    []
  );

  const handleMenuSearchChange = (value: string) => {
    setMenuSearch(value);
    setSearchCollapsed(new Set());
  };

  const prevPermissionsData = useMemo(() => {
    if (!permissionsQuery.data || !selectedRoleRuid) return null;
    const map: Record<string, Permission> = {};
    for (const p of permissionsQuery.data) {
      map[p.menuMuid] = {
        menuMuid: p.menuMuid,
        canView: p.canView ?? false,
        canCreate: p.canCreate ?? false,
        canEdit: p.canEdit ?? false,
        canDelete: p.canDelete ?? false,
      };
    }
    return map;
  }, [permissionsQuery.data, selectedRoleRuid]);

  const effectivePermissions = useMemo(() => {
    if (isDirty) return permissions;
    return prevPermissionsData ?? {};
  }, [isDirty, permissions, prevPermissionsData]);

  const getPermission = (muid: string): Permission => {
    return effectivePermissions[muid] ?? {
      menuMuid: muid,
      canView: false,
      canCreate: false,
      canEdit: false,
      canDelete: false,
    };
  };

  const updatePermission = (muid: string, field: PermissionFlag, value: boolean, _menuName?: string) => {
    const targetMuids = subtreeMuidsByMuid.get(muid) ?? [muid];
    const newPerms = applyPermissionFlagToSubtree(
      effectivePermissions,
      targetMuids,
      field,
      value,
      viewOnlyMuids,
    );
    setPermissions(newPerms);
    setIsDirty(true);
  };

  const toggleSelectAll = (muid: string, checked: boolean, _menuName?: string) => {
    const targetMuids = subtreeMuidsByMuid.get(muid) ?? [muid];
    const newPerms = applySelectAllToSubtree(
      effectivePermissions,
      targetMuids,
      checked,
      viewOnlyMuids,
    );
    setPermissions(newPerms);
    setIsDirty(true);
  };

  const isAllChecked = (muid: string): boolean => {
    const p = getPermission(muid);
    if (viewOnlyMuids.has(muid)) return p.canView;
    return p.canView && p.canCreate && p.canEdit && p.canDelete;
  };

  const getRowSelectAllState = (muid: string): boolean | "indeterminate" => {
    const targetMuids = subtreeMuidsByMuid.get(muid) ?? [muid];
    if (targetMuids.length === 1) {
      if (isAllChecked(muid)) return true;
      const p = getPermission(muid);
      return p.canView || p.canCreate || p.canEdit || p.canDelete ? "indeterminate" : false;
    }
    return getSubtreeSelectAllState(targetMuids, effectivePermissions, viewOnlyMuids);
  };

  const getRowFieldState = (muid: string, field: PermissionFlag): boolean | "indeterminate" => {
    const targetMuids = subtreeMuidsByMuid.get(muid) ?? [muid];
    return getSubtreeFieldState(targetMuids, field, effectivePermissions, viewOnlyMuids);
  };

  // All menu ids in the tree (parents + all nested descendants).
  const allMenuMuids = useMemo(() => {
    const ids: string[] = [];
    const walk = (nodes: MenuTreeNode[]) => {
      for (const node of nodes) {
        ids.push(node.muid);
        walk(node.children);
      }
    };
    walk(menuTree);
    return ids;
  }, [menuTree]);

  const toggleGlobalSelectAll = (checked: boolean) => {
    const newPerms = { ...effectivePermissions };
    for (const muid of allMenuMuids) {
      const viewOnly = viewOnlyMuids.has(muid);
      newPerms[muid] = {
        menuMuid: muid,
        canView: checked,
        canCreate: viewOnly ? false : checked,
        canEdit: viewOnly ? false : checked,
        canDelete: viewOnly ? false : checked,
      };
    }
    setPermissions(newPerms);
    setIsDirty(true);
  };

  const globalCheckState: boolean | "indeterminate" = useMemo(() => {
    if (allMenuMuids.length === 0) return false;
    let checkedCount = 0;
    let anyChecked = false;
    for (const muid of allMenuMuids) {
      const p = effectivePermissions[muid];
      if (!p) continue;
      if (p.canView || p.canCreate || p.canEdit || p.canDelete) anyChecked = true;
      const full = viewOnlyMuids.has(muid) ? p.canView : p.canView && p.canCreate && p.canEdit && p.canDelete;
      if (full) checkedCount++;
    }
    if (checkedCount === allMenuMuids.length) return true;
    return anyChecked ? "indeterminate" : false;
  }, [allMenuMuids, effectivePermissions, viewOnlyMuids]);

  const toggleExpand = (muid: string) => {
    if (isSearching && autoExpandMuids.has(muid)) {
      setSearchCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(muid)) next.delete(muid);
        else next.add(muid);
        return next;
      });
      return;
    }
    setExpandedParents((prev) => {
      const next = new Set(prev);
      if (next.has(muid)) next.delete(muid);
      else next.add(muid);
      return next;
    });
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRoleRuid) throw new Error("No role selected");
      const permsArray = Object.values(effectivePermissions)
        .map((p) => (viewOnlyMuids.has(p.menuMuid) ? { ...p, canCreate: false, canEdit: false, canDelete: false } : p))
        .filter((p) => p.canView || p.canCreate || p.canEdit || p.canDelete);
      const res = await apiRequest("PUT", `/technical/api/admin/access-control/${selectedRoleRuid}`, {
        permissions: permsArray,
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/technical/api/admin/access-control', selectedRoleRuid] });
      setIsDirty(false);
      toast({ title: "Permissions saved successfully" });
    },
    onError: (error: Error) => {
      toast({ variant: "destructive", title: "Failed to save permissions", description: error.message });
    },
  });

  const selectedRole = rolesQuery.data?.find((r) => r.ruid === selectedRoleRuid);

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="access-control-page">
      <div className="flex-shrink-0 mb-4">
        <div className="flex items-center gap-3">
          <ShieldCheck className="h-7 w-7 text-blue-600" />
          <h1 className="text-2xl font-bold text-gray-900" data-testid="text-page-title">Access Control</h1>
        </div>
        <p className="text-sm text-gray-500 mt-1">Manage role-based menu permissions</p>
      </div>

      <ShipskartRoleMappingCard roles={rolesQuery.data ?? []} />
      <RoleViewModeMappingCard />

      <div className="flex-1 flex gap-4 min-h-0">
        <div className="w-64 flex-shrink-0 bg-white rounded-lg border border-gray-200 flex flex-col" data-testid="roles-panel">
          <div className="px-4 py-3 border-b border-gray-200">
            <h2 className="text-sm font-semibold text-gray-700">Roles</h2>
          </div>
          <ScrollArea className="flex-1">
            {rolesQuery.isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
              </div>
            ) : (
              <div className="p-2">
                {rolesQuery.data?.map((role) => (
                  <button
                    key={role.ruid}
                    onClick={() => loadPermissions(role.ruid)}
                    className={cn(
                      "w-full text-left px-3 py-2 rounded-md text-sm transition-colors",
                      selectedRoleRuid === role.ruid
                        ? "bg-blue-50 text-blue-700 font-medium"
                        : "text-gray-700 hover:bg-gray-50"
                    )}
                    data-testid={`role-item-${role.ruid}`}
                  >
                    {role.assignedRole}
                  </button>
                ))}
              </div>
            )}
          </ScrollArea>
        </div>

        <div className="flex-1 bg-white rounded-lg border border-gray-200 flex flex-col min-w-0" data-testid="permissions-panel">
          {!selectedRoleRuid ? (
            <div className="flex-1 flex items-center justify-center text-gray-400" data-testid="no-role-selected">
              <p>Select a role to manage permissions</p>
            </div>
          ) : permissionsQuery.isLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
            </div>
          ) : (
            <>
              <div className="px-4 py-3 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-gray-700">
                  Permissions for: <span className="text-blue-600">{selectedRole?.assignedRole}</span>
                </h2>
                <div className="flex items-center gap-4">
                  <div className="relative w-64">
                    <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      type="text"
                      value={menuSearch}
                      onChange={(e) => handleMenuSearchChange(e.target.value)}
                      placeholder="Search menu items..."
                      aria-label="Search menu items"
                      className="h-8 pl-9 pr-8 bg-white border-gray-300 text-sm text-gray-700 placeholder:text-gray-500 shadow-sm"
                      data-testid="input-menu-search"
                    />
                    {menuSearch && (
                      <button
                        type="button"
                        onClick={() => handleMenuSearchChange("")}
                        aria-label="Clear menu search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                        data-testid="btn-clear-menu-search"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-gray-600 uppercase whitespace-nowrap">
                    <span>Select All</span>
                    <Checkbox
                      checked={globalCheckState}
                      onCheckedChange={(checked) => toggleGlobalSelectAll(checked === true)}
                      aria-label="Select all permissions for all menu items"
                      data-testid="checkbox-global-select-all"
                    />
                  </label>
                </div>
              </div>

              <div className="px-4 py-2 border-b border-gray-100 bg-gray-50">
                <div className="grid grid-cols-[1fr_80px_80px_80px_80px_80px] gap-1 text-xs font-medium text-gray-500 uppercase">
                  <div>Menu Item</div>
                  <div className="text-center">Select All</div>
                  <div className="text-center">View</div>
                  <div className="text-center">Create</div>
                  <div className="text-center">Edit</div>
                  <div className="text-center">Delete</div>
                </div>
              </div>

              <ScrollArea className="flex-1">
                {displayedMenuTree.length === 0 && isSearching ? (
                  <div
                    className="flex flex-col items-center justify-center py-12 text-center text-sm text-gray-500 gap-2"
                    data-testid="empty-menu-search"
                  >
                    <p>No matching menu items for "{menuSearch.trim()}".</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleMenuSearchChange("")}
                      data-testid="btn-empty-clear-menu-search"
                    >
                      Clear search
                    </Button>
                  </div>
                ) : (
                <div className="divide-y divide-gray-100">
                  {displayedMenuTree.map((parent) => {
                    const renderNode = (node: MenuTreeNode, depth: number) => {
                      const hasChildren = node.children.length > 0;
                      const isExpanded = isSearching
                        ? autoExpandMuids.has(node.muid)
                          ? !searchCollapsed.has(node.muid)
                          : expandedParents.has(node.muid)
                        : expandedParents.has(node.muid);
                      const isRoot = depth === 0;
                      const paddingLeft = depth === 0 ? undefined : `${2.5 + depth * 1.5}rem`;

                      return (
                        <div key={node.muid} data-testid={`menu-${isRoot ? "group" : "child"}-${node.name}`}>
                          <div
                            className={cn(
                              "grid grid-cols-[1fr_80px_80px_80px_80px_80px] gap-1 items-center px-4 py-2",
                              isRoot && "py-2.5 bg-gray-50 hover:bg-gray-100",
                              !isRoot && "hover:bg-blue-50/30",
                              hasChildren && "cursor-pointer"
                            )}
                            style={paddingLeft ? { paddingLeft } : undefined}
                            onClick={hasChildren ? () => toggleExpand(node.muid) : undefined}
                            data-testid={`menu-parent-${node.name}`}
                          >
                            <div className={cn(
                              "flex items-center gap-2 text-sm",
                              isRoot ? "font-medium text-gray-800" : "text-gray-600"
                            )}>
                              {hasChildren ? (
                                isExpanded ? (
                                  <ChevronDown className="h-4 w-4 text-gray-400" />
                                ) : (
                                  <ChevronRight className="h-4 w-4 text-gray-400" />
                                )
                              ) : (
                                <span className="w-4" />
                              )}
                              {node.displayName}
                            </div>
                            <div className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                              <Checkbox
                                checked={getRowSelectAllState(node.muid)}
                                onCheckedChange={(checked) => toggleSelectAll(node.muid, checked === true, node.name)}
                                data-testid={`checkbox-selectall-${node.name}`}
                              />
                            </div>
                            {(["canView", "canCreate", "canEdit", "canDelete"] as const).map((field) => {
                              if (field !== "canView" && viewOnlyMuids.has(node.muid)) {
                                // View-only menu: Create/Edit/Delete are not controlled by Technical.
                                return <div key={field} data-testid={`checkbox-${field}-${node.name}-na`} />;
                              }
                              return (
                                <div
                                  key={field}
                                  className="flex justify-center"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <Checkbox
                                    checked={getRowFieldState(node.muid, field)}
                                    onCheckedChange={(checked) => updatePermission(node.muid, field, checked === true, node.name)}
                                    data-testid={`checkbox-${field}-${node.name}`}
                                    className=""
                                  />
                                </div>
                              );
                            })}
                          </div>
                          {hasChildren && isExpanded && node.children.map((child) => renderNode(child, depth + 1))}
                        </div>
                      );
                    };
                    return renderNode(parent, 0);
                  })}
                </div>
                )}
              </ScrollArea>

              <div className="px-4 py-3 border-t border-gray-200 flex justify-end">
                <Button
                  onClick={() => saveMutation.mutate()}
                  disabled={saveMutation.isPending || !isDirty}
                  className="bg-blue-600 hover:bg-blue-700"
                  data-testid="btn-save-permissions"
                >
                  {saveMutation.isPending ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    <>
                      <Save className="mr-2 h-4 w-4" />
                      Save Changes
                    </>
                  )}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Shipskart Role Mapping (Purchasing SSO) ─────────────────────────────────
// UI-configurable, MANY-TO-ONE: several SAIL roles may map to the same Shipskart
// role. The dropdown options come from GET /shipskart/role-mappings.availableRoles —
// the single role-source seam, which now returns the tenant's LIVE Shipskart roles
// (fetched from their get-all-roles API) — NEVER hardcode the list here. A saved row
// whose role is not in that live list comes back flagged `stale` and is shown as
// "needs remapping": those users are blocked from Purchasing until it is fixed. Unmapped roles are BLOCKED from Purchasing with the
// existing "not available for your role" panel (block-not-default by design).
// Visible/editable only for Sail Admin / Super Admin (backend re-checks on PUT).

const UNMAPPED = "__unmapped__";

interface RoleMappingData {
  availableRoles: string[];
  mappings: Array<{ sailRole: string; shipskartRole: string; stale?: boolean }>;
  staleCount?: number;
}

// ── Role → View-Mode Mapping (Task #324) ────────────────────────────────────
// UI-configurable, DB-driven replacement for the hardcoded role→view-mode logic.
// Rows/options come from GET /admin/role-view-mappings. Unmap = block-not-default:
// unmapped roles cannot enter the app until an admin maps them. The Office/Sail
// Admin row is LOCKED (hardcoded bypass; backend rejects edits). Shore-only —
// hidden on ships (mappings arrive via sync), same gating as the Shipskart card.

interface RoleViewMappingData {
  availableModes: Array<{ code: string; displayName: string }>;
  mappings: Array<{ roleRuid: string; roleName: string; roletype: string; viewModeCode: string | null }>;
}

function RoleViewModeMappingCard() {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  const { isShore } = useSyncInstanceInfo();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);

  const canEdit = isShore && hasRole(["Sail Admin", "Super Admin"] as any);

  const mappingQuery = useQuery<RoleViewMappingData>({
    queryKey: ["/technical/api/admin/role-view-mappings"],
    enabled: canEdit && open,
  });

  useEffect(() => {
    if (!mappingQuery.data || dirty) return;
    const next: Record<string, string> = {};
    for (const m of mappingQuery.data.mappings) next[m.roleRuid] = m.viewModeCode ?? UNMAPPED;
    setDraft(next);
  }, [mappingQuery.data, dirty]);

  const rows = mappingQuery.data?.mappings ?? [];
  const modes = mappingQuery.data?.availableModes ?? [];
  const isLockedSailAdmin = (r: { roleName: string; roletype: string }) =>
    r.roletype === "Office" && r.roleName === "Sail Admin";

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Only send CHANGED, editable rows (backend rejects the Sail Admin row).
      const mappings = rows
        .filter((r) => !isLockedSailAdmin(r))
        .filter((r) => (draft[r.roleRuid] ?? UNMAPPED) !== (r.viewModeCode ?? UNMAPPED))
        .map((r) => ({
          roleRuid: r.roleRuid,
          viewModeCode: draft[r.roleRuid] && draft[r.roleRuid] !== UNMAPPED ? draft[r.roleRuid] : null,
        }));
      const res = await apiRequest("PUT", "/technical/api/admin/role-view-mappings", { mappings });
      return res.json();
    },
    onSuccess: () => {
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: ["/technical/api/admin/role-view-mappings"] });
      // Resolve results may have changed for any role — drop all cached resolves.
      queryClient.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey?.[0] === "string" &&
          (q.queryKey[0] as string).startsWith("/technical/api/admin/role-view-mappings/resolve"),
      });
      toast({ title: "Role view-mode mapping saved" });
    },
    onError: (err: any) => {
      toast({ title: "Could not save mapping", description: err?.message, variant: "destructive" });
    },
  });

  if (!canEdit) return null;

  return (
    <div className="flex-shrink-0 mb-4 border border-gray-200 rounded-lg bg-white" data-testid="role-view-mode-mapping-card">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full px-4 py-3 flex items-center gap-2 text-left"
        data-testid="view-mode-mapping-toggle"
      >
        {open ? <ChevronDown className="h-4 w-4 text-gray-500" /> : <ChevronRight className="h-4 w-4 text-gray-500" />}
        <MonitorCog className="h-4 w-4 text-blue-600" />
        <span className="font-semibold text-gray-900">Role View-Mode Mapping</span>
        <span className="text-xs text-gray-500 ml-2">Which app view mode each role gets — unmapped roles are blocked from entry</span>
      </button>

      {open && (
        <div className="px-4 pb-4">
          {mappingQuery.isLoading ? (
            <div className="flex items-center gap-2 text-gray-500 py-4"><Loader2 className="h-4 w-4 animate-spin" /> Loading mapping…</div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 max-h-64 overflow-y-auto pr-2">
                {rows.map((r) => {
                  const locked = isLockedSailAdmin(r);
                  return (
                    <div key={r.roleRuid} className="flex items-center justify-between gap-3 py-1" data-testid={`view-mode-row-${r.roleRuid}`}>
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="text-sm text-gray-900">{r.roleName}</span>
                        <span className="text-xs text-gray-400">{r.roletype}</span>
                        {locked && <Lock className="h-3 w-3 text-gray-400" aria-label="Locked" />}
                      </div>
                      {locked ? (
                        <span className="text-sm text-gray-500 w-44 text-right pr-1" data-testid={`view-mode-locked-${r.roleRuid}`}>Sail Admin (locked)</span>
                      ) : (
                        <Select
                          value={draft[r.roleRuid] ?? UNMAPPED}
                          onValueChange={(v) => { setDraft((d) => ({ ...d, [r.roleRuid]: v })); setDirty(true); }}
                        >
                          <SelectTrigger className="w-44 h-8" data-testid={`view-mode-select-${r.roleRuid}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={UNMAPPED}>— not mapped (blocked) —</SelectItem>
                            {modes.map((m) => (
                              <SelectItem key={m.code} value={m.code}>{m.displayName}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="flex justify-end mt-3">
                <Button
                  size="sm"
                  onClick={() => saveMutation.mutate()}
                  disabled={!dirty || saveMutation.isPending}
                  className="bg-blue-600 hover:bg-blue-700"
                  data-testid="btn-save-view-mode-mapping"
                >
                  {saveMutation.isPending ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving…</>) : (<><Save className="mr-2 h-4 w-4" />Save Mapping</>)}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ShipskartRoleMappingCard({ roles }: { roles: Array<{ assignedRole: string; roletype: string; isActive: boolean }> }) {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  // Shore-only: Shipskart Purchasing needs the shore env config; ships have the table
  // (migration 136) but the feature cannot work there, so hide the card entirely
  // (same gating pattern as the Fleet Sync Overview menu entry in SideMenuBar).
  const { isShore } = useSyncInstanceInfo();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);

  const canEdit = isShore && hasRole(["Sail Admin", "Super Admin"] as any);

  const mappingQuery = useQuery<RoleMappingData>({
    queryKey: ["/technical/api/shipskart/role-mappings"],
    enabled: canEdit && open,
  });

  // Hydrate the draft from the server state whenever fresh data arrives (unless mid-edit).
  useEffect(() => {
    if (!mappingQuery.data || dirty) return;
    const next: Record<string, string> = {};
    for (const m of mappingQuery.data.mappings) next[m.sailRole] = m.shipskartRole;
    setDraft(next);
  }, [mappingQuery.data, dirty]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const mappings = sailRoles.map((r) => ({
        sailRole: r.assignedRole,
        shipskartRole: draft[r.assignedRole] && draft[r.assignedRole] !== UNMAPPED ? draft[r.assignedRole] : null,
      }));
      const res = await apiRequest("PUT", "/technical/api/shipskart/role-mappings", { mappings });
      return res.json();
    },
    onSuccess: () => {
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: ["/technical/api/shipskart/role-mappings"] });
      toast({ title: "Shipskart role mapping saved" });
    },
    onError: (err: any) => {
      toast({ title: "Could not save mapping", description: err?.message, variant: "destructive" });
    },
  });

  const sailRoles = useMemo(
    () => roles.filter((r) => r.isActive).sort((a, b) => a.roletype.localeCompare(b.roletype) || a.assignedRole.localeCompare(b.assignedRole)),
    [roles]
  );

  if (!canEdit) return null;

  const available = mappingQuery.data?.availableRoles ?? [];
  const staleRows = (mappingQuery.data?.mappings ?? []).filter((m) => m.stale);
  // Live role names arrive already formatted (e.g. WAH-KWONG-PUCHASER); only the old
  // lowercase names needed prettifying, so leave anything containing a capital alone.
  const label = (s: string) => (/[A-Z]/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1));

  return (
    <div className="flex-shrink-0 mb-4 border border-gray-200 rounded-lg bg-white" data-testid="shipskart-role-mapping-card">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full px-4 py-3 flex items-center gap-2 text-left"
        data-testid="shipskart-mapping-toggle"
      >
        {open ? <ChevronDown className="h-4 w-4 text-gray-500" /> : <ChevronRight className="h-4 w-4 text-gray-500" />}
        <ShoppingCart className="h-4 w-4 text-blue-600" />
        <span className="font-semibold text-gray-900">Shipskart Role Mapping</span>
        <span className="text-xs text-gray-500 ml-2">Purchasing SSO — which Shipskart role each SAIL role opens (many-to-one allowed)</span>
      </button>

      {open && (
        <div className="px-4 pb-4">
          {mappingQuery.isLoading ? (
            <div className="flex items-center gap-2 text-gray-500 py-4"><Loader2 className="h-4 w-4 animate-spin" /> Loading mapping…</div>
          ) : (
            <>
              {available.length === 0 && (
                <div className="mb-3 px-3 py-2 rounded border border-amber-300 bg-amber-50 text-sm text-amber-800" data-testid="shipskart-roles-unavailable">
                  Shipskart roles could not be loaded, so there is nothing to choose from. Check the
                  Shipskart connection before mapping — saving is blocked until roles are available.
                </div>
              )}
              {staleRows.length > 0 && (
                <div className="mb-3 px-3 py-2 rounded border border-red-300 bg-red-50 text-sm text-red-800" data-testid="shipskart-mapping-stale">
                  {staleRows.length} mapping{staleRows.length > 1 ? "s" : ""} point{staleRows.length > 1 ? "" : "s"} at a
                  Shipskart role this tenant no longer has ({staleRows.map((m) => `${m.sailRole} → ${m.shipskartRole}`).join(", ")}).
                  Users on {staleRows.length > 1 ? "those roles are" : "that role are"} blocked from Purchasing — please remap
                  {staleRows.length > 1 ? " them" : " it"}.
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 max-h-64 overflow-y-auto pr-2">
                {sailRoles.map((r) => (
                  <div key={r.assignedRole} className="flex items-center justify-between gap-3 py-1" data-testid={`mapping-row-${r.assignedRole}`}>
                    <div className="min-w-0">
                      <span className="text-sm text-gray-900">{r.assignedRole}</span>
                      <span className="ml-2 text-xs text-gray-400">{r.roletype}</span>
                    </div>
                    <Select
                      value={draft[r.assignedRole] ?? UNMAPPED}
                      onValueChange={(v) => { setDraft((d) => ({ ...d, [r.assignedRole]: v })); setDirty(true); }}
                    >
                      <SelectTrigger className="w-44 h-8" data-testid={`mapping-select-${r.assignedRole}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={UNMAPPED}>— not mapped —</SelectItem>
                        {available.map((sr) => (
                          <SelectItem key={sr} value={sr}>{label(sr)}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              <div className="flex justify-end mt-3">
                <Button
                  size="sm"
                  onClick={() => saveMutation.mutate()}
                  disabled={!dirty || saveMutation.isPending}
                  className="bg-blue-600 hover:bg-blue-700"
                  data-testid="btn-save-shipskart-mapping"
                >
                  {saveMutation.isPending ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving…</>) : (<><Save className="mr-2 h-4 w-4" />Save Mapping</>)}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

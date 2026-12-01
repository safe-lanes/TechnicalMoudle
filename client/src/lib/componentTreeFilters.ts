export interface ComponentTreeFilterNode {
  name?: string | null;
  code?: string | null;
  critical?: boolean;
  eqptSystemDept?: string | null;
  deptCategory?: string | null;
  department?: string | null;
  isActive?: boolean | null;
  fleetEquipmentCode?: string | null;
  maker?: string | null;
  serialNo?: string | null;
  children?: ComponentTreeFilterNode[];
  [key: string]: unknown;
}

export interface ComponentTreeFilters {
  searchTerm: string;
  criticalFilter: string;
  departmentFilter: string;
  hideInactive: boolean;
}

export function getEffectiveComponentDepartment(node: ComponentTreeFilterNode): string {
  return node.eqptSystemDept || node.deptCategory || node.department || '';
}

export function filterComponentTree<T extends ComponentTreeFilterNode>(
  nodes: T[],
  filters: ComponentTreeFilters,
): T[] {
  const searchLower = filters.searchTerm.toLowerCase();

  const filterNodes = (items: T[]): T[] => {
    const filtered: T[] = [];

    for (const node of items) {
      if (filters.hideInactive && node.isActive === false) continue;

      const filteredChildren = node.children
        ? filterNodes(node.children as T[])
        : [];
      const matchesSearch = !searchLower ||
        String(node.name ?? '').toLowerCase().includes(searchLower) ||
        String(node.code ?? '').toLowerCase().includes(searchLower) ||
        String(node.fleetEquipmentCode ?? '').toLowerCase().includes(searchLower) ||
        String(node.maker ?? '').toLowerCase().includes(searchLower) ||
        String(node.serialNo ?? '').toLowerCase().includes(searchLower);
      const matchesCritical =
        filters.criticalFilter === 'all' ||
        (filters.criticalFilter === 'critical' && node.critical === true) ||
        (filters.criticalFilter === 'non-critical' && node.critical !== true);
      const matchesDepartment =
        filters.departmentFilter === 'all' ||
        getEffectiveComponentDepartment(node) === filters.departmentFilter;

      if ((matchesSearch && matchesCritical && matchesDepartment) || filteredChildren.length > 0) {
        filtered.push({
          ...node,
          children: filteredChildren,
        });
      }
    }

    return filtered;
  };

  return filterNodes(nodes);
}

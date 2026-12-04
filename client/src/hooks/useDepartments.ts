import { useQuery } from "@tanstack/react-query";

interface MasterListItem {
  id: number;
  listType: string;
  listKey: string;
  listValue: string;
  displayOrder: number;
  isActive: boolean;
}

export interface DepartmentOption {
  value: string;
  label: string;
}

export interface DepartmentSelectOption extends DepartmentOption {
  currentOnly?: boolean;
}

export const EMPTY_DEPARTMENT_SELECTION = "__department_empty__";

const ACTIVE_DEPARTMENT_PREFIX = "__department_key__:";
const CURRENT_DEPARTMENT_PREFIX = "__department_current__:";

export function getActiveDepartmentOptions(departments: MasterListItem[] = []): DepartmentOption[] {
  return departments
    .filter(department => department.isActive)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(department => ({
      value: department.listKey,
      label: department.listValue,
    }));
}

export function includeCurrentDepartmentOption(
  options: DepartmentOption[],
  currentValue: string,
): DepartmentSelectOption[] {
  if (!currentValue || options.some(option => option.value === currentValue)) {
    return options;
  }

  return [{ value: currentValue, label: currentValue, currentOnly: true }, ...options];
}

export function getDepartmentSelectionValue(
  currentValue: string,
  options: DepartmentOption[],
): string {
  if (!currentValue) return EMPTY_DEPARTMENT_SELECTION;
  return options.some(option => option.value === currentValue)
    ? `${ACTIVE_DEPARTMENT_PREFIX}${currentValue}`
    : `${CURRENT_DEPARTMENT_PREFIX}${currentValue}`;
}

export function getDepartmentItemSelectionValue(option: DepartmentSelectOption): string {
  return option.currentOnly
    ? `${CURRENT_DEPARTMENT_PREFIX}${option.value}`
    : `${ACTIVE_DEPARTMENT_PREFIX}${option.value}`;
}

export function getDepartmentValueFromSelection(
  selection: string,
  options: DepartmentOption[],
): string | undefined {
  if (selection === EMPTY_DEPARTMENT_SELECTION) return "";
  if (!selection.startsWith(ACTIVE_DEPARTMENT_PREFIX)) return undefined;

  const value = selection.slice(ACTIVE_DEPARTMENT_PREFIX.length);
  return options.some(option => option.value === value) ? value : undefined;
}

export function getDepartmentListMessage(
  options: DepartmentOption[],
  isLoading: boolean,
  error: unknown,
): string | null {
  if (isLoading) return "Loading departments...";
  if (error) return "Departments unavailable";
  if (options.length === 0) return "No active departments";
  return null;
}

export function useDepartments(enabled = true) {
  return useQuery<MasterListItem[]>({
    queryKey: ['/technical/api/fleet/master-lists', { listType: 'department' }],
    queryFn: async () => {
      const res = await fetch('/technical/api/fleet/master-lists?listType=department');
      if (!res.ok) throw new Error('Failed to fetch departments');
      return res.json();
    },
    enabled,
  });
}

export function useDepartmentOptions(enabled = true) {
  const { data: departments = [], isLoading, error } = useDepartments(enabled);

  const options = getActiveDepartmentOptions(departments);

  return { options, isLoading, error, departments };
}

export function useMasterList(
  listType: string,
  options: { refetchOnMount?: boolean | "always" } = {},
) {
  return useQuery<MasterListItem[]>({
    queryKey: ['/technical/api/fleet/master-lists', { listType }],
    queryFn: async () => {
      const res = await fetch(`/technical/api/fleet/master-lists?listType=${listType}`);
      if (!res.ok) throw new Error(`Failed to fetch ${listType} list`);
      return res.json();
    },
    ...options,
  });
}

export function useMasterListOptions(listType: string) {
  const { data: items = [], isLoading, error } = useMasterList(listType);
  
  const options = items
    .filter(d => d.isActive)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map(d => ({
      value: d.listKey,
      label: d.listValue
    }));
  
  return { options, isLoading, error, items };
}

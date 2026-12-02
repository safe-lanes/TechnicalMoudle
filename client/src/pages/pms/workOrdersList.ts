import {
  computeWorkOrderTabCounts,
  filterAndSortWorkOrders,
  getDisplayedWorkOrderDueDate,
  type FilterableWorkOrder,
  type WorkOrderApprovalTierCounts,
  type WorkOrderFilterParams,
  type WorkOrderSortDir,
  type WorkOrderSortField,
} from "@shared/utils/workOrderFilters";
import { parseWorkOrderDate } from "@shared/workOrders/dateParse";
import { workOrderResponseError } from "@/lib/workOrderErrorFeedback";

export interface WorkOrderListRow extends FilterableWorkOrder {
  wouuid: string;
  createdAt?: string | Date | null;
}

// Kept page-local: the shared comparator intentionally retains historical
// behavior for independent consumers. Mirror the approved SQL list/export
// ordering here instead of reintroducing its old mixed-date comparison cycle.
const priority: Record<string, number> = {
  Overdue: 1, "Due (Grace P)": 2, Due: 3, "Due Soon": 4, Planned: 5,
  Postponed: 6, "Pending Approval": 7, Active: 8, Completed: 9, Rejected: 10,
};
const statusOrder: Record<string, number> = {
  Overdue: 0, Due: 1, "Due (Grace P)": 2, Active: 3,
  "Pending Approval": 4, Postponed: 5, Draft: 6, Completed: 7,
};
const collator = new Intl.Collator("en");
const text = (a: string | null | undefined, b: string | null | undefined) =>
  collator.compare(a ?? "", b ?? "");
const dateTime = (value: string | Date | null | undefined) =>
  parseWorkOrderDate(value)?.getTime() ?? 0;

export function compareWorkOrderListDefault(a: WorkOrderListRow, b: WorkOrderListRow): number {
  return (priority[a.computedStatus ?? ""] ?? 99) - (priority[b.computedStatus ?? ""] ?? 99)
    || Number(Boolean(a.dueDate)) - Number(Boolean(b.dueDate))
    || dateTime(a.dueDate) - dateTime(b.dueDate)
    // PostgreSQL DESC puts nulls first.
    || Number(b.createdAt == null) - Number(a.createdAt == null)
    || dateTime(b.createdAt) - dateTime(a.createdAt)
    || (a.wouuid < b.wouuid ? -1 : a.wouuid > b.wouuid ? 1 : 0);
}

function compareDisplayedDates(a: string, b: string): number {
  const ad = parseWorkOrderDate(a), bd = parseWorkOrderDate(b);
  const group = (value: string, valid: Date | null) => value === "" ? 0 : valid ? 1 : 2;
  return group(a, ad) - group(b, bd)
    || (ad && bd ? ad.getTime() - bd.getTime() : !ad && !bd ? text(a, b) : 0);
}

export function compareWorkOrderListRows(
  a: WorkOrderListRow, b: WorkOrderListRow,
  field: WorkOrderSortField | null | undefined, dir: WorkOrderSortDir, tab: string,
): number {
  if (!field) return compareWorkOrderListDefault(a, b);
  let primary = 0;
  switch (field) {
    case "component": primary = text(a.component, b.component); break;
    case "jobTitle": primary = text(a.jobTitle, b.jobTitle); break;
    case "assignedTo": primary = text(a.assignedTo, b.assignedTo); break;
    case "workOrderNo": {
      const number = (row: WorkOrderListRow) =>
        (["Pending Approval", "Completed"].includes(tab) ? row.executionId : "")
        || row.workOrderNo || row.templateCode || "";
      primary = text(number(a), number(b));
      break;
    }
    case "dueDate": {
      const date = (row: WorkOrderListRow) => ["Pending Approval", "Completed"].includes(tab)
        ? row.submittedDate || "" : getDisplayedWorkOrderDueDate(row) || "";
      primary = compareDisplayedDates(date(a), date(b));
      break;
    }
    case "status":
      primary = (statusOrder[a.computedStatus || a.status || ""] ?? 99)
        - (statusOrder[b.computedStatus || b.status || ""] ?? 99);
      break;
    case "dateCompleted": primary = text(a.dateCompleted || "9999", b.dateCompleted || "9999"); break;
    case "plannedDate": primary = text(a.plannedDate || "9999", b.plannedDate || "9999"); break;
    case "postponeUntil": primary = text(a.postponementEndDate || "9999", b.postponementEndDate || "9999"); break;
    case "postponementReason": primary = text(a.postponementReason, b.postponementReason); break;
    case "daysLate": primary = (a.daysLate ?? 0) - (b.daysLate ?? 0); break;
    case "approvalTier": primary = text(a.approvalTier, b.approvalTier); break;
  }
  // Secondary order stays ascending/default even when the primary is descending.
  return (dir === "desc" ? -primary : primary) || compareWorkOrderListDefault(a, b);
}

export function filterWorkOrderList<T extends WorkOrderListRow>(
  rows: T[], params: WorkOrderFilterParams,
): T[] {
  return filterAndSortWorkOrders(rows, { ...params, sortField: null })
    .sort((a, b) => compareWorkOrderListRows(a, b, params.sortField, params.sortDir ?? "asc", params.activeTab ?? "Planned"));
}

export function summarizeWorkOrderList(rows: WorkOrderListRow[]) {
  return {
    statusCounts: computeWorkOrderTabCounts(rows),
    rankOptions: Array.from(new Set(rows.map(row => (row.assignedTo ?? "").trim()).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b)),
  };
}

export function countWorkOrderListTiers<T>(
  rows: T[], tierForRow: (row: T) => string,
): WorkOrderApprovalTierCounts {
  const counts: WorkOrderApprovalTierCounts = {
    superintendent_locked: 0, superintendent_notification: 0, ce_with_justification: 0, standard: 0,
  };
  for (const row of rows) {
    const tier = tierForRow(row);
    if (Object.prototype.hasOwnProperty.call(counts, tier)) counts[tier as keyof typeof counts]++;
  }
  return counts;
}

/** Only scope/account determine list transport, never tab/filter/sort/page.
 * Separate from reports' array cache keys, but retain the invalidation prefix.
 */
export function fullWorkOrderListQuery<T>(account: string, scope: string, url: string, enabled: boolean) {
  return {
    queryKey: ["/technical/api/work-orders", "full-list", account, scope] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<T[]> => {
      const response = await fetch(url, { signal });
      if (!response.ok) throw await workOrderResponseError(response);
      const result: unknown = await response.json();
      if (!Array.isArray(result)) throw new Error("Invalid Work Orders list response.");
      return result as T[];
    },
    enabled,
    refetchOnMount: "always" as const,
  };
}

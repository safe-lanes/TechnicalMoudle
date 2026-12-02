// Pure helpers for the main Work Orders table only. Existing shared filtering
// and SQL consumers retain their own contracts and are not changed here.
import {
  computeWorkOrderTabCounts, filterAndSortWorkOrders, getDisplayedWorkOrderDueDate,
  type FilterableWorkOrder, type WorkOrderApprovalTierCounts, type WorkOrderFilterParams,
  type WorkOrderSortDir, type WorkOrderSortField,
} from "../utils/workOrderFilters";
import { parseWorkOrderDate } from "./dateParse";

export interface WorkOrderListRow extends FilterableWorkOrder {
  wouuid: string;
  createdAt?: string | Date | null;
}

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
type TableDateParser = typeof parseWorkOrderDate;

export function compareWorkOrderListDefault(
  a: WorkOrderListRow, b: WorkOrderListRow, parse: TableDateParser = parseWorkOrderDate,
): number {
  const dateTime = (value: string | Date | null | undefined) => parse(value)?.getTime() ?? 0;
  return (priority[a.computedStatus ?? ""] ?? 99) - (priority[b.computedStatus ?? ""] ?? 99)
    || Number(Boolean(a.dueDate)) - Number(Boolean(b.dueDate))
    || dateTime(a.dueDate) - dateTime(b.dueDate)
    || Number(b.createdAt == null) - Number(a.createdAt == null)
    || dateTime(b.createdAt) - dateTime(a.createdAt)
    || (a.wouuid < b.wouuid ? -1 : a.wouuid > b.wouuid ? 1 : 0);
}

function compareDisplayedDates(a: string, b: string, parse: TableDateParser): number {
  const ad = parse(a), bd = parse(b);
  const group = (value: string, valid: Date | null) => value === "" ? 0 : valid ? 1 : 2;
  return group(a, ad) - group(b, bd)
    || (ad && bd ? ad.getTime() - bd.getTime() : !ad && !bd ? text(a, b) : 0);
}

export function compareWorkOrderListRows(
  a: WorkOrderListRow, b: WorkOrderListRow,
  field: WorkOrderSortField | null | undefined, dir: WorkOrderSortDir, tab: string,
  parse: TableDateParser = parseWorkOrderDate,
): number {
  if (!field) return compareWorkOrderListDefault(a, b, parse);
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
      const date = (row: WorkOrderListRow) => {
        if (["Pending Approval", "Completed"].includes(tab)) return row.submittedDate || "";
        // Dual Frequency's earlier-date choice must use the same browser clock
        // as comparison. Normalize comparison-only copies, never response fields.
        const normalized = (value: string | null | undefined) => value ? parse(value)?.toISOString() ?? value : value;
        const displayRow = parse === parseWorkOrderDate ? row : {
          ...row, dueDate: normalized(row.dueDate), rhEstimatedDueDate: normalized(row.rhEstimatedDueDate),
        };
        return getDisplayedWorkOrderDueDate(displayRow) || "";
      };
      primary = compareDisplayedDates(date(a), date(b), parse);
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
  return (dir === "desc" ? -primary : primary) || compareWorkOrderListDefault(a, b, parse);
}

export function filterWorkOrderList<T extends WorkOrderListRow>(
  rows: T[], params: WorkOrderFilterParams, parse: TableDateParser = parseWorkOrderDate,
): T[] {
  return filterAndSortWorkOrders(rows, { ...params, sortField: null })
    .sort((a, b) => compareWorkOrderListRows(a, b, params.sortField, params.sortDir ?? "asc", params.activeTab ?? "Planned", parse));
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

export interface Top5ReasonWorkOrder {
  isExecution?: boolean | null;
  status?: string | null;
  computedStatus?: string | null;
  dueDate?: string | Date | null;
  originalDueDate?: string | Date | null;
  overdueReason?: string | null;
  postponementReason?: string | null;
  postponementEndDate?: string | Date | null;
  postponeRequestedDate?: string | Date | null;
  postponementApprovalDate?: string | Date | null;
}

export interface PeriodRange {
  from: Date;
  to: Date;
}

export interface Top5ReasonBucket<T> {
  reason: string;
  count: number;
  workOrders: T[];
}

export interface Top5ReasonsResult<T> {
  overdueTop5: Top5ReasonBucket<T>[];
  postponeTop5: Top5ReasonBucket<T>[];
  activeOverdueCount: number;
  unrecordedOverdueCount: number;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * Parses ISO (YYYY-MM-DD...), DD-MMM-YYYY (e.g. 09-Apr-2026), DD-MM-YYYY, or Date objects
 * into a local-midnight Date (or exact Date for full ISO timestamps).
 */
export function parseDashboardDate(raw: string | Date | null | undefined): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) {
    return isNaN(raw.getTime()) ? null : raw;
  }
  const s = String(raw).trim();
  if (!s) return null;

  // YYYY-MM-DD (date-only)
  const isoDateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateOnly) {
    const d = new Date(Number(isoDateOnly[1]), Number(isoDateOnly[2]) - 1, Number(isoDateOnly[3]));
    return isNaN(d.getTime()) ? null : d;
  }

  // DD-MMM-YYYY (e.g. 09-Apr-2026)
  const dMonY = s.match(/^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})$/);
  if (dMonY) {
    const month = MONTH_INDEX[dMonY[2].toLowerCase()];
    if (month !== undefined) {
      const d = new Date(Number(dMonY[3]), month, Number(dMonY[1]));
      return isNaN(d.getTime()) ? null : d;
    }
  }

  // DD-MM-YYYY
  const dmy = s.match(/^(\d{1,2})-(\d{2})-(\d{4})$/);
  if (dmy) {
    const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    return isNaN(d.getTime()) ? null : d;
  }

  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? null : parsed;
}

const COMPLETED_STATUSES = new Set([
  'completed',
  'closed',
  'cancelled',
  'rejected',
]);

function isCompletedStatus(wo: Top5ReasonWorkOrder): boolean {
  const s1 = String(wo.computedStatus ?? '').trim().toLowerCase();
  const s2 = String(wo.status ?? '').trim().toLowerCase();
  return COMPLETED_STATUSES.has(s1) || COMPLETED_STATUSES.has(s2);
}

function isOverdueWorkOrder(wo: Top5ReasonWorkOrder): boolean {
  const cs = String(wo.computedStatus ?? '').trim().toLowerCase();
  const st = String(wo.status ?? '').trim().toLowerCase();
  return cs === 'overdue' || (cs === '' && st === 'overdue');
}

function buildTop5<T>(byReason: Map<string, T[]>): Top5ReasonBucket<T>[] {
  return Array.from(byReason.entries())
    .map(([reason, workOrders]) => ({ reason, count: workOrders.length, workOrders }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.reason.localeCompare(b.reason)))
    .slice(0, 5);
}

/**
 * Computes Top 5 Overdue Reasons and Top 5 Postponement Reasons for the Management Dashboard.
 *
 * - Overdue tab: includes active overdue WOs whose due date is on or before the selected period end
 *   (so carry-over overdue WOs from earlier months remain visible alongside the Active Overdue gauges),
 *   or all active overdue WOs when the period filter is cleared.
 * - Postponement tab: includes any non-execution WO with a recorded postponementReason (covering
 *   Postponed, Postponement Approved, Awaiting Office Approval, and elapsed postponements) whose
 *   postponement/due date falls inside the selected period, OR that remains unresolved with a
 *   postponement/due date on or before the selected period end.
 */
export function computeTop5Reasons<T extends Top5ReasonWorkOrder>(
  workOrders: readonly T[],
  periodRange: PeriodRange | null,
): Top5ReasonsResult<T> {
  const nonExecution = workOrders.filter((wo) => wo && !wo.isExecution);

  // 1. Overdue reasons
  const overdueByReason = new Map<string, T[]>();
  let activeOverdueCount = 0;
  let unrecordedOverdueCount = 0;

  for (const wo of nonExecution) {
    if (!isOverdueWorkOrder(wo)) continue;

    const due = parseDashboardDate(wo.dueDate) ?? parseDashboardDate(wo.originalDueDate);
    if (periodRange && due && due > periodRange.to) {
      continue;
    }

    activeOverdueCount += 1;
    const reason = String(wo.overdueReason ?? '').trim();
    if (reason) {
      const bucket = overdueByReason.get(reason) || [];
      bucket.push(wo);
      overdueByReason.set(reason, bucket);
    } else {
      unrecordedOverdueCount += 1;
    }
  }

  // 2. Postponement reasons
  const postponeByReason = new Map<string, T[]>();

  for (const wo of nonExecution) {
    const reason = String(wo.postponementReason ?? '').trim();
    if (!reason) continue;

    if (periodRange) {
      const candidateDates = [
        parseDashboardDate(wo.postponementApprovalDate),
        parseDashboardDate(wo.postponeRequestedDate),
        parseDashboardDate(wo.postponementEndDate),
        parseDashboardDate(wo.dueDate),
        parseDashboardDate(wo.originalDueDate),
      ].filter((d): d is Date => d !== null);

      const inWindow = candidateDates.some(
        (d) => d >= periodRange.from && d <= periodRange.to,
      );
      const carriedUnresolved =
        !isCompletedStatus(wo) &&
        (candidateDates.length === 0 || candidateDates.some((d) => d <= periodRange.to));

      if (!inWindow && !carriedUnresolved) continue;
    }

    const bucket = postponeByReason.get(reason) || [];
    bucket.push(wo);
    postponeByReason.set(reason, bucket);
  }

  return {
    overdueTop5: buildTop5(overdueByReason),
    postponeTop5: buildTop5(postponeByReason),
    activeOverdueCount,
    unrecordedOverdueCount,
  };
}

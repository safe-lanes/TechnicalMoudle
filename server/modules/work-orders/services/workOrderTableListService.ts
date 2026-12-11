import type { WorkOrderPage, WorkOrderPageQuery } from '@shared/workOrdersPagination';
import {
  countWorkOrderListTiers, filterWorkOrderList, summarizeWorkOrderList,
  type WorkOrderListRow,
} from '@shared/workOrders/tableList';
import { listWorkOrders } from './workOrderService';
import { findAllPmsVesselSettings } from '../repositories/workOrderRepository';
import { parseTableBrowserDate, tablePeriodMatcher } from '../utils/workOrderTablePeriod';

/** Explicit client selection only, exactly as used by the main list. No identity,
 * role, master-user or assignment-table lookup is part of this paging path. */
export function tableSelectedVessels(q: Pick<WorkOrderPageQuery, 'vesselId' | 'vesselIds' | 'scope'>) {
  const selected = q.vesselId === 'all' ? undefined : q.vesselId;
  const ids = q.vesselIds === undefined ? undefined : q.vesselIds.split(',').filter(Boolean);
  return ids === undefined ? (q.scope === 'my' && !selected ? [] : undefined)
    : selected ? ids.filter(id => id === selected) : ids;
}

/** Batch filter of the Work Orders list: all work orders, only those in a batch, or only those that are not. */
type BatchFilter = 'batched' | 'not_batched' | undefined;
type BatchMarked = { wouuid?: string | null; batchRole?: string | null; batchMasterWouuid?: string | null };

/** Keeps a batch together: each Inherited work order directly under its Master (the first of them when the Master is not in the list). */
export function groupBatches<T extends BatchMarked>(rows: T[]): T[] {
  const out: T[] = [];
  const placed = new Set<T>();
  for (const row of rows) {
    if (placed.has(row)) continue;
    const key = row.batchMasterWouuid;
    if (!key) { out.push(row); placed.add(row); continue; }
    const group = rows.filter((r) => r.batchMasterWouuid === key && !placed.has(r));
    group.sort((a, b) => Number(b.batchRole === 'master') - Number(a.batchRole === 'master'));
    for (const g of group) { out.push(g); placed.add(g); }
  }
  return out;
}

export function buildWorkOrderTablePage<T extends WorkOrderListRow & { vesselId?: string | null }>(
  rows: T[], q: WorkOrderPageQuery, locks: ReadonlyMap<string, boolean>,
): WorkOrderPage<T> {
  const metadata = summarizeWorkOrderList(rows);
  const batch = (q as { batch?: string }).batch as BatchFilter;
  const inBatch = (row: T) => !!(row as BatchMarked).batchRole;
  const filteredAll = filterWorkOrderList(rows, {
    activeTab: q.status, search: q.search, rank: q.rank, criticality: q.criticality,
    postponementReason: q.postponementReason, sortField: q.sortBy, sortDir: q.sortDir,
    // Browser-local period matching is applied separately, not in server-local TZ.
    period: null,
  }, value => parseTableBrowserDate(value, q.timeZone))
    .filter(tablePeriodMatcher(q.period, q.timeZone))
    .filter((row) => (batch === 'batched' ? inBatch(row) : batch === 'not_batched' ? !inBatch(row) : true));
  // 11-Dec-2026 (Jeevan, QA round 1): in every tab a batch is shown together, the Master first and its
  // Inherited work orders directly under it, at the place the first of them has in the chosen sort order.
  const filtered = groupBatches(filteredAll as Array<T & BatchMarked>) as T[];
  const approvalTierCounts = countWorkOrderListTiers(filtered, row => {
    const tier = row.approvalTier || 'standard';
    return tier === 'superintendent_locked' && !locks.get(row.vesselId ?? '')
      ? 'superintendent_notification' : tier;
  });
  return {
    ...metadata, approvalTierCounts, total: filtered.length,
    page: q.page, pageSize: q.pageSize, totalPages: Math.ceil(filtered.length / q.pageSize),
    items: filtered.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
  };
}

/** Task-214-style application paging; reuse current enrichment without changing
 * the raw-array reader or any SQL projection/queue/export/observer consumer. */
export async function readWorkOrderTablePage(q: WorkOrderPageQuery) {
  const ids = tableSelectedVessels(q);
  if (ids?.length === 0) return buildWorkOrderTablePage([], q, new Map());
  const rows = await listWorkOrders(q.vesselId, ids);
  const settings = await findAllPmsVesselSettings();
  const locks = new Map(settings.map(setting => [setting.vesselId, setting.superintendentLockEnabled === true]));
  const page = buildWorkOrderTablePage(rows, q, locks);
  // 8-Dec-2026: mark the rows of this page that have a form waiting for office approval (badge in the list).
  // Never fails the list: without the forms module the rows simply carry no mark.
  try {
    const { workOrdersWithFormAwaitingApproval } = await import('../../form-library/services/workOrderFormApprovalService');
    const waiting = await workOrdersWithFormAwaitingApproval();
    if (waiting.size > 0) {
      page.items = page.items.map((row: any) => (waiting.has(row.wouuid) || waiting.has(row.id) ? { ...row, formApprovalPending: true } : row));
    }
  } catch (error) {
    console.error('[WorkOrders list] form approval mark skipped:', (error as Error)?.message || error);
  }
  return page;
}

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

export function buildWorkOrderTablePage<T extends WorkOrderListRow & { vesselId?: string | null }>(
  rows: T[], q: WorkOrderPageQuery, locks: ReadonlyMap<string, boolean>,
): WorkOrderPage<T> {
  const metadata = summarizeWorkOrderList(rows);
  const filtered = filterWorkOrderList(rows, {
    activeTab: q.status, search: q.search, rank: q.rank, criticality: q.criticality,
    postponementReason: q.postponementReason, sortField: q.sortBy, sortDir: q.sortDir,
    // Browser-local period matching is applied separately, not in server-local TZ.
    period: null,
  }, value => parseTableBrowserDate(value, q.timeZone))
    .filter(tablePeriodMatcher(q.period, q.timeZone));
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
  return buildWorkOrderTablePage(rows, q, locks);
}

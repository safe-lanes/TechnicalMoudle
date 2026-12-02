import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { workOrderPageQuery, WORK_ORDER_SORT_FIELDS } from '@shared/workOrdersPagination';
import { WORK_ORDER_TABS } from '@shared/utils/workOrderFilters';
import { filterWorkOrderList, summarizeWorkOrderList, type WorkOrderListRow } from '@shared/workOrders/tableList';
import { workOrderTablePageQuery } from '../../../../client/src/pages/pms/workOrdersList';
import { buildWorkOrderTablePage, readWorkOrderTablePage, tableSelectedVessels } from '../services/workOrderTableListService';
import { tablePeriodMatcher } from '../utils/workOrderTablePeriod';
import { listWorkOrders } from '../services/workOrderService';
import { findAllPmsVesselSettings } from '../repositories/workOrderRepository';
import { tableListPage } from '../controllers/workOrderTableListController';
import type { Request, Response } from 'express';

vi.mock('../services/workOrderService', () => ({ listWorkOrders: vi.fn() }));
vi.mock('../repositories/workOrderRepository', () => ({ findAllPmsVesselSettings: vi.fn() }));

const row = (id: string, fields: Partial<WorkOrderListRow> = {}) => ({
  wouuid: id, vesselId: 'A', workOrderNo: id, status: 'Active', computedStatus: 'Active',
  maintenanceBasis: 'Calendar', dueDate: '2026-10-01', assignedTo: 'Chief Engineer',
  createdAt: '2026-01-01T00:00:00Z', ...fields,
});
const parse = (fields: Record<string, unknown> = {}) => workOrderPageQuery.parse({ timeZone: 'UTC', ...fields });
const rows = WORK_ORDER_TABS.flatMap((tab, index) => Array.from({ length: 23 }, (_, i) => row(`${index}-${String(i).padStart(2, '0')}`, {
  status: tab === 'Planned' ? 'Active' : tab,
  computedStatus: tab === 'Planned' ? 'Active' : tab,
  workOrderType: tab === 'Unplanned' ? 'Unplanned' : 'Planned',
  jobTitle: i % 2 ? '100%_ pump' : 'Valve', component: `c-${i}`,
  assignedTo: i % 2 ? 'Chief Engineer' : 'Master', criticality: i % 2 ? 'Yes' : 'No',
  componentCritical: i % 3 === 0, postponementReason: i % 2 ? 'Spares' : 'Other Reason',
  dueDate: i === 0 ? '' : i === 1 ? 'bad-date' : `2026-10-${String(i).padStart(2, '0')}`,
  approvalTier: i % 2 ? 'superintendent_locked' : 'standard',
})));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('table-only server pagination parity', () => {
  for (const tab of WORK_ORDER_TABS) it(`preserves ${tab} full ordering, counts and every page`, () => {
    for (const sortBy of [undefined, ...WORK_ORDER_SORT_FIELDS]) for (const sortDir of ['asc', 'desc'] as const) {
      const q = parse({ status: tab, sortBy, sortDir, pageSize: 7 });
      const expected = filterWorkOrderList(rows, { activeTab: tab, sortField: sortBy, sortDir });
      const first = buildWorkOrderTablePage(rows, q, new Map());
      expect(first.total).toBe(expected.length);
      expect(first.statusCounts).toEqual(summarizeWorkOrderList(rows).statusCounts);
      const collected = Array.from({ length: first.totalPages }, (_, p) =>
        buildWorkOrderTablePage(rows, { ...q, page: p + 1 }, new Map()).items).flat();
      expect(collected).toEqual(expected);
      expect(new Set(collected.map(r => r.wouuid)).size).toBe(collected.length);
      expect(buildWorkOrderTablePage(rows, { ...q, page: 999 }, new Map()).items).toEqual([]);
    }
  });

  it('combines current filters before slicing without narrowing metadata to the page', () => {
    const q = parse({ status: 'Postponed', search: '%_', rank: 'Chief Engineer',
      criticality: 'critical,critical-component', postponementReason: 'Spares',
      period: JSON.stringify({ mode: 'year-only', year: 2026 }), pageSize: 2 });
    const result = buildWorkOrderTablePage(rows, q, new Map());
    const expected = filterWorkOrderList(rows, { activeTab: q.status, search: q.search,
      rank: q.rank, criticality: q.criticality, postponementReason: q.postponementReason, period: q.period });
    expect(result.items).toEqual(expected.slice(0, 2));
    expect(result.total).toBe(expected.length);
    expect(result.rankOptions).toEqual(['Chief Engineer', 'Master']);
    expect(result.approvalTierCounts.superintendent_notification).toBe(expected.length);
    expect(result.total).toBeGreaterThan(result.items.length);
  });

  it('resolves effective tiers per vessel without changing stored tiers', () => {
    const mixed = [row('one', { approvalTier: 'superintendent_locked' }),
      { ...row('two', { approvalTier: 'superintendent_locked' }), vesselId: 'B' }, row('three')];
    const result = buildWorkOrderTablePage(mixed, parse(), new Map([['A', true]]));
    expect(result.approvalTierCounts).toEqual({
      superintendent_locked: 1, superintendent_notification: 1, standard: 1, ce_with_justification: 0,
    });
    expect(mixed[1].approvalTier).toBe('superintendent_locked');
  });

  it('keeps empty selected scopes empty and never consults assignment tables', async () => {
    expect(tableSelectedVessels(parse({ vesselIds: '' }))).toEqual([]);
    expect(tableSelectedVessels(parse({ scope: 'my' }))).toEqual([]);
    expect(tableSelectedVessels(parse({ vesselId: 'A', vesselIds: 'B,A' }))).toEqual(['A']);
    expect(tableSelectedVessels(parse({ vesselId: 'A', vesselIds: 'B' }))).toEqual([]);
    expect(tableSelectedVessels(parse())).toBeUndefined();
    const empty = await readWorkOrderTablePage(parse({ vesselIds: '' }));
    expect(empty.items).toEqual([]);
    expect(empty.total).toBe(0);
    expect(listWorkOrders).not.toHaveBeenCalled();
    expect(findAllPmsVesselSettings).not.toHaveBeenCalled();
  });

  it.each([undefined, 'Office', 'Ship'])('reuses enrichment without identity gates for %s context', async userType => {
    vi.mocked(listWorkOrders).mockResolvedValue([row('one')]);
    vi.mocked(findAllPmsVesselSettings).mockResolvedValue([]);
    const json = vi.fn();
    // No synthetic req.user/req.rbac or master-user lookup is needed.
    await tableListPage({ query: { vesselId: 'A' }, rbac: userType ? { userType } : undefined } as unknown as Request,
      { json } as unknown as Response);
    expect(listWorkOrders).toHaveBeenCalledWith('A', undefined);
    expect(json.mock.calls[0][0].data.items[0].wouuid).toBe('one');
  });
});

describe('browser-local period parity with a different server timezone', () => {
  const originalZone = process.env.TZ;
  afterEach(() => { if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone; });
  for (const zone of ['Asia/Calcutta', 'America/New_York', 'Pacific/Auckland', 'UTC']) {
    it(`matches native browser period behavior in ${zone}`, () => {
      const sample = [
        row('boundary', { dueDate: '2026-09-30T22:00:00Z' }),
        row('date-only', { dueDate: '2026-10-01' }),
        row('dst', { dueDate: '2026-03-08T06:00:00Z' }),
        row('end', { dueDate: '2026-11-01T04:00:00Z' }),
        row('offsetless', { dueDate: '2026-10-01T00:30:00', createdAt: '2026-01-01T00:00:00' }),
        ...[24, 48, 72, 2160, 2208, 8760, 8784].map(hours => row(`rh-${hours}`, {
          maintenanceBasis: 'Running Hours', dueRH: hours, currentRH: 0,
        })),
        row('noRH', { maintenanceBasis: 'Running Hours', dueRH: null }),
        row('invalid', { dueDate: 'bad-date' }),
      ];
      for (const period of [
        { mode: 'year-only', year: 2026 }, { mode: 'year-only', year: 2024 },
        { mode: 'year-quarter', year: 2026, quarter: 1 },
        { mode: 'year-quarter', year: 2026, quarter: 4 },
        { mode: 'year-months', year: 2026, months: [9, 10, 10] },
        { mode: 'date-range', dateFrom: '2026-03-08T05:00:00Z', dateTo: '2026-03-09T04:00:00Z' },
        { mode: 'date-range', dateFrom: '2026-10-31T18:30:00Z', dateTo: '2026-11-02T18:30:00Z' },
      ]) {
        const q = parse({ period: JSON.stringify(period), timeZone: zone });
        process.env.TZ = zone;
        const expected = filterWorkOrderList(sample, { period: q.period }).map(r => r.wouuid);
        process.env.TZ = 'UTC';
        const actual = buildWorkOrderTablePage(sample, { ...q, pageSize: 200 }, new Map()).items.map(r => r.wouuid);
        expect(actual).toEqual(expected);
        expect(sample.filter(tablePeriodMatcher(q.period, zone)).length).toBe(expected.length);
      }
      process.env.TZ = zone;
      const dates = [row('local', { dueDate: '2026-10-01T00:30:00' }),
        row('utc', { dueDate: '2026-09-30T23:00:00Z' }), row('day-only', { dueDate: '2026-10-01' }),
        row('dual', { maintenanceBasis: 'Dual Frequency', dueDate: '2026-10-01T00:30:00',
          rhEstimatedDueDate: '2026-10-01T04:00:00Z' })];
      for (const sortBy of [undefined, 'dueDate'] as const) {
        process.env.TZ = zone;
        const expected = filterWorkOrderList(dates, { sortField: sortBy }).map(r => r.wouuid);
        process.env.TZ = 'UTC';
        const actual = buildWorkOrderTablePage(dates, parse({ sortBy, timeZone: zone }), new Map()).items.map(r => r.wouuid);
        expect(actual).toEqual(expected);
      }
    });
  }
});

describe('table page transport and boundaries', () => {
  const envelope = (id = 'one') => ({ success: true, data: buildWorkOrderTablePage([row(id)], parse(), new Map()) });
  it('keys every criterion, preserves invalidation and keeps raw-array readers separate', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(envelope())));
    vi.stubGlobal('fetch', fetcher);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const options = (suffix = '') => workOrderTablePageQuery('a', 'A', `/technical/api/work-orders/list-page?page=1${suffix}`, true);
    const observer = new QueryObserver(client, options());
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
      for (const suffix of ['&pageSize=20', '&status=Due', '&search=Pump', '&rank=Master', '&sortDir=desc']) {
        observer.setOptions(options(suffix));
        await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
      }
      expect(fetcher).toHaveBeenCalledTimes(6);
      await client.invalidateQueries({ queryKey: ['/technical/api/work-orders'] });
      expect(fetcher).toHaveBeenCalledTimes(7);
      // The application's existing invalidation predicate matches this prefix.
      await client.invalidateQueries({ predicate: query => String(query.queryKey[0]).startsWith('/technical/api/work-orders') });
      expect(fetcher).toHaveBeenCalledTimes(8);
      expect(options().queryKey).not.toEqual(workOrderTablePageQuery('b', 'A', options().queryKey[4], true).queryKey);
      expect(options().queryKey).not.toEqual(workOrderTablePageQuery('a', 'B', options().queryKey[4], true).queryKey);
    } finally { stop(); client.clear(); }
  });

  it('existing form array-prefix invalidation refreshes active and inactive table pages', async () => {
    let revision = 1;
    const fetcher = vi.fn(async (url: string) =>
      new Response(JSON.stringify(envelope(`${url.endsWith('page=2') ? 'second' : 'first'}-${revision}`))));
    vi.stubGlobal('fetch', fetcher);
    // Use the application's two-minute freshness policy, not zero staleTime.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 120_000 } } });
    const first = workOrderTablePageQuery<WorkOrderListRow>('a', 'A', 'list-page?page=1', true);
    const second = workOrderTablePageQuery<WorkOrderListRow>('a', 'A', 'list-page?page=2', true);
    const observer = new QueryObserver(client, first);
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data?.items[0].wouuid).toBe('first-1'));
      await client.fetchQuery(second); // cache page 2 while it has no active observer
      expect(client.getQueryState(second.queryKey)?.isInvalidated).toBe(false);
      revision = 2;
      // Existing WorkOrderFormPage mutation callbacks use this exact key shape.
      await client.invalidateQueries({ queryKey: ['/technical/api/work-orders'] });
      expect(observer.getCurrentResult().data?.items[0].wouuid).toBe('first-2');
      expect(client.getQueryState(second.queryKey)?.isInvalidated).toBe(true);
      expect(client.getQueryData(second.queryKey)).toMatchObject({ items: [{ wouuid: 'second-1' }] });
      observer.setOptions(second);
      await vi.waitFor(() => expect(observer.getCurrentResult().data?.items[0].wouuid).toBe('second-2'));
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(client.getQueryState(second.queryKey)?.isInvalidated).toBe(false);
    } finally { stop(); client.clear(); }
  });

  it('aborts obsolete pages, clears previous rows and never fetches an empty My Vessels scope', async () => {
    let obsolete: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn(async (url: string, { signal }: { signal: AbortSignal }) => {
      if (url.endsWith('page=1')) return new Response(JSON.stringify(envelope()));
      obsolete = signal;
      return new Promise<Response>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(client, workOrderTablePageQuery('a', 'A', 'list-page?page=1', true));
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
      observer.setOptions(workOrderTablePageQuery('a', 'A', 'list-page?page=2', true));
      expect(observer.getCurrentResult().data).toBeUndefined();
      observer.setOptions(workOrderTablePageQuery('b', 'my:', '', false));
      expect(obsolete?.aborted).toBe(true);
      expect(observer.getCurrentResult().data).toBeUndefined();
      expect(observer.getCurrentResult().fetchStatus).toBe('idle');
    } finally { stop(); client.clear(); }
  });

  it('fails explicitly for API errors or malformed responses without fallback', async () => {
    const options = workOrderTablePageQuery('a', 'A', 'list-page?page=1', true);
    for (const response of [new Response('{"error":"unavailable"}', { status: 503 }), new Response('[]')]) {
      const fetcher = vi.fn(async () => response);
      vi.stubGlobal('fetch', fetcher);
      await expect(options.queryFn({ signal: new AbortController().signal })).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('adds one fixed route without redirecting existing SQL, queue or export routes', () => {
    const source = readFileSync('server/modules/work-orders/routes.ts', 'utf8');
    expect(source.indexOf("'/work-orders/list-page'")).toBeLessThan(source.indexOf("'/work-orders/:id'"));
    expect(source).toContain("router.get('/work-orders/paged', asyncHandler(woPaging.page))");
    expect(source).toContain("router.get('/work-orders/review-queue', asyncHandler(woPaging.queue))");
    expect(source).toContain("router.post('/work-orders/exports', asyncHandler(woPaging.exportFile))");
    const controller = readFileSync('server/modules/work-orders/controllers/workOrderController.ts', 'utf8');
    expect(controller).toContain('if (req.query.page !== undefined) return readWorkOrderPage(req, res)');
    expect(controller).toContain('return res.json(await woService.listWorkOrders(vesselId, vesselIds))');
  });
});

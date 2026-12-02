/**
 * Read-only development comparison of service/enrichment time and payload size.
 * App startup, browser rendering and external server performance are NOT measured.
 * Run: node --import tsx tests/db/work-orders-full-list-profile.ts
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import { initStorage } from '../../server/storage';
import { getPool } from '../../server/db';
import { tenantStorage } from '../../server/utils/asyncLocalStorage';
import { listWorkOrders } from '../../server/modules/work-orders/services/workOrderService';
import { queryWorkOrderPage } from '../../server/modules/work-orders/repositories/workOrderPagingRepository';
import { workOrderPageQuery } from '../../shared/workOrdersPagination';
import { filterWorkOrderList, summarizeWorkOrderList } from '../../client/src/pages/pms/workOrdersList';

await initStorage();
const pool = await getPool();
const client = await pool.connect();
const db = drizzle(client);
const ms = (value: number) => Math.round(value * 100) / 100;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
try {
  await client.query('SET default_transaction_read_only = on');
  await tenantStorage.run({ tuid: 'read-only-full-list-profile', db, pool }, async () => {
    const fleet = await listWorkOrders('all');
    const sizes = new Map<string, number>();
    for (const row of fleet) if (row.vesselId) sizes.set(row.vesselId, (sizes.get(row.vesselId) ?? 0) + 1);
    const vessels = [...sizes.keys()].sort((a, b) => sizes.get(a)! - sizes.get(b)!);
    const profiles = [
      { label: 'smallest populated vessel', vesselId: vessels[0] },
      { label: 'largest populated vessel', vesselId: vessels.at(-1) },
      { label: 'all vessels', vesselId: 'all' },
    ].filter((profile): profile is { label: string; vesselId: string } => !!profile.vesselId);
    const myIds = [...new Set([vessels[0], vessels.at(-1)].filter((id): id is string => !!id))];
    if (myIds.length) {
      const myRows = await listWorkOrders('all', myIds);
      assert.deepEqual(myRows.map(row => row.wouuid).sort(),
        fleet.filter(row => row.vesselId && myIds.includes(row.vesselId)).map(row => row.wouuid).sort());
      const q = workOrderPageQuery.parse({ vesselId: 'all', vesselIds: myIds.join(','), status: 'Pending Approval', pageSize: 200 });
      const paged = await queryWorkOrderPage({ vesselIds: myIds }, q);
      const local = filterWorkOrderList(myRows, { activeTab: q.status });
      assert.equal(local.length, paged.total);
      assert.deepEqual(local.slice(0, 200).map(row => row.wouuid), paged.items.map(row => row.wouuid));
      assert.deepEqual(summarizeWorkOrderList(myRows).statusCounts, paged.statusCounts);
      assert.deepEqual(await listWorkOrders('all', ['00000000-0000-0000-0000-000000000000']), []);
      console.log(JSON.stringify({ check: 'My Vessels complete membership/order/counts and empty sentinel', rows: myRows.length, passed: true }));
    }
    for (const profile of profiles) {
      const fullMs: number[] = [], pageMs: number[] = [], localMs: number[] = [];
      let fullBytes = 0, pageBytes = 0, rowCount = 0, filteredCount = 0;
      for (let repeat = 0; repeat < 3; repeat++) {
        let start = performance.now();
        const rows = await listWorkOrders(profile.vesselId);
        fullMs.push(performance.now() - start);
        fullBytes = Buffer.byteLength(JSON.stringify(rows));
        rowCount = rows.length;
        start = performance.now();
        summarizeWorkOrderList(rows);
        const filtered = filterWorkOrderList(rows, { activeTab: 'Planned' });
        filtered.slice(0, 10);
        filteredCount = filtered.length;
        localMs.push(performance.now() - start);
        const q = workOrderPageQuery.parse({ vesselId: profile.vesselId, status: 'Planned', pageSize: 10, timeZone: 'UTC' });
        start = performance.now();
        const page = await queryWorkOrderPage({ vesselIds: profile.vesselId === 'all' ? null : [profile.vesselId] }, q);
        pageMs.push(performance.now() - start);
        pageBytes = Buffer.byteLength(JSON.stringify(page));
        assert.equal(filteredCount, page.total, profile.label);
        assert.deepEqual(filtered.slice(0, 10).map(row => row.wouuid), page.items.map(row => row.wouuid), profile.label);
      }
      console.log(JSON.stringify({
        dataset: profile.label, rows: rowCount, scheduledRows: filteredCount, repeats: 3,
        pagedServiceMedianMs: ms(median(pageMs)), fullListServiceMedianMs: ms(median(fullMs)),
        localDerivationMedianMs: ms(median(localMs)), pagedResponseBytes: pageBytes, fullListResponseBytes: fullBytes,
      }));
    }
    if (fleet.length) {
      // Synthetic CPU-only stress case, not a claim about server/network/render speed.
      const large = Array.from({ length: 10000 }, (_, i) => ({
        ...fleet[i % fleet.length], wouuid: `cpu-${i}`, status: 'Active', computedStatus: 'Active',
        workOrderType: 'Planned', isExecution: false,
      }));
      const timings: number[] = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        filterWorkOrderList(large, { activeTab: 'Planned', search: i % 2 ? 'pump' : '', sortField: 'dueDate', sortDir: i % 2 ? 'asc' : 'desc' }).slice(0, 10);
        timings.push(performance.now() - start);
      }
      console.log(JSON.stringify({ dataset: 'synthetic local-only stress', rows: large.length, interactions: timings.length,
        medianMs: ms(median(timings)), maxMs: ms(Math.max(...timings)) }));
    }
  });
} finally {
  await client.query('SET default_transaction_read_only = off');
  client.release();
  await pool.end();
}

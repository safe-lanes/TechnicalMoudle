/**
 * Read-only profiling of the additive table pager versus retained SQL paging and
 * raw-array loading. Never starts the app, migrates or mutates business records.
 * node --import tsx tests/db/work-orders-table-page-profile.ts
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { drizzle } from 'drizzle-orm/node-postgres';
import { initStorage } from '../../server/storage';
import { getPool } from '../../server/db';
import { tenantStorage } from '../../server/utils/asyncLocalStorage';
import { listWorkOrders } from '../../server/modules/work-orders/services/workOrderService';
import { readWorkOrderTablePage } from '../../server/modules/work-orders/services/workOrderTableListService';
import { queryWorkOrderPage } from '../../server/modules/work-orders/repositories/workOrderPagingRepository';
import { workOrderPageQuery } from '../../shared/workOrdersPagination';
import { filterWorkOrderList, summarizeWorkOrderList } from '../../shared/workOrders/tableList';

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const ms = (value: number) => Math.round(value * 100) / 100;
await initStorage();
const pool = await getPool(), client = await pool.connect();
try {
  await client.query('SET default_transaction_read_only=on');
  await tenantStorage.run({ tuid: 'read-only-table-page-profile', db: drizzle(client), pool }, async () => {
    const fleet = await listWorkOrders('all');
    const sizes = new Map<string, number>();
    for (const row of fleet) sizes.set(row.vesselId, (sizes.get(row.vesselId) ?? 0) + 1);
    const sorted = [...sizes].sort((a, b) => a[1] - b[1]);
    const smallest = sorted[0]?.[0], largest = sorted.at(-1)?.[0];
    if (!largest) throw new Error('No populated vessel available for profiling');
    for (const scope of [
      { label: 'largest vessel', vesselId: largest },
      { label: 'selected multi-vessel', vesselId: 'all', vesselIds: [...new Set([smallest, largest])].join(',') },
      { label: 'all vessels', vesselId: 'all' },
    ]) {
      const q = workOrderPageQuery.parse({ vesselId: scope.vesselId, vesselIds: scope.vesselIds,
        timeZone: 'UTC', status: 'Overdue', pageSize: 10 });
      const ids = scope.vesselIds?.split(',');
      const full = await listWorkOrders(scope.vesselId, ids);
      const expected = filterWorkOrderList(full, { activeTab: q.status });
      const timings = { table: [] as number[], sql: [] as number[], full: [] as number[] };
      let tableBytes = 0, sqlBytes = 0;
      for (let run = 0; run < 3; run++) {
        const actions = [
          async () => {
            const start = performance.now(), table = await readWorkOrderTablePage(q);
            timings.table.push(performance.now() - start);
            assert.deepEqual(table.items, expected.slice(0, 10));
            assert.deepEqual(table.statusCounts, summarizeWorkOrderList(full).statusCounts);
            assert.equal(table.total, expected.length);
            tableBytes = bytes({ success: true, data: table });
          },
          async () => {
            const start = performance.now();
            const page = await queryWorkOrderPage({ vesselIds: ids ?? (scope.vesselId === 'all' ? null : [scope.vesselId]) }, q);
            timings.sql.push(performance.now() - start);
            assert.deepEqual(page.items.map(r => r.wouuid), expected.slice(0, 10).map(r => r.wouuid));
            assert.equal(page.total, expected.length);
            sqlBytes = bytes({ success: true, data: page });
          },
          async () => {
            const start = performance.now();
            const result = await listWorkOrders(scope.vesselId, ids);
            timings.full.push(performance.now() - start);
            assert.equal(result.length, full.length);
          },
        ];
        if (run % 2) actions.reverse();
        for (const action of actions) await action();
      }
      const second = await readWorkOrderTablePage({ ...q, page: 2 });
      assert.deepEqual(second.items, expected.slice(10, 20));
      console.log(JSON.stringify({ scope: scope.label, scopeRows: full.length, pageRows: Math.min(expected.length, 10),
        tableMedianMs: ms(median(timings.table)), sqlMedianMs: ms(median(timings.sql)),
        fullMedianMs: ms(median(timings.full)), tableEnvelopeBytes: tableBytes, sqlEnvelopeBytes: sqlBytes,
        fullArrayBytes: bytes(full), secondPageRows: second.items.length }));
    }
  });
} finally {
  await client.query('SET default_transaction_read_only=off');
  client.release();
  await pool.end();
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { cascadeRunningHoursSchema } from '../../shared/schema';
import * as readingDate from '../../server/modules/running-hours/utils/readingDate';
import * as rhValidation from '../../server/modules/running-hours/utils/rhValidation';
import { rhPayloadHash } from '../../server/modules/running-hours/utils/rhCascadeOperation';
import { operationForPayload, runRhSubmissionQueue, submissionFailure } from '../../client/src/pages/pms/rhSubmissionQueue';
import { makeHarness, FixturePool, loadFile } from './rh-isolated-harness';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RhSubmissionResult } from '../../client/src/pages/pms/RhSubmissionResult';

if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const payload = (id = 'parent-0') => ({
  parentComponentId: id, mode: 'addDelta' as const, value: 10,
  dateUpdated: '2026-11-13', comments: '', userId: 'operator', rhValidationBypassed: true,
});
function identified(id = 'parent-0', requestId = randomUUID()) {
  const operation = payload(id);
  return { ...operation, requestIdentity: {
    requestId, vesselId: 'vessel-1', parentComponentId: id,
    payloadHash: rhPayloadHash(operation),
  } };
}
function clean(h: ReturnType<typeof makeHarness>) {
  assert.equal(h.pool.active, 0);
  assert.equal(h.pool.waiters, 0);
  assert.ok(h.pool.peak <= h.pool.capacity);
}

test('reproduces the separate-connection dependency with a saturated fixture pool', async () => {
  const h = makeHarness(5, 12);
  // Warm the real standalone logger first so the reproduction isolates INSERT
  // checkouts rather than first-use metadata work.
  await h.logger.logFieldChanges('running_hours_audit', 'warm', 'vessel-1', null, { newRH: '1' }, 'operator');
  h.data.sync_field_log.length = 0;
  let ready = 0;
  let start!: () => void;
  const barrier = new Promise<void>(resolve => { start = resolve; });
  await Promise.all(Array.from({ length: 5 }, (_, i) => h.pool.use(async () => {
    if (++ready === 5) start();
    await barrier;
    await h.logger.logFieldChanges('running_hours_audit', `audit-${i}`, 'vessel-1', null, { newRH: '1010' }, 'operator');
  })));
  assert.ok(h.pool.timeouts > 0);
  assert.equal(h.data.sync_field_log.length, 0);
  assert.ok(h.logger.getFieldLogFailureSessionCount() > 0);
  clean(h);
});

for (const capacity of [5, 25]) for (const count of [5, 20, 100]) for (const cache of ['cold', 'warm']) {
  test(`real cascade and logger: pool=${capacity}, components=${count}, cache=${cache}`, async () => {
    const h = makeHarness(capacity);
    h.seed(count, { overlap: true, stamps: true });
    if (cache === 'warm') {
      // Warm the existing process-wide standalone caches. Transaction logging
      // must still use the current tenant's executor, never those cached values.
      await h.logger.logFieldChanges('running_hours_audit', 'warm', 'vessel-1', null, { newRH: '1' }, 'operator');
      await h.logger.logFieldChanges('rotational_items', 'warm-item', 'vessel-1', null, { currentRh: '1' }, 'operator');
      h.data.sync_field_log.length = 0;
    }
    const checkoutsBefore = h.nestedCheckouts;
    const timings = await Promise.all(Array.from({ length: count }, async (_, i) => {
      const start = performance.now();
      const result = await h.storage.cascadeRunningHoursUpdate(identified(`parent-${i}`));
      assert.equal(result.updatedComponents, 3); // inherited/structural overlap counted once
      return { component: `parent-${i}`, elapsedMs: Number((performance.now() - start).toFixed(2)) };
    }));
    assert.equal(h.receipts.size, count);
    assert.equal(h.data.running_hours_audit.length, count * 3);
    for (const audit of h.data.running_hours_audit) {
      const expected = Object.entries(audit).filter(([key, value]) =>
        !['id', 'updatedAt', 'createdAt', 'isSync', 'updated_at', 'created_at', 'is_sync'].includes(key) &&
        value !== null && value !== undefined);
      assert.equal(h.data.sync_field_log.filter(log => log.rowUuid === audit.rhauuid).length, expected.length);
    }
    assert.equal(h.data.rotational_items.every(item => item.currentRh === '160.00'), true);
    assert.equal(h.nestedCheckouts, checkoutsBefore, 'transaction logger must not call shared getDb/getPool');
    assert.equal(h.pool.timeouts, 0);
    clean(h);
    console.log(JSON.stringify({
      evidence: 'ISOLATED FAKE POOL, not PostgreSQL', poolSize: capacity,
      connectionTimeoutMs: h.pool.timeoutMs, cache,
      backgroundLoad: 'none (controlled fixture)', timings,
    }));
  });
}

test('later child validation failure discards audits, logs, receipts and parent update', async () => {
  const h = makeHarness();
  h.seed(1);
  h.data.components.find(row => row.cuuid === 'child-0')!.currentCumulativeRH = '5';
  const operation = identified();
  await assert.rejects(h.storage.cascadeRunningHoursUpdate({
    ...operation, mode: 'setTotal', value: 10, meterReplaced: true, isRenewalReset: true,
    oldMeterFinal: '1000', newMeterStart: '10',
  }), /structural child.*negative/i);
  assert.equal(h.data.components[0].currentCumulativeRH, '1000');
  assert.equal(h.data.running_hours_audit.length, 0);
  assert.equal(h.data.sync_field_log.length, 0);
  assert.equal(h.receipts.size, 0);
  clean(h);
});

for (const failure of ['insert', 'serialization']) {
  test(`${failure} failure aborts real cascade without a false committed-loss record`, async () => {
    const h = makeHarness();
    h.seed(1, { stamps: true });
    if (failure === 'insert') h.failLogs();
    else { const cycle: any = {}; cycle.self = cycle; h.failSerialization(cycle); }
    await assert.rejects(h.storage.cascadeRunningHoursUpdate(identified()));
    assert.equal(h.data.components[0].currentCumulativeRH, '1000');
    assert.equal(h.data.rotational_items[0].currentRh, '150');
    assert.equal(h.data.running_hours_audit.length, 0);
    assert.equal(h.data.sync_field_log.length, 0);
    assert.equal(h.data.sync_field_log_failures.length, 0);
    assert.equal(h.receipts.size, 0);
    assert.equal(h.nestedCheckouts, 0);
    assert.equal(h.logger.getFieldLogFailureSessionCount(), 0);
    clean(h);
  });
}

test('concurrent duplicate request and replay after module reload add exactly once', async () => {
  const h = makeHarness();
  h.seed(1);
  const operation = identified();
  const results = await Promise.all(Array.from({ length: 10 }, () => h.storage.cascadeRunningHoursUpdate(operation)));
  assert.equal(h.data.components[0].currentCumulativeRH, '1010');
  assert.equal(h.receipts.size, 1);
  assert.equal(h.data.running_hours_audit.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(results[0])), JSON.parse(JSON.stringify(results[9])));
  const reloaded = loadFile('server/modules/running-hours/repositories/rhCascadeRequestRepository.ts', {
    'drizzle-orm': await import('drizzle-orm'),
    '../../../db': { getDb: async () => h.db },
    '../../shared/errors': { ConflictError: class extends Error {} },
  });
  assert.ok(await reloaded.findRhCascadeRequest(operation.requestIdentity));
  await h.storage.cascadeRunningHoursUpdate(identified());
  assert.equal(h.data.components[0].currentCumulativeRH, '1020', 'new operation with identical delta applies');
  clean(h);
});

test('request payload/vessel/component mismatches reject with 409; concurrent cross-component reuse does not mutate second component', async () => {
  const h = makeHarness();
  h.seed(2);
  const operation = identified();
  await h.storage.cascadeRunningHoursUpdate(operation);
  for (const patch of [{ payloadHash: 'changed' }, { vesselId: 'other' }, { parentComponentId: 'parent-1' }]) {
    await assert.rejects(h.requestRepo.findRhCascadeRequest({ ...operation.requestIdentity, ...patch }),
      (error: any) => error.statusCode === 409);
  }
  const requestId = randomUUID();
  const settled = await Promise.allSettled([
    h.storage.cascadeRunningHoursUpdate(identified('parent-0', requestId)),
    h.storage.cascadeRunningHoursUpdate(identified('parent-1', requestId)),
  ]);
  assert.equal(settled.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(h.data.components.find(row => row.cuuid === 'parent-1')!.currentCumulativeRH, '1000');
  clean(h);
});

test('failed original can retry the same identity; legacy requests still work', async () => {
  const h = makeHarness();
  h.seed(1);
  const operation = identified();
  h.failLogs();
  await assert.rejects(h.storage.cascadeRunningHoursUpdate(operation));
  h.failLogs(false);
  await h.storage.cascadeRunningHoursUpdate(operation);
  await h.storage.cascadeRunningHoursUpdate(payload());
  assert.equal(h.data.components[0].currentCumulativeRH, '1020');
  assert.equal(h.receipts.size, 1);
  clean(h);
});

test('separate tenant fixtures never share request receipts or transactional identities', async () => {
  const first = makeHarness(5, 1500, 'SHIP-FIRST'), second = makeHarness(5, 1500, 'SHIP-SECOND');
  first.seed(1); second.seed(1);
  const operation = identified();
  await first.storage.cascadeRunningHoursUpdate(operation);
  assert.equal(await second.requestRepo.findRhCascadeRequest(operation.requestIdentity), undefined);
  await second.storage.cascadeRunningHoursUpdate(operation);
  assert.equal(first.receipts.size, 1); assert.equal(second.receipts.size, 1);
  assert.ok(first.data.sync_field_log.every(log => log.instanceId === 'SHIP-FIRST'));
  assert.ok(second.data.sync_field_log.every(log => log.instanceId === 'SHIP-SECOND'));
  clean(first); clean(second);
});

test('representative transaction-aware caller rows retain field semantics, attribution and null handling', async () => {
  const h = makeHarness();
  for (const table of ['spares', 'work_orders', 'defects', 'rotational_items']) {
    const before = { id: 1, qty: '1', metadata: { a: 1 }, nullable: 'old', unchanged: false };
    const after = { id: 2, qty: 1, metadata: { a: 2 }, nullable: null, unchanged: false, updatedAt: new Date() };
    await h.db.transaction((tx: any) => h.logger.logFieldChanges(table, `${table}-row`, 'vessel-1', before, after, 'ignored-operational-label', tx));
    const logs = h.data.sync_field_log.filter(log => log.tableName === table);
    assert.deepEqual(logs.map(log => log.fieldName).sort(), ['metadata', 'nullable']);
    assert.ok(logs.every(log => log.changedByUserId === 'actor-1' && log.changedByDisplay === 'Chief Engineer' && log.isSynced === false));
    assert.equal(logs.find(log => log.fieldName === 'nullable')!.newValue, null);
  }
  assert.equal(h.nestedCheckouts, 0);
  clean(h);
});

test('standalone logger still swallows insert failure and records the genuine standalone loss', async () => {
  const h = makeHarness();
  h.failLogs();
  const count = await h.logger.logFieldChanges('spares', 'row', 'vessel-1', null, { qty: 1 }, 'operator');
  assert.equal(count, 0);
  assert.equal(h.data.sync_field_log_failures.length, 1);
  assert.equal(h.logger.getFieldLogFailureSessionCount(), 1);
  clean(h);
});

test('checkout timeout removes a waiter without releasing an unacquired connection', async () => {
  const pool = new FixturePool(1, 5);
  const release = await pool.acquire();
  await assert.rejects(pool.acquire(), /timeout/);
  assert.equal(pool.waiters, 0); assert.equal(pool.active, 1);
  release(); assert.equal(pool.active, 0);
});

test('client queue is serial, continues after failure, preserves unknown identity and never resends Saved', async () => {
  const entries: Array<[string, ReturnType<typeof operationForPayload>]> = [0, 1, 2, 3].map(i => [
    `row-${i}`, operationForPayload({ parentComponentId: `parent-${i}`, value: 10 }),
  ]);
  entries[3][1].status = 'Saved';
  let active = 0, peak = 0, calls = 0;
  const outcomes = new Map<string, any>();
  await runRhSubmissionQueue(entries, async body => {
    active++; peak = Math.max(peak, active); calls++;
    await Promise.resolve(); active--;
    if (body.parentComponentId === 'parent-1') throw new Error('400: {"outcome":"rejected","error":"Invalid date"}');
    if (body.parentComponentId === 'parent-2') throw new Error('network response lost');
  }, (id, operation) => outcomes.set(id, operation));
  assert.equal(peak, 1); assert.equal(calls, 3);
  assert.equal(outcomes.get('row-0').status, 'Saved');
  assert.equal(outcomes.get('row-1').status, 'Failed');
  const unknown = outcomes.get('row-2');
  assert.equal(unknown.status, 'Unknown');
  assert.equal(operationForPayload({ value: 99 }, unknown).requestId, unknown.requestId);
  assert.equal(operationForPayload({ value: 99 }, unknown).payload.value, 10);
  const failed = outcomes.get('row-1');
  assert.equal(operationForPayload(failed.payload, failed).requestId, failed.requestId);
  assert.notEqual(operationForPayload({ ...failed.payload, value: 20 }, failed).requestId, failed.requestId);
});

test('ambiguous server/proxy/COMMIT failures remain Unknown; explicit rejection is Failed', () => {
  for (const error of ['500: {"outcome":"unknown","error":"connection lost"}', '502: Bad Gateway', '504: timeout']) {
    assert.equal(submissionFailure(new Error(error)).status, 'Unknown');
  }
  assert.equal(submissionFailure(new Error('409: {"error":"payload mismatch"}')).status, 'Failed');
});

test('UI wiring locks Unknown rows and retains progress/retry/discard controls', () => {
  const source = fs.readFileSync('client/src/pages/pms/RunningHours.tsx', 'utf8');
  assert.match(source, /const rowLocked = bulkUpdateRunningHours.isPending \|\| outcome\?\.status === 'Unknown'/);
  assert.match(source, /disabled=\{rowLocked\}/);
  assert.match(source, /discardBulkRow\(item.id\)/);
  assert.match(source, /bulkBusy.current/);
  assert.match(source, /rh-bulk-progress/);
  assert.doesNotMatch(source, /Promise\.all\(promises\)/);
});

test('result UI renders Unknown retry/discard, Saved without retry and disabled controls while busy', () => {
  const operation = operationForPayload({ value: 10 });
  const render = (status: 'Unknown' | 'Saved', busy: boolean) => renderToStaticMarkup(createElement(RhSubmissionResult, {
    id: 'row', operation: { ...operation, status }, ready: true, busy, canEdit: true, retry() {}, discard() {},
  }));
  assert.match(render('Unknown', false), /Retry/);
  assert.match(render('Unknown', false), /Discard/);
  assert.doesNotMatch(render('Saved', false), /<button/);
  assert.equal((render('Unknown', true).match(/disabled=""/g) || []).length, 2);
});

test('cold metadata or missing identity aborts rather than borrowing from the pool', async () => {
  for (const failure of ['metadata', 'identity']) {
    const h = makeHarness(5, 1500, failure === 'identity' ? '' : 'SHORE-FIXTURE');
    h.seed(1);
    if (failure === 'metadata') h.failMetadata();
    await assert.rejects(h.storage.cascadeRunningHoursUpdate(identified()));
    assert.equal(h.receipts.size, 0);
    assert.equal(h.data.sync_field_log.length, 0);
    assert.equal(h.data.running_hours_audit.length, 0);
    assert.equal(h.nestedCheckouts, 0);
    clean(h);
  }
});

test('a later logging failure rolls back previously staged parent, stamp and child work', async () => {
  const h = makeHarness();
  h.seed(1, { stamps: true });
  h.failAtLogInsert(3); // parent log and stamp log staged, then inherited log fails
  await assert.rejects(h.storage.cascadeRunningHoursUpdate(identified()));
  assert.equal(h.data.components[0].currentCumulativeRH, '1000');
  assert.equal(h.data.rotational_items[0].currentRh, '150');
  assert.equal(h.data.running_hours_audit.length, 0);
  assert.equal(h.data.sync_field_log.length, 0);
  assert.equal(h.receipts.size, 0);
  clean(h);
});

test('meter replacement and zero renewal preserve inherited total and skip stamp accrual', async () => {
  for (const value of [0, 100]) {
    const h = makeHarness();
    h.seed(1, { overlap: true, stamps: true });
    await h.storage.cascadeRunningHoursUpdate({
      ...identified(), mode: 'setTotal', value, meterReplaced: true, isRenewalReset: true,
      oldMeterFinal: '1000', newMeterStart: String(value),
    });
    assert.equal(h.data.components[0].currentCumulativeRH, String(value));
    assert.equal(h.data.components[0].meterReplacedLastRh, '1000');
    assert.equal(h.data.components[1].currentCumulativeRH, String(1000 + value));
    assert.equal(h.data.components[1].rhCurrentInheritedCached, String(1000 + value));
    assert.equal(h.data.components[2].currentCumulativeRH, String(value));
    assert.equal(h.data.rotational_items[0].currentRh, '150');
    clean(h);
  }
});

test('controlled unrelated occupancy still completes without nested logging checkouts', async () => {
  const h = makeHarness(5);
  h.seed(20);
  const releaseBackground = await h.pool.acquire();
  const timings = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const start = performance.now();
    await h.storage.cascadeRunningHoursUpdate(identified(`parent-${i}`));
    return { component: `parent-${i}`, elapsedMs: Number((performance.now() - start).toFixed(2)) };
  }));
  releaseBackground();
  assert.equal(h.pool.timeouts, 0);
  assert.equal(h.nestedCheckouts, 0);
  clean(h);
  console.log(JSON.stringify({
    evidence: 'ISOLATED FAKE POOL, not PostgreSQL', poolSize: 5,
    connectionTimeoutMs: h.pool.timeoutMs, cache: 'cold',
    backgroundLoad: 'one connection held throughout the run', timings,
  }));
});

test('migration and table classification retain the explicit local-only contract', async () => {
  const migration = fs.readFileSync('migrations/194_rh_cascade_requests.sql', 'utf8');
  assert.match(migration, /CREATE TABLE IF NOT EXISTS rh_cascade_requests/);
  assert.doesNotMatch(migration, /\bCHECK\s*\(|\bCREATE TYPE\b|\bINSERT INTO\b/i);
  assert.doesNotMatch(migration, /tenant_id/);
  const { SYNC_CONFIG } = await import('../../shared/syncConfig');
  assert.equal(SYNC_CONFIG.rh_cascade_requests.category, 'NO_SYNC');
  assert.equal(SYNC_CONFIG.rh_cascade_requests.direction, 'none');
  // Static contract only: no actual migration execution here.
});

test('real scheduler catches a failed pre-loop query and releases its in-flight guard', async () => {
  let calls = 0;
  const scheduler = loadFile('server/services/shoreWoDailyScheduler.ts', {
    '../modules/sync/syncRole': { isShipInstance: async () => false },
    '../modules/sync/syncDiagLogger': { syncDiag() {} },
    '../modules/work-orders/repositories/workOrderReconcileRepository': {
      getProvisionedVesselIds: async () => { calls++; throw new Error('pool checkout timeout'); },
    },
    './jobDueScanner': { jobDueScanner: {} },
  }).shoreWoDailyScheduler;
  await scheduler.runSweep();
  await scheduler.runSweep();
  assert.equal(calls, 2, 'second sweep is not permanently blocked');
});

test('service returns committed replay before unchanged/same-day rules and preserves authorization', async () => {
  let currentChecks = 0, lookups = 0;
  class ValidationError extends Error {}
  class ForbiddenError extends Error {}
  const stored = { updatedComponents: 3, auditsCreated: 3, workOrdersGenerated: 0, workOrders: [] };
  const service = loadFile('server/modules/running-hours/services/runningHoursService.ts', {
    '../repositories/runningHoursRepository': {
      getComponent: async () => ({ cuuid: 'parent-0', vesselId: 'vessel-1', currentCumulativeRH: '1010', lastUpdated: '2026-11-13' }),
      getPmsVesselSettings: async () => ({ rhValidationEnabled: true }),
      findRhCascadeRequest: async () => { lookups++; return stored; },
    },
    '../utils/rhValidation': { ...rhValidation, validateRHMonotonicity: () => { currentChecks++; throw new Error('must not validate successful replay'); } },
    '../utils/readingDate': readingDate,
    '../../shared/errors': { ValidationError, ForbiddenError, NotFoundError: class extends Error {} },
    'zod': { z }, '@shared/schema': { cascadeRunningHoursSchema },
    '../utils/rhCascadeOperation': { rhPayloadHash },
  });
  const body = { ...payload(), requestId: randomUUID() };
  assert.deepEqual(await service.cascadeUpdate(body, 'Ship'), stored);
  assert.equal(currentChecks, 0); assert.equal(lookups, 1);
  await assert.rejects(service.cascadeUpdate({ ...body, rhValidationEnabled: false }, 'Ship'),
    (error: unknown) => error instanceof ForbiddenError);
  assert.equal(lookups, 1, 'authorization rejection must precede replay lookup');
});

test('actual service/storage/logger chain persists full response and replays concurrent requests before fresh RH rules', async () => {
  const h = makeHarness();
  h.seed(1, { overlap: true, stamps: true });
  class ValidationError extends Error {}
  const service = loadFile('server/modules/running-hours/services/runningHoursService.ts', {
    '../repositories/runningHoursRepository': {
      getComponent: async (id: string) => ({ ...h.data.components.find(row => row.cuuid === id) }),
      getPmsVesselSettings: async () => ({ rhValidationEnabled: true }),
      findRhCascadeRequest: h.requestRepo.findRhCascadeRequest,
      cascadeRunningHoursUpdate: (data: any) => h.storage.cascadeRunningHoursUpdate(data),
    },
    '../utils/rhValidation': rhValidation,
    '../utils/readingDate': readingDate,
    '../../shared/errors': { ValidationError, ForbiddenError: class extends Error {}, NotFoundError: class extends Error {} },
    'zod': { z }, '@shared/schema': { cascadeRunningHoursSchema },
    '../utils/rhCascadeOperation': { rhPayloadHash },
  });
  const body = { ...payload(), requestId: randomUUID() };
  const results = await Promise.all(Array.from({ length: 10 }, () => service.cascadeUpdate(body, 'Ship')));
  assert.equal(h.data.components[0].currentCumulativeRH, '1010');
  assert.equal(h.data.rotational_items[0].currentRh, '160.00');
  assert.ok(results[0].validation, 'stored result includes service validation metadata');
  const replay = await service.cascadeUpdate(body, 'Ship');
  assert.deepEqual(JSON.parse(JSON.stringify(replay)), JSON.parse(JSON.stringify(results[0])));
  assert.equal(h.data.running_hours_audit.length, 3);
  clean(h);
});

test('identified unchanged Set Total stores a no-change result and replays it without auditing', async () => {
  const h = makeHarness();
  h.seed(1);
  const operation = {
    ...identified(), mode: 'setTotal', value: 1000,
    validateFreshParent: () => ({ noChange: true, validation: { actualIncrease: 0 } }),
  };
  const result = await h.storage.cascadeRunningHoursUpdate(operation);
  assert.equal(result.noChange, true);
  assert.equal(h.receipts.size, 1);
  assert.equal(h.data.running_hours_audit.length, 0);
  assert.equal((await h.storage.cascadeRunningHoursUpdate(operation)).noChange, true);
  clean(h);
});

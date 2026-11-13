// No application bootstrap, secrets, network or database driver is imported.
// These fixtures execute the real logger, request repository and cascade method.
import fs from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { transformSync } from 'esbuild';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { requireReadingDayInput, formatReadingDay, parseReadingDayStrict } from '../../server/modules/running-hours/utils/readingDate';
import { validateRHMonotonicity } from '../../server/modules/running-hours/utils/rhValidation';

export class FixturePool {
  active = 0;
  peak = 0;
  timeouts = 0;
  checkouts = 0;
  private waiting: Array<() => void> = [];
  constructor(public capacity: number, public timeoutMs = 1500) {}
  async acquire() {
    this.checkouts++;
    if (this.active >= this.capacity) {
      await new Promise<void>((resolve, reject) => {
        const ready = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => {
          this.waiting = this.waiting.filter(item => item !== ready);
          this.timeouts++;
          reject(new Error('timeout exceeded when trying to connect'));
        }, this.timeoutMs);
        this.waiting.push(ready);
      });
    } else {
      this.active++;
      this.peak = Math.max(this.peak, this.active);
    }
    let released = false;
    return () => {
      if (released) throw new Error('fixture connection released twice');
      released = true;
      const next = this.waiting.shift();
      if (next) next(); else this.active--;
    };
  }
  async use<T>(fn: () => T | Promise<T>): Promise<T> {
    const release = await this.acquire();
    try { return await fn(); } finally { release(); }
  }
  get waiters() { return this.waiting.length; }
}

const quiet = { log() {}, warn() {}, error() {} };
export function loadSource(source: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const module = { exports: {} as any };
  const code = transformSync(source, {
    loader: 'ts', format: 'cjs', target: 'es2022', supported: { 'dynamic-import': false },
  }).code;
  vm.runInNewContext(code, {
    module, exports: module.exports, console: quiet, process: { env: {} },
    Date, Map, Set, WeakMap, Promise, JSON, Object, Error, Number, String,
    require(name: string) {
      if (!(name in imports)) throw new Error(`Forbidden fixture dependency: ${name}`);
      return imports[name];
    },
    ...globals,
  });
  return module.exports;
}
export function loadFile(path: string, imports: Record<string, unknown>, globals?: Record<string, unknown>) {
  return loadSource(fs.readFileSync(path, 'utf8'), imports, globals);
}

export const tables = {
  components: { name: 'components', cuuid: 'cuuid', id: 'id', parentId: 'parentId',
    vesselId: 'vesselId', rhCounterType: 'rhCounterType', rhMasterComponentId: 'rhMasterComponentId', rhCounterSource: 'rhCounterSource' },
  runningHoursAudit: { name: 'running_hours_audit' },
  rotationalItems: { name: 'rotational_items', riuuid: 'riuuid', vesselId: 'vesselId', stamp: 'stamp', status: 'status', isDeleted: 'isDeleted' },
  syncFieldLog: { name: 'sync_field_log' },
  syncFieldLogFailures: { name: 'sync_field_log_failures' },
};
type Row = Record<string, any>;
const eq = (key: string, value: unknown) => (row: Row) => row[key] === value;
const or = (...conditions: Array<(row: Row) => boolean>) => (row: Row) => conditions.some(fn => fn(row));
const and = (...conditions: Array<(row: Row) => boolean>) => (row: Row) => conditions.every(fn => fn(row));
const inArray = (key: string, values: unknown[]) => (row: Row) => values.includes(row[key]);

export function makeHarness(capacity = 5, timeoutMs = 1500, identity = 'SHORE-FIXTURE') {
  const pool = new FixturePool(capacity, timeoutMs);
  const data: Record<string, Row[]> = Object.fromEntries(Object.values(tables).map(table => [table.name, []]));
  const receipts = new Map<string, Row>();
  const locks = new Map<string, Promise<void>>();
  let logFailure = false;
  let logInsertCount = 0;
  let failAtLogInsert: number | undefined;
  let metadataFailure = false;
  let serializationValue: unknown;
  let nestedCheckouts = 0;
  const diagnostics: string[] = [];
  class ConflictError extends Error { statusCode = 409; }
  const dialect = new PgDialect();
  const lock = async (key: string) => {
    const before = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const after = new Promise<void>(resolve => { release = resolve; });
    locks.set(key, after);
    await before;
    return () => { release(); if (locks.get(key) === after) locks.delete(key); };
  };
  function executor(transaction = false) {
    const staged: Record<string, Row[]> = {};
    const stagedReceipts = new Map<string, Row>();
    const releases: Array<() => void> = [];
    const view = (name: string) => [...(data[name] || []).map(row =>
      staged[name]?.find(item => item.cuuid && item.cuuid === row.cuuid ||
        item.riuuid && item.riuuid === row.riuuid) ?? row),
      ...(staged[name] || []).filter(row => !row.cuuid && !row.riuuid)];
    const run = async <T>(fn: () => T | Promise<T>) => transaction ? fn() : pool.use(fn);
    const put = (name: string, row: Row) => {
      const target = transaction ? (staged[name] ??= []) : data[name];
      const key = row.cuuid ? 'cuuid' : row.riuuid ? 'riuuid' : null;
      const index = key ? target.findIndex(item => item[key] === row[key]) : -1;
      if (index >= 0) target[index] = row; else target.push(row);
    };
    const builder = (work: () => unknown) => {
      const chain: any = {
        where(fn: (row: Row) => boolean) { predicate = fn; return chain; },
        limit(n: number) { limit = n; return chain; },
        returning() { return chain; },
        then(resolve: (value: unknown) => void, reject: (err: unknown) => void) { return run(work).then(resolve, reject); },
      };
      let predicate = (_: Row) => true, limit = Infinity;
      return { chain, matches: (rows: Row[]) => rows.filter(predicate).slice(0, limit) };
    };
    const api: any = {
      select() {
        return { from(table: { name: string }) {
          const b = builder(() => b.matches(view(table.name)).map(row => ({ ...row })));
          return b.chain;
        } };
      },
      update(table: { name: string }) {
        return { set(values: Row) {
          const b = builder(() => b.matches(view(table.name)).map(row => {
            const updated = { ...row, ...values }; put(table.name, updated); return updated;
          }));
          return b.chain;
        } };
      },
      insert(table: { name: string }) {
        return { values(values: Row | Row[]) {
          const b = builder(() => {
            if (table.name === 'sync_field_log' && (logFailure || ++logInsertCount === failAtLogInsert)) throw new Error('injected log INSERT failure');
            return (Array.isArray(values) ? values : [values]).map(value => {
              const row = { ...value };
              if (table.name === 'running_hours_audit') {
                row.rhauuid = randomUUID();
                if (serializationValue !== undefined) row.fixture = serializationValue;
              }
              put(table.name, row);
              return row;
            });
          });
          return b.chain;
        } };
      },
      async execute(statement: any) {
        return run(async () => {
          const query = dialect.sqlToQuery(statement);
          const text = query.sql;
          const p = query.params;
          if (text.includes('pg_advisory_xact_lock')) { releases.push(await lock(String(p[0]))); return { rows: [] }; }
          if (text.includes('SELECT vessel_id, parent_component_id')) {
            const row = stagedReceipts.get(String(p[0])) ?? receipts.get(String(p[0]));
            return { rows: row ? [row] : [] };
          }
          if (text.includes('INSERT INTO rh_cascade_requests')) {
            const row = { vessel_id: p[1], parent_component_id: p[2], payload_hash: p[3], result: JSON.parse(String(p[4])) };
            if (transaction) stagedReceipts.set(String(p[0]), row); else receipts.set(String(p[0]), row);
            return { rows: [] };
          }
          if (text.includes('FROM sync_settings')) return { rows: [{ setting_value: identity }] };
          if (text.includes('FROM pg_attribute')) {
            if (metadataFailure) throw new Error('injected metadata failure');
            return { rows: [{ attname: 'id' }] };
          }
          throw new Error(`Unexpected fixture SQL: ${text}`);
        });
      },
      commit() {
        for (const [name, rows] of Object.entries(staged)) for (const row of rows) {
          const key = row.cuuid ? 'cuuid' : row.riuuid ? 'riuuid' : null;
          const index = key ? data[name].findIndex(item => item[key] === row[key]) : -1;
          if (index >= 0) data[name][index] = row; else data[name].push(row);
        }
        for (const [id, row] of stagedReceipts) receipts.set(id, row);
      },
      releaseLocks() { releases.reverse().forEach(release => release()); },
      async transaction(fn: (tx: any) => Promise<unknown>) {
        return pool.use(async () => {
          const tx = executor(true);
          try { const result = await fn(tx); tx.commit(); return result; }
          finally { tx.releaseLocks(); }
        });
      },
    };
    return api;
  }
  const db = executor();
  const imports = {
    '../../db': {
      getDb: async () => { nestedCheckouts++; return db; },
      getPool: async () => { nestedCheckouts++; return { query: () => pool.use(() => ({ rows: [] })) }; },
    },
    '../../../shared/schema': tables,
    '../../../shared/syncConfig': { requiresFieldLogging: () => true },
    './syncDiagLogger': { syncDiag: (message: string) => diagnostics.push(message) },
    '../../middleware/requestContext': { getRequestContext: () => ({ actor: { actorId: 'actor-1', actorLabel: 'Chief Engineer' } }) },
    './oneWayApplier': { getColumnMeta: async (p: any) => {
      for (let i = 0; i < 6; i++) await p.query('fixture metadata');
      return { identityAlwaysCols: new Set(['id']) };
    } },
    './repository': { getSetting: async () => pool.use(() => 'SHORE-FIXTURE') },
    'drizzle-orm': { sql },
  };
  const logger = loadFile('server/modules/sync/fieldLogger.ts', imports);
  const requestRepo = loadFile('server/modules/running-hours/repositories/rhCascadeRequestRepository.ts', {
    'drizzle-orm': { sql }, '../../../db': { getDb: async () => db },
    '../../shared/errors': { ConflictError },
  });
  const source = fs.readFileSync('server/postgresStorage.ts', 'utf8');
  const method = source.slice(source.indexOf('  async cascadeRunningHoursUpdate('), source.indexOf('  async bulkCreateComponents('));
  const stamp = source.slice(source.indexOf('  private async accrueStampRhDelta('), source.indexOf('  // Public wrapper for RH paths'));
  // Dynamic imports in the storage method use these strict, read-only fixture stubs.
  const storageImports = {
    './modules/running-hours/rhEventComparator': { selectWinningRhEvent: async () => null },
    './db': { getPool: async () => ({}) },
  };
  const StorageWithImports = loadSource(`export class FixtureStorage { ${stamp}\n${method} }`, storageImports, {
    getDb: async () => db, ...tables, sql, eq, or, and, inArray,
    requireReadingDayInput, formatReadingDay, parseReadingDayStrict,
    getAuditActor: () => ({ actorLabel: 'Chief Engineer' }),
    enforceFreshRHMonotonicity: (input: any) => {
      const result = validateRHMonotonicity(input);
      if (!result.allowed) throw new Error(result.message);
      return result;
    },
    logFieldChanges: logger.logFieldChanges, ...requestRepo,
  }).FixtureStorage;
  return {
    pool, db, logger, requestRepo, data, receipts, diagnostics,
    storage: new StorageWithImports(),
    get nestedCheckouts() { return nestedCheckouts; },
    failLogs(value = true) { logFailure = value; },
    failAtLogInsert(value: number) { failAtLogInsert = value; },
    failMetadata() { metadataFailure = true; },
    failSerialization(value: unknown) { serializationValue = value; },
    seed(count: number, options: { overlap?: boolean; stamps?: boolean } = {}) {
      for (let i = 0; i < count; i++) {
        const parent = `parent-${i}`;
        const base = { vesselId: 'vessel-1', currentCumulativeRH: '1000', lastUpdated: '2026-11-01', isDeleted: false, meterReplacedLastRh: '0' };
        data.components.push(
          { ...base, cuuid: parent, id: parent, componentCode: `M${i}`, rhCounterType: 'MASTER', rhCurrentMaster: '1000', currentStamp: options.stamps ? `stamp-${i}` : null },
          { ...base, cuuid: `inherited-${i}`, id: `inherited-${i}`, rhCounterType: 'INHERITED', rhMasterComponentId: parent, parentId: options.overlap ? parent : null },
          { ...base, cuuid: `child-${i}`, id: `child-${i}`, parentId: parent, rhCounterType: 'NOT_RH_DRIVEN' },
        );
        if (options.stamps) data.rotational_items.push({ riuuid: `item-${i}`, vesselId: 'vessel-1', stamp: `stamp-${i}`, status: 'Installed', isDeleted: false, currentRh: '150' });
      }
    },
  };
}

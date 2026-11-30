import { sql } from 'drizzle-orm';
import { companyStandardGraceSettings } from '@shared/schema';
import { getDb } from '../db';
import { logFieldChanges } from '../modules/sync/fieldLogger';
import { workOrderProjection } from '../modules/work-orders/repositories/workOrderPagingProjection';
import { isObservable, observationBasis } from '../modules/work-orders/services/workOrderObservationPolicy';

export const OBSERVATION_BATCH_SIZE = 100;
const DAY = 86_400_000;
type Dependencies = {
  database: typeof getDb;
  log: typeof logFieldChanges;
  now: () => Date;
};
const defaults: Dependencies = { database: getDb, log: logFieldChanges, now: () => new Date() };
type ObservationRole = 'ship' | 'shore';
type ObservationOptions = { expectedRole?: ObservationRole; logSource?: string };

/** Explicit deployment opt-in, not an application/user setting. Omitted from
 * normal startup commands. Supply one vessel UUID per approved pilot deployment.
 */
export function observationDeploymentVessels(args = process.argv): string[] {
  const prefix = '--work-order-status-observer-vessel=';
  const ids = Array.from(new Set(args.filter(arg => arg.startsWith(prefix)).map(arg => arg.slice(prefix.length))));
  if (ids.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) || ids.length > 2)
    throw new Error('Work Order observer requires one or two approved pilot vessel UUIDs');
  return ids;
}

export function nextObservationDelay(now: Date): number {
  const next = new Date(now);
  next.setUTCHours(0, 10, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return Math.min(DAY, next.getTime() - now.getTime());
}

class ObservationStopped extends Error {}

export class WorkOrderStatusObserver {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private busy = false;
  private epoch = 0;
  constructor(private readonly deps: Dependencies = defaults) {}
  isStarted() { return this.active; }
  start(vessels = observationDeploymentVessels()) {
    if (this.active || !vessels.length) return;
    this.active = true;
    const epoch = ++this.epoch;
    const tick = async () => {
      let failed = false;
      try { failed = (await this.runOnce(vessels)).skipped; }
      catch (error) { failed = true; console.error('[WOObservation] Failed; committed batches retained, retry in 5m', error); }
      if (this.active && epoch === this.epoch) {
        this.timer = setTimeout(tick, failed ? 300_000 : nextObservationDelay(this.deps.now()));
        this.timer.unref?.();
      }
    };
    // Catch-up on every process/role startup; status-only writes make replay safe.
    void tick();
  }
  stop() {
    this.active = false;
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async runOnce(vessels: string[], options: ObservationOptions = {}) {
    if (this.busy || !vessels.length) return { scanned: 0, changed: 0, skipped: true };
    this.busy = true;
    const epoch = this.epoch;
    const expectedRole = options.expectedRole ?? 'ship';
    const logSource = options.logSource ?? 'ship-status-observation';
    let scanned = 0, changed = 0, cursor = '', ceiling: string | undefined;
    const reference = this.deps.now();
    console.info('[WOObservation] Started', {
      reference: reference.toISOString(), vessels: vessels.length, expectedRole, logSource,
    });
    try {
      const db = await this.deps.database();
      for (;;) {
        if (epoch !== this.epoch) break;
        const batch = await db.transaction(async tx => {
          await tx.execute(sql`SET LOCAL statement_timeout='15s'`);
          await tx.execute(sql`SET LOCAL lock_timeout='2s'`);
          const assertExpectedRole = async () => {
            if (epoch !== this.epoch) throw new ObservationStopped();
            // Same connection, fail closed. SHARE keeps role stable through commit;
            // a role re-tag waits at most this short batch and stops the next one.
            const result = await tx.execute(sql`SELECT setting_value FROM sync_settings
              WHERE setting_key='instance_id' AND is_deleted=false FOR SHARE`);
            const databaseIdentity = String(result.rows[0]?.setting_value ?? '').trim();
            // Shore Generate Now uses the same DB-first/env-second identity as
            // syncRole. Preserve the scheduled ship observer's DB-only guard.
            const identity = databaseIdentity || (expectedRole === 'shore'
              ? String(process.env.SYNC_INSTANCE_ID ?? '').trim()
              : '');
            const normalizedIdentity = identity.toUpperCase();
            const isShip = normalizedIdentity.startsWith('SHIP-') && normalizedIdentity !== 'SHIP-VESSELNAME';
            const isKnownShore = !!normalizedIdentity
              && !isShip
              && normalizedIdentity !== 'UNKNOWN'
              && normalizedIdentity !== 'SHIP-VESSELNAME'
              && normalizedIdentity !== 'SHORE-VESSELNAME';
            if ((expectedRole === 'ship' && !isShip) || (expectedRole === 'shore' && !isKnownShore))
              throw new ObservationStopped();
          };
          await assertExpectedRole();
          const lock = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(733195) AS acquired`);
          if (lock.rows[0]?.acquired !== true) throw new ObservationStopped();
          if (ceiling === undefined) {
            const max = await tx.execute(sql`SELECT max(wouuid) AS ceiling FROM work_orders
              WHERE vessel_id IN (${sql.join(vessels.map(id => sql`${id}`), sql`,`)})
                AND data_scope='vessel' AND is_deleted IS DISTINCT FROM TRUE`);
            ceiling = String(max.rows[0]?.ceiling ?? '');
          }
          const keys = await tx.execute(sql`SELECT wouuid FROM work_orders
            WHERE vessel_id IN (${sql.join(vessels.map(id => sql`${id}`), sql`,`)})
              AND data_scope='vessel' AND is_deleted IS DISTINCT FROM TRUE
              AND wouuid>${cursor} AND wouuid<=${ceiling}
            ORDER BY wouuid LIMIT ${OBSERVATION_BATCH_SIZE} FOR UPDATE`);
          if (!keys.rows.length) return { count: 0, changes: 0, cursor };
          const ids = keys.rows.map(row => String(row.wouuid));
          const company = (await tx.select().from(companyStandardGraceSettings).limit(1))[0];
          // One calculation statement/snapshot; no copied status calculator.
          const projection = workOrderProjection({ vesselIds: vessels }, reference, company, undefined, {
            sourcePredicate: sql`w.wouuid IN (${sql.join(ids.map(id => sql`${id}`), sql`,`)})`,
          });
          const rows = (await tx.execute(sql`${projection} SELECT * FROM projection ORDER BY wouuid`)).rows;
          let changes = 0;
          for (const row of rows) {
            if (epoch !== this.epoch) throw new ObservationStopped();
            if (!isObservable(row) || row.current_status === row._effective) continue;
            const basis = observationBasis(row, reference, company);
            const oldValues = {
              currentStatus: row.current_status, currentStatusAt: row.current_status_at,
              currentStatusBasis: row.current_status_basis,
            };
            const newValues = { currentStatus: row._effective, currentStatusAt: reference, currentStatusBasis: basis };
            await tx.execute(sql`UPDATE work_orders SET current_status=${row._effective},
              current_status_at=${reference.toISOString()}::timestamptz,
              current_status_basis=${JSON.stringify(basis)}::jsonb, updated_at=clock_timestamp()
              WHERE wouuid=${row.wouuid}`);
            // One connection per batch, sequential logging. Throw => entire batch rollback.
            const logs = await this.deps.log('work_orders', String(row.wouuid), String(row.vessel_id),
              oldValues, newValues, logSource, tx);
            if (logs < 1) throw new Error('Changed observation produced no sync field logs');
            changes++;
          }
          await assertExpectedRole();
          return { count: ids.length, changes, cursor: ids[ids.length - 1] };
        });
        scanned += batch.count; changed += batch.changes; cursor = batch.cursor;
        if (batch.count < OBSERVATION_BATCH_SIZE) break;
        // Yield between transactions; no open connection while yielding.
        await new Promise(resolve => setImmediate(resolve));
      }
      return { scanned, changed, skipped: false };
    } catch (error) {
      if (error instanceof ObservationStopped) return { scanned, changed, skipped: true };
      throw error;
    } finally {
      this.busy = false;
      console.info('[WOObservation] Finished', { reference: reference.toISOString(), scanned, changed });
    }
  }

  /**
   * Generate Now is a shore-only action in the complete-online installation.
   * Keep the periodic observer ship-only; this explicit path records the same
   * diagnostic snapshot on shore after a successful Generate Now run.
   */
  runAfterGenerateNow(vesselId: string) {
    if (!vesselId) return Promise.resolve({ scanned: 0, changed: 0, skipped: true });
    return this.runOnce([vesselId], {
      expectedRole: 'shore',
      logSource: 'shore-generate-now-status-observation',
    });
  }
}

export const workOrderStatusObserver = new WorkOrderStatusObserver();

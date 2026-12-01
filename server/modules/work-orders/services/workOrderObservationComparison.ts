import { sql } from 'drizzle-orm';
import { companyStandardGraceSettings } from '@shared/schema';
import { getDb } from '../../../db';
import { workOrderProjection } from '../repositories/workOrderPagingProjection';
import { compareObservation } from './workOrderObservationPolicy';

/** Diagnostic report only; never used by list/count/export/workflow paths.
 * Read-only transactions and keyset batches, with streamed output.
 */
export async function compareWorkOrderObservations(
  vesselId: string,
  emit: (row: Record<string, unknown>) => Promise<void>,
  reference = new Date(),
  database = getDb,
) {
  const db = await database();
  let cursor = '', ceiling: string | undefined, count = 0;
  for (;;) {
    const batch = await db.transaction(async tx => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`);
      await tx.execute(sql`SET LOCAL statement_timeout='15s'`);
      const role = (await tx.execute(sql`SELECT setting_value FROM sync_settings
        WHERE setting_key='instance_id' AND is_deleted=false LIMIT 1`)).rows[0]?.setting_value;
      if (!role || String(role).toUpperCase().startsWith('SHIP-'))
        throw new Error('Observation comparison is shore-only; a configured shore identity is required');
      if (ceiling === undefined) {
        ceiling = String((await tx.execute(sql`SELECT max(wouuid) AS ceiling FROM work_orders
          WHERE vessel_id=${vesselId}`)).rows[0]?.ceiling ?? '');
      }
      // Include tombstones and fleet-converted rows so retained observations can be
      // labelled no longer calculated, rather than disappearing from the report.
      const raw = (await tx.execute(sql`SELECT wouuid,work_order_no,current_status,current_status_at
        FROM work_orders WHERE vessel_id=${vesselId} AND wouuid>${cursor} AND wouuid<=${ceiling}
        ORDER BY wouuid LIMIT 100`)).rows;
      if (!raw.length) return [];
      const company = (await tx.select().from(companyStandardGraceSettings).limit(1))[0];
      const predicate = (ids: string[]) => sql`w.wouuid IN (${sql.join(ids.map(id => sql`${id}`), sql`,`)})`;
      const projection = workOrderProjection({ vesselIds: [vesselId] }, reference, company, vesselId,
        { sourcePredicate: predicate(raw.map(row => String(row.wouuid))) });
      const current = (await tx.execute(sql`${projection} SELECT * FROM projection`)).rows;
      const byId = new Map(current.map(row => [row.wouuid, row]));
      return raw.map(saved => {
        const row = byId.get(saved.wouuid) ?? { ...saved, is_deleted: true };
        return {
          wouuid: saved.wouuid, workOrderNo: saved.work_order_no,
          shipStatus: saved.current_status, shipSampleTime: saved.current_status_at,
          shoreStatus: row._effective ?? null,
          shoreTab: row._effective === 'Active' ? 'Scheduled'
            : ['Due', 'Due (Grace P)'].includes(String(row._effective)) ? 'Due'
              : row._effective === 'Overdue' ? 'Overdue' : null,
          classification: compareObservation(row),
          meaning: 'Last recorded observation, not live or authoritative. Historical calculation inputs are not retained; differences do not establish a cause.',
        };
      });
    });
    // No database connection held while the consumer writes a file or stdout.
    for (const row of batch) { await emit(row); count++; }
    if (batch.length < 100) return count;
    cursor = String(batch[batch.length - 1].wouuid);
  }
}

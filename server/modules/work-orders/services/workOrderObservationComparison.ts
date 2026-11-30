import { sql } from 'drizzle-orm';
import { companyStandardGraceSettings } from '@shared/schema';
import { getDb } from '../../../db';
import { workOrderProjection } from '../repositories/workOrderPagingProjection';
import { compareObservation, observationBasis } from './workOrderObservationPolicy';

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
      // Include tombstones and fleet-converted rows so retained snapshots can be
      // labelled no longer calculated, rather than disappearing from the report.
      const raw = (await tx.execute(sql`SELECT wouuid,work_order_no,current_status,current_status_at,current_status_basis
        FROM work_orders WHERE vessel_id=${vesselId} AND wouuid>${cursor} AND wouuid<=${ceiling}
        ORDER BY wouuid LIMIT 100`)).rows;
      if (!raw.length) return [];
      const company = (await tx.select().from(companyStandardGraceSettings).limit(1))[0];
      const predicate = (ids: string[]) => sql`w.wouuid IN (${sql.join(ids.map(id => sql`${id}`), sql`,`)})`;
      const projection = workOrderProjection({ vesselIds: [vesselId] }, reference, company, vesselId,
        { sourcePredicate: predicate(raw.map(row => String(row.wouuid))) });
      const current = (await tx.execute(sql`${projection} SELECT * FROM projection`)).rows;
      const byId = new Map(current.map(row => [row.wouuid, row]));
      const atSample = new Map<string, string>();
      // At most 100 groups/queries per batch. Recalculate using CURRENT shore
      // inputs at the ship reference time only to establish time-only changes.
      const samples = new Map<string, string[]>();
      for (const row of raw) {
        const sample = (row.current_status_basis as any)?.ref;
        if (typeof sample !== 'string' || !Number.isFinite(Date.parse(sample))) continue;
        const ids = samples.get(sample) ?? [];
        ids.push(String(row.wouuid)); samples.set(sample, ids);
      }
      for (const [sample, ids] of Array.from(samples)) {
        const at = workOrderProjection({ vesselIds: [vesselId] }, new Date(sample), company, vesselId,
          { sourcePredicate: predicate(ids) });
        for (const row of (await tx.execute(sql`${at} SELECT wouuid,_effective FROM projection`)).rows)
          atSample.set(String(row.wouuid), String(row._effective));
      }
      return raw.map(saved => {
        const row = byId.get(saved.wouuid) ?? { ...saved, is_deleted: true };
        const shoreBasis = observationBasis(row, reference, company);
        return {
          wouuid: saved.wouuid, workOrderNo: saved.work_order_no,
          shipStatus: saved.current_status, shipSampleTime: saved.current_status_at,
          shoreStatus: row._effective ?? null,
          shoreTab: row._effective === 'Active' ? 'Scheduled'
            : ['Due', 'Due (Grace P)'].includes(String(row._effective)) ? 'Due'
              : row._effective === 'Overdue' ? 'Overdue' : null,
          classification: compareObservation(row, shoreBasis, atSample.get(String(row.wouuid))),
          shipBasis: saved.current_status_basis, shoreBasis,
          shoreStatusAtShipReferenceWithCurrentInputs: atSample.get(String(row.wouuid)) ?? null,
          meaning: 'Last ship observation, not live or authoritative. Input differences do not prove their cause.',
        };
      });
    });
    // No database connection held while the consumer writes a file or stdout.
    for (const row of batch) { await emit(row); count++; }
    if (batch.length < 100) return count;
    cursor = String(batch[batch.length - 1].wouuid);
  }
}

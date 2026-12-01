import { sql } from 'drizzle-orm';
import { getDb } from '../../../db';
import { ConflictError } from '../../shared/errors';
import type { RhCascadeIdentity, RhCascadeResult } from '../utils/rhCascadeOperation';

// Intentionally not part of shared synced schema/provisioning. This table belongs
// only to the resolved tenant database and is created by the separately run migration.
export async function findRhCascadeRequest(identity: RhCascadeIdentity, executor?: any): Promise<RhCascadeResult | undefined> {
  const db = executor ?? await getDb();
  const result = await db.execute(sql`
    SELECT vessel_id, parent_component_id, payload_hash, result
    FROM rh_cascade_requests WHERE request_id = ${identity.requestId}`);
  const row = result.rows[0];
  if (!row) return undefined;
  if (row.vessel_id !== identity.vesselId ||
      row.parent_component_id !== identity.parentComponentId ||
      row.payload_hash !== identity.payloadHash) {
    throw new ConflictError('Request ID already belongs to a different Running Hours operation.');
  }
  return row.result as RhCascadeResult;
}

export async function saveRhCascadeRequest(
  tx: any, identity: RhCascadeIdentity, result: RhCascadeResult, userUuid?: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO rh_cascade_requests
      (request_id, vessel_id, parent_component_id, payload_hash, result, created_by_uuid)
    VALUES (${identity.requestId}, ${identity.vesselId}, ${identity.parentComponentId},
      ${identity.payloadHash}, ${JSON.stringify(result)}::jsonb, ${userUuid ?? null})`);
}

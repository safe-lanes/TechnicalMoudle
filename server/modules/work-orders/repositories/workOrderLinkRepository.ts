// Work Order Batching (mig 202) — DB access for work_order_links. Every write is field-logged so it
// travels by sync (BOTH_EDITABLE). Rows are never hard-deleted: leaving a batch sets is_deleted.
import { and, eq, inArray, or } from 'drizzle-orm';
import { workOrderLinks, plannerDates, type InsertWorkOrderLink, type WorkOrderLink } from '@shared/schema';
import { getDb } from '../../../db';
import { logFieldChanges } from '../../sync';

/** Active links of one Master work order (the batch members). */
export async function findActiveByMaster(masterWoId: string): Promise<WorkOrderLink[]> {
  const db = await getDb();
  return db.select().from(workOrderLinks)
    .where(and(eq(workOrderLinks.masterWoId, masterWoId), eq(workOrderLinks.isDeleted, false)))
    .orderBy(workOrderLinks.linkedAt);
}

/** Active links in which any of these work orders takes part, as Master or as Inherited. */
export async function findActiveTouching(wouuids: string[]): Promise<WorkOrderLink[]> {
  if (wouuids.length === 0) return [];
  const db = await getDb();
  return db.select().from(workOrderLinks)
    .where(and(eq(workOrderLinks.isDeleted, false),
      or(inArray(workOrderLinks.masterWoId, wouuids), inArray(workOrderLinks.inheritedWoId, wouuids))));
}

/** Every active link of a vessel (lists and the planner mark Master / Inherited from this). */
export async function findActiveByVessel(vesselId: string): Promise<WorkOrderLink[]> {
  const db = await getDb();
  return db.select().from(workOrderLinks)
    .where(and(eq(workOrderLinks.vesselId, vesselId), eq(workOrderLinks.isDeleted, false)));
}

export async function create(data: InsertWorkOrderLink): Promise<WorkOrderLink> {
  const db = await getDb();
  const [row] = await db.insert(workOrderLinks).values(data).returning();
  try { await logFieldChanges('work_order_links', row.woluuid, row.vesselId, null, row, data.createdByUuid || 'system'); }
  catch (e) { console.error('[FieldLogger] work order link create:', e); }
  return row;
}

/** Marks an ACTIVE link as removed. Check and write are one statement: two requests cannot both remove it. */
export async function markRemoved(woluuid: string, reason: string, actor: { uuid: string | null; name: string | null }): Promise<WorkOrderLink | undefined> {
  const db = await getDb();
  const [before] = await db.select().from(workOrderLinks).where(eq(workOrderLinks.woluuid, woluuid));
  if (!before || before.isDeleted) return undefined;
  const now = new Date();
  const [row] = await db.update(workOrderLinks)
    .set({ isDeleted: true, removedReason: reason, removedAt: now, removedByUuid: actor.uuid, removedByName: actor.name, updatedAt: now, updatedByUuid: actor.uuid })
    .where(and(eq(workOrderLinks.woluuid, woluuid), eq(workOrderLinks.isDeleted, false)))
    .returning();
  if (!row) return undefined;
  try { await logFieldChanges('work_order_links', row.woluuid, row.vesselId, before, row, actor.uuid || 'system'); }
  catch (e) { console.error('[FieldLogger] work order link remove:', e); }
  return row;
}

/** The saved planned date (YYYY-MM-DD) of one Job + component on a vessel, or null. */
export async function findPlannedDate(vesselId: string, jobId: string, componentId: string): Promise<string | null> {
  const db = await getDb();
  const [row] = await db.select({ plannedDate: plannerDates.plannedDate }).from(plannerDates)
    .where(and(eq(plannerDates.vesselId, vesselId), eq(plannerDates.jobId, jobId), eq(plannerDates.componentId, componentId)));
  return row?.plannedDate || null;
}

/** Every active link (for marking the rows of a list that covers several vessels). */
export async function findActiveAll(): Promise<WorkOrderLink[]> {
  const db = await getDb();
  return db.select().from(workOrderLinks).where(eq(workOrderLinks.isDeleted, false));
}

/** Users whose own record carries this rank (designation) and who are assigned to the vessel. Often empty: the rank normally comes with the login. */
export async function findUserIdsByDesignation(rank: string, vesselId: string): Promise<string[]> {
  const db = await getDb();
  const { masterUsers, masterUserVessels } = await import('@shared/schema');
  const { sql } = await import('drizzle-orm');
  const rows = await db.select({ id: masterUsers.id }).from(masterUsers)
    .innerJoin(masterUserVessels, and(eq(masterUserVessels.userUuid, masterUsers.id), eq(masterUserVessels.vesselId, vesselId), eq(masterUserVessels.isActive, true)))
    .where(and(sql`lower(trim(${masterUsers.designation})) = ${rank.trim().toLowerCase()}`, eq(masterUsers.isDeleted, false)));
  return rows.map((r: { id: string }) => r.id);
}

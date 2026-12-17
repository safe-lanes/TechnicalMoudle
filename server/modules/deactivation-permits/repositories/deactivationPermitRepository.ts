import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import {
  components,
  deactivationPermits,
  deactivationPermitSubmissions,
  deactivationPermitWaivers,
  deactivationPermitWorkOrders,
  vessels,
  workOrders,
  type DeactivationPermit,
  type DeactivationPermitSubmission,
  type DeactivationPermitWaiver,
  type DeactivationPermitWorkOrder,
  type WorkOrder,
} from '@shared/schema';
import { getPostgresClient } from '../../../postgresClient';
import { getCurrentTenantContext } from '../../../utils/asyncLocalStorage';
import { logFieldChanges } from '../../sync';
import {
  formatPermitNumber,
  highestPermitInSeries,
  permitSeriesPrefix,
  type PermitSide,
} from '../../../utils/permitNumberSeries';
import { ConflictError } from '../../shared/errors';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

export async function findWorkOrder(workOrderId: string): Promise<WorkOrder | undefined> {
  const rows = await db()
    .select()
    .from(workOrders)
    .where(or(eq(workOrders.wouuid, workOrderId), eq(workOrders.id, workOrderId)))
    .limit(1);
  return rows[0];
}

export async function findVessel(vesselId: string) {
  const rows = await db()
    .select()
    .from(vessels)
    .where(or(eq(vessels.vuuid, vesselId), eq(vessels.id, vesselId)))
    .limit(1);
  return rows[0];
}

export async function findComponent(vesselId: string, componentCode: string) {
  const rows = await db()
    .select()
    .from(components)
    .where(and(eq(components.vesselId, vesselId), eq(components.componentCode, componentCode)))
    .limit(1);
  return rows[0];
}

export async function findComponentByUuid(cuuid: string) {
  const rows = await db()
    .select()
    .from(components)
    .where(eq(components.cuuid, cuuid))
    .limit(1);
  return rows[0];
}

export async function findPermitByUuid(dpuuid: string): Promise<DeactivationPermit | undefined> {
  const rows = await db()
    .select()
    .from(deactivationPermits)
    .where(eq(deactivationPermits.dpuuid, dpuuid))
    .limit(1);
  return rows[0];
}

export async function findActivePermitLinksForWorkOrder(workOrderId: string): Promise<DeactivationPermitWorkOrder[]> {
  return db()
    .select()
    .from(deactivationPermitWorkOrders)
    .where(
      and(
        eq(deactivationPermitWorkOrders.workOrderId, workOrderId),
        eq(deactivationPermitWorkOrders.isDeleted, false),
        isNull(deactivationPermitWorkOrders.unlinkedAt),
      ),
    );
}

export async function findActiveLinksForPermit(permitUuid: string): Promise<DeactivationPermitWorkOrder[]> {
  return db()
    .select()
    .from(deactivationPermitWorkOrders)
    .where(
      and(
        eq(deactivationPermitWorkOrders.permitUuid, permitUuid),
        eq(deactivationPermitWorkOrders.isDeleted, false),
        isNull(deactivationPermitWorkOrders.unlinkedAt),
      ),
    )
    .orderBy(asc(deactivationPermitWorkOrders.linkedAt));
}

export async function findOpenPermitForWorkOrder(workOrderId: string): Promise<DeactivationPermit | null> {
  const links = await findActivePermitLinksForWorkOrder(workOrderId);
  for (const link of links) {
    const permit = await findPermitByUuid(link.permitUuid);
    if (permit && !permit.isDeleted && !permit.reactivatedAt && !permit.closedUnusedAt) {
      return permit;
    }
  }
  return null;
}

export async function findSubmissionsForPermit(permitUuid: string): Promise<DeactivationPermitSubmission[]> {
  return db()
    .select()
    .from(deactivationPermitSubmissions)
    .where(
      and(
        eq(deactivationPermitSubmissions.permitUuid, permitUuid),
        eq(deactivationPermitSubmissions.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitSubmissions.submissionNo), asc(deactivationPermitSubmissions.submittedAt));
}

export async function findOpenWaiverForWorkOrder(workOrderId: string): Promise<DeactivationPermitWaiver | null> {
  const rows = await db()
    .select()
    .from(deactivationPermitWaivers)
    .where(
      and(
        eq(deactivationPermitWaivers.workOrderId, workOrderId),
        eq(deactivationPermitWaivers.isDeleted, false),
        isNull(deactivationPermitWaivers.withdrawnAt),
      ),
    )
    .orderBy(asc(deactivationPermitWaivers.requestedAt));
  return rows[0] ?? null;
}

export async function hasAnyPermitOrWaiverForWorkOrder(workOrderId: string): Promise<boolean> {
  const links = await db()
    .select({ dpwuuid: deactivationPermitWorkOrders.dpwuuid })
    .from(deactivationPermitWorkOrders)
    .where(
      and(
        eq(deactivationPermitWorkOrders.workOrderId, workOrderId),
        eq(deactivationPermitWorkOrders.isDeleted, false),
        isNull(deactivationPermitWorkOrders.unlinkedAt),
      ),
    )
    .limit(1);
  if (links.length > 0) return true;

  const waivers = await db()
    .select({ dpwvuuid: deactivationPermitWaivers.dpwvuuid })
    .from(deactivationPermitWaivers)
    .where(
      and(
        eq(deactivationPermitWaivers.workOrderId, workOrderId),
        eq(deactivationPermitWaivers.isDeleted, false),
      ),
    )
    .limit(1);
  return waivers.length > 0;
}

export async function listOpenWorkOrdersForVessel(vesselId: string): Promise<WorkOrder[]> {
  return db()
    .select()
    .from(workOrders)
    .where(and(eq(workOrders.vesselId, vesselId), eq(workOrders.isDeleted, false)));
}

/**
 * Create a new Deactivation Permit + its origin Work Order link in one transaction,
 * guarded by a per-vessel PostgreSQL advisory lock so concurrent calls never collide.
 */
export async function createPermitWithNumberInTx(params: {
  vesselId: string;
  vessel: { vCode?: string | null; id?: number | string | null; vuuid?: string | null };
  side: PermitSide;
  yearShort?: number;
  componentId: string;
  voluntary: boolean;
  contents: Record<string, unknown>;
  originWorkOrderId: string;
  actorUuid: string | null;
  actorName: string | null;
}): Promise<{ permit: DeactivationPermit; originLink: DeactivationPermitWorkOrder }> {
  const yearShort = params.yearShort ?? new Date().getUTCFullYear() % 100;
  const prefix = permitSeriesPrefix(params.vessel, yearShort, params.side);

  const { permit, originLink } = await db().transaction(async (tx) => {
    // Transaction-scoped advisory lock per vessel so two callers never generate the same number
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`deactivation_permit_no:${params.vesselId}`}))`);

    // Include deleted drafts so a deleted draft's number is never reused
    const existing = await tx
      .select({ permitNo: deactivationPermits.permitNo })
      .from(deactivationPermits)
      .where(eq(deactivationPermits.vesselId, params.vesselId));

    const nextSeq = highestPermitInSeries(existing.map((r) => r.permitNo), prefix) + 1;
    const permitNo = formatPermitNumber(prefix, nextSeq);

    const [createdPermit] = await tx
      .insert(deactivationPermits)
      .values({
        vesselId: params.vesselId,
        permitNo,
        componentId: params.componentId,
        voluntary: params.voluntary,
        contents: params.contents,
        lastSubmissionNo: 0,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();

    const [createdLink] = await tx
      .insert(deactivationPermitWorkOrders)
      .values({
        permitUuid: createdPermit.dpuuid,
        workOrderId: params.originWorkOrderId,
        vesselId: params.vesselId,
        isOrigin: true,
        linkedByUuid: params.actorUuid,
        linkedByName: params.actorName,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();

    return { permit: createdPermit, originLink: createdLink };
  });

  try {
    await logFieldChanges('deactivation_permits', permit.dpuuid, permit.vesselId, null, permit, params.actorUuid || 'system');
    await logFieldChanges('deactivation_permit_work_orders', originLink.dpwuuid, originLink.vesselId, null, originLink, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit create:', e);
  }

  return { permit, originLink };
}

export async function updatePermitDraft(
  before: DeactivationPermit,
  patch: {
    contents: Record<string, unknown>;
    windowFrom: Date | null;
    windowTo: Date | null;
  },
  actorUuid: string | null,
): Promise<DeactivationPermit> {
  const [updated] = await db()
    .update(deactivationPermits)
    .set({
      contents: patch.contents,
      windowFrom: patch.windowFrom,
      windowTo: patch.windowTo,
      updatedByUuid: actorUuid,
      updatedAt: new Date(),
    })
    .where(and(eq(deactivationPermits.dpuuid, before.dpuuid), eq(deactivationPermits.lastSubmissionNo, 0)))
    .returning();

  if (!updated) {
    throw new ConflictError('This permit has already been submitted and can no longer be edited.');
  }

  try {
    await logFieldChanges('deactivation_permits', updated.dpuuid, updated.vesselId, before, updated, actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit update:', e);
  }

  return updated;
}

/**
 * Atomic single-submission transaction: increments last_submission_no ONLY if it still matches
 * expectedSubmissionNo, and writes the immutable submission snapshot in the same transaction.
 */
export async function submitPermitInTx(params: {
  before: DeactivationPermit;
  expectedSubmissionNo: number;
  snapshot: Record<string, unknown>;
  actorUuid: string | null;
  actorName: string | null;
  actorPosition: string | null;
}): Promise<{ permit: DeactivationPermit; submission: DeactivationPermitSubmission }> {
  const nextNo = params.expectedSubmissionNo + 1;

  const { permit, submission } = await db().transaction(async (tx) => {
    const [updatedPermit] = await tx
      .update(deactivationPermits)
      .set({
        lastSubmissionNo: nextNo,
        updatedByUuid: params.actorUuid,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deactivationPermits.dpuuid, params.before.dpuuid),
          eq(deactivationPermits.lastSubmissionNo, params.expectedSubmissionNo),
          eq(deactivationPermits.isDeleted, false),
        ),
      )
      .returning();

    if (!updatedPermit) {
      throw new ConflictError('This permit was already submitted or changed in the meantime.');
    }

    const [createdSubmission] = await tx
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: updatedPermit.dpuuid,
        vesselId: updatedPermit.vesselId,
        kind: 'permit',
        submissionNo: nextNo,
        snapshot: params.snapshot,
        submittedByUuid: params.actorUuid,
        submittedByName: params.actorName,
        submittedByPosition: params.actorPosition,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();

    return { permit: updatedPermit, submission: createdSubmission };
  });

  try {
    await logFieldChanges('deactivation_permits', permit.dpuuid, permit.vesselId, params.before, permit, params.actorUuid || 'system');
    await logFieldChanges('deactivation_permit_submissions', submission.dpsuuid, submission.vesselId, null, submission, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit submit:', e);
  }

  return { permit, submission };
}

export async function softDeleteDraftPermit(
  before: DeactivationPermit,
  links: DeactivationPermitWorkOrder[],
  actorUuid: string | null,
): Promise<void> {
  const now = new Date();
  const [updatedPermit] = await db()
    .update(deactivationPermits)
    .set({ isDeleted: true, updatedByUuid: actorUuid, updatedAt: now })
    .where(and(eq(deactivationPermits.dpuuid, before.dpuuid), eq(deactivationPermits.lastSubmissionNo, 0)))
    .returning();

  if (!updatedPermit) {
    throw new ConflictError('A submitted permit cannot be deleted.');
  }

  try {
    await logFieldChanges('deactivation_permits', updatedPermit.dpuuid, updatedPermit.vesselId, before, updatedPermit, actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit delete:', e);
  }

  for (const link of links) {
    const [updatedLink] = await db()
      .update(deactivationPermitWorkOrders)
      .set({ isDeleted: true, updatedByUuid: actorUuid, updatedAt: now })
      .where(eq(deactivationPermitWorkOrders.dpwuuid, link.dpwuuid))
      .returning();
    if (updatedLink) {
      try {
        await logFieldChanges('deactivation_permit_work_orders', updatedLink.dpwuuid, updatedLink.vesselId, link, updatedLink, actorUuid || 'system');
      } catch (e) {
        console.error('[FieldLogger] deactivation_permit_work_orders delete:', e);
      }
    }
  }
}

export async function addPermitWorkOrderLink(params: {
  permitUuid: string;
  workOrderId: string;
  vesselId: string;
  actorUuid: string | null;
  actorName: string | null;
}): Promise<DeactivationPermitWorkOrder> {
  const [created] = await db()
    .insert(deactivationPermitWorkOrders)
    .values({
      permitUuid: params.permitUuid,
      workOrderId: params.workOrderId,
      vesselId: params.vesselId,
      isOrigin: false,
      linkedByUuid: params.actorUuid,
      linkedByName: params.actorName,
      createdByUuid: params.actorUuid,
      updatedByUuid: params.actorUuid,
      isDeleted: false,
      isSync: false,
    })
    .returning();

  try {
    await logFieldChanges('deactivation_permit_work_orders', created.dpwuuid, created.vesselId, null, created, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit_work_orders link:', e);
  }

  return created;
}

export async function unlinkPermitWorkOrderLink(
  before: DeactivationPermitWorkOrder,
  actorUuid: string | null,
): Promise<DeactivationPermitWorkOrder> {
  const now = new Date();
  const [updated] = await db()
    .update(deactivationPermitWorkOrders)
    .set({ unlinkedAt: now, updatedByUuid: actorUuid, updatedAt: now })
    .where(eq(deactivationPermitWorkOrders.dpwuuid, before.dpwuuid))
    .returning();

  if (updated) {
    try {
      await logFieldChanges('deactivation_permit_work_orders', updated.dpwuuid, updated.vesselId, before, updated, actorUuid || 'system');
    } catch (e) {
      console.error('[FieldLogger] deactivation_permit_work_orders unlink:', e);
    }
  }
  return updated ?? before;
}

export async function createWaiver(params: {
  workOrderId: string;
  vesselId: string;
  reason: string;
  documents: unknown[];
  actorUuid: string | null;
  actorName: string | null;
  actorPosition: string | null;
}): Promise<DeactivationPermitWaiver> {
  const [created] = await db()
    .insert(deactivationPermitWaivers)
    .values({
      workOrderId: params.workOrderId,
      vesselId: params.vesselId,
      reason: params.reason,
      documents: params.documents,
      requestedByUuid: params.actorUuid,
      requestedByName: params.actorName,
      requestedByPosition: params.actorPosition,
      createdByUuid: params.actorUuid,
      updatedByUuid: params.actorUuid,
      isDeleted: false,
      isSync: false,
    })
    .returning();

  try {
    await logFieldChanges('deactivation_permit_waivers', created.dpwvuuid, created.vesselId, null, created, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit_waivers create:', e);
  }

  return created;
}

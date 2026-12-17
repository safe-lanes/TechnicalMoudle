import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  components,
  deactivationPermitOfficeActions,
  deactivationPermits,
  deactivationPermitSubmissions,
  deactivationPermitWaivers,
  deactivationPermitWorkOrders,
  vessels,
  workOrderDocuments,
  workOrders,
  type DeactivationPermit,
  type DeactivationPermitOfficeAction,
  type DeactivationPermitSubmission,
  type DeactivationPermitWaiver,
  type DeactivationPermitWorkOrder,
  type WorkOrder,
  type WorkOrderDocument,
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
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import {
  isWorkOrderSubmittedForPermitQuestions,
  type PermitContents,
  type PermitDocumentRef,
  type PermitSubmissionSnapshot,
} from '@shared/deactivationPermit';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

/** Single per-vessel advisory lock key shared across raise, waiver, link, submit, and extension. */
export const vesselPermitLockKey = (vesselId: string) => `deactivation_permit_vessel:${vesselId}`;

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

export async function findDocumentsByIds(ids: string[]): Promise<WorkOrderDocument[]> {
  if (ids.length === 0) return [];
  return db()
    .select()
    .from(workOrderDocuments)
    .where(inArray(workOrderDocuments.id, ids));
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

export async function findAllPermitsForWorkOrder(workOrderId: string): Promise<Array<{ link: DeactivationPermitWorkOrder; permit: DeactivationPermit }>> {
  const links = await findActivePermitLinksForWorkOrder(workOrderId);
  const out: Array<{ link: DeactivationPermitWorkOrder; permit: DeactivationPermit }> = [];
  for (const link of links) {
    const permit = await findPermitByUuid(link.permitUuid);
    if (permit && !permit.isDeleted) {
      out.push({ link, permit });
    }
  }
  return out;
}

export async function recordShutdown(
  before: DeactivationPermit,
  params: { shutdownAt: Date; actorUuid: string | null; actorName: string | null; actorPosition: string | null },
): Promise<DeactivationPermit> {
  const [updated] = await db()
    .update(deactivationPermits)
    .set({
      shutdownAt: params.shutdownAt,
      shutdownByUuid: params.actorUuid,
      shutdownByName: params.actorName,
      shutdownByPosition: params.actorPosition,
      updatedByUuid: params.actorUuid,
      updatedAt: new Date(),
    })
    .where(and(eq(deactivationPermits.dpuuid, before.dpuuid), isNull(deactivationPermits.shutdownAt)))
    .returning();

  if (!updated) {
    throw new ConflictError('Equipment shutdown has already been recorded and cannot be changed.');
  }

  try {
    await logFieldChanges('deactivation_permits', updated.dpuuid, updated.vesselId, before, updated, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit shutdown:', e);
  }
  return updated;
}

export async function closePermitUnused(
  before: DeactivationPermit,
  actorUuid: string | null,
  actorName: string | null = null,
): Promise<DeactivationPermit> {
  const [updated] = await db()
    .update(deactivationPermits)
    .set({
      closedUnusedAt: new Date(),
      closedUnusedByName: actorName,
      updatedByUuid: actorUuid,
      updatedAt: new Date(),
    })
    .where(and(eq(deactivationPermits.dpuuid, before.dpuuid), isNull(deactivationPermits.shutdownAt), isNull(deactivationPermits.closedUnusedAt)))
    .returning();

  if (!updated) {
    throw new ConflictError('This permit cannot be closed as not used.');
  }

  try {
    await logFieldChanges('deactivation_permits', updated.dpuuid, updated.vesselId, before, updated, actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit close unused:', e);
  }
  return updated;
}

export async function updatePermitContents(
  before: DeactivationPermit,
  contents: Record<string, unknown>,
  actorUuid: string | null,
): Promise<DeactivationPermit> {
  const [updated] = await db()
    .update(deactivationPermits)
    .set({
      contents,
      updatedByUuid: actorUuid,
      updatedAt: new Date(),
    })
    .where(eq(deactivationPermits.dpuuid, before.dpuuid))
    .returning();

  if (!updated) throw new NotFoundError('Deactivation permit not found.');
  try {
    await logFieldChanges('deactivation_permits', updated.dpuuid, updated.vesselId, before, updated, actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit contents update:', e);
  }
  return updated;
}

export async function submitExtensionInTx(params: {
  dpuuid: string;
  vesselId: string;
  newEndTime: string;
  reason: string;
  documents: PermitDocumentRef[];
  actorUuid: string | null;
  actorName: string | null;
  actorPosition: string | null;
}): Promise<{ permit: DeactivationPermit; submission: DeactivationPermitSubmission }> {
  const { before, permit, submission } = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${vesselPermitLockKey(params.vesselId)}))`);

    const [freshPermit] = await tx
      .select()
      .from(deactivationPermits)
      .where(and(eq(deactivationPermits.dpuuid, params.dpuuid), eq(deactivationPermits.isDeleted, false)))
      .limit(1);
    if (!freshPermit) throw new NotFoundError('Deactivation permit not found.');
    if (!freshPermit.shutdownAt || freshPermit.reactivatedAt) {
      throw new ConflictError('An extension can only be requested while the equipment is deactivated.');
    }

    const existingExts = await tx
      .select({ submissionNo: deactivationPermitSubmissions.submissionNo, dpsuuid: deactivationPermitSubmissions.dpsuuid })
      .from(deactivationPermitSubmissions)
      .where(
        and(
          eq(deactivationPermitSubmissions.permitUuid, freshPermit.dpuuid),
          eq(deactivationPermitSubmissions.kind, 'extension'),
          eq(deactivationPermitSubmissions.isDeleted, false),
        ),
      );

    // Ensure no other extension is currently waiting
    for (const ext of existingExts) {
      const extActions = await tx
        .select({ action: deactivationPermitOfficeActions.action })
        .from(deactivationPermitOfficeActions)
        .where(and(eq(deactivationPermitOfficeActions.submissionUuid, ext.dpsuuid), eq(deactivationPermitOfficeActions.isDeleted, false)));
      const decided = extActions.some((a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn');
      if (!decided) {
        throw new ConflictError('Another extension request is already waiting for office approval.');
      }
    }

    const nextExtNo = existingExts.reduce((m, r) => Math.max(m, r.submissionNo), 0) + 1;
    const prevContents = (freshPermit.contents ?? {}) as PermitContents;
    const nextContents: PermitContents = {
      ...prevContents,
      extensionDraft: undefined,
    };
    delete nextContents.extensionDraft;

    const [updatedPermit] = await tx
      .update(deactivationPermits)
      .set({
        contents: nextContents as unknown as Record<string, unknown>,
        updatedByUuid: params.actorUuid,
        updatedAt: new Date(),
      })
      .where(eq(deactivationPermits.dpuuid, freshPermit.dpuuid))
      .returning();

    const [createdSub] = await tx
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: freshPermit.dpuuid,
        vesselId: freshPermit.vesselId,
        kind: 'extension',
        submissionNo: nextExtNo,
        snapshot: {
          permitNo: freshPermit.permitNo,
          newEndTime: params.newEndTime,
          reason: params.reason,
          documents: params.documents,
        },
        submittedByUuid: params.actorUuid,
        submittedByName: params.actorName,
        submittedByPosition: params.actorPosition,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();

    return { before: freshPermit, permit: updatedPermit, submission: createdSub };
  });

  try {
    await logFieldChanges('deactivation_permits', permit.dpuuid, permit.vesselId, before, permit, params.actorUuid || 'system');
    await logFieldChanges('deactivation_permit_submissions', submission.dpsuuid, submission.vesselId, null, submission, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit extension submit:', e);
  }

  return { permit, submission };
}

export async function recordReactivation(
  before: DeactivationPermit,
  params: {
    reactivatedAt: Date;
    reactivatedMasterName: string;
    reactivatedChiefEngName: string;
    actorUuid: string | null;
    actorPosition: string | null;
  },
): Promise<DeactivationPermit> {
  const [updated] = await db()
    .update(deactivationPermits)
    .set({
      reactivatedAt: params.reactivatedAt,
      reactivatedMasterName: params.reactivatedMasterName,
      reactivatedCeName: params.reactivatedChiefEngName,
      reactivatedByUuid: params.actorUuid,
      reactivatedByPosition: params.actorPosition,
      updatedByUuid: params.actorUuid,
      updatedAt: new Date(),
    })
    .where(and(eq(deactivationPermits.dpuuid, before.dpuuid), isNull(deactivationPermits.reactivatedAt)))
    .returning();

  if (!updated) {
    throw new ConflictError('Reactivation has already been recorded and cannot be changed.');
  }

  try {
    await logFieldChanges('deactivation_permits', updated.dpuuid, updated.vesselId, before, updated, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit reactivation:', e);
  }
  return updated;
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

export async function findOfficeActionsForPermit(permitUuid: string): Promise<DeactivationPermitOfficeAction[]> {
  return db()
    .select()
    .from(deactivationPermitOfficeActions)
    .where(
      and(
        eq(deactivationPermitOfficeActions.permitUuid, permitUuid),
        eq(deactivationPermitOfficeActions.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitOfficeActions.actedAt));
}

export async function findOfficeActionsForWaiver(waiverUuid: string): Promise<DeactivationPermitOfficeAction[]> {
  return db()
    .select()
    .from(deactivationPermitOfficeActions)
    .where(
      and(
        eq(deactivationPermitOfficeActions.waiverUuid, waiverUuid),
        eq(deactivationPermitOfficeActions.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitOfficeActions.actedAt));
}

export async function findSubmissionByUuid(dpsuuid: string): Promise<DeactivationPermitSubmission | undefined> {
  const rows = await db()
    .select()
    .from(deactivationPermitSubmissions)
    .where(eq(deactivationPermitSubmissions.dpsuuid, dpsuuid))
    .limit(1);
  return rows[0];
}

export async function findWaiverByUuid(dpwvuuid: string): Promise<DeactivationPermitWaiver | undefined> {
  const rows = await db()
    .select()
    .from(deactivationPermitWaivers)
    .where(eq(deactivationPermitWaivers.dpwvuuid, dpwvuuid))
    .limit(1);
  return rows[0];
}

export async function findOriginWorkOrderIdForPermit(permitUuid: string): Promise<string | null> {
  const links = await findActiveLinksForPermit(permitUuid);
  const origin = links.find((l) => l.isOrigin) ?? links[0];
  return origin?.workOrderId ?? null;
}

export async function listSubmissionsByVessel(vesselId: string): Promise<DeactivationPermitSubmission[]> {
  return db()
    .select()
    .from(deactivationPermitSubmissions)
    .where(
      and(
        eq(deactivationPermitSubmissions.vesselId, vesselId),
        eq(deactivationPermitSubmissions.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitSubmissions.submittedAt));
}

export async function listWaiversByVessel(vesselId: string): Promise<DeactivationPermitWaiver[]> {
  return db()
    .select()
    .from(deactivationPermitWaivers)
    .where(
      and(
        eq(deactivationPermitWaivers.vesselId, vesselId),
        eq(deactivationPermitWaivers.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitWaivers.requestedAt));
}

export async function listOfficeActionsByVessel(vesselId: string): Promise<DeactivationPermitOfficeAction[]> {
  return db()
    .select()
    .from(deactivationPermitOfficeActions)
    .where(
      and(
        eq(deactivationPermitOfficeActions.vesselId, vesselId),
        eq(deactivationPermitOfficeActions.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitOfficeActions.actedAt));
}

export async function listVesselIdsWithActivePermitsOrWaivers(): Promise<string[]> {
  const [pRows, wRows] = await Promise.all([
    db()
      .selectDistinct({ vesselId: deactivationPermitSubmissions.vesselId })
      .from(deactivationPermitSubmissions)
      .where(eq(deactivationPermitSubmissions.isDeleted, false)),
    db()
      .selectDistinct({ vesselId: deactivationPermitWaivers.vesselId })
      .from(deactivationPermitWaivers)
      .where(eq(deactivationPermitWaivers.isDeleted, false)),
  ]);
  return Array.from(new Set([...pRows.map((r) => r.vesselId), ...wRows.map((r) => r.vesselId)]));
}

/**
 * Insert an immutable row in deactivation_permit_office_actions and log it for sync.
 */
export async function insertOfficeAction(params: {
  permitUuid?: string | null;
  submissionUuid?: string | null;
  waiverUuid?: string | null;
  vesselId: string;
  action:
    | 'received'
    | 'no_approver'
    | 'started'
    | 'approved'
    | 'returned'
    | 'withdrawn'
    | 'cancelled'
    | 'reactivation_notified';
  remarks?: string | null;
  actorUuid?: string | null;
  actorName?: string | null;
  actorPosition?: string | null;
}): Promise<DeactivationPermitOfficeAction> {
  const [created] = await db()
    .insert(deactivationPermitOfficeActions)
    .values({
      permitUuid: params.permitUuid ?? null,
      submissionUuid: params.submissionUuid ?? null,
      waiverUuid: params.waiverUuid ?? null,
      vesselId: params.vesselId,
      action: params.action,
      remarks: params.remarks ?? null,
      actorUuid: params.actorUuid ?? null,
      actorName: params.actorName ?? null,
      actorPosition: params.actorPosition ?? null,
      createdByUuid: params.actorUuid ?? null,
      updatedByUuid: params.actorUuid ?? null,
      isDeleted: false,
      isSync: false,
    })
    .returning();

  try {
    await logFieldChanges(
      'deactivation_permit_office_actions',
      created.dpauuid,
      created.vesselId,
      null,
      created,
      params.actorUuid || 'system',
    );
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit_office_actions insert:', e);
  }

  return created;
}

export async function addPendingLinkSubmissionInTx(params: {
  permitUuid: string;
  workOrderId: string;
  vesselId: string;
  snapshot: Record<string, unknown>;
  actorUuid: string | null;
  actorName: string | null;
  actorPosition: string | null;
}): Promise<{ link: DeactivationPermitWorkOrder; submission: DeactivationPermitSubmission }> {
  const { link, submission } = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${vesselPermitLockKey(params.vesselId)}))`);

    const existingLinks = await tx
      .select({ permitUuid: deactivationPermitWorkOrders.permitUuid })
      .from(deactivationPermitWorkOrders)
      .where(
        and(
          eq(deactivationPermitWorkOrders.workOrderId, params.workOrderId),
          eq(deactivationPermitWorkOrders.isDeleted, false),
          isNull(deactivationPermitWorkOrders.unlinkedAt),
        ),
      );
    for (const l of existingLinks) {
      const [p] = await tx.select().from(deactivationPermits).where(eq(deactivationPermits.dpuuid, l.permitUuid)).limit(1);
      if (p && !p.isDeleted && p.dpuuid === params.permitUuid) {
        throw new ConflictError('This work order is already linked to this permit.');
      }
    }

    const existingLinkSubs = await tx
      .select({ submissionNo: deactivationPermitSubmissions.submissionNo })
      .from(deactivationPermitSubmissions)
      .where(
        and(
          eq(deactivationPermitSubmissions.permitUuid, params.permitUuid),
          eq(deactivationPermitSubmissions.kind, 'link'),
          eq(deactivationPermitSubmissions.isDeleted, false),
        ),
      );
    const nextLinkNo = existingLinkSubs.reduce((m, r) => Math.max(m, r.submissionNo), 0) + 1;

    const [createdLink] = await tx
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

    const fullSnapshot = { ...params.snapshot, linkUuid: createdLink.dpwuuid };
    const [createdSub] = await tx
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: params.permitUuid,
        vesselId: params.vesselId,
        kind: 'link',
        submissionNo: nextLinkNo,
        snapshot: fullSnapshot,
        submittedByUuid: params.actorUuid,
        submittedByName: params.actorName,
        submittedByPosition: params.actorPosition,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();

    return { link: createdLink, submission: createdSub };
  });

  try {
    await logFieldChanges('deactivation_permit_work_orders', link.dpwuuid, link.vesselId, null, link, params.actorUuid || 'system');
    await logFieldChanges('deactivation_permit_submissions', submission.dpsuuid, submission.vesselId, null, submission, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit link request:', e);
  }

  return { link, submission };
}

export async function findAllWaiversForWorkOrder(workOrderId: string): Promise<DeactivationPermitWaiver[]> {
  return db()
    .select()
    .from(deactivationPermitWaivers)
    .where(
      and(
        eq(deactivationPermitWaivers.workOrderId, workOrderId),
        eq(deactivationPermitWaivers.isDeleted, false),
      ),
    )
    .orderBy(asc(deactivationPermitWaivers.requestedAt));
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

  for (let i = rows.length - 1; i >= 0; i--) {
    const w = rows[i];
    const actions = await findOfficeActionsForWaiver(w.dpwvuuid);
    const isClosed = actions.some((a) => a.action === 'returned' || a.action === 'withdrawn');
    if (!isClosed) return w;
  }
  return null;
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
 * guarded by the per-vessel PostgreSQL advisory lock. Re-checks no open permit / no open waiver
 * INSIDE the transaction after acquiring the lock so concurrent Raise calls never create duplicates.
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
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${vesselPermitLockKey(params.vesselId)}))`);

    // Re-check INSIDE the transaction after acquiring the lock: no open permit on this WO
    const activeLinks = await tx
      .select({ permitUuid: deactivationPermitWorkOrders.permitUuid })
      .from(deactivationPermitWorkOrders)
      .where(
        and(
          eq(deactivationPermitWorkOrders.workOrderId, params.originWorkOrderId),
          eq(deactivationPermitWorkOrders.isDeleted, false),
          isNull(deactivationPermitWorkOrders.unlinkedAt),
        ),
      );
    for (const l of activeLinks) {
      const [p] = await tx
        .select()
        .from(deactivationPermits)
        .where(eq(deactivationPermits.dpuuid, l.permitUuid))
        .limit(1);
      if (p && !p.isDeleted && !p.reactivatedAt && !p.closedUnusedAt) {
        throw new ConflictError('An open deactivation permit already exists for this work order.');
      }
    }

    // Re-check inside lock: no open waiver on this WO (a refused or withdrawn waiver no longer counts as open)
    const activeWaivers = await tx
      .select({ dpwvuuid: deactivationPermitWaivers.dpwvuuid })
      .from(deactivationPermitWaivers)
      .where(
        and(
          eq(deactivationPermitWaivers.workOrderId, params.originWorkOrderId),
          eq(deactivationPermitWaivers.isDeleted, false),
          isNull(deactivationPermitWaivers.withdrawnAt),
        ),
      );
    for (const w of activeWaivers) {
      const wActions = await tx
        .select({ action: deactivationPermitOfficeActions.action })
        .from(deactivationPermitOfficeActions)
        .where(and(eq(deactivationPermitOfficeActions.waiverUuid, w.dpwvuuid), eq(deactivationPermitOfficeActions.isDeleted, false)));
      const closedOrApproved = wActions.some((a) => a.action === 'returned' || a.action === 'withdrawn' || a.action === 'approved');
      // After an approved waiver a permit can still be raised; only a WAITING waiver blocks raising a permit
      if (!closedOrApproved) {
        throw new ConflictError('A deactivation permit waiver request already exists for this work order.');
      }
    }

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
    .where(and(eq(deactivationPermits.dpuuid, before.dpuuid), eq(deactivationPermits.lastSubmissionNo, before.lastSubmissionNo)))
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
 * Atomic single-submission transaction guarded by the per-vessel advisory lock.
 * Reads permit, active links (checking none of them is submitted/completed), and permit documentIds
 * INSIDE the transaction, then increments last_submission_no and writes the immutable snapshot.
 */
export async function submitPermitInTx(params: {
  dpuuid: string;
  vesselId: string;
  expectedSubmissionNo: number;
  activeChecklistMap: Map<string, string>;
  hashDocument: (docId: string) => Promise<PermitDocumentRef>;
  actorUuid: string | null;
  actorName: string | null;
  actorPosition: string | null;
}): Promise<{ permit: DeactivationPermit; submission: DeactivationPermitSubmission; warnings: string[] }> {
  const { before, permit, submission, warnings } = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${vesselPermitLockKey(params.vesselId)}))`);

    const [freshPermit] = await tx
      .select()
      .from(deactivationPermits)
      .where(and(eq(deactivationPermits.dpuuid, params.dpuuid), eq(deactivationPermits.isDeleted, false)))
      .limit(1);
    if (!freshPermit) throw new NotFoundError('Deactivation permit not found.');
    if (freshPermit.lastSubmissionNo !== params.expectedSubmissionNo) {
      throw new ConflictError('This permit was already submitted or changed in the meantime.');
    }

    const activeLinks = await tx
      .select()
      .from(deactivationPermitWorkOrders)
      .where(
        and(
          eq(deactivationPermitWorkOrders.permitUuid, freshPermit.dpuuid),
          eq(deactivationPermitWorkOrders.isDeleted, false),
          isNull(deactivationPermitWorkOrders.unlinkedAt),
        ),
      )
      .orderBy(asc(deactivationPermitWorkOrders.linkedAt));
    if (activeLinks.length === 0) {
      throw new ValidationError('No work order is linked to this permit.');
    }

    const linkedWorkOrders: PermitSubmissionSnapshot['linkedWorkOrders'] = [];
    let originWo: WorkOrder | undefined;
    for (const l of activeLinks) {
      const [linkedWo] = await tx
        .select()
        .from(workOrders)
        .where(eq(workOrders.wouuid, l.workOrderId))
        .limit(1);
      if (!linkedWo || linkedWo.isDeleted) {
        throw new ValidationError('A linked work order no longer exists.');
      }
      // Step C #13: refuse if ANY linked Work Order is already submitted or completed
      if (isWorkOrderSubmittedForPermitQuestions(linkedWo.status)) {
        throw new ValidationError(
          `Cannot submit permit: linked work order ${linkedWo.workOrderNo ?? linkedWo.wouuid} is already ${linkedWo.status}.`,
        );
      }
      if (l.isOrigin) originWo = linkedWo;
      linkedWorkOrders.push({
        workOrderId: l.workOrderId,
        workOrderNo: linkedWo.workOrderNo ?? l.workOrderId,
        jobTitle: linkedWo.jobTitle ?? '',
        isOrigin: Boolean(l.isOrigin),
      });
    }

    const contents = (freshPermit.contents ?? {}) as PermitContents;
    const errors: string[] = [];

    if (contents.vesselLocation !== 'at_sea' && contents.vesselLocation !== 'in_port') {
      errors.push('Select Vessel Location (At Sea or In Port / Anchorage).');
    }

    // Validate against authoritative active checklist items
    const storedChecklist = Array.isArray(contents.checklist) ? contents.checklist : [];
    const answerByUuid = new Map(storedChecklist.map((c) => [c.itemUuid, c.answer]));
    const authoritativeChecklist = Array.from(params.activeChecklistMap.entries()).map(([itemUuid, itemText]) => ({
      itemUuid,
      itemText,
      answer: answerByUuid.get(itemUuid) ?? null,
    }));

    if (authoritativeChecklist.length === 0) {
      errors.push('Pre-commencement checklist is empty.');
    } else {
      const unanswered = authoritativeChecklist.filter((c) => c.answer !== 'yes' && c.answer !== 'no' && c.answer !== 'na');
      if (unanswered.length > 0) {
        errors.push(`Answer all pre-commencement checklist items (${unanswered.length} unanswered).`);
      }
    }

    if (!contents.reasonForShutdown?.trim()) errors.push('Reason for shutdown is required.');
    if (!contents.worstCaseScenario?.trim()) errors.push('Worst case scenario is required.');
    if (!contents.alternativeBackupEquipment?.trim()) errors.push('Alternative backup equipment / systems is required.');
    if (!contents.recoveryAndMitigatingActions?.trim()) errors.push('Recovery and mitigating actions is required.');
    if (!contents.requiredSparesAndToolsOnBoard?.trim()) errors.push('Required spares and tools on board is required.');

    if (!freshPermit.windowFrom || !freshPermit.windowTo) {
      errors.push('Requested shutdown window From and To (UTC) are required.');
    } else if (freshPermit.windowTo.getTime() <= freshPermit.windowFrom.getTime()) {
      errors.push('Requested shutdown window To must be later than From.');
    }

    // Step C #3: check ONLY files in contents.documentIds (owned by this permit)
    const ownedDocIds = Array.isArray(contents.documentIds) ? contents.documentIds : [];
    const ownedDocs = ownedDocIds.length > 0
      ? await tx.select().from(workOrderDocuments).where(inArray(workOrderDocuments.id, ownedDocIds))
      : [];
    const raDocs = ownedDocs.filter((d) => d.documentType === 'permitRiskAssessment');
    if (raDocs.length === 0) {
      errors.push('At least one Risk Assessment file is required.');
    }

    if (errors.length > 0) {
      throw new ValidationError(errors.join(' '), { details: errors });
    }

    const noAnswerWarnings = authoritativeChecklist
      .filter((c) => c.answer === 'no')
      .map((c) => `Checklist item answered "No": ${c.itemText}`);

    const documentRefs: PermitDocumentRef[] = [];
    for (const doc of raDocs) {
      documentRefs.push(await params.hashDocument(doc.id));
    }

    const [vessel] = await tx
      .select()
      .from(vessels)
      .where(or(eq(vessels.vuuid, freshPermit.vesselId), eq(vessels.id, freshPermit.vesselId)))
      .limit(1);
    const [comp] = await tx
      .select()
      .from(components)
      .where(eq(components.cuuid, freshPermit.componentId))
      .limit(1);

    const isUnplanned = (originWo?.workOrderType ?? '').trim().toLowerCase() === 'unplanned';
    const nextNo = params.expectedSubmissionNo + 1;
    const snapshot: PermitSubmissionSnapshot = {
      permitNo: freshPermit.permitNo,
      vesselName: vessel?.name ?? freshPermit.vesselId,
      equipmentName: comp?.name ?? originWo?.component ?? '',
      equipmentCode: comp?.componentCode ?? originWo?.componentCode ?? '',
      maintenanceCase: isUnplanned ? 'Unplanned Maintenance' : 'Planned Maintenance',
      contents: {
        ...contents,
        checklist: authoritativeChecklist,
      },
      windowFrom: freshPermit.windowFrom ? freshPermit.windowFrom.toISOString() : null,
      windowTo: freshPermit.windowTo ? freshPermit.windowTo.toISOString() : null,
      linkedWorkOrders,
      documents: documentRefs,
      noAnswerWarnings,
    };

    const [updatedPermit] = await tx
      .update(deactivationPermits)
      .set({
        lastSubmissionNo: nextNo,
        updatedByUuid: params.actorUuid,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deactivationPermits.dpuuid, freshPermit.dpuuid),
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
        snapshot: snapshot as unknown as Record<string, unknown>,
        submittedByUuid: params.actorUuid,
        submittedByName: params.actorName,
        submittedByPosition: params.actorPosition,
        createdByUuid: params.actorUuid,
        updatedByUuid: params.actorUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();

    return { before: freshPermit, permit: updatedPermit, submission: createdSubmission, warnings: noAnswerWarnings };
  });

  try {
    await logFieldChanges('deactivation_permits', permit.dpuuid, permit.vesselId, before, permit, params.actorUuid || 'system');
    await logFieldChanges('deactivation_permit_submissions', submission.dpsuuid, submission.vesselId, null, submission, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit submit:', e);
  }

  return { permit, submission, warnings };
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

export async function addPermitWorkOrderLinkInTx(params: {
  permitUuid: string;
  workOrderId: string;
  vesselId: string;
  actorUuid: string | null;
  actorName: string | null;
}): Promise<DeactivationPermitWorkOrder> {
  const created = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${vesselPermitLockKey(params.vesselId)}))`);

    const [permit] = await tx
      .select()
      .from(deactivationPermits)
      .where(and(eq(deactivationPermits.dpuuid, params.permitUuid), eq(deactivationPermits.isDeleted, false)))
      .limit(1);
    if (!permit) throw new NotFoundError('Deactivation permit not found.');
    if (permit.lastSubmissionNo > 0) {
      throw new ConflictError('Available after the next update');
    }

    const existingLinks = await tx
      .select({ permitUuid: deactivationPermitWorkOrders.permitUuid })
      .from(deactivationPermitWorkOrders)
      .where(
        and(
          eq(deactivationPermitWorkOrders.workOrderId, params.workOrderId),
          eq(deactivationPermitWorkOrders.isDeleted, false),
          isNull(deactivationPermitWorkOrders.unlinkedAt),
        ),
      );
    for (const l of existingLinks) {
      const [p] = await tx.select().from(deactivationPermits).where(eq(deactivationPermits.dpuuid, l.permitUuid)).limit(1);
      if (p && !p.isDeleted && !p.reactivatedAt && !p.closedUnusedAt) {
        throw new ConflictError(
          p.dpuuid === permit.dpuuid
            ? 'This work order is already linked to this permit.'
            : `This work order is already linked to permit ${p.permitNo}.`,
        );
      }
    }

    const activeWaivers = await tx
      .select({ dpwvuuid: deactivationPermitWaivers.dpwvuuid })
      .from(deactivationPermitWaivers)
      .where(
        and(
          eq(deactivationPermitWaivers.workOrderId, params.workOrderId),
          eq(deactivationPermitWaivers.isDeleted, false),
          isNull(deactivationPermitWaivers.withdrawnAt),
        ),
      )
      .limit(1);
    if (activeWaivers.length > 0) {
      throw new ConflictError('This work order already has an open waiver request.');
    }

    const [link] = await tx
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

    return link;
  });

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

export async function createWaiverInTx(params: {
  workOrderId: string;
  vesselId: string;
  reason: string;
  documents: PermitDocumentRef[];
  actorUuid: string | null;
  actorName: string | null;
  actorPosition: string | null;
}): Promise<DeactivationPermitWaiver> {
  const created = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${vesselPermitLockKey(params.vesselId)}))`);

    // Re-check inside lock: no open permit on this WO
    const activeLinks = await tx
      .select({ permitUuid: deactivationPermitWorkOrders.permitUuid })
      .from(deactivationPermitWorkOrders)
      .where(
        and(
          eq(deactivationPermitWorkOrders.workOrderId, params.workOrderId),
          eq(deactivationPermitWorkOrders.isDeleted, false),
          isNull(deactivationPermitWorkOrders.unlinkedAt),
        ),
      );
    for (const l of activeLinks) {
      const [p] = await tx.select().from(deactivationPermits).where(eq(deactivationPermits.dpuuid, l.permitUuid)).limit(1);
      if (p && !p.isDeleted && !p.reactivatedAt && !p.closedUnusedAt) {
        throw new ConflictError('Cannot request a waiver while an open deactivation permit exists on this work order.');
      }
    }

    // Re-check inside lock: no open waiver on this WO (refused/withdrawn waivers are no longer open)
    const openWaivers = await tx
      .select({ dpwvuuid: deactivationPermitWaivers.dpwvuuid })
      .from(deactivationPermitWaivers)
      .where(
        and(
          eq(deactivationPermitWaivers.workOrderId, params.workOrderId),
          eq(deactivationPermitWaivers.isDeleted, false),
          isNull(deactivationPermitWaivers.withdrawnAt),
        ),
      );
    for (const w of openWaivers) {
      const wActions = await tx
        .select({ action: deactivationPermitOfficeActions.action })
        .from(deactivationPermitOfficeActions)
        .where(and(eq(deactivationPermitOfficeActions.waiverUuid, w.dpwvuuid), eq(deactivationPermitOfficeActions.isDeleted, false)));
      const closed = wActions.some((a) => a.action === 'returned' || a.action === 'withdrawn');
      if (!closed) {
        throw new ConflictError('A waiver request already exists for this work order.');
      }
    }

    // Step C #3: ensure none of the requested documentIds was used by an earlier waiver on this WO
    if (params.documents.length > 0) {
      const allWaivers = await tx
        .select({ documents: deactivationPermitWaivers.documents })
        .from(deactivationPermitWaivers)
        .where(
          and(
            eq(deactivationPermitWaivers.workOrderId, params.workOrderId),
            eq(deactivationPermitWaivers.isDeleted, false),
          ),
        );
      const usedDocIds = new Set<string>();
      for (const w of allWaivers) {
        const docs = Array.isArray(w.documents) ? (w.documents as Array<{ id?: string }>) : [];
        for (const d of docs) {
          if (d?.id) usedDocIds.add(d.id);
        }
      }
      for (const doc of params.documents) {
        if (usedDocIds.has(doc.id)) {
          throw new ValidationError(`File "${doc.fileName}" was already used by an earlier waiver request.`);
        }
      }
    }

    const [row] = await tx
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

    return row;
  });

  try {
    await logFieldChanges('deactivation_permit_waivers', created.dpwvuuid, created.vesselId, null, created, params.actorUuid || 'system');
  } catch (e) {
    console.error('[FieldLogger] deactivation_permit_waivers create:', e);
  }

  return created;
}

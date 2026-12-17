import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  components,
  deactivationPermitOfficeActions,
  deactivationPermits,
  deactivationPermitWaivers,
  jobs,
  vessels,
  workOrders,
} from '@shared/schema';
import {
  getApprovedEndTime,
  permitStatus,
  waiverStatus,
} from '@shared/deactivationPermit';
import { getPostgresClient } from '../../../postgresClient';
import { getCurrentTenantContext } from '../../../utils/asyncLocalStorage';
import { isShipInstance } from '../../sync/syncRole';
import { DEACTIVATION_PERMIT_SCREENS } from '../../approvals/jobOfficeReviewers';
import * as settingsRepo from '../repositories/deactivationPermitSettingsRepository';
import * as repo from '../repositories/deactivationPermitRepository';
import type { PermitActor } from './deactivationPermitService';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

function isShipUser(actor: PermitActor): boolean {
  return actor.userType === 'Ship' || actor.role === 'Ship' || actor.role === 'Vessel';
}

export interface DeactivatedEquipmentRow {
  permitUuid: string;
  permitNo: string;
  vesselId: string;
  vesselName: string;
  equipmentName: string;
  equipmentCode: string;
  workOrders: Array<{ workOrderId: string; workOrderNo: string }>;
  windowFrom: string | null;
  approvedEndTime: string | null;
  shutdownAt: string;
  timeLeftMinutes: number | null;
  extensionStatus: 'none' | 'waiting' | 'approved' | 'refused';
  lastSyncAt: string | null;
}

export interface DeactivationDashboardSummary {
  enabled: boolean;
  isShip: boolean;
  deactivated: DeactivatedEquipmentRow[];
  counts: {
    alreadyOutOfServiceUnplannedCritical: number;
    waiversApproved: number;
    waiversWaiting: number;
  };
}

/**
 * Last sync timestamp per vessel from `sync_metadata` (Point 8).
 * Never swallows errors silently — logs them.
 */
export async function loadLastSyncMap(): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  try {
    const res = await db().execute(sql`
      SELECT vessel_id, MAX(last_sync_at) AS last_sync_at
      FROM sync_metadata
      WHERE vessel_id IS NOT NULL AND is_deleted = false
      GROUP BY vessel_id
    `);
    const rows = (res as { rows?: Array<{ vessel_id?: string; last_sync_at?: string | Date | null }> }).rows ?? [];
    for (const r of rows) {
      if (r.vessel_id && r.last_sync_at) {
        map.set(r.vessel_id, new Date(r.last_sync_at).toISOString());
      }
    }
  } catch (err) {
    console.error('[deactivation-permits] Failed to load last sync timestamps from sync_metadata:', err);
  }
  return map;
}

/**
 * Operation Dashboard "Deactivated critical equipment" panel + 3 counts (Section 10, Point 15).
 * Only selects the permits, components, and work orders actually shown, and lets PostgreSQL compute Count 1.
 * A vessel user sees ONLY their own vessel.
 */
export async function getDeactivationDashboardSummary(
  actor: PermitActor,
  now = new Date(),
): Promise<DeactivationDashboardSummary> {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  const onShip = await isShipInstance();
  if (!settings.enabled) {
    return {
      enabled: false,
      isShip: onShip,
      deactivated: [],
      counts: { alreadyOutOfServiceUnplannedCritical: 0, waiversApproved: 0, waiversWaiting: 0 },
    };
  }

  const scopedVesselId = isShipUser(actor) && actor.vesselId ? actor.vesselId : null;

  const [activeDeactivatedPermits, allWaivers, alreadyCountRes, lastSyncMap] = await Promise.all([
    db()
      .select()
      .from(deactivationPermits)
      .where(
        and(
          eq(deactivationPermits.isDeleted, false),
          isNull(deactivationPermits.reactivatedAt),
          isNotNull(deactivationPermits.shutdownAt),
          scopedVesselId ? eq(deactivationPermits.vesselId, scopedVesselId) : sql`true`,
        ),
      ),
    db()
      .select()
      .from(deactivationPermitWaivers)
      .where(
        and(
          eq(deactivationPermitWaivers.isDeleted, false),
          scopedVesselId ? eq(deactivationPermitWaivers.vesselId, scopedVesselId) : sql`true`,
        ),
      ),
    // Point 15: Count 1 computed directly in PostgreSQL without loading all Work Orders or Components
    db()
      .select({ count: sql<number>`count(*)::int` })
      .from(workOrders)
      .innerJoin(
        components,
        and(
          eq(components.vesselId, workOrders.vesselId),
          eq(components.componentCode, workOrders.componentCode),
        ),
      )
      .where(
        and(
          eq(workOrders.isDeleted, false),
          sql`LOWER(TRIM(${workOrders.workOrderType})) = 'unplanned'`,
          eq(workOrders.takesOutOfService, 'already'),
          eq(components.critical, true),
          scopedVesselId ? eq(workOrders.vesselId, scopedVesselId) : sql`true`,
        ),
      ),
    loadLastSyncMap(),
  ]);

  // Select ONLY the vessels, components, and linked work orders needed for the active deactivated permits
  const permitVesselIds = Array.from(new Set(activeDeactivatedPermits.map((p) => p.vesselId).filter(Boolean)));
  const permitCompIds = Array.from(new Set(activeDeactivatedPermits.map((p) => p.componentId).filter(Boolean)));

  const linksByPermit = new Map<string, Awaited<ReturnType<typeof repo.findActiveLinksForPermit>>>();
  const subsByPermit = new Map<string, Awaited<ReturnType<typeof repo.findSubmissionsForPermit>>>();
  const actionsByPermit = new Map<string, Awaited<ReturnType<typeof repo.findOfficeActionsForPermit>>>();
  const neededWoIds = new Set<string>();

  await Promise.all(
    activeDeactivatedPermits.map(async (permit) => {
      const [subs, actions, links] = await Promise.all([
        repo.findSubmissionsForPermit(permit.dpuuid),
        repo.findOfficeActionsForPermit(permit.dpuuid),
        repo.findActiveLinksForPermit(permit.dpuuid),
      ]);
      subsByPermit.set(permit.dpuuid, subs);
      actionsByPermit.set(permit.dpuuid, actions);
      linksByPermit.set(permit.dpuuid, links);
      for (const l of links) neededWoIds.add(l.workOrderId);
    }),
  );

  const [vesselRows, compRows, woRows] = await Promise.all([
    permitVesselIds.length > 0
      ? db()
          .select({ vuuid: vessels.vuuid, id: vessels.id, name: vessels.name })
          .from(vessels)
          .where(inArray(vessels.vuuid, permitVesselIds))
      : Promise.resolve([]),
    permitCompIds.length > 0
      ? db()
          .select({
            cuuid: components.cuuid,
            componentCode: components.componentCode,
            name: components.name,
          })
          .from(components)
          .where(inArray(components.cuuid, permitCompIds))
      : Promise.resolve([]),
    neededWoIds.size > 0
      ? db()
          .select({ wouuid: workOrders.wouuid, workOrderNo: workOrders.workOrderNo })
          .from(workOrders)
          .where(inArray(workOrders.wouuid, Array.from(neededWoIds)))
      : Promise.resolve([]),
  ]);

  const vesselNameById = new Map<string, string>();
  for (const v of vesselRows) {
    vesselNameById.set(v.vuuid, v.name);
    if (v.id) vesselNameById.set(String(v.id), v.name);
  }
  const compByUuid = new Map(compRows.map((c) => [c.cuuid, c]));
  const woNoByUuid = new Map(woRows.map((w) => [w.wouuid, w.workOrderNo]));

  const deactivated: DeactivatedEquipmentRow[] = [];
  for (const permit of activeDeactivatedPermits) {
    if (!permit.shutdownAt) continue;
    const subs = subsByPermit.get(permit.dpuuid) ?? [];
    const actions = actionsByPermit.get(permit.dpuuid) ?? [];
    const links = linksByPermit.get(permit.dpuuid) ?? [];
    const st = permitStatus({ permit, submissions: subs, officeActions: actions, now, side: onShip ? 'ship' : 'shore' });
    if (st !== 'deactivated' && st !== 'window_ended') continue;

    const approvedEnd = getApprovedEndTime(subs, actions) ?? permit.windowTo;
    const timeLeftMinutes = approvedEnd ? Math.round((approvedEnd.getTime() - now.getTime()) / 60_000) : null;

    const extSubs = subs.filter((s) => s.kind === 'extension').sort((a, b) => a.submissionNo - b.submissionNo);
    let extensionStatus: DeactivatedEquipmentRow['extensionStatus'] = 'none';
    if (extSubs.length > 0) {
      const latestExt = extSubs[extSubs.length - 1];
      const extActs = actions.filter((a) => a.submissionUuid === latestExt.dpsuuid);
      if (extActs.some((a) => a.action === 'approved')) extensionStatus = 'approved';
      else if (extActs.some((a) => a.action === 'returned')) extensionStatus = 'refused';
      else if (!extActs.some((a) => a.action === 'withdrawn')) extensionStatus = 'waiting';
    }

    const comp = compByUuid.get(permit.componentId);
    deactivated.push({
      permitUuid: permit.dpuuid,
      permitNo: permit.permitNo,
      vesselId: permit.vesselId,
      vesselName: vesselNameById.get(permit.vesselId) ?? permit.vesselId,
      equipmentName: comp?.name ?? '',
      equipmentCode: comp?.componentCode ?? '',
      workOrders: links.map((l) => ({
        workOrderId: l.workOrderId,
        workOrderNo: woNoByUuid.get(l.workOrderId) ?? l.workOrderId,
      })),
      windowFrom: permit.windowFrom ? permit.windowFrom.toISOString() : null,
      approvedEndTime: approvedEnd ? approvedEnd.toISOString() : null,
      shutdownAt: permit.shutdownAt.toISOString(),
      timeLeftMinutes,
      extensionStatus,
      lastSyncAt: lastSyncMap.get(permit.vesselId) ?? null,
    });
  }

  const alreadyOutOfServiceUnplannedCritical = Number(alreadyCountRes[0]?.count ?? 0);

  // Counts 2 & 3: Waivers approved / waiting
  let waiversApproved = 0;
  let waiversWaiting = 0;
  for (const w of allWaivers) {
    const wActions = await repo.findOfficeActionsForWaiver(w.dpwvuuid);
    const wst = waiverStatus(w, wActions, onShip ? 'ship' : 'shore');
    if (wst === 'waived') waiversApproved++;
    else if (wst === 'awaiting_sync' || wst === 'awaiting_office' || wst === 'no_approver') waiversWaiting++;
  }

  return {
    enabled: true,
    isShip: onShip,
    deactivated,
    counts: {
      alreadyOutOfServiceUnplannedCritical,
      waiversApproved,
      waiversWaiting,
    },
  };
}

/**
 * Diagnostics helper (Section 10, Point 5): returns human-readable issues (names, not raw IDs) for:
 *  - requests that could not be started (`no_approver`) — EXCLUDES requests that are now running or started
 *  - critical Jobs whose `deactivation_permit_required` is blank
 */
export async function getDeactivationDiagnosticsIssues(): Promise<{
  unstartedRequests: Array<{ text: string; detail: string }>;
  blankCriticalJobs: Array<{ text: string; detail: string }>;
}> {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (!settings.enabled) return { unstartedRequests: [], blankCriticalJobs: [] };

  const { isApprovalEngineAvailable, approvalRequestsInScopes, scopeFor } = await import('../../approvals/engineGateway');
  const engineReady = isApprovalEngineAvailable();
  const allScopes = DEACTIVATION_PERMIT_SCREENS.map((s) => scopeFor('technical', s));

  const [vesselRows, noApproverActions, criticalJobs] = await Promise.all([
    db().select({ vuuid: vessels.vuuid, id: vessels.id, name: vessels.name }).from(vessels),
    db()
      .select()
      .from(deactivationPermitOfficeActions)
      .where(and(eq(deactivationPermitOfficeActions.action, 'no_approver'), eq(deactivationPermitOfficeActions.isDeleted, false))),
    db()
      .select({
        jobNo: jobs.jobNo,
        jobTitle: jobs.jobTitle,
        componentName: jobs.componentName,
        deactivationPermitRequired: jobs.deactivationPermitRequired,
        componentCritical: jobs.criticality,
      })
      .from(jobs)
      .where(and(eq(jobs.isActive, true), isNull(jobs.deactivationPermitRequired))),
  ]);

  const vesselNameById = new Map<string, string>();
  for (const v of vesselRows) {
    vesselNameById.set(v.vuuid, v.name);
    if (v.id) vesselNameById.set(String(v.id), v.name);
  }

  const unstartedRequests: Array<{ text: string; detail: string }> = [];
  const seenSubjects = new Set<string>();
  for (const act of noApproverActions) {
    const key = act.submissionUuid ?? act.waiverUuid ?? act.dpauuid;
    if (seenSubjects.has(key)) continue;
    seenSubjects.add(key);

    if (act.submissionUuid) {
      const sub = await repo.findSubmissionByUuid(act.submissionUuid);
      if (!sub || sub.isDeleted) continue;
      const pActions = await repo.findOfficeActionsForPermit(sub.permitUuid);
      const subActions = pActions.filter((a) => a.submissionUuid === act.submissionUuid);
      const decided = subActions.some((a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn');
      if (decided) continue;

      // Point 5: Exclude if the latest of received/no_approver/started is `started`
      const statusEvents = subActions.filter(
        (a) => a.action === 'received' || a.action === 'no_approver' || a.action === 'started',
      );
      if (statusEvents[statusEvents.length - 1]?.action !== 'no_approver') continue;

      // Point 5: Exclude if an approval engine request is currently running
      if (engineReady) {
        const reqs = await approvalRequestsInScopes(allScopes, act.submissionUuid);
        if (reqs.some((r) => r.status === 'pending')) continue;
      }

      const permit = await repo.findPermitByUuid(sub.permitUuid);
      unstartedRequests.push({
        text: `${vesselNameById.get(act.vesselId) ?? 'Vessel'} — Permit ${permit?.permitNo ?? 'Unknown'}`,
        detail: act.remarks || 'No approver assigned for this vessel',
      });
    } else if (act.waiverUuid) {
      const wActions = await repo.findOfficeActionsForWaiver(act.waiverUuid);
      if (wActions.some((a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn')) continue;

      const statusEvents = wActions.filter(
        (a) => a.action === 'received' || a.action === 'no_approver' || a.action === 'started',
      );
      if (statusEvents[statusEvents.length - 1]?.action !== 'no_approver') continue;

      if (engineReady) {
        const reqs = await approvalRequestsInScopes(allScopes, act.waiverUuid);
        if (reqs.some((r) => r.status === 'pending')) continue;
      }

      const waiver = await repo.findWaiverByUuid(act.waiverUuid);
      const wo = waiver ? await repo.findWorkOrder(waiver.workOrderId) : undefined;
      unstartedRequests.push({
        text: `${vesselNameById.get(act.vesselId) ?? 'Vessel'} — Waiver for ${wo?.workOrderNo ?? 'Work Order'}`,
        detail: act.remarks || 'No approver assigned for this vessel',
      });
    }
  }

  const blankCriticalJobs = criticalJobs
    .filter((j) => String(j.componentCritical ?? '').toLowerCase() === 'yes' || String(j.componentCritical ?? '').toLowerCase() === 'critical')
    .slice(0, 50)
    .map((j) => ({
      text: `${j.jobNo || 'Job'} — ${j.jobTitle || 'Untitled'}`,
      detail: `${j.componentName || 'Critical equipment'}: deactivation permit setting is blank`,
    }));

  return { unstartedRequests, blankCriticalJobs };
}

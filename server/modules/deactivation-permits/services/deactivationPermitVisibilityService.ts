import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  components,
  deactivationPermitOfficeActions,
  deactivationPermits,
  deactivationPermitSubmissions,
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
 * Last sync timestamp per vessel (best-effort lookup from vessel_sync_state / vessels without modifying sync code).
 */
async function loadLastSyncMap(): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  try {
    const res = await db().execute(sql`
      SELECT vessel_id, MAX(last_sync_at) AS last_sync_at
      FROM sync_state
      WHERE vessel_id IS NOT NULL
      GROUP BY vessel_id
    `);
    const rows = (res as { rows?: Array<{ vessel_id?: string; last_sync_at?: string | Date | null }> }).rows ?? [];
    for (const r of rows) {
      if (r.vessel_id && r.last_sync_at) {
        map.set(r.vessel_id, new Date(r.last_sync_at).toISOString());
      }
    }
  } catch {
    // Table may not exist in minimal environments — return empty map gracefully
  }
  return map;
}

/**
 * Operation Dashboard "Deactivated critical equipment" panel + 3 counts (Section 10).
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

  const [vesselRows, activeDeactivatedPermits, allWaivers, allWos, allComps, lastSyncMap] = await Promise.all([
    db().select().from(vessels),
    db()
      .select()
      .from(deactivationPermits)
      .where(
        and(
          eq(deactivationPermits.isDeleted, false),
          isNull(deactivationPermits.reactivatedAt),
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
    db()
      .select()
      .from(workOrders)
      .where(
        and(
          eq(workOrders.isDeleted, false),
          scopedVesselId ? eq(workOrders.vesselId, scopedVesselId) : sql`true`,
        ),
      ),
    db()
      .select({ cuuid: components.cuuid, vesselId: components.vesselId, componentCode: components.componentCode, name: components.name, critical: components.critical })
      .from(components)
      .where(scopedVesselId ? eq(components.vesselId, scopedVesselId) : sql`true`),
    loadLastSyncMap(),
  ]);

  const vesselNameById = new Map<string, string>();
  for (const v of vesselRows) {
    vesselNameById.set(v.vuuid, v.name);
    if (v.id) vesselNameById.set(String(v.id), v.name);
  }
  const compByUuid = new Map(allComps.map((c) => [c.cuuid, c]));
  const compByVesselCode = new Map(allComps.map((c) => [`${c.vesselId}:${c.componentCode}`, c]));
  const woByUuid = new Map(allWos.map((w) => [w.wouuid, w]));

  const deactivated: DeactivatedEquipmentRow[] = [];
  for (const permit of activeDeactivatedPermits) {
    if (!permit.shutdownAt) continue;
    const [subs, actions, links] = await Promise.all([
      repo.findSubmissionsForPermit(permit.dpuuid),
      repo.findOfficeActionsForPermit(permit.dpuuid),
      repo.findActiveLinksForPermit(permit.dpuuid),
    ]);
    const st = permitStatus({ permit, submissions: subs, officeActions: actions, now, side: onShip ? 'ship' : 'shore' });
    if (st !== 'deactivated' && st !== 'window_ended') continue;

    const approvedEnd = getApprovedEndTime(subs, actions) ?? permit.windowTo;
    const timeLeftMinutes = approvedEnd ? Math.round((approvedEnd.getTime() - now.getTime()) / 60_000) : null;

    // Extension status: waiting > approved > refused > none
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
        workOrderNo: woByUuid.get(l.workOrderId)?.workOrderNo ?? l.workOrderId,
      })),
      windowFrom: permit.windowFrom ? permit.windowFrom.toISOString() : null,
      approvedEndTime: approvedEnd ? approvedEnd.toISOString() : null,
      shutdownAt: permit.shutdownAt.toISOString(),
      timeLeftMinutes,
      extensionStatus,
      lastSyncAt: lastSyncMap.get(permit.vesselId) ?? null,
    });
  }

  // Count 1: Unplanned WOs on critical equipment marked "already" out of service
  let alreadyOutOfServiceUnplannedCritical = 0;
  for (const wo of allWos) {
    if ((wo.workOrderType ?? '').trim().toLowerCase() !== 'unplanned') continue;
    if (wo.takesOutOfService !== 'already') continue;
    const comp = wo.vesselId && wo.componentCode ? compByVesselCode.get(`${wo.vesselId}:${wo.componentCode}`) : undefined;
    if (comp?.critical) alreadyOutOfServiceUnplannedCritical++;
  }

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
 * Diagnostics helper (Section 10): returns human-readable issues (names, not raw IDs) for:
 *  - requests that could not be started (`no_approver`)
 *  - critical Jobs whose `deactivation_permit_required` is blank
 */
export async function getDeactivationDiagnosticsIssues(): Promise<{
  unstartedRequests: Array<{ text: string; detail: string }>;
  blankCriticalJobs: Array<{ text: string; detail: string }>;
}> {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (!settings.enabled) return { unstartedRequests: [], blankCriticalJobs: [] };

  const [vesselRows, noApproverActions, criticalJobs] = await Promise.all([
    db().select().from(vessels),
    db()
      .select()
      .from(deactivationPermitOfficeActions)
      .where(and(eq(deactivationPermitOfficeActions.action, 'no_approver'), eq(deactivationPermitOfficeActions.isDeleted, false))),
    db()
      .select({ jobNo: jobs.jobNo, jobTitle: jobs.jobTitle, componentName: jobs.componentName, deactivationPermitRequired: jobs.deactivationPermitRequired, componentCritical: jobs.criticality })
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

    // Skip if a final decision was already recorded later
    if (act.submissionUuid) {
      const sub = await repo.findSubmissionByUuid(act.submissionUuid);
      if (!sub) continue;
      const pActions = await repo.findOfficeActionsForPermit(sub.permitUuid);
      const decided = pActions.some(
        (a) => a.submissionUuid === act.submissionUuid && (a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn'),
      );
      if (decided) continue;
      const permit = await repo.findPermitByUuid(sub.permitUuid);
      unstartedRequests.push({
        text: `${vesselNameById.get(act.vesselId) ?? 'Vessel'} — Permit ${permit?.permitNo ?? 'Unknown'}`,
        detail: act.remarks || 'No approver assigned for this vessel',
      });
    } else if (act.waiverUuid) {
      const wActions = await repo.findOfficeActionsForWaiver(act.waiverUuid);
      if (wActions.some((a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn')) continue;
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

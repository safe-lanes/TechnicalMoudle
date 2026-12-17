import { and, eq, inArray } from 'drizzle-orm';
import { EngineError, quorumNeeded, stuckEmptySlot, type Scope } from '../../approval-engine';
import { admnRoleMaster, masterUsers, masterUserVessels } from '@shared/schema';
import { formatPermitUtcDate } from '@shared/deactivationPermit';
import { getPostgresClient } from '../../../postgresClient';
import { getCurrentTenantContext } from '../../../utils/asyncLocalStorage';
import {
  DEACTIVATION_APPROVAL_SCREEN,
  DEACTIVATION_CLASS_JOB_REVIEWERS,
  DEACTIVATION_CLASS_NO_JOB_REVIEWERS,
  DEACTIVATION_EXTENSION_SCREEN,
  DEACTIVATION_PERMIT_SCREENS,
  DEACTIVATION_REPEAT_EXTENSION_SCREEN,
  DEACTIVATION_WAIVER_SCREEN,
  JOB_OFFICE_REVIEWERS_ROLE,
  jobOfficeReviewersExpansion,
} from '../../approvals/jobOfficeReviewers';
import { isVesselScopeStrict } from '../../approvals/vesselScopeFlag';
import { computeDocumentSha256 } from '../../work-orders/services/woDocumentService';
import { isShipInstance } from '../../sync/syncRole';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import * as settingsRepo from '../repositories/deactivationPermitSettingsRepository';
import * as repo from '../repositories/deactivationPermitRepository';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

export const isSailAdminRoleName = (name: string | null | undefined): boolean =>
  /^sail\s*admin$/i.test(String(name ?? '').trim());

const FINAL_ACTIONS = new Set(['approved', 'returned', 'withdrawn']);

export const WORKFLOW_FALLBACK_CHAIN: Record<string, readonly string[]> = {
  [DEACTIVATION_APPROVAL_SCREEN]: [DEACTIVATION_APPROVAL_SCREEN],
  [DEACTIVATION_EXTENSION_SCREEN]: [DEACTIVATION_EXTENSION_SCREEN, DEACTIVATION_APPROVAL_SCREEN],
  [DEACTIVATION_REPEAT_EXTENSION_SCREEN]: [
    DEACTIVATION_REPEAT_EXTENSION_SCREEN,
    DEACTIVATION_EXTENSION_SCREEN,
    DEACTIVATION_APPROVAL_SCREEN,
  ],
  [DEACTIVATION_WAIVER_SCREEN]: [DEACTIVATION_WAIVER_SCREEN, DEACTIVATION_APPROVAL_SCREEN],
};

/**
 * Resolve approver user IDs for a role on a deactivation permit scope — always excludes Sail Admin users.
 */
export async function resolveDeactivationApproverUserIds(
  roleId: string,
  vesselId: string | null,
): Promise<string[]> {
  if (roleId === JOB_OFFICE_REVIEWERS_ROLE) return [];
  const role = (
    await db()
      .select()
      .from(admnRoleMaster)
      .where(and(eq(admnRoleMaster.ruid, roleId), eq(admnRoleMaster.isDeleted, false)))
      .limit(1)
  )[0];
  if (!role || isSailAdminRoleName(role.assignedRole)) return [];

  const users = await db()
    .select({ id: masterUsers.id, role: masterUsers.role })
    .from(masterUsers)
    .where(and(eq(masterUsers.role, role.assignedRole), eq(masterUsers.isDeleted, false)));
  const nonSailIds = users.filter((u) => !isSailAdminRoleName(u.role)).map((u) => u.id);
  if (nonSailIds.length === 0) return [];

  if (role.roletype !== 'Ship' && !isVesselScopeStrict()) return nonSailIds;
  if (!vesselId) return [];
  const assigned = await db()
    .select({ u: masterUserVessels.userUuid })
    .from(masterUserVessels)
    .where(
      and(
        eq(masterUserVessels.vesselId, vesselId),
        eq(masterUserVessels.isActive, true),
        inArray(masterUserVessels.userUuid, nonSailIds),
      ),
    );
  return assigned.map((r) => r.u);
}

/**
 * Look up the origin Work Order UUID for a deactivation submission (dpsuuid) or waiver (dpwvuuid).
 */
export async function resolveOriginWorkOrderIdForSubject(
  screenId: string,
  subjectRef: string,
): Promise<{ workOrderId: string; vesselId: string; isWaiver: boolean } | null> {
  if (screenId === DEACTIVATION_WAIVER_SCREEN) {
    const waiver = await repo.findWaiverByUuid(subjectRef);
    if (waiver) return { workOrderId: waiver.workOrderId, vesselId: waiver.vesselId, isWaiver: true };
  }
  const sub = await repo.findSubmissionByUuid(subjectRef);
  if (sub) {
    const woId = await repo.findOriginWorkOrderIdForPermit(sub.permitUuid);
    if (woId) return { workOrderId: woId, vesselId: sub.vesselId, isWaiver: false };
  }
  // Fallback when waiver uses DEACTIVATION_APPROVAL_SCREEN via fallback
  const waiver = await repo.findWaiverByUuid(subjectRef);
  if (waiver) return { workOrderId: waiver.workOrderId, vesselId: waiver.vesselId, isWaiver: true };
  return null;
}

/**
 * Classification for all four deactivation permit scopes:
 *   'Job reviewers' when origin WO is NOT Unplanned and has at least one usable Office Reviewer role,
 *   else 'No job reviewers'.
 */
export async function classifyDeactivationSubject(originWorkOrderId: string): Promise<string> {
  const wo = await repo.findWorkOrder(originWorkOrderId);
  if (!wo) return DEACTIVATION_CLASS_NO_JOB_REVIEWERS;
  if ((wo.workOrderType ?? '').trim().toLowerCase() === 'unplanned') {
    return DEACTIVATION_CLASS_NO_JOB_REVIEWERS;
  }
  const expansion = await jobOfficeReviewersExpansion(wo.wouuid);
  return expansion.slots.length > 0
    ? DEACTIVATION_CLASS_JOB_REVIEWERS
    : DEACTIVATION_CLASS_NO_JOB_REVIEWERS;
}

async function lookupActorNameAndPosition(userUuid: string | null): Promise<{ name: string | null; position: string | null }> {
  if (!userUuid) return { name: null, position: null };
  const row = (
    await db()
      .select({ fullName: masterUsers.fullName, role: masterUsers.role, designation: masterUsers.designation })
      .from(masterUsers)
      .where(eq(masterUsers.id, userUuid))
      .limit(1)
  )[0];
  return {
    name: row?.fullName ?? null,
    position: row?.role ?? row?.designation ?? null,
  };
}

/**
 * Pre-decision checks called from technicalApprovalCard.beforeDecide.
 */
export async function beforeDecideDeactivation(info: {
  scope: Scope;
  subjectRef: string;
  decision: 'approve' | 'reject';
  remarks: string | null;
}): Promise<void> {
  if (info.decision === 'reject') {
    if (!info.remarks?.trim()) {
      throw new EngineError(400, 'Remarks are required to return or refuse.', 'REMARKS_REQUIRED');
    }
    return;
  }

  // decision === 'approve': check SHA-256 of every file + requested end time
  const sub = await repo.findSubmissionByUuid(info.subjectRef);
  if (sub) {
    const snap = (sub.snapshot ?? {}) as {
      documents?: Array<{ id: string; sha256?: string }>;
      windowTo?: string | null;
      newEndTime?: string | null;
    };
    const docs = Array.isArray(snap.documents) ? snap.documents : [];
    for (const d of docs) {
      try {
        const live = await computeDocumentSha256(d.id);
        if (d.sha256 && live.sha256 !== d.sha256) {
          throw new EngineError(400, 'Risk assessment file not received yet.', 'DOCUMENT_NOT_RECEIVED');
        }
      } catch (e) {
        if (e instanceof EngineError) throw e;
        throw new EngineError(400, 'Risk assessment file not received yet.', 'DOCUMENT_NOT_RECEIVED');
      }
    }

    // Requested end time check applies to 'permit' and 'extension' submissions (NOT 'link')
    if (sub.kind === 'permit' || sub.kind === 'extension') {
      const endIso = sub.kind === 'extension' ? snap.newEndTime : snap.windowTo;
      if (endIso) {
        const endDate = new Date(endIso);
        if (!Number.isNaN(endDate.getTime()) && endDate.getTime() <= Date.now()) {
          throw new EngineError(
            400,
            'The requested time has passed. Return the permit so the vessel can change it.',
            'REQUESTED_TIME_PASSED',
          );
        }
      }
    }
    return;
  }

  const waiver = await repo.findWaiverByUuid(info.subjectRef);
  if (waiver) {
    const docs = Array.isArray(waiver.documents) ? (waiver.documents as Array<{ id: string; sha256?: string }>) : [];
    for (const d of docs) {
      try {
        const live = await computeDocumentSha256(d.id);
        if (d.sha256 && live.sha256 !== d.sha256) {
          throw new EngineError(400, 'Document not received yet.', 'DOCUMENT_NOT_RECEIVED');
        }
      } catch (e) {
        if (e instanceof EngineError) throw e;
        throw new EngineError(400, 'Document not received yet.', 'DOCUMENT_NOT_RECEIVED');
      }
    }
  }
}

/**
 * Called by technicalApprovalCard.onDecision when the approval engine finalizes a request.
 * Writes an immutable row to deactivation_permit_office_actions (idempotent: no-op if a final action exists).
 */
export async function applyDeactivationDecision(params: {
  subjectRef: string;
  outcome: 'approved' | 'returned';
  remarks: string | null;
  decidedBy: string | null;
}): Promise<void> {
  const actor = await lookupActorNameAndPosition(params.decidedBy);

  const sub = await repo.findSubmissionByUuid(params.subjectRef);
  if (sub) {
    const actions = await repo.findOfficeActionsForPermit(sub.permitUuid);
    const alreadyFinal = actions.some((a) => a.submissionUuid === sub.dpsuuid && FINAL_ACTIONS.has(a.action));
    if (alreadyFinal) return;

    await repo.insertOfficeAction({
      permitUuid: sub.permitUuid,
      submissionUuid: sub.dpsuuid,
      vesselId: sub.vesselId,
      action: params.outcome,
      remarks: params.remarks,
      actorUuid: params.decidedBy,
      actorName: actor.name,
      actorPosition: actor.position,
    });
    return;
  }

  const waiver = await repo.findWaiverByUuid(params.subjectRef);
  if (waiver) {
    const actions = await repo.findOfficeActionsForWaiver(waiver.dpwvuuid);
    const alreadyFinal = actions.some((a) => FINAL_ACTIONS.has(a.action));
    if (alreadyFinal) return;

    await repo.insertOfficeAction({
      waiverUuid: waiver.dpwvuuid,
      vesselId: waiver.vesselId,
      action: params.outcome,
      remarks: params.remarks,
      actorUuid: params.decidedBy,
      actorName: actor.name,
      actorPosition: actor.position,
    });
  }
}

/**
 * Maximum number of slots in a step that can be filled by DISTINCT users (D3: one person cannot fill two slots).
 * Uses augmenting-path bipartite matching so 'all', 'any', and 'nOfM' are evaluated identically to the engine.
 */
export function maxDistinctSlotMatches(slotUserLists: ReadonlyArray<ReadonlyArray<string>>): number {
  const userToSlot = new Map<string, number>();

  function dfs(slotIdx: number, visitedUsers: Set<string>): boolean {
    for (const userId of slotUserLists[slotIdx]) {
      if (visitedUsers.has(userId)) continue;
      visitedUsers.add(userId);
      const prevSlot = userToSlot.get(userId);
      if (prevSlot === undefined || dfs(prevSlot, visitedUsers)) {
        userToSlot.set(userId, slotIdx);
        return true;
      }
    }
    return false;
  }

  let matched = 0;
  for (let i = 0; i < slotUserLists.length; i++) {
    if (dfs(i, new Set())) matched++;
  }
  return matched;
}

/**
 * Pure step completable check (Point 4): uses the engine's `quorumNeeded` and enforces that
 * one person cannot fill two roles in the same step. With rule 'all', every slot needs a distinct approver.
 */
export function canCompleteApprovalStep(
  quorum: { rule: string; n?: number } | undefined,
  slotUserLists: ReadonlyArray<ReadonlyArray<string>>,
): boolean {
  if (slotUserLists.length === 0) return false;
  const needed = quorumNeeded(quorum, slotUserLists.length);
  if (needed <= 0) return false;
  // With rule 'all' (or default), every single slot must have at least one eligible approver
  if ((!quorum || quorum.rule === 'all') && slotUserLists.some((u) => u.length === 0)) {
    return false;
  }
  return maxDistinctSlotMatches(slotUserLists) >= needed;
}

/**
 * Resolve the effective workflow (following the fallback chain) and verify EVERY approval step can be
 * completed using the engine's `quorumNeeded` and distinct-person rule (Point 4).
 */
export async function resolveWorkflowAndApprovers(params: {
  primaryScreenId: string;
  originWorkOrderId: string;
  vesselId: string;
}): Promise<{
  screenId: string | null;
  classification: string;
  hasApprovers: boolean;
  stepRoleLabels: string[];
}> {
  const classification = await classifyDeactivationSubject(params.originWorkOrderId);
  const { getApprovalEngine } = await import('../../approvals/engineGateway');
  const engine = getApprovalEngine();
  if (!engine) {
    return { screenId: null, classification, hasApprovers: false, stepRoleLabels: [] };
  }

  const chain = WORKFLOW_FALLBACK_CHAIN[params.primaryScreenId] ?? [params.primaryScreenId];
  const ctx = {
    tenantId: 'default',
    actor: { userId: 'system', role: 'Office', userType: 'Office' as const },
  };

  for (const screenId of chain) {
    const scope: Scope = { moduleId: 'technical', screenId, actionId: '' };
    const enabled = await engine.getScopeEnabled(ctx, scope).catch(() => true);
    if (!enabled) continue;

    const workflows = await engine.listWorkflows(ctx, scope);
    const activeSummary = workflows.find((w) => w.classification === classification && w.status === 'active');
    if (!activeSummary) continue;

    const fullWf = await engine.getWorkflow(ctx, activeSummary.wfuuid);
    const steps = (fullWf.nodes ?? []).filter((n) => n.type === 'approval-step');
    if (steps.length === 0) continue;

    // Check EVERY step can reach its quorum with distinct non-Sail-Admin approvers on this vessel (Point 4)
    let allStepsCovered = true;
    const roleLabels: string[] = [];

    for (const step of steps) {
      const slots = step.slots ?? [];
      const expandedSlotUsers: string[][] = [];

      for (const slot of slots) {
        if (slot.roleId === JOB_OFFICE_REVIEWERS_ROLE) {
          const exp = await jobOfficeReviewersExpansion(params.originWorkOrderId);
          for (const expSlot of exp.slots) {
            if (expSlot.roleLabel) roleLabels.push(expSlot.roleLabel);
            const users = await resolveDeactivationApproverUserIds(expSlot.roleId, params.vesselId);
            expandedSlotUsers.push(Array.from(new Set(users)));
          }
        } else {
          if (slot.roleLabel) roleLabels.push(slot.roleLabel);
          const users = await resolveDeactivationApproverUserIds(slot.roleId, params.vesselId);
          expandedSlotUsers.push(Array.from(new Set(users)));
        }
      }

      if (!canCompleteApprovalStep(step.quorum, expandedSlotUsers)) {
        allStepsCovered = false;
        break;
      }
    }

    return {
      screenId,
      classification,
      hasApprovers: allStepsCovered,
      stepRoleLabels: Array.from(new Set(roleLabels)),
    };
  }

  return { screenId: null, classification, hasApprovers: false, stepRoleLabels: [] };
}

/**
 * Determine the primary screenId for a submission (permit, link, first extension, repeat extension).
 */
function primaryScreenIdForSubmission(
  sub: { kind: string; permitUuid: string; dpsuuid: string },
  allPermitSubs: ReadonlyArray<{ kind: string; dpsuuid: string }>,
  allPermitActions: ReadonlyArray<{ submissionUuid?: string | null; action: string }>,
): string {
  if (sub.kind === 'extension') {
    const hadApprovedExtension = allPermitSubs.some(
      (s) =>
        s.kind === 'extension' &&
        s.dpsuuid !== sub.dpsuuid &&
        allPermitActions.some((a) => a.submissionUuid === s.dpsuuid && a.action === 'approved'),
    );
    return hadApprovedExtension ? DEACTIVATION_REPEAT_EXTENSION_SCREEN : DEACTIVATION_EXTENSION_SCREEN;
  }
  return DEACTIVATION_APPROVAL_SCREEN;
}

/**
 * Office arrival sweep (Section 4): called from approvalArrivalSweep after Form Approval,
 * after office-side submissions, when a workflow is saved, and from Diagnostics Retry.
 */
export async function sweepDeactivationPermits(vesselId: string): Promise<number> {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (!settings.enabled) return 0;

  const {
    isApprovalEngineAvailable,
    approvalRequestsInScopes,
    scopeFor,
    maybeEngineSubmit,
    withdrawEngineRequest,
  } = await import('../../approvals/engineGateway');
  if (!isApprovalEngineAvailable()) return 0;

  const allScopes = DEACTIVATION_PERMIT_SCREENS.map((s) => scopeFor('technical', s));
  const [submissions, waivers, actions] = await Promise.all([
    repo.listSubmissionsByVessel(vesselId),
    repo.listWaiversByVessel(vesselId),
    repo.listOfficeActionsByVessel(vesselId),
  ]);

  let started = 0;

  // Group submissions by permitUuid so we know which permit submission is the latest
  const subsByPermit = new Map<string, typeof submissions>();
  for (const s of submissions) {
    const list = subsByPermit.get(s.permitUuid) ?? [];
    list.push(s);
    subsByPermit.set(s.permitUuid, list);
  }

  for (const [permitUuid, permitSubs] of Array.from(subsByPermit.entries())) {
    const permit = await repo.findPermitByUuid(permitUuid);
    if (!permit || permit.isDeleted) continue;

    const permitActions = actions.filter((a) => a.permitUuid === permitUuid);
    const latestPermitSub = [...permitSubs]
      .filter((s) => s.kind === 'permit')
      .sort((a, b) => a.submissionNo - b.submissionNo)
      .pop();

    const originWoId = await repo.findOriginWorkOrderIdForPermit(permitUuid);
    if (!originWoId) continue;

    for (const sub of permitSubs) {
      const subActions = permitActions.filter((a) => a.submissionUuid === sub.dpsuuid);
      const isFinal = subActions.some((a) => FINAL_ACTIONS.has(a.action));
      const existingReqs = await approvalRequestsInScopes(allScopes, sub.dpsuuid);
      const pendingReq = existingReqs.find((r) => r.status === 'pending');

      // Step 6: Close running requests whose permit submission is no longer the latest version,
      // OR waiting extensions when the permit has already been reactivated!
      const isSupersededPermitSub = sub.kind === 'permit' && latestPermitSub && sub.dpsuuid !== latestPermitSub.dpsuuid;
      const isExtensionAfterReactivation = sub.kind === 'extension' && Boolean(permit.reactivatedAt);
      if (isFinal || isSupersededPermitSub || isExtensionAfterReactivation) {
        if (pendingReq) {
          await withdrawEngineRequest(
            pendingReq.requuid,
            'system',
            isExtensionAfterReactivation ? 'Permit reactivated' : 'Superseded by newer version',
          ).catch(() => {});
        }
        continue;
      }

      const primaryScreen = primaryScreenIdForSubmission(sub, permitSubs, permitActions);
      const resolved = await resolveWorkflowAndApprovers({
        primaryScreenId: primaryScreen,
        originWorkOrderId: originWoId,
        vesselId,
      });

      // Step 1: Write `received` once when first seen in the office
      if (!subActions.some((a) => a.action === 'received')) {
        const wfNote = resolved.screenId ? `Workflow: ${resolved.screenId} (${resolved.classification})` : 'No workflow configured';
        await repo.insertOfficeAction({
          permitUuid,
          submissionUuid: sub.dpsuuid,
          vesselId,
          action: 'received',
          remarks: wfNote,
          actorName: 'Office',
        });
      }

      // Step 5: If a running request has lost all approvers of its active step -> withdraw it
      if (pendingReq) {
        const stuck = stuckEmptySlot(pendingReq.snapshot.nodes, pendingReq.slots);
        if (stuck || !resolved.hasApprovers) {
          await withdrawEngineRequest(pendingReq.requuid, 'system', 'Active step lost all approvers').catch(() => {});
        } else {
          continue; // Still running and healthy
        }
      }

      // Step 3: If no workflow or any step cannot be completed -> write `no_approver` once per period
      if (!resolved.screenId || !resolved.hasApprovers) {
        const latestStatusAct = [...subActions]
          .filter((a) => a.action === 'received' || a.action === 'no_approver' || a.action === 'started')
          .pop();
        if (!latestStatusAct || latestStatusAct.action !== 'no_approver') {
          await repo.insertOfficeAction({
            permitUuid,
            submissionUuid: sub.dpsuuid,
            vesselId,
            action: 'no_approver',
            remarks: resolved.screenId
              ? `No approver available for vessel in ${resolved.screenId} (${resolved.classification})`
              : `No approval workflow configured for ${primaryScreen} (${resolved.classification})`,
            actorName: 'Office',
          });
        }
        continue;
      }

      // Step 4: Start the approval engine request
      const requuid = await maybeEngineSubmit(
        resolved.screenId,
        sub.dpsuuid,
        { kind: 'deactivation-submission', submissionUuid: sub.dpsuuid, workOrderId: originWoId },
        vesselId,
        sub.submittedByUuid || 'system',
      );
      if (requuid) {
        started++;
        // Point 5: When a request starts after a no_approver, write office action `started` so vessel & diagnostics update
        const hadNoApprover = subActions.some((a) => a.action === 'no_approver');
        if (hadNoApprover) {
          await repo.insertOfficeAction({
            permitUuid,
            submissionUuid: sub.dpsuuid,
            vesselId,
            action: 'started',
            remarks: `Approval request started (${resolved.screenId})`,
            actorName: 'Office',
          });
        }
      }
    }

    // Point 12: Notify office approvers once when reactivation is first seen in the office
    if (permit.reactivatedAt && !permitActions.some((a) => a.action === 'reactivation_notified')) {
      const approverIds = new Set<string>();
      let notifyRequuid = permit.dpuuid;
      let notifySubjectRef = latestPermitSub?.dpsuuid ?? permit.dpuuid;

      for (const s of permitSubs) {
        const reqs = await approvalRequestsInScopes(allScopes, s.dpsuuid);
        for (const r of reqs) {
          if (s.dpsuuid === latestPermitSub?.dpsuuid) {
            notifyRequuid = r.requuid;
          }
          for (const slot of r.slots) {
            for (const uid of slot.resolvedApproverIds ?? []) {
              if (uid) approverIds.add(uid);
            }
            if (slot.decidedBy) approverIds.add(slot.decidedBy);
          }
        }
      }

      const recipientIds = Array.from(approverIds);
      if (recipientIds.length > 0) {
        try {
          const { notifyUsers } = await import('../../approvals/approvalNotifier');
          const [vessel, comp] = await Promise.all([
            repo.findVessel(vesselId),
            permit.componentId ? repo.findComponentByUuid(permit.componentId) : Promise.resolve(undefined),
          ]);
          const vesselName = vessel?.name ?? vesselId;
          const equipmentLabel = comp?.name ? `${comp.name} (${comp.componentCode})` : permit.componentId;
          await notifyUsers(recipientIds, {
            requuid: notifyRequuid,
            scope: scopeFor('technical', DEACTIVATION_APPROVAL_SCREEN),
            subjectRef: notifySubjectRef,
            vesselId,
            kind: 'approved',
            title: `Equipment reactivated: ${permit.permitNo} — ${equipmentLabel} (${vesselName})`,
            message: `Critical equipment deactivation permit ${permit.permitNo} on ${vesselName} (${equipmentLabel}) was reported reactivated at ${formatPermitUtcDate(permit.reactivatedAt)}.\n\nMaster: ${permit.reactivatedMasterName || '—'} · Chief Engineer: ${permit.reactivatedCeName || '—'}`,
          });
        } catch (err) {
          console.error('[deactivation-permits] reactivation notification failed:', err);
        }
      }

      await repo.insertOfficeAction({
        permitUuid,
        submissionUuid: null,
        vesselId,
        action: 'reactivation_notified',
        remarks: `Office approvers notified of reactivation (${recipientIds.length} recipient${recipientIds.length === 1 ? '' : 's'})`,
        actorName: 'Office',
      });
    }
  }

  // Sweep waivers
  for (const waiver of waivers) {
    const waiverActions = actions.filter((a) => a.waiverUuid === waiver.dpwvuuid);
    const isFinal = waiverActions.some((a) => FINAL_ACTIONS.has(a.action)) || Boolean(waiver.withdrawnAt);
    const existingReqs = await approvalRequestsInScopes(allScopes, waiver.dpwvuuid);
    const pendingReq = existingReqs.find((r) => r.status === 'pending');

    if (isFinal) {
      if (pendingReq) {
        await withdrawEngineRequest(pendingReq.requuid, 'system', 'Waiver closed').catch(() => {});
      }
      continue;
    }

    const resolved = await resolveWorkflowAndApprovers({
      primaryScreenId: DEACTIVATION_WAIVER_SCREEN,
      originWorkOrderId: waiver.workOrderId,
      vesselId,
    });

    if (!waiverActions.some((a) => a.action === 'received')) {
      const wfNote = resolved.screenId ? `Workflow: ${resolved.screenId} (${resolved.classification})` : 'No workflow configured';
      await repo.insertOfficeAction({
        waiverUuid: waiver.dpwvuuid,
        vesselId,
        action: 'received',
        remarks: wfNote,
        actorName: 'Office',
      });
    }

    if (pendingReq) {
      const stuck = stuckEmptySlot(pendingReq.snapshot.nodes, pendingReq.slots);
      if (stuck || !resolved.hasApprovers) {
        await withdrawEngineRequest(pendingReq.requuid, 'system', 'Active step lost all approvers').catch(() => {});
      } else {
        continue;
      }
    }

    if (!resolved.screenId || !resolved.hasApprovers) {
      const latestStatusAct = [...waiverActions]
        .filter((a) => a.action === 'received' || a.action === 'no_approver' || a.action === 'started')
        .pop();
      if (!latestStatusAct || latestStatusAct.action !== 'no_approver') {
        await repo.insertOfficeAction({
          waiverUuid: waiver.dpwvuuid,
          vesselId,
          action: 'no_approver',
          remarks: resolved.screenId
            ? `No approver available for vessel in ${resolved.screenId} (${resolved.classification})`
            : `No approval workflow configured for ${DEACTIVATION_WAIVER_SCREEN} (${resolved.classification})`,
          actorName: 'Office',
        });
      }
      continue;
    }

    const requuid = await maybeEngineSubmit(
      resolved.screenId,
      waiver.dpwvuuid,
      { kind: 'deactivation-waiver', waiverUuid: waiver.dpwvuuid, workOrderId: waiver.workOrderId },
      vesselId,
      waiver.requestedByUuid || 'system',
    );
    if (requuid) {
      started++;
      if (waiverActions.some((a) => a.action === 'no_approver')) {
        await repo.insertOfficeAction({
          waiverUuid: waiver.dpwvuuid,
          vesselId,
          action: 'started',
          remarks: `Approval request started (${resolved.screenId})`,
          actorName: 'Office',
        });
      }
    }
  }

  return started;
}

/**
 * Sweep all vessels that have submissions or waivers (called when a workflow is saved or from Diagnostics Retry).
 */
export async function sweepAllDeactivationPermits(): Promise<number> {
  const vesselIds = await repo.listVesselIdsWithActivePermitsOrWaivers();
  let total = 0;
  for (const vId of vesselIds) {
    total += await sweepDeactivationPermits(vId);
  }
  return total;
}

/**
 * Cancel an approved permit before shutdown (Office only; allowed only for an approver of that permit, NEVER Sail Admin).
 */
export async function cancelPermitApproval(
  dpuuid: string,
  reason: string,
  actor: { userUuid: string | null; name: string | null; position: string | null; role: string },
) {
  if (await isShipInstance()) {
    throw new ForbiddenError('Permit approval can only be cancelled from the office.');
  }
  if (isSailAdminRoleName(actor.role)) {
    throw new ForbiddenError('Sail Admin cannot cancel a deactivation permit approval.');
  }
  const cleanReason = String(reason ?? '').trim();
  if (!cleanReason) {
    throw new ValidationError('A reason is required to cancel an approved deactivation permit.');
  }

  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  if (permit.shutdownAt) {
    throw new ConflictError('Cannot cancel approval: equipment shutdown has already been recorded.');
  }

  const [subs, actions] = await Promise.all([
    repo.findSubmissionsForPermit(permit.dpuuid),
    repo.findOfficeActionsForPermit(permit.dpuuid),
  ]);
  const latestPermitSub = [...subs]
    .filter((s) => s.kind === 'permit')
    .sort((a, b) => a.submissionNo - b.submissionNo)
    .pop();
  if (!latestPermitSub) throw new ConflictError('This permit has not been submitted.');

  const isApproved = actions.some((a) => a.submissionUuid === latestPermitSub.dpsuuid && a.action === 'approved');
  if (!isApproved) throw new ConflictError('Only an approved permit can have its approval cancelled.');

  if (actions.some((a) => a.submissionUuid === latestPermitSub.dpsuuid && a.action === 'cancelled')) {
    throw new ConflictError('This permit approval has already been cancelled.');
  }

  // Verify caller is an approver of this permit for this vessel (resolved approver on the engine request)
  const { approvalRequestsInScopes, scopeFor } = await import('../../approvals/engineGateway');
  const reqs = await approvalRequestsInScopes(
    [scopeFor('technical', DEACTIVATION_APPROVAL_SCREEN)],
    latestPermitSub.dpsuuid,
  );
  const allApproverIds = new Set<string>();
  for (const r of reqs) {
    for (const slot of r.slots) {
      for (const uid of slot.resolvedApproverIds ?? []) allApproverIds.add(uid);
    }
  }
  if (!actor.userUuid || !allApproverIds.has(actor.userUuid)) {
    throw new ForbiddenError('Only an assigned approver of this permit for this vessel may cancel its approval.');
  }

  return repo.insertOfficeAction({
    permitUuid: permit.dpuuid,
    submissionUuid: latestPermitSub.dpsuuid,
    vesselId: permit.vesselId,
    action: 'cancelled',
    remarks: cleanReason,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position ?? actor.role,
  });
}

/**
 * List waiting deactivation permits, extensions, links, and waivers for the Operation Dashboard
 * (next to FormApprovalsPending).
 */
export async function listPendingDeactivationApprovals(actor: { userUuid: string | null; role: string }) {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (!settings.enabled) return [];

  const {
    isApprovalEngineAvailable,
    approvalRequestsInScopes,
    approvalActorCanDecide,
    scopeFor,
  } = await import('../../approvals/engineGateway');
  if (!isApprovalEngineAvailable()) return [];

  const vesselIds = await repo.listVesselIdsWithActivePermitsOrWaivers();
  const allScopes = DEACTIVATION_PERMIT_SCREENS.map((s) => scopeFor('technical', s));
  const results: Array<{
    subjectRef: string;
    requestUuid: string;
    type: 'Permit' | 'Extension' | 'Link' | 'Waiver';
    permitNo: string | null;
    workOrderId: string;
    workOrderNo: string;
    vesselId: string;
    vesselName: string;
    component: string;
    jobTitle: string;
    waitingSince: string;
    canAct: boolean;
  }> = [];

  for (const vesselId of vesselIds) {
    const [vessel, subs, waivers] = await Promise.all([
      repo.findVessel(vesselId),
      repo.listSubmissionsByVessel(vesselId),
      repo.listWaiversByVessel(vesselId),
    ]);

    for (const sub of subs) {
      const reqs = await approvalRequestsInScopes(allScopes, sub.dpsuuid);
      const pending = reqs.find((r) => r.status === 'pending');
      if (!pending) continue;
      const can = approvalActorCanDecide(pending, actor.userUuid, actor.role);
      const permit = await repo.findPermitByUuid(sub.permitUuid);
      const originWoId = await repo.findOriginWorkOrderIdForPermit(sub.permitUuid);
      const wo = originWoId ? await repo.findWorkOrder(originWoId) : undefined;
      results.push({
        subjectRef: sub.dpsuuid,
        requestUuid: pending.requuid,
        type: sub.kind === 'extension' ? 'Extension' : sub.kind === 'link' ? 'Link' : 'Permit',
        permitNo: permit?.permitNo ?? null,
        workOrderId: wo?.wouuid ?? originWoId ?? '',
        workOrderNo: wo?.workOrderNo ?? '',
        vesselId,
        vesselName: vessel?.name ?? vesselId,
        component: wo?.component ?? '',
        jobTitle: wo?.jobTitle ?? '',
        waitingSince: pending.submittedAt,
        canAct: can.canDecide,
      });
    }

    for (const waiver of waivers) {
      const reqs = await approvalRequestsInScopes(allScopes, waiver.dpwvuuid);
      const pending = reqs.find((r) => r.status === 'pending');
      if (!pending) continue;
      const can = approvalActorCanDecide(pending, actor.userUuid, actor.role);
      const wo = await repo.findWorkOrder(waiver.workOrderId);
      results.push({
        subjectRef: waiver.dpwvuuid,
        requestUuid: pending.requuid,
        type: 'Waiver',
        permitNo: null,
        workOrderId: waiver.workOrderId,
        workOrderNo: wo?.workOrderNo ?? '',
        vesselId,
        vesselName: vessel?.name ?? vesselId,
        component: wo?.component ?? '',
        jobTitle: wo?.jobTitle ?? '',
        waitingSince: pending.submittedAt,
        canAct: can.canDecide,
      });
    }
  }

  return results;
}

/**
 * Phase 2 / W2 — the TECHNICAL approval card. Lives outside the engine folder (boundary).
 * Scopes = the six Technical approval functions (4 CR types + postponement + re-postponement);
 * classification ids ARE the awc variableNames (stable config keys, 1:1 with the matrix
 * generator). WO completion is NOT here (D-3 — Phase 7).
 *
 * D-1 ROLE RESOLUTION (final): chains store stable role ids.
 *   - real roles: admn_role_master.ruid → assigned_role name → master_users.role (name join,
 *     is_deleted=false). Ship-typed roles are additionally scoped to the subject's vessel via
 *     LOGIN-CAPTURED assignments (master_user_vessels, is_active=true); Office-typed roles
 *     resolve fleet-wide. ⚠️ STALENESS CAVEAT: master_user_vessels refreshes when the user
 *     LOGS IN (capture-at-login) — a crew change appears to the resolver only after the new
 *     user's first login, and a transferred-off user remains resolvable until eviction. This
 *     is accepted (product owner, D-1); no org chart.
 *   - pool roles: 'moc:Level 1' / 'moc:Level 2' → the legacy moc_approvers pool
 *     (modulename 'Technical', is_active=1) — exactly the set verifyApproverForLevel admits.
 *     These exist for the D-2 matrix migration (quorum-`any` pool slots per level).
 */
import { and, eq, inArray, or } from 'drizzle-orm';
import type { ApprovalCard, DecisionNotice, Scope } from '../approval-engine';
import { EngineError } from '../approval-engine';
import { getPostgresClient } from '../../postgresClient';
import { getCurrentTenantContext } from '../../utils/asyncLocalStorage';
import { admnRoleMaster, masterUsers, masterUserVessels, mocApprovers, changeRequest, workOrders, workOrderForms, vessels } from '@shared/schema';
import { isVesselScopeStrict } from './vesselScopeFlag';
import { classifyChangeRequestScope } from '../change-requests/services/changeRequestsService';
import { classifyWoForPostponement, classifyWoForRePostponement } from '../work-orders/services/workOrderService';
import { AppError } from '../shared/errors';
import {
  JOB_OFFICE_REVIEWERS_LABEL, JOB_OFFICE_REVIEWERS_ROLE, OFFICE_REVIEW_CLASSIFICATION, OFFICE_REVIEW_DIRECT_APPROVER_ROLE, OFFICE_REVIEW_SCREEN,
  FORM_APPROVAL_CLASSIFICATION, FORM_APPROVAL_SCREEN,
  DEACTIVATION_APPROVAL_SCREEN, DEACTIVATION_EXTENSION_SCREEN, DEACTIVATION_REPEAT_EXTENSION_SCREEN, DEACTIVATION_WAIVER_SCREEN,
  DEACTIVATION_CLASS_JOB_REVIEWERS, DEACTIVATION_CLASS_NO_JOB_REVIEWERS, isDeactivationPermitScreen,
  jobOfficeReviewersExpansion,
} from './jobOfficeReviewers';

export const TECHNICAL_MODULE_ID = 'technical';
export const MOC_POOL_ROLE_L1 = 'moc:Level 1';
export const MOC_POOL_ROLE_L2 = 'moc:Level 2';
const WO_VARIABLE_NAME: Record<'criticalEquipment' | 'critical' | 'normal', string> = {
  criticalEquipment: 'Critical Equipment WO',
  critical: 'Critical WO',
  normal: 'Normal WO',
};

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

/** The subject payload Technical hands to submit(). */
export type TechnicalSubject =
  | { kind: 'cr'; targetType: string | null; targetId: string | null }
  | { kind: 'wo'; workOrderId: string }
  | { kind: 'wo-form'; workOrderFormId: string; workOrderId: string }
  | { kind: 'deactivation-submission'; submissionUuid: string; workOrderId: string }
  | { kind: 'deactivation-waiver'; waiverUuid: string; workOrderId: string };

async function subjectVesselId(scope: Scope, subjectRef: string): Promise<string | null> {
  if (scope.screenId.endsWith('-cr')) {
    const rows = await db().select({ v: changeRequest.vesselId }).from(changeRequest).where(eq(changeRequest.cruuid, subjectRef)).limit(1);
    return rows[0]?.v ?? null;
  }
  if (scope.screenId === FORM_APPROVAL_SCREEN) {
    const rows = await db().select({ v: workOrderForms.vesselId }).from(workOrderForms).where(eq(workOrderForms.wofuuid, subjectRef)).limit(1);
    return rows[0]?.v ?? null;
  }
  if (isDeactivationPermitScreen(scope.screenId)) {
    const dpApproval = await import('../deactivation-permits/services/deactivationPermitApprovalService');
    const info = await dpApproval.resolveOriginWorkOrderIdForSubject(scope.screenId, subjectRef);
    return info?.vesselId ?? null;
  }
  const rows = await db().select({ v: workOrders.vesselId }).from(workOrders).where(eq(workOrders.wouuid, subjectRef)).limit(1);
  return rows[0]?.v ?? null;
}

/**
 * D-1 role → approver user ids, shared by every card (Technical, Defects, …).
 * Chains store stable role ids (admn_role_master.ruid); membership = name join to
 * master_users; vessel scoping via LOGIN-CAPTURED master_user_vessels assignments
 * exactly as documented in the header (staleness caveat included). This helper is
 * classification-free on purpose — each card keeps its OWN classify predicate
 * (product decision 03-Sep-2026: Technical uses critical||classItem, Defects uses
 * component Criticality only — do not force them to agree).
 */
export async function resolveRoleApproverUserIds(roleId: string, vesselId: string | null): Promise<string[]> {
  const role = (await db().select().from(admnRoleMaster)
    .where(and(eq(admnRoleMaster.ruid, roleId), eq(admnRoleMaster.isDeleted, false))).limit(1))[0];
  if (!role) return [];
  const users = await db().select({ id: masterUsers.id }).from(masterUsers)
    .where(and(eq(masterUsers.role, role.assignedRole), eq(masterUsers.isDeleted, false)));
  const ids = users.map((u) => u.id);
  if (ids.length === 0) return [];
  // Office roles resolve fleet-wide ONLY when strict vessel-scope is off (legacy). With the
  // flag on (default), every role — office and ship alike — is scoped to the subject's vessel
  // via the user's SAILERP-assigned vessels (master_user_vessels). A role with no assigned
  // user for the vessel resolves to zero → the F3 safety net flags it.
  if (role.roletype !== 'Ship' && !isVesselScopeStrict()) return ids;
  if (!vesselId) return [];
  const assigned = await db().select({ u: masterUserVessels.userUuid }).from(masterUserVessels)
    .where(and(eq(masterUserVessels.vesselId, vesselId), eq(masterUserVessels.isActive, true), inArray(masterUserVessels.userUuid, ids)));
  return assigned.map((r) => r.u);
}

export const technicalApprovalCard: ApprovalCard = {
  moduleId: TECHNICAL_MODULE_ID,
  label: 'Technical',
  scopes: [
    { screenId: 'pms-components-cr', actionId: '', label: 'Modify PMS — Component Change Requests',
      classifications: [{ id: 'Normal Equipment', label: 'Normal Equipment' }, { id: 'Critical Equipment', label: 'Critical Equipment' }] },
    { screenId: 'pms-jobs-cr', actionId: '', label: 'Modify PMS — Job Change Requests',
      classifications: [{ id: 'Normal Jobs', label: 'Normal Jobs' }, { id: 'Critical Jobs', label: 'Critical Jobs' }, { id: 'Critical Equipment Jobs', label: 'Critical Equipment Jobs' }] },
    { screenId: 'pms-spares-cr', actionId: '', label: 'Modify PMS — Spare Change Requests',
      classifications: [{ id: 'Normal Spares', label: 'Normal Spares' }, { id: 'Critical Spares', label: 'Critical Spares' }] },
    { screenId: 'pms-stores-cr', actionId: '', label: 'Modify PMS — Store Change Requests',
      classifications: [{ id: 'Store Items', label: 'Store Items' }] },
    { screenId: 'pms-wo-postponement', actionId: '', label: 'Work Order Postponement',
      classifications: [{ id: 'Normal WO', label: 'Normal WO' }, { id: 'Critical WO', label: 'Critical WO' }, { id: 'Critical Equipment WO', label: 'Critical Equipment WO' }] },
    { screenId: 'pms-wo-re-postponement', actionId: '', label: 'Work Order Re-Postponement',
      classifications: [{ id: 'Normal WO', label: 'Normal WO' }, { id: 'Critical WO', label: 'Critical WO' }, { id: 'Critical Equipment WO', label: 'Critical Equipment WO' }] },
    // 18-Nov-2026: office review of a completed WO. One classification; who approves comes from
    // the Job via the special approver "Job's Office Reviewers" (roles + Any one / All).
    { screenId: OFFICE_REVIEW_SCREEN, actionId: '', label: 'Work Order Office Review',
      classifications: [{ id: OFFICE_REVIEW_CLASSIFICATION, label: OFFICE_REVIEW_CLASSIFICATION }] },
    // 2-Dec-2026: approval of a work order form set to "Office Approval Before Starting Work". Same special
    // approver "Job's Office Reviewers" (the roles and rule of the form's work order).
    { screenId: FORM_APPROVAL_SCREEN, actionId: '', label: 'Work Order Form Approval',
      classifications: [{ id: FORM_APPROVAL_CLASSIFICATION, label: FORM_APPROVAL_CLASSIFICATION }] },
    // Step D: Critical Equipment Deactivation Permit approval scopes (4 scopes, 2 classifications each).
    { screenId: DEACTIVATION_APPROVAL_SCREEN, actionId: '', label: 'Deactivation Permit Approval',
      classifications: [{ id: DEACTIVATION_CLASS_JOB_REVIEWERS, label: DEACTIVATION_CLASS_JOB_REVIEWERS }, { id: DEACTIVATION_CLASS_NO_JOB_REVIEWERS, label: DEACTIVATION_CLASS_NO_JOB_REVIEWERS }] },
    { screenId: DEACTIVATION_EXTENSION_SCREEN, actionId: '', label: 'Deactivation Permit Extension',
      classifications: [{ id: DEACTIVATION_CLASS_JOB_REVIEWERS, label: DEACTIVATION_CLASS_JOB_REVIEWERS }, { id: DEACTIVATION_CLASS_NO_JOB_REVIEWERS, label: DEACTIVATION_CLASS_NO_JOB_REVIEWERS }] },
    { screenId: DEACTIVATION_REPEAT_EXTENSION_SCREEN, actionId: '', label: 'Deactivation Permit Repeat Extension',
      classifications: [{ id: DEACTIVATION_CLASS_JOB_REVIEWERS, label: DEACTIVATION_CLASS_JOB_REVIEWERS }, { id: DEACTIVATION_CLASS_NO_JOB_REVIEWERS, label: DEACTIVATION_CLASS_NO_JOB_REVIEWERS }] },
    { screenId: DEACTIVATION_WAIVER_SCREEN, actionId: '', label: 'Deactivation Permit Waiver',
      classifications: [{ id: DEACTIVATION_CLASS_JOB_REVIEWERS, label: DEACTIVATION_CLASS_JOB_REVIEWERS }, { id: DEACTIVATION_CLASS_NO_JOB_REVIEWERS, label: DEACTIVATION_CLASS_NO_JOB_REVIEWERS }] },
  ],

  async listRoles(_ctx, scope: Scope) {
    const roles = await db().select({ ruid: admnRoleMaster.ruid, name: admnRoleMaster.assignedRole })
      .from(admnRoleMaster)
      .where(and(eq(admnRoleMaster.isActive, true), eq(admnRoleMaster.isDeleted, false)));
    const isDp = isDeactivationPermitScreen(scope?.screenId ?? '');
    const filteredRoles = isDp
      ? roles.filter((r) => !/^sail\s*admin$/i.test(String(r.name ?? '').trim()))
      : roles;
    return [
      // The special approver is offered only where the subject has a Job (WO Office Review, Form Approval, Deactivation Permits).
      ...(scope?.screenId === OFFICE_REVIEW_SCREEN || scope?.screenId === FORM_APPROVAL_SCREEN || isDp
        ? [{ roleId: JOB_OFFICE_REVIEWERS_ROLE, roleLabel: JOB_OFFICE_REVIEWERS_LABEL }]
        : []),
      ...filteredRoles.map((r) => ({ roleId: r.ruid, roleLabel: r.name })),
      ...(isDp ? [] : [
        { roleId: MOC_POOL_ROLE_L1, roleLabel: 'Approver Pool — Level 1 (moc list)' },
        { roleId: MOC_POOL_ROLE_L2, roleLabel: 'Approver Pool — Level 2 (moc list)' },
      ]),
    ];
  },

  async validateWorkflow(_ctx, def) {
    if (!isDeactivationPermitScreen(def.scope.screenId)) return;
    const sailRoles = await db()
      .select({ ruid: admnRoleMaster.ruid, name: admnRoleMaster.assignedRole })
      .from(admnRoleMaster)
      .where(eq(admnRoleMaster.isDeleted, false));
    const sailRuids = new Set(
      sailRoles.filter((r) => /^sail\s*admin$/i.test(String(r.name ?? '').trim())).map((r) => r.ruid),
    );
    for (const node of def.nodes ?? []) {
      for (const slot of node.slots ?? []) {
        if (sailRuids.has(slot.roleId) || /^sail\s*admin$/i.test(String(slot.roleLabel ?? '').trim())) {
          throw new EngineError(400, 'Sail Admin cannot be assigned as an approver for deactivation permits.', 'SAIL_ADMIN_DISALLOWED');
        }
      }
    }
  },

  async adminMayRescueEmptyStep(_ctx, info) {
    // Sail / Super / PMS Admin NEVER rescue empty steps on deactivation permit scopes.
    if (isDeactivationPermitScreen(info.scope.screenId)) return false;
    return true;
  },

  // 18-Nov-2026: replaces "Job's Office Reviewers" with the roles + rule set on the WO's Job.
  // The WO is taken ONLY from subjectRef (the request's subject, which onDecision acts on); a
  // payload naming a different WO is refused, so one WO's Job roles can never approve another WO.
  async expandSlot(_ctx, scope: Scope, slot, subject: unknown, subjectRef: string) {
    const s = subject as TechnicalSubject;
    if (scope.screenId === OFFICE_REVIEW_SCREEN && s?.kind === 'wo' && s.workOrderId !== subjectRef) {
      throw new EngineError(400, '[approvals] subject.workOrderId does not match subjectRef', 'SUBJECT_MISMATCH');
    }
    if (slot.roleId !== JOB_OFFICE_REVIEWERS_ROLE) return null;
    if (scope.screenId === FORM_APPROVAL_SCREEN) {
      // The work order is read from the form row itself (the request's subject), never from the payload.
      const form = (await db().select({ wo: workOrderForms.workOrderId }).from(workOrderForms).where(eq(workOrderForms.wofuuid, subjectRef)).limit(1))[0];
      if (!form) throw new EngineError(404, '[approvals] work order form not found', 'NOT_FOUND');
      if (s?.kind === 'wo-form' && (s.workOrderFormId !== subjectRef || s.workOrderId !== form.wo)) {
        throw new EngineError(400, '[approvals] subject does not match the work order form', 'SUBJECT_MISMATCH');
      }
      return jobOfficeReviewersExpansion(form.wo);
    }
    if (isDeactivationPermitScreen(scope.screenId)) {
      // Read origin WO strictly from the submission or waiver row, NEVER from the payload.
      const dpApproval = await import('../deactivation-permits/services/deactivationPermitApprovalService');
      const info = await dpApproval.resolveOriginWorkOrderIdForSubject(scope.screenId, subjectRef);
      if (!info) throw new EngineError(404, '[approvals] deactivation permit submission/waiver not found', 'NOT_FOUND');
      return jobOfficeReviewersExpansion(info.workOrderId);
    }
    return jobOfficeReviewersExpansion(subjectRef);
  },

  // 19-Nov-2026 (Jeevan, C1): Sail Admin keeps the power to complete a work order's office review
  // in place of the assigned roles (e.g. when they have not acted). Office review ONLY: change
  // requests, postponements and defects keep the narrow rule (admin decides a stuck step only).
  async adminMayDecide(_ctx, info) {
    // 20-Nov-2026 (Ghazi): the same Sail Admin power covers form approval.
    return (info.scope.screenId === OFFICE_REVIEW_SCREEN || info.scope.screenId === FORM_APPROVAL_SCREEN) && info.actor.role === OFFICE_REVIEW_DIRECT_APPROVER_ROLE;
  },

  // 19-Nov-2026: office review preconditions, checked BEFORE the decision is recorded.
  //   - Reject needs remarks (the vessel must know what to correct).
  //   - The approve that would COMPLETE the review must pass the same checks reviewerApprove
  //     applies (still Pending Office Review, Superintendent lock), so an approval is never
  //     recorded and then left unfinished. A partial approval (All, other roles waiting) is not held.
  async beforeDecide(_ctx, info) {
    if (isDeactivationPermitScreen(info.scope.screenId)) {
      const dpApproval = await import('../deactivation-permits/services/deactivationPermitApprovalService');
      await dpApproval.beforeDecideDeactivation({
        scope: info.scope,
        subjectRef: info.subjectRef,
        decision: info.decision,
        remarks: info.remarks,
      });
      return;
    }
    if (info.scope.screenId === FORM_APPROVAL_SCREEN) {
      if (info.decision === 'reject' && !info.remarks?.trim()) throw new EngineError(400, 'Remarks are required to reject a form.', 'REMARKS_REQUIRED');
      return;
    }
    if (info.scope.screenId !== OFFICE_REVIEW_SCREEN) return;
    if (info.decision === 'reject') {
      if (!info.remarks?.trim()) throw new EngineError(400, 'Remarks are required to reject an office review.', 'REMARKS_REQUIRED');
      return;
    }
    if (!info.completesRequest) return;
    const wo = (await db().select().from(workOrders).where(eq(workOrders.wouuid, info.subjectRef)).limit(1))[0];
    if (!wo) throw new EngineError(404, 'Work order not found.', 'NOT_FOUND');
    const bulk = await import('../work-orders/services/workOrderBulkService');
    try { await bulk.assertOfficeReviewCanComplete(wo); }
    catch (e: any) { throw new EngineError(e?.statusCode ?? 400, e?.message ?? 'The office review cannot be completed.', e?.code ?? e?.details?.code ?? 'OFFICE_REVIEW_BLOCKED'); }
  },

  async classify(_ctx, scope: Scope, subject: unknown) {
    const s = subject as TechnicalSubject;
    if (scope.screenId.endsWith('-cr')) {
      if (s?.kind !== 'cr') throw new AppError(400, `[approvals] CR scope needs a {kind:'cr'} subject`);
      const cls = await classifyChangeRequestScope(s);
      if (!cls.variableName || cls.functionId !== scope.screenId) {
        throw new AppError(400, `[approvals] CR target does not classify into ${scope.screenId} (got ${cls.functionId ?? 'none'})`);
      }
      return cls.variableName;
    }
    if (scope.screenId === FORM_APPROVAL_SCREEN) {
      if (s?.kind !== 'wo-form') throw new AppError(400, `[approvals] form approval needs a {kind:'wo-form'} subject`);
      const form = await db().select({ id: workOrderForms.wofuuid }).from(workOrderForms).where(eq(workOrderForms.wofuuid, s.workOrderFormId)).limit(1);
      if (!form[0]) throw new AppError(404, `[approvals] work order form ${s.workOrderFormId} not found`);
      return FORM_APPROVAL_CLASSIFICATION;
    }
    if (isDeactivationPermitScreen(scope.screenId)) {
      const dpApproval = await import('../deactivation-permits/services/deactivationPermitApprovalService');
      if (s?.kind === 'deactivation-submission' || s?.kind === 'deactivation-waiver') {
        return dpApproval.classifyDeactivationSubject(s.workOrderId);
      }
      throw new AppError(400, `[approvals] deactivation permit scope requires deactivation-submission or deactivation-waiver subject`);
    }
    if (s?.kind !== 'wo') throw new AppError(400, `[approvals] WO scope needs a {kind:'wo'} subject`);
    const rows = await db().select().from(workOrders).where(eq(workOrders.wouuid, s.workOrderId)).limit(1);
    if (!rows[0]) throw new AppError(404, `[approvals] work order ${s.workOrderId} not found`);
    // A Job with no Office Reviewer roles is refused by the engine itself (400 EMPTY_SLOT_EXPANSION)
    // when the chain uses "Job's Office Reviewers"; a chain naming fixed roles still works.
    if (scope.screenId === OFFICE_REVIEW_SCREEN) return OFFICE_REVIEW_CLASSIFICATION;
    const cls = scope.screenId === 'pms-wo-re-postponement'
      ? await classifyWoForRePostponement(rows[0])
      : await classifyWoForPostponement(rows[0]);
    return WO_VARIABLE_NAME[cls.classification];
  },

  async resolveApprovers(_ctx, scope: Scope, roleId: string, subjectRef: string) {
    // Never reached for a submitted request: expandSlot replaced it with real roles at submit.
    if (roleId === JOB_OFFICE_REVIEWERS_ROLE) return [];
    if (isDeactivationPermitScreen(scope.screenId)) {
      const dpApproval = await import('../deactivation-permits/services/deactivationPermitApprovalService');
      return dpApproval.resolveDeactivationApproverUserIds(roleId, await subjectVesselId(scope, subjectRef));
    }
    // pool pseudo-roles (matrix migration, D-2) — the exact verifyApproverForLevel set
    if (roleId === MOC_POOL_ROLE_L1 || roleId === MOC_POOL_ROLE_L2) {
      const level = roleId.slice('moc:'.length);
      const rows = await db().select({ u: mocApprovers.userUuid }).from(mocApprovers)
        .where(and(eq(mocApprovers.approverLevel, level), eq(mocApprovers.isActive, 1),
          eq(mocApprovers.isDeleted, false), eq(mocApprovers.modulename, 'Technical')));
      return rows.map((r) => r.u).filter((u): u is string => !!u);
    }
    return resolveRoleApproverUserIds(roleId, await subjectVesselId(scope, subjectRef));
  },

  async onDecision(_ctx, notice: DecisionNotice) {
    // The engine finalized BEFORE this call (single-fire). We invoke the LEGACY finalise
    // paths — Phase-0 hardened and idempotent (CR decide-once 409, postponement status
    // guard + one-tx finalize) with { viaEngine: true } — since 25-Sep-2026 the ONLY way a
    // Technical CR / postponement decision is applied (old Level 1/2 ticks retired). Already-decided answers are the
    // idempotent no-op signal, swallowed here per the integration guide.
    const approve = notice.outcome === 'approved';
    const remarks = notice.remarks ?? (approve ? 'Approved via approval workflow' : 'Returned via approval workflow');
    try {
      if (notice.scope.screenId.endsWith('-cr')) {
        const cr = (await db().select({ id: changeRequest.id }).from(changeRequest)
          .where(eq(changeRequest.cruuid, notice.subjectRef)).limit(1))[0];
        if (!cr) throw new AppError(404, `[approvals] CR ${notice.subjectRef} not found for onDecision`);
        const crService = await import('../change-requests/services/changeRequestsService');
        if (approve) await crService.approveChangeRequest(cr.id, { comment: remarks, reviewerId: notice.decidedBy, role: 'Office' }, { viaEngine: true });
        else await crService.rejectChangeRequest(cr.id, { comment: remarks, reviewerId: notice.decidedBy, role: 'Office' }, { viaEngine: true });
      } else if (notice.scope.screenId === FORM_APPROVAL_SCREEN) {
        // Form approval: the final decision is written on the form row (and reaches the vessel by sync).
        const forms = await import('../form-library/services/workOrderFormApprovalService');
        await forms.applyDecision(notice.subjectRef, approve ? 'approved' : 'rejected', notice.remarks ?? null, notice.decidedBy);
      } else if (isDeactivationPermitScreen(notice.scope.screenId)) {
        const dpApproval = await import('../deactivation-permits/services/deactivationPermitApprovalService');
        await dpApproval.applyDeactivationDecision({
          subjectRef: notice.subjectRef,
          outcome: approve ? 'approved' : 'returned',
          remarks: notice.remarks ?? null,
          decidedBy: notice.decidedBy ?? null,
        });
      } else if (notice.scope.screenId === OFFICE_REVIEW_SCREEN) {
        // Office review: the engine's final decision applies today's reviewer approve / reopen.
        const wo = (await db().select({ id: workOrders.id }).from(workOrders)
          .where(eq(workOrders.wouuid, notice.subjectRef)).limit(1))[0];
        if (!wo) throw new AppError(404, `[approvals] WO ${notice.subjectRef} not found for onDecision`);
        const bulk = await import('../work-orders/services/workOrderBulkService');
        if (approve) await bulk.reviewerApprove(wo.id, notice.remarks ?? undefined, notice.decidedBy, { viaWorkflow: true });
        else await bulk.reviewerReopen(wo.id, notice.remarks ?? undefined, notice.decidedBy, { viaWorkflow: true });
      } else {
        const wo = (await db().select({ id: workOrders.id }).from(workOrders)
          .where(eq(workOrders.wouuid, notice.subjectRef)).limit(1))[0];
        if (!wo) throw new AppError(404, `[approvals] WO ${notice.subjectRef} not found for onDecision`);
        const woService = await import('../work-orders/services/workOrderService');
        const body = { approvedBy: notice.decidedBy, approvalRemarks: remarks, userUuid: notice.decidedBy, role: 'Office' };
        if (notice.scope.screenId === 'pms-wo-re-postponement') {
          if (approve) await woService.approveRePostponement(wo.id, body, { viaEngine: true });
          else await woService.rejectRePostponement(wo.id, body, { viaEngine: true });
        } else {
          if (approve) await woService.approvePostponement(wo.id, body, { viaEngine: true });
          else await woService.rejectPostponement(wo.id, body, { viaEngine: true });
        }
      }
    } catch (e: any) {
      // Idempotency: a replayed onDecision hits the module's own decide-once/status guards.
      const msg = String(e?.message ?? e);
      if (e?.statusCode === 409 || /already|Only work orders with status|not pending office review/i.test(msg)) {
        console.log(`[approvals] onDecision no-op (already applied): ${notice.scope.screenId} ${notice.subjectRef}`);
        return;
      }
      throw e;
    }
  },
};

/**
 * F7 (read-only view): resolve a configured slot role to approver NAMES for the admin
 * "View configured approvers" panel. Mirrors resolveApprovers' membership rules but returns
 * names and needs no subject. Ship-typed roles are vessel-scoped at runtime, so the names
 * here are the fleet-wide candidate set (flagged vesselScoped). Empty names ⇒ the ⚠ marker.
 */
export type ApproverUser = { id: string; name: string; vessels: string[] };

/** Jeevan #2 (22-Oct-2026): each approver with the vessels assigned to them (active assignments). */
async function withAssignedVessels(users: Array<{ id: string; name: string | null }>): Promise<ApproverUser[]> {
  const named = users.filter((u): u is { id: string; name: string } => !!u.name);
  if (named.length === 0) return [];
  const rows = await db().select({ userUuid: masterUserVessels.userUuid, vesselId: masterUserVessels.vesselId, vesselName: vessels.name })
    .from(masterUserVessels)
    // assignments hold the vessel's canonical uuid (vuuid) — older rows may hold the short code (id)
    .leftJoin(vessels, or(eq(vessels.vuuid, masterUserVessels.vesselId), eq(vessels.id, masterUserVessels.vesselId)))
    .where(and(eq(masterUserVessels.isActive, true), inArray(masterUserVessels.userUuid, named.map((u) => u.id))));
  const byUser = new Map<string, string[]>();
  for (const r of rows) byUser.set(r.userUuid, [...(byUser.get(r.userUuid) ?? []), r.vesselName ?? r.vesselId]);
  return named.map((u) => ({ id: u.id, name: u.name, vessels: (byUser.get(u.id) ?? []).sort() }));
}

export async function resolveApproverNames(roleId: string): Promise<{ roleLabel: string | null; names: string[]; vesselScoped: boolean; users: ApproverUser[] }> {
  if (roleId === JOB_OFFICE_REVIEWERS_ROLE) {
    // Not a fixed group of people: the roles (and Any one / All) come from each Job.
    const note = 'Set on each Job (Office Reviewer roles, Any one / All)';
    return { roleLabel: JOB_OFFICE_REVIEWERS_LABEL, names: [note], vesselScoped: true, users: [{ id: JOB_OFFICE_REVIEWERS_ROLE, name: note, vessels: ['Per Job and vessel'] }] };
  }
  if (roleId === MOC_POOL_ROLE_L1 || roleId === MOC_POOL_ROLE_L2) {
    const level = roleId.slice('moc:'.length);
    const rows = await db().select({ id: masterUsers.id, name: masterUsers.fullName })
      .from(mocApprovers)
      .innerJoin(masterUsers, eq(mocApprovers.userUuid, masterUsers.id))
      .where(and(eq(mocApprovers.approverLevel, level), eq(mocApprovers.isActive, 1),
        eq(mocApprovers.isDeleted, false), eq(mocApprovers.modulename, 'Technical'), eq(masterUsers.isDeleted, false)));
    return { roleLabel: `Approver Pool — ${level}`, names: rows.map((r) => r.name).filter((n): n is string => !!n), vesselScoped: false, users: await withAssignedVessels(rows) };
  }
  const role = (await db().select().from(admnRoleMaster)
    .where(and(eq(admnRoleMaster.ruid, roleId), eq(admnRoleMaster.isDeleted, false))).limit(1))[0];
  if (!role) return { roleLabel: null, names: [], vesselScoped: false, users: [] };
  const users = await db().select({ id: masterUsers.id, name: masterUsers.fullName }).from(masterUsers)
    .where(and(eq(masterUsers.role, role.assignedRole), eq(masterUsers.isDeleted, false)));
  // Under strict vessel-scope, office roles are ALSO scoped to the subject's vessel at runtime
  // (not just ship roles) — so the admin panel flags them "vessel-scoped at runtime" too.
  const vesselScoped = role.roletype === 'Ship' || isVesselScopeStrict();
  return { roleLabel: role.assignedRole, names: users.map((u) => u.name).filter((n): n is string => !!n), vesselScoped, users: await withAssignedVessels(users) };
}

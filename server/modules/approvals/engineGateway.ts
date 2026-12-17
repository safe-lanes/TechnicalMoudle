/**
 * Phase 2 / W3 — the gateway Technical's services call. Owns:
 *   - the engine instance handle (set at mount; null on ships / before mount),
 *   - EngineCtx construction (tenant from ALS, actor from the caller),
 *   - maybeSubmit* / maybeDecide* wrappers with the SACRED fallback contract:
 *     engine absent / scope disabled / no workflow → return null and the caller runs its
 *     LEGACY path byte-identically,
 *   - EngineError → AppError translation (asyncHandler understands AppError only),
 *   - the shore-side ARRIVAL SWEEP (CRs / postponement WOs that arrived via sync).
 */
import { ApprovalEngine, EngineError, stuckEmptySlot, stepApprovers, type EngineCtx, type EngineEvent, type RequestRow, type RequestSlotRow, type Scope, type StoredWorkflow } from '../approval-engine';
import { AppError } from '../shared/errors';
import { recordApprovalEvent, type HistorySubjectType } from './approvalHistoryService';
import { currentEngineTenantId } from './tenantProvider';
import { TECHNICAL_MODULE_ID, technicalApprovalCard, type TechnicalSubject } from './approvalCard';
import { isDeactivationPermitScreen } from './jobOfficeReviewers';
import { getRequestContext } from '../../middleware/requestContext';

// F3b (Q3): host admin roles that get the engine decide-override on a zero-approver step.
// Mirror of mount.ts APPROVAL_ADMIN_ROLES — the CR/postpone service path builds its ctx here
// (not via mount.resolveActor), so it must compute isAdmin from the request's REAL rbac role.
const APPROVAL_ADMIN_ROLES: ReadonlySet<string> = new Set(['Sail Admin', 'Super Admin', 'PMS Admin']);

let engine: ApprovalEngine | null = null;
export function getApprovalEngine(): ApprovalEngine | null { return engine; }
export function setTechnicalEngine(e: ApprovalEngine | null): void { engine = e; }
export function getTechnicalEngine(): ApprovalEngine | null { return engine; }

export const techScope = (screenId: string): Scope => ({ moduleId: TECHNICAL_MODULE_ID, screenId, actionId: '' });
/** Scope for any registered card — the engine handle is shared, not Technical-only.
 *  (Second integration, Defects, 03-Sep-2026: the gateway generalizes; the Technical-named
 *  exports below stay as thin aliases so W3 callers don't churn.) */
export const scopeFor = (moduleId: string, screenId: string): Scope => ({ moduleId, screenId, actionId: '' });

/** Host roles which receive the approval engine's deliberately narrow override. */
const isApprovalAdminRole = (role: string | null | undefined): boolean =>
  !!role && APPROVAL_ADMIN_ROLES.has(role);

/** Whether the shore-only embedded engine is mounted in this process. */
export const isApprovalEngineAvailable = (): boolean => engine !== null;

export function engineCtx(actorUserId: string | null | undefined): EngineCtx {
  const rbacRole = getRequestContext()?.rbacRole ?? null;
  return {
    tenantId: currentEngineTenantId(),
    actor: {
      userId: actorUserId || 'system',
      role: rbacRole,
      userType: null,
      isAdmin: !!rbacRole && APPROVAL_ADMIN_ROLES.has(rbacRole),
    },
  };
}

function translate(e: unknown): never {
  if (e instanceof EngineError) throw new AppError(e.statusCode, e.message, { code: e.code });
  throw e;
}

/**
 * Submit a subject to the engine if it is mounted. Returns the requuid when a chain STARTED,
 * null on every fallback outcome (engine off / NO_WORKFLOW / DISABLED / ALREADY_PENDING —
 * the pending chain keeps running; a re-submit must not fork a second one). Never throws
 * for fallback reasons; classification errors are logged and swallowed (legacy continues).
 */
export async function maybeEngineSubmit(screenId: string, subjectRef: string, subject: TechnicalSubject, vesselId: string | null, actorUserId?: string | null): Promise<string | null> {
  return maybeEngineSubmitScoped(techScope(screenId), subjectRef, subject, vesselId, actorUserId);
}

/** Scope-generic submit — same fallback contract as maybeEngineSubmit, any card. */
export async function maybeEngineSubmitScoped(scope: Scope, subjectRef: string, subject: unknown, vesselId: string | null, actorUserId?: string | null): Promise<string | null> {
  if (!engine) return null;
  try {
    const r = await engine.submit(engineCtx(actorUserId), { scope, subjectRef, subject, vesselId });
    if (r.outcome === 'STARTED') {
      console.log(`[approvals] chain STARTED ${scope.moduleId}/${scope.screenId} ${subjectRef} (${r.requuid})`);
      return r.requuid;
    }
    if (r.outcome === 'ALREADY_PENDING') return null;
    return null; // NO_WORKFLOW / DISABLED → legacy
  } catch (e) {
    // A submit failure must never break the module's own flow — the legacy path still runs.
    console.error(`[approvals] engine submit failed for ${scope.moduleId}/${scope.screenId} ${subjectRef} (legacy path continues):`, e);
    return null;
  }
}

/** Like maybeEngineSubmitScoped but returns the raw outcome — for gates that must
 *  distinguish "a chain now governs this subject" (STARTED/ALREADY_PENDING) from the
 *  fallback outcomes (engine off / NO_WORKFLOW / DISABLED → legacy). Submit errors
 *  report as 'ERROR' and, per the fallback contract, the caller treats them as legacy. */
export async function engineSubmitOutcome(scope: Scope, subjectRef: string, subject: unknown, vesselId: string | null, actorUserId?: string | null): Promise<'STARTED' | 'ALREADY_PENDING' | 'NO_WORKFLOW' | 'DISABLED' | 'OFF' | 'ERROR'> {
  if (!engine) return 'OFF';
  try {
    const r = await engine.submit(engineCtx(actorUserId), { scope, subjectRef, subject, vesselId });
    if (r.outcome === 'STARTED') console.log(`[approvals] chain STARTED ${scope.moduleId}/${scope.screenId} ${subjectRef} (${r.requuid})`);
    return r.outcome;
  } catch (e) {
    console.error(`[approvals] engine submit failed for ${scope.moduleId}/${scope.screenId} ${subjectRef} (legacy path continues):`, e);
    return 'ERROR';
  }
}

/** The pending engine request for a subject, or null. */
export async function pendingEngineRequest(screenId: string, subjectRef: string) {
  return pendingEngineRequestScoped(techScope(screenId), subjectRef);
}

/** Scope-generic pending lookup. */
export async function pendingEngineRequestScoped(scope: Scope, subjectRef: string) {
  if (!engine) return null;
  const rows = await engine.status(engineCtx(null), scope, subjectRef).catch(() => []);
  return rows.find((r) => r.status === 'pending') ?? null;
}

/**
 * 25-Sep-2026 — old Level 1 / Level 2 ticks retired (Ghazi + Sahil): Technical approvals run on
 * the engine ONLY. An action whose scope is switched off ("Enabled for this tenant" unticked)
 * or has no active chain for the classification is BLOCKED with a message — never approved
 * directly. Ships have no engine: a ship-raised request is saved, syncs to shore and waits
 * there; the arrival sweep starts its chain once one is set up.
 */
export type ApprovalReadiness = 'READY' | 'DISABLED' | 'NO_WORKFLOW' | 'OFF' | 'SHIP';

export async function approvalReadinessScoped(scope: Scope, classification: string): Promise<ApprovalReadiness> {
  const { isShipInstance } = await import('../sync/syncRole');
  if (await isShipInstance()) return 'SHIP';
  if (!engine) return 'OFF';
  const ctx = engineCtx(null);
  if (!(await engine.getScopeEnabled(ctx, scope))) return 'DISABLED';
  const rows = await engine.listWorkflows(ctx, scope);
  return rows.some((row) => row.status === 'active' && row.classification === classification) ? 'READY' : 'NO_WORKFLOW';
}

/** Plain-language refusal for a Technical action that cannot go for approval yet. */
export function approvalNotReadyMessage(screenId: string, classification: string, readiness: ApprovalReadiness): string {
  const label = technicalApprovalCard.scopes.find((s) => s.screenId === screenId)?.label ?? screenId;
  if (readiness === 'DISABLED') {
    return `Approval for "${label}" is switched off. Ask an administrator to enable it in Admin → Approval Workflow.`;
  }
  if (readiness === 'OFF') {
    return 'The approval service is not available on this server. Contact your administrator.';
  }
  return `No approval workflow is set up for "${label}" (${classification}). Ask an administrator to set it up in Admin → Approval Workflow.`;
}

/** Throws a 400 with the plain-language message unless the action may go for approval here.
 *  Ships always pass (the request waits on shore). */
export async function assertTechnicalApprovalReady(screenId: string, classification: string): Promise<void> {
  const readiness = await approvalReadinessScoped(techScope(screenId), classification);
  if (readiness === 'READY' || readiness === 'SHIP') return;
  throw new AppError(400, approvalNotReadyMessage(screenId, classification, readiness), { code: 'APPROVAL_NOT_SET_UP', readiness });
}

/** Refusal for a direct approve/reject with no engine chain behind it. */
export async function refuseDirectDecision(screenId: string, classification: string): Promise<never> {
  const readiness = await approvalReadinessScoped(techScope(screenId), classification);
  if (readiness === 'SHIP') {
    throw new AppError(403, 'Approval happens in the office. This request will be decided on shore and the result will reach the vessel by sync.', { code: 'APPROVAL_SHORE_ONLY' });
  }
  if (readiness === 'READY') {
    throw new AppError(409, 'This request has not started its approval workflow yet. It starts automatically after the next sync; try again shortly.', { code: 'APPROVAL_NOT_STARTED' });
  }
  throw new AppError(400, approvalNotReadyMessage(screenId, classification, readiness), { code: 'APPROVAL_NOT_SET_UP', readiness });
}

/** Read-only: every pending engine request with slots (all modules). [] when the engine is off. */
export async function listPendingEngineRequests(): Promise<Array<RequestRow & { slots: RequestSlotRow[] }>> {
  if (!engine) return [];
  return engine.pendingRequests(engineCtx(null));
}

/** Read-only: one engine request with slots, or null (engine off / unknown). */
export async function getEngineRequest(requuid: string): Promise<(RequestRow & { slots: RequestSlotRow[] }) | null> {
  if (!engine) return null;
  return engine.getRequest(engineCtx(null), requuid);
}

/** Withdraw a pending request (the host module has already checked the sender). */
export async function withdrawEngineRequest(requuid: string, actorUserId: string | null, reason: string | null): Promise<void> {
  if (!engine) throw new AppError(503, 'The approval engine is not available on this server.');
  try { await engine.withdraw(engineCtx(actorUserId), requuid, reason); } catch (e) { translate(e); }
}

/** Re-deliver a finished request's decision to its module (diagnostics "Apply again"). */
export async function replayEngineDecision(requuid: string, actorUserId: string | null): Promise<{ requuid: string; outcome: 'approved' | 'returned' }> {
  if (!engine) throw new AppError(503, 'The approval engine is not available on this server.');
  try { return await engine.replayDecision(engineCtx(actorUserId), requuid); } catch (e) { translate(e); }
}

/** Every Technical/Defects scope with its classifications and whether each has an active chain. */
export async function engineWorkflowMatrix(moduleId: string): Promise<Array<{ screenId: string; label: string; classification: string; enabled: boolean; active: boolean }>> {
  if (!engine) return [];
  const ctx = engineCtx(null);
  const mod = engine.registryTree().modules.find((m) => m.moduleId === moduleId);
  const out: Array<{ screenId: string; label: string; classification: string; enabled: boolean; active: boolean }> = [];
  for (const sc of mod?.scopes ?? []) {
    const scope = scopeFor(moduleId, sc.screenId);
    const enabled = await engine.getScopeEnabled(ctx, scope);
    const wfs = await engine.listWorkflows(ctx, scope);
    for (const c of sc.classifications) {
      out.push({ screenId: sc.screenId, label: sc.label, classification: c.id,
        enabled, active: wfs.some((w) => w.status === 'active' && w.classification === c.id) });
    }
  }
  return out;
}

/** Active workflow of a scope + classification with its nodes (for role coverage). */
export async function engineActiveWorkflowNodes(moduleId: string, screenId: string, classification: string): Promise<StoredWorkflow | null> {
  return activeWorkflowScoped(scopeFor(moduleId, screenId), classification);
}

/** Read-only workflow existence check for module routing decisions. */
export async function activeWorkflowExistsScoped(scope: Scope, classification: string): Promise<boolean> {
  if (!engine) return false;
  const rows = await engine.listWorkflows(engineCtx(null), scope);
  return rows.some((row) => row.status === 'active' && row.classification === classification);
}

/**
 * Find an existing pending request across known scopes. The returned request carries the
 * scope persisted at submission time; callers must use that scope for decisions instead of
 * recomputing routing from mutable subject data.
 */
export async function pendingEngineRequestInScopes(scopes: readonly Scope[], subjectRef: string) {
  for (const scope of scopes) {
    const pending = await pendingEngineRequestScoped(scope, subjectRef);
    if (pending) return { scope: pending.scope, request: pending };
  }
  return null;
}

/**
 * Read all request history for a subject across the candidate scopes for a module action.
 * The request's own persisted scope is returned unchanged; callers must not recompute it
 * from mutable subject data when rendering an in-flight (or terminal) chain.
 */
export async function approvalRequestsInScopes(
  scopes: readonly Scope[], subjectRef: string,
): Promise<Array<RequestRow & { slots: RequestSlotRow[] }>> {
  if (!engine) return [];
  const rows: Array<RequestRow & { slots: RequestSlotRow[] }> = [];
  for (const scope of scopes) {
    rows.push(...await engine.status(engineCtx(null), scope, subjectRef));
  }
  return rows;
}

/** Read the active workflow snapshot used for a new, not-yet-submitted subject. */
export async function activeWorkflowScoped(scope: Scope, classification: string): Promise<StoredWorkflow | null> {
  if (!engine) return null;
  const summaries = await engine.listWorkflows(engineCtx(null), scope);
  const summary = summaries.find((row) => row.status === 'active' && row.classification === classification);
  return summary ? await engine.getWorkflow(engineCtx(null), summary.wfuuid) : null;
}

/**
 * Mirror the engine's decide authorization for presentation. This is intentionally based on
 * the resolved approver ids captured on the active slots, not on role names or configuration.
 * The only override is the same zero-resolved-approver admin exception used by decide().
 */
export function approvalActorCanDecide(
  request: RequestRow & { slots: RequestSlotRow[] },
  actorUserId: string | null | undefined,
  actorRole?: string | null,
): { canDecide: boolean; slotId: string | null } {
  if (request.status !== 'pending' || !actorUserId) return { canDecide: false, slotId: null };
  const active = request.slots.filter((slot) => slot.status === 'active');
  const doneHere = active.length > 0 && stepApprovers(request.slots.filter((s) => s.nodeKey === active[0].nodeKey)).has(actorUserId);
  const mine = doneHere ? undefined : active.find((slot) => (slot.resolvedApproverIds ?? []).includes(actorUserId));
  if (mine) return { canDecide: true, slotId: `${mine.nodeKey}:${mine.slotOrdinal}` };
  const role = actorRole ?? getRequestContext()?.rbacRole;
  // Step D: Sail / Super / PMS Admin NEVER rescue empty steps or override deactivation permit scopes.
  if (isApprovalAdminRole(role) && !isDeactivationPermitScreen(request.scope.screenId)) {
    const empty = stuckEmptySlot(request.snapshot.nodes, request.slots);
    if (empty) return { canDecide: true, slotId: `${empty.nodeKey}:${empty.slotOrdinal}` };
    // 19-Nov-2026 (Jeevan C1): mirrors the card's adminMayDecide — Sail Admin on WO office review.
    if (!doneHere && active.length > 0 && request.scope.moduleId === TECHNICAL_MODULE_ID
      && (request.scope.screenId === 'pms-wo-office-review' || request.scope.screenId === 'pms-wo-form-approval') && role === 'Sail Admin') {
      return { canDecide: true, slotId: `${active[0].nodeKey}:${active[0].slotOrdinal}` };
    }
  }
  return { canDecide: false, slotId: null };
}

/**
 * Decide on the pending engine request for a subject, if one exists. Returns null when the
 * engine does not own this subject (caller runs the legacy path). The engine's own refusals
 * (403 not-your-turn, 409 decided) surface as AppError — safety intact.
 * On a terminal decision the card's onDecision has ALREADY applied the module change
 * (it calls back into the legacy finalise, which finds no pending engine request and
 * proceeds); callers reload and return their entity.
 */
export async function maybeEngineDecide(
  screenId: string, subjectRef: string, decision: 'approve' | 'reject',
  actorUserId: string, remarks?: string | null,
): Promise<{ requestStatus: string; nodeSatisfied: boolean; activatedNodeKey: string | null } | null> {
  return maybeEngineDecideScoped(techScope(screenId), subjectRef, decision, actorUserId, remarks);
}

/** 29-Sep-2026 (Jeevan): Technical approval history — which subject a Technical approval action is. */
const HISTORY_SUBJECT: Record<string, HistorySubjectType> = {
  'pms-components-cr': 'change-request', 'pms-jobs-cr': 'change-request', 'pms-spares-cr': 'change-request', 'pms-stores-cr': 'change-request',
  'pms-wo-postponement': 'wo-postponement', 'pms-wo-re-postponement': 'wo-re-postponement',
};
export const historySubjectFor = (scope: Scope): HistorySubjectType | null =>
  (scope.moduleId === 'technical' ? HISTORY_SUBJECT[scope.screenId] ?? null : null);

/** Jeevan #9 (22-Oct-2026): Defects record per-step history from the engine's 'slot-decided' event — defect
 *  decisions are made through the engine's own decide route, which never passes through this gateway. */
const DEFECT_HISTORY_SUBJECT: Record<string, HistorySubjectType> = {
  'defects-extension': 'defect-extension', 'defects-repeat-extension': 'defect-extension', 'defects-verification': 'defect-verification',
};
export function recordDefectStepFromEvent(evt: EngineEvent): void {
  if (evt.type !== 'slot-decided' || evt.scope.moduleId !== 'defects') return;
  const subjectType = DEFECT_HISTORY_SUBJECT[evt.scope.screenId];
  if (!subjectType) return;
  void recordApprovalEvent({
    vesselId: evt.vesselId, subjectType, subjectRef: evt.subjectRef,
    eventType: evt.decision === 'approve' ? 'approved' : 'rejected', stepLabel: evt.nodeLabel, remarks: evt.remarks,
  });
}

/**
 * 19-Nov-2026: WO office review — each role's decision goes into the WO's approval history
 * ("Office review — <Role>"), whichever route the decision came through. A Sail Admin deciding in
 * place of the roles is shown as that, never as the role having reviewed.
 */
export function recordOfficeReviewStepFromEvent(evt: EngineEvent): void {
  if (evt.type !== 'slot-decided' || evt.scope.moduleId !== TECHNICAL_MODULE_ID || evt.scope.screenId !== 'pms-wo-office-review') return;
  const who = evt.adminOverride ? 'Sail Admin (override)' : (evt.roleLabel ?? evt.nodeLabel ?? 'Reviewer');
  const remarks = (evt.remarks ?? '').replace(/^\[ADMIN OVERRIDE[^\]]*\]\s*/, '') || null;
  void recordApprovalEvent({
    vesselId: evt.vesselId, subjectType: 'wo-completion', subjectRef: evt.subjectRef,
    eventType: evt.decision === 'approve' ? 'approved' : 'rejected', stepLabel: `Office review — ${who}`, remarks,
  });
}

/**
 * 2-Dec-2026: work order form approval — each role's decision goes into the form's own history, whichever route
 * the decision came through. A Sail Admin deciding in place of the roles is shown as that.
 */
export function recordFormApprovalStepFromEvent(evt: EngineEvent): void {
  if (evt.type !== 'slot-decided' || evt.scope.moduleId !== TECHNICAL_MODULE_ID || evt.scope.screenId !== 'pms-wo-form-approval') return;
  const who = evt.adminOverride ? 'Sail Admin (override)' : (evt.roleLabel ?? evt.nodeLabel ?? 'Reviewer');
  const remarks = (evt.remarks ?? '').replace(/^\[ADMIN OVERRIDE[^\]]*\]\s*/, '') || null;
  void import('../form-library/services/workOrderFormApprovalService')
    .then((forms) => forms.recordRoleDecision(evt.subjectRef, evt.decision, who, remarks, evt.decidedBy ?? null))
    .catch((e) => console.error('[form-approval] could not record a role decision in the form history (non-fatal):', e));
}

/** Record one approval-step decision (approved / rejected, with the step name) in the approval history. */
async function recordTechnicalDecision(scope: Scope, subjectRef: string, request: RequestRow, nodeKey: string, decision: 'approve' | 'reject', remarks: string | null) {
  const subjectType = historySubjectFor(scope);
  if (!subjectType) return;
  const stepLabel = request.snapshot?.nodes?.find((n) => n.key === nodeKey)?.label ?? null;
  await recordApprovalEvent({ vesselId: request.vesselId, subjectType, subjectRef, eventType: decision === 'approve' ? 'approved' : 'rejected', stepLabel, remarks });
}

/** Scope-generic decide — same contract as maybeEngineDecide, any card. */
export async function maybeEngineDecideScoped(
  scope: Scope, subjectRef: string, decision: 'approve' | 'reject',
  actorUserId: string, remarks?: string | null,
): Promise<{ requestStatus: string; nodeSatisfied: boolean; activatedNodeKey: string | null } | null> {
  if (!engine) return null;
  const pending = await pendingEngineRequestScoped(scope, subjectRef);
  if (!pending) return null;
  try {
    const r = await engine.decide(engineCtx(actorUserId), pending.requuid, { decision, remarks: remarks ?? undefined });
    await recordTechnicalDecision(scope, subjectRef, pending, r.nodeKey, decision, remarks ?? null);
    if (r.callbackError) {
      // Terminal state committed but the module apply failed — loud, actionable.
      throw new AppError(500, `Approval recorded but applying the result failed: ${r.callbackError}. The apply is idempotent — retry via support.`, { code: 'APPLY_FAILED', requuid: r.requuid });
    }
    return { requestStatus: r.requestStatus, nodeSatisfied: r.nodeSatisfied, activatedNodeKey: r.activatedNodeKey };
  } catch (e) { translate(e); }
}

// ── Arrival sweep (W3: "hook the arrival point, not only the create route") ──────────────
/**
 * Shore-side: submit anything awaiting office approval that has no engine request yet —
 * covers subjects that ARRIVED VIA SYNC (ship-created CRs, ship postponement requests) and
 * doubles as the retry for missed direct hooks. Idempotent by construction (ALREADY_PENDING
 * short-circuits; NO_WORKFLOW/DISABLED do nothing). Fired post-sync per vessel and after
 * shore-side submits. Postponement vs re-postponement: a WO whose postponement history
 * already holds an Approved decision row is a RE-postponement (matches the module's own
 * split: submitRePostponeRequest is only reachable after an approved postponement).
 */
export async function approvalArrivalSweep(vesselId: string): Promise<{ submitted: number }> {
  if (!engine) return { submitted: 0 };
  const { getPostgresClient } = await import('../../postgresClient');
  const { db } = getPostgresClient();
  const { changeRequest, workOrders, workOrderPostponements } = await import('@shared/schema');
  const { and, eq } = await import('drizzle-orm');
  let submitted = 0;

  // E6 (28-Sep-2026): sender withdrawals that arrived with this sync are settled FIRST, so a request
  // sent and then withdrawn on board never starts a chain (and a running one is cancelled).
  try {
    const { processOpenWithdrawals } = await import('./approvalWithdrawalService');
    const settled = await processOpenWithdrawals(vesselId);
    if (settled > 0) console.log(`[approvals] arrival sweep vessel ${vesselId}: ${settled} withdrawal(s) settled`);
  } catch (e) {
    console.error(`[approvals] withdrawal sweep failed for vessel ${vesselId} (non-fatal):`, e);
  }

  const crs = await db.select().from(changeRequest)
    .where(and(eq(changeRequest.vesselId, vesselId), eq(changeRequest.status, 'submitted')));
  for (const cr of crs) {
    const cls = await (await import('../change-requests/services/changeRequestsService')).classifyChangeRequestScope(cr);
    if (!cls.functionId) continue; // work_order-target CRs etc. — no engine scope, legacy only
    const requuid = await maybeEngineSubmit(cls.functionId, cr.cruuid, { kind: 'cr', targetType: cr.targetType, targetId: cr.targetId }, cr.vesselId, cr.requestedByUserId);
    if (requuid) submitted++;
  }

  const wos = await db.select().from(workOrders)
    .where(and(eq(workOrders.vesselId, vesselId), eq(workOrders.status, 'Awaiting Office Approval')));
  for (const wo of wos) {
    const rows = await db.select().from(workOrderPostponements).where(eq(workOrderPostponements.workOrderId, wo.wouuid));
    const awaitingRows = rows.filter((r) => r.status === 'Awaiting Approval');
    if (awaitingRows.length === 0) continue;
    const isRe = rows.some((r) => r.status === 'Approved');
    const screenId = isRe ? 'pms-wo-re-postponement' : 'pms-wo-postponement';
    // Jeevan #14(g), 22-Oct-2026: the submitter is the sender recorded on the request row — NOT
    // postponeApprover (that is the approver field, always "Office").
    const latest = awaitingRows.reduce((a, b) => ((b.postponementNumber ?? 0) > (a.postponementNumber ?? 0) ? b : a));
    const requuid = await maybeEngineSubmit(screenId, wo.wouuid, { kind: 'wo', workOrderId: wo.wouuid }, wo.vesselId, latest.createdByUuid ?? null);
    if (requuid) submitted++;
  }

  // ── WO office review leg (19-Nov-2026) ────────────────────────────────────────
  // WOs approved on the vessel arrive already in Pending Office Review; start their review here.
  // Also closes review requests whose WO has left Pending Office Review another way.
  try {
    const { sweepOfficeReviews } = await import('../work-orders/services/workOrderOfficeReviewService');
    submitted += await sweepOfficeReviews(vesselId);
  } catch (e) {
    console.error(`[approvals] office review arrival sweep failed for vessel ${vesselId} (non-fatal):`, e);
  }

  // ── WO form approval leg (2-Dec-2026) ─────────────────────────────────────────
  // Forms completed on the vessel arrive waiting for approval; start their request here. Also closes requests
  // whose form was reopened on the vessel.
  try {
    const { sweepFormApprovals } = await import('../form-library/services/workOrderFormApprovalService');
    submitted += await sweepFormApprovals(vesselId);
  } catch (e) {
    console.error(`[approvals] form approval arrival sweep failed for vessel ${vesselId} (non-fatal):`, e);
  }

  // ── Critical Equipment Deactivation Permit leg (Step D) ───────────────────────
  try {
    const { sweepDeactivationPermits } = await import('../deactivation-permits/services/deactivationPermitApprovalService');
    submitted += await sweepDeactivationPermits(vesselId);
  } catch (e) {
    console.error(`[approvals] deactivation permit arrival sweep failed for vessel ${vesselId} (non-fatal):`, e);
  }

  // ── Defects leg (second integration, 03-Sep-2026) ─────────────────────────────
  // Ship-created subjects arrive by sync, so the create/PATCH hooks never fire on shore:
  //   - extension: any defect holding a targetDateExtensions entry still 'Requested'
  //   - verification: C1 closeout confirmed but not yet verified
  // Both submits are idempotent (ALREADY_PENDING / NO_WORKFLOW no-ops). The defects
  // module owns the actual queries + scopes — the gateway just fires its sweep.
  try {
    const { sweepDefectsForApproval } = await import('../defects/services/defectsApprovalHooks');
    submitted += await sweepDefectsForApproval(vesselId);
  } catch (e) {
    console.error(`[approvals] defects arrival sweep failed for vessel ${vesselId} (non-fatal):`, e);
  }

  if (submitted > 0) console.log(`[approvals] arrival sweep vessel ${vesselId}: ${submitted} chain(s) started`);
  return { submitted };
}

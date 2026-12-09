/**
 * Approval of Work Order forms set to "Office Approval Before Starting Work" — Stage 5 of Forms on Jobs and Work
 * Orders. Requirement: Jeevan's Form Integration plan v8, Stage 4; decisions of Sahil and Jeevan of 2-Dec-2026.
 *
 * It uses the approval workflow PMS already has (Admin > Approval Workflow > WO Form Approval), with the same
 * "Job's Office Reviewers" approver as Work Order Office Review: one approval box per Office Reviewer role of the
 * Work Order, and the Work Order's rule (Any one / All).
 *
 *  - The request is about ONE completed version of ONE form. It starts when the form is marked completed: at once
 *    when the form is filled in the office, or when the completed form arrives in the office by sync.
 *  - Decisions are made in the office only. The result is written on the form row and reaches the vessel by sync.
 *  - Reopen for editing on the vessel withdraws the waiting request (the office closes it when that arrives).
 *  - Approved: the form is locked. If a mistake is found, an office user holding one of the Work Order's Office
 *    Reviewer roles for that vessel (or Sail Admin) can REVOKE the approval with a reason; the crew then corrects
 *    the form and a new round starts. Not after the Work Order is submitted (then it is sent back for correction).
 *  - Master override (vessel, Master only, reason mandatory) unlocks recording the work while the request is
 *    waiting. The office decision still takes precedence, and the approver on the vessel cannot approve the Work
 *    Order until the office has approved the form.
 */
import { workOrderFormReasonInput } from '@shared/pmsFormLibraryContracts';
import type { WorkOrderFormRow } from '@shared/schema';
import * as woRepo from '../repositories/workOrderFormRepository';
import * as repo from '../repositories/formLibraryRepository';
import { formsAreEditableHere, workOrderIsSubmitted, type Actor } from './workOrderFormService';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';

export const FORM_APPROVAL_SCREEN_ID = 'pms-wo-form-approval'; // = FORM_APPROVAL_SCREEN in approvals/jobOfficeReviewers.ts
const gateway = () => import('../../approvals/engineGateway');
const subjectOf = (row: WorkOrderFormRow) => ({ kind: 'wo-form' as const, workOrderFormId: row.wofuuid, workOrderId: row.workOrderId });

async function addEvent(row: WorkOrderFormRow, event: string, by: { uuid: string | null; name: string | null; position: string | null }, extra: { remarks?: string | null; versionNo?: number | null } = {}) {
  await woRepo.createWorkOrderFormEvent({
    workOrderFormUuid: row.wofuuid, workOrderId: row.workOrderId, vesselId: row.vesselId, event,
    versionNo: extra.versionNo ?? row.approvalVersionNo ?? null, approvalRound: row.approvalRound, remarks: extra.remarks ?? null,
    actorUuid: by.uuid, actorName: by.name, actorPosition: by.position,
  });
}
const nameOf = async (userUuid: string | null | undefined) => (userUuid ? (await repo.findUserNames([userUuid])).get(userUuid) ?? null : null);

/** Whether the company has set up and switched on WO Form Approval (office only; a vessel has no workflow). */
export async function formApprovalConfigured(): Promise<boolean> {
  const gw = await gateway();
  if (!gw.isApprovalEngineAvailable()) return false;
  const matrix = await gw.engineWorkflowMatrix(gw.techScope(FORM_APPROVAL_SCREEN_ID).moduleId);
  return matrix.some((row) => row.screenId === FORM_APPROVAL_SCREEN_ID && row.enabled && row.active);
}

/** Start the approval request of a form that is waiting. Never throws; returns whether a request is now running. */
export async function startFormApproval(row: WorkOrderFormRow, actorUuid: string | null): Promise<boolean> {
  try {
    if (row.approvalStatus !== 'awaiting' || row.whenNeeded !== 'office_approval') return false;
    const gw = await gateway();
    const outcome = await gw.engineSubmitOutcome(gw.techScope(FORM_APPROVAL_SCREEN_ID), row.wofuuid, subjectOf(row), row.vesselId, actorUuid);
    // Remember that this round has its request, so the sweep never starts a second one for the same round.
    if (outcome === 'STARTED') await addEvent(row, 'approval_started', { uuid: null, name: 'System', position: 'Office' });
    return outcome === 'STARTED' || outcome === 'ALREADY_PENDING';
  } catch (e) {
    console.error(`[form-approval] could not start the approval of form ${row.wofuuid}:`, e);
    return false;
  }
}

/** Close the running request of a form that is no longer waiting (reopened, discarded, revoked ...). */
async function withdrawRunning(row: WorkOrderFormRow, reason: string): Promise<void> {
  const gw = await gateway();
  if (!gw.isApprovalEngineAvailable()) return;
  const pending = await gw.pendingEngineRequest(FORM_APPROVAL_SCREEN_ID, row.wofuuid);
  if (pending) await gw.withdrawEngineRequest(pending.requuid, null, reason);
}

/** Called after Reopen for editing where the form is filled in the office: the waiting request is withdrawn at once. */
export async function onFormNoLongerWaiting(row: WorkOrderFormRow, reason: string): Promise<void> {
  try { if (!(await isShipInstance())) await withdrawRunning(row, reason); }
  catch (e) { console.error(`[form-approval] could not withdraw the request of form ${row.wofuuid} (the sweep will):`, e); }
}

/**
 * Office, after a sync (and as a retry), for one vessel:
 *   1. close requests whose form is no longer waiting (reopened or discarded on the vessel), or whose completed
 *      version is no longer the one the request was made for;
 *   2. start the request of every form that is waiting and whose current round has no request yet.
 * Each round (each time the form is completed) gets exactly one request: the start is recorded in the form's
 * history with the round number, so a decision that is still being applied is never answered with a second
 * request, and a corrected form completed again gets its new request at once.
 */
export async function sweepFormApprovals(vesselId: string): Promise<number> {
  const gw = await gateway();
  if (!gw.isApprovalEngineAvailable()) return 0;
  const scope = gw.techScope(FORM_APPROVAL_SCREEN_ID);
  let started = 0;
  const open = (await gw.listPendingEngineRequests())
    .filter((r) => r.scope.moduleId === scope.moduleId && r.scope.screenId === scope.screenId && r.vesselId === vesselId);
  for (const req of open) {
    const row = await woRepo.getWorkOrderForm(req.subjectRef);
    if (row && !row.isDeleted && row.approvalStatus === 'awaiting') continue;
    try { await gw.withdrawEngineRequest(req.requuid, null, row ? 'The form was reopened for editing on the vessel' : 'The form no longer exists'); }
    catch (e) { console.error(`[form-approval] could not close request ${req.requuid} (non-fatal):`, e); }
  }
  const waiting = (await woRepo.listWorkOrderFormsByApproval(['awaiting'])).filter((r) => r.vesselId === vesselId && r.whenNeeded === 'office_approval');
  for (const row of waiting) {
    const rows = await gw.approvalRequestsInScopes([scope], row.wofuuid);
    if (rows.some((r) => r.status === 'pending')) continue;
    const roundHasRequest = (await woRepo.listWorkOrderFormEvents(row.workOrderId))
      .some((e) => e.workOrderFormUuid === row.wofuuid && e.event === 'approval_started' && e.approvalRound === row.approvalRound);
    if (roundHasRequest) continue;
    if (await startFormApproval(row, null)) started++;
  }
  return started;
}

/** The final decision of the workflow, applied to the form (called once by the approval card). */
export async function applyDecision(wofuuid: string, outcome: 'approved' | 'rejected', remarks: string | null, decidedBy: string | null): Promise<void> {
  const row = await woRepo.getWorkOrderForm(wofuuid);
  if (!row) throw new NotFoundError('Form not found');
  if (row.approvalStatus !== 'awaiting') return; // already applied, or the form was reopened in the meantime
  const name = await nameOf(decidedBy);
  const updated = await woRepo.updateWorkOrderForm(wofuuid, {
    approvalStatus: outcome, decidedAt: new Date(), decidedByName: name, decisionRemarks: remarks,
  }, decidedBy, ['completed']);
  if (!updated) return;
  await addEvent(updated, outcome, { uuid: decidedBy, name, position: 'Office' }, { remarks });
  // Work Order Batching: an Inherited work order whose form copy is rejected leaves its batch.
  if (outcome === 'rejected') {
    const { onFormRejected } = await import('../../work-orders/services/workOrderBatchFormService');
    await onFormRejected(updated, decidedBy);
  }
}

/** One role's decision inside a request (rule All, or a Sail Admin deciding in place of the roles): history only. */
export async function recordRoleDecision(wofuuid: string, decision: 'approve' | 'reject', who: string, remarks: string | null, decidedBy: string | null): Promise<void> {
  const row = await woRepo.getWorkOrderForm(wofuuid);
  if (!row) return;
  await addEvent(row, decision === 'approve' ? 'role_approved' : 'role_rejected', { uuid: decidedBy, name: await nameOf(decidedBy), position: who }, { remarks });
}

async function loadForOffice(wofuuid: string) {
  const row = await woRepo.getWorkOrderForm(wofuuid);
  if (!row || row.isDeleted) throw new NotFoundError('Form not found on this work order');
  if (await isShipInstance()) throw new ForbiddenError('Form approval is done in the office. The decision reaches this vessel by sync.', { code: 'FORM_APPROVAL_OFFICE_ONLY' });
  const wo = await woRepo.getWorkOrder(row.workOrderId);
  if (!wo) throw new NotFoundError('Work order not found');
  return { row, wo };
}

/** Approve / Reject by an Office Reviewer (form dialog or dashboard). Reject needs remarks. */
export async function decide(wofuuid: string, decision: 'approve' | 'reject', remarksRaw: unknown, actor: Actor) {
  const { row } = await loadForOffice(wofuuid);
  const remarks = typeof remarksRaw === 'string' ? remarksRaw.replace(/\s+/g, ' ').trim() : '';
  if (decision === 'reject' && remarks.length < 3) throw new ValidationError('Remarks are required to reject a form.', { code: 'REMARKS_REQUIRED' });
  if (row.approvalStatus !== 'awaiting') throw new ConflictError('The form is not waiting for approval.', { code: 'FORM_NOT_AWAITING' });
  if (!actor.userUuid) throw new ForbiddenError('A signed-in user is required.');
  const gw = await gateway();
  let pending = await gw.pendingEngineRequest(FORM_APPROVAL_SCREEN_ID, wofuuid);
  if (!pending && await startFormApproval(row, null)) pending = await gw.pendingEngineRequest(FORM_APPROVAL_SCREEN_ID, wofuuid);
  if (!pending) throw new ConflictError('Form approval is not set up. Ask the company admin to set up Admin > Approval Workflow > WO Form Approval.', { code: 'FORM_APPROVAL_NOT_SET_UP' });
  const r = await gw.maybeEngineDecide(FORM_APPROVAL_SCREEN_ID, wofuuid, decision, actor.userUuid, remarks || null);
  const done = !!r && r.requestStatus !== 'pending';
  return { workOrderId: row.workOrderId, complete: done,
    message: decision === 'reject' ? 'Form rejected' : done ? 'Form approved' : 'Your approval is recorded. The form is waiting for the other reviewer roles.' };
}

/** Whether the user holds one of the Work Order's Office Reviewer roles for its vessel (or is Sail Admin). */
async function mayRevoke(row: WorkOrderFormRow, actor: Actor): Promise<boolean> {
  if (actor.role === 'Sail Admin') return true;
  if (!actor.userUuid) return false;
  const { officeReviewConfigForWorkOrder } = await import('../../approvals/jobOfficeReviewers');
  const { resolveRoleApproverUserIds } = await import('../../approvals/approvalCard');
  const cfg = await officeReviewConfigForWorkOrder(row.workOrderId);
  for (const roleId of cfg?.roleIds ?? []) {
    if ((await resolveRoleApproverUserIds(roleId, row.vesselId)).includes(actor.userUuid)) return true;
  }
  return false;
}

/** Revoke approval (reason mandatory): the form opens again as a draft for the crew to correct. */
export async function revoke(wofuuid: string, body: unknown, actor: Actor) {
  const { reason } = workOrderFormReasonInput.parse(body);
  const { row, wo } = await loadForOffice(wofuuid);
  if (row.approvalStatus !== 'approved') throw new ConflictError('Only an approved form can be revoked.', { code: 'FORM_NOT_APPROVED' });
  if (workOrderIsSubmitted(wo)) {
    throw new ConflictError('The work order is already submitted. Send the work order back for correction instead of revoking the form approval.', { code: 'FORM_REVOKE_AFTER_SUBMISSION' });
  }
  if (!(await mayRevoke(row, actor))) {
    throw new ForbiddenError('Only an office user holding one of the Office Reviewer roles of this work order for this vessel, or Sail Admin, can revoke the approval.', { code: 'FORM_REVOKE_NOT_ALLOWED' });
  }
  const updated = await woRepo.updateWorkOrderForm(wofuuid, {
    approvalStatus: 'revoked', state: 'draft', completedAt: null, completedByUuid: null, completedByName: null,
    decidedAt: new Date(), decidedByName: actor.name, decisionRemarks: reason,
  }, actor.userUuid, ['completed']);
  if (!updated) throw new ConflictError('The form changed in the meantime. Nothing was revoked.', { code: 'WO_FORM_FROZEN' });
  await addEvent(updated, 'revoked', { uuid: actor.userUuid, name: actor.name, position: actor.position }, { remarks: reason });
  return { workOrderId: row.workOrderId };
}

const isMaster = (actor: Actor) => /^master$/i.test(String(actor.position ?? '').trim());

/** Master override (reason mandatory): unlocks recording the work while the office approval is waiting. */
export async function override(wofuuid: string, body: unknown, actor: Actor) {
  const { reason } = workOrderFormReasonInput.parse(body);
  const row = await woRepo.getWorkOrderForm(wofuuid);
  if (!row || row.isDeleted) throw new NotFoundError('Form not found on this work order');
  const wo = await woRepo.getWorkOrder(row.workOrderId);
  if (!wo) throw new NotFoundError('Work order not found');
  if (!(await formsAreEditableHere(row.vesselId))) throw new ForbiddenError('The override is made on the vessel.', { code: 'WO_FORM_READ_ONLY_HERE' });
  if (!isMaster(actor)) throw new ForbiddenError('Only the Master can override a form that is waiting for office approval.', { code: 'FORM_OVERRIDE_MASTER_ONLY' });
  if (workOrderIsSubmitted(wo)) throw new ConflictError('The work order is submitted. Its forms are locked.', { code: 'WO_FORM_WORK_ORDER_SUBMITTED' });
  if (row.whenNeeded !== 'office_approval' || row.copyNo !== 1) throw new ConflictError('Only a form that needs office approval before starting work can be overridden.', { code: 'FORM_OVERRIDE_NOT_APPLICABLE' });
  if (row.approvalStatus !== 'awaiting') {
    throw new ConflictError(row.approvalStatus === 'approved' ? 'The form is already approved.' : 'Complete the form first. The override is for a form that is waiting for office approval.', { code: 'FORM_OVERRIDE_NOT_WAITING' });
  }
  if (row.overrideAt) throw new ConflictError('The form is already overridden.', { code: 'FORM_ALREADY_OVERRIDDEN' });
  const updated = await woRepo.updateWorkOrderForm(wofuuid, {
    overrideAt: new Date(), overrideByUuid: actor.userUuid, overrideByName: actor.name, overrideReason: reason,
  }, actor.userUuid, ['completed']);
  if (!updated) throw new ConflictError('The form changed in the meantime. Nothing was overridden.', { code: 'WO_FORM_FROZEN' });
  await addEvent(updated, 'overridden', { uuid: actor.userUuid, name: actor.name, position: actor.position }, { remarks: reason });
  return { workOrderId: row.workOrderId };
}

/**
 * Jeevan, 2-Dec-2026: when the Master override was used, the approver on the vessel must not approve the Work
 * Order until the office has approved the form. Throws with the reason shown to the approver.
 */
export async function assertVesselApproverMayApprove(workOrderId: string): Promise<void> {
  const open = (await woRepo.listWorkOrderForms(workOrderId)).filter((r) => r.overrideAt && r.approvalStatus !== 'approved');
  if (open.length === 0) return;
  const names = open.map((r) => r.approvalStatus === 'rejected' ? `${r.formName} (rejected by the office)` : `${r.formName} (waiting for office approval)`);
  throw new ValidationError(
    `This work order cannot be approved yet. A Master override was used and the office has not approved the form: ${names.join('; ')}.` +
    (open.some((r) => r.approvalStatus === 'rejected') ? ' Send the work order back for correction.' : ''),
    { code: 'WO_FORMS_OFFICE_APPROVAL_PENDING', forms: names });
}

// ── what the signed-in user sees and may do ───────────────────────────────────────────────────────

export interface FormApprovalView {
  /** workflow = a request is running or has run · none = no approval needed or not started · office = this is a vessel. */
  mode: 'workflow' | 'none' | 'office';
  rule: 'any' | 'all' | null;
  roles: Array<{ roleName: string; state: 'waiting' | 'approved' | 'rejected' | 'not-required'; byName: string | null; at: string | null; remarks: string | null; noApprover: boolean }>;
  canDecide: boolean; canRevoke: boolean; canOverride: boolean;
  /** Plain note shown instead of buttons. */
  note: string | null;
}

export async function approvalView(row: WorkOrderFormRow, actor: Actor, wo: { status?: string | null }): Promise<FormApprovalView> {
  const view: FormApprovalView = { mode: 'none', rule: null, roles: [], canDecide: false, canRevoke: false, canOverride: false, note: null };
  if (row.whenNeeded !== 'office_approval' || row.copyNo !== 1) return view;
  const editableHere = await formsAreEditableHere(row.vesselId);
  view.canOverride = editableHere && isMaster(actor) && row.approvalStatus === 'awaiting' && !row.overrideAt && !workOrderIsSubmitted(wo);
  if (await isShipInstance()) {
    view.mode = 'office';
    view.note = row.approvalStatus === 'awaiting' ? 'Approval happens in the office. The decision will reach this vessel by sync.' : null;
    return view;
  }
  const gw = await gateway();
  if (gw.isApprovalEngineAvailable()) {
    const scope = gw.techScope(FORM_APPROVAL_SCREEN_ID);
    const requests = await gw.approvalRequestsInScopes([scope], row.wofuuid);
    const pending = requests.find((r) => r.status === 'pending') ?? null;
    const shown = pending ?? (row.approvalStatus === 'awaiting' ? null : requests[0] ?? null);
    if (shown) {
      view.mode = 'workflow';
      const { legacyUser } = await import('../../approvals/approvalHistoryService');
      for (const slot of shown.slots) {
        const who = slot.decidedBy ? await legacyUser(slot.decidedBy) : { byName: null };
        view.roles.push({
          roleName: slot.roleLabel || 'Role',
          state: slot.status === 'approved' ? 'approved' : slot.status === 'rejected' ? 'rejected' : slot.status === 'superseded' ? 'not-required' : shown.status === 'pending' ? 'waiting' : 'not-required',
          byName: who.byName ?? null, at: slot.decidedAt ?? null, remarks: slot.remarks ?? null,
          noApprover: slot.status === 'active' && (slot.resolvedApproverIds ?? []).length === 0,
        });
      }
    }
    if (pending) {
      view.canDecide = gw.approvalActorCanDecide(pending, actor.userUuid, actor.role).canDecide;
      if (!view.canDecide) view.note = 'You cannot approve or reject this form: you do not hold one of the waiting reviewer roles for this vessel, or your approval is already recorded.';
    } else if (row.approvalStatus === 'awaiting') {
      view.note = (await formApprovalConfigured()) ? 'The approval request starts shortly.' : 'Form approval is not set up (Admin > Approval Workflow > WO Form Approval).';
    }
  }
  const { officeReviewConfigForWorkOrder } = await import('../../approvals/jobOfficeReviewers');
  view.rule = (await officeReviewConfigForWorkOrder(row.workOrderId))?.rule ?? null;
  view.canRevoke = row.approvalStatus === 'approved' && !workOrderIsSubmitted(wo) && await mayRevoke(row, actor);
  return view;
}

/** Operation Dashboard: the form approvals running through the workflow, with whether THIS user can act. */
/**
 * For the Work Orders list (tester round 1, 8-Dec-2026): the Work Orders that have a completed form waiting for
 * office approval, so the list can show a badge without opening each Work Order. One read for the whole list.
 */
export async function workOrdersWithFormAwaitingApproval(): Promise<Set<string>> {
  const waiting = await woRepo.listWorkOrderFormsByApproval(['awaiting']);
  return new Set(waiting.filter((r) => r.whenNeeded === 'office_approval' && r.copyNo === 1 && r.state === 'completed').map((r) => r.workOrderId));
}

export async function listRunning(actor: Actor) {
  const gw = await gateway();
  if (!gw.isApprovalEngineAvailable()) return [];
  const scope = gw.techScope(FORM_APPROVAL_SCREEN_ID);
  const out: Array<{ wofuuid: string; workOrderId: string; formId: string; formName: string; vesselId: string; canAct: boolean; overridden: boolean; waitingSince: string | null;
    workOrderNo: string | null; component: string | null; jobTitle: string | null; dueDate: string | null;
    batchRole?: string | null; batchMasterId?: string | null; batchMasterWouuid?: string | null; batchMasterNo?: string | null }> = [];
  for (const r of (await gw.listPendingEngineRequests()).filter((x) => x.scope.moduleId === scope.moduleId && x.scope.screenId === scope.screenId)) {
    const row = await woRepo.getWorkOrderForm(r.subjectRef);
    if (!row) continue;
    // 8-Dec-2026 (tester round 1): the dashboard row names the Work Order, like the other pending approvals.
    const wo = await woRepo.getWorkOrder(row.workOrderId);
    out.push({ wofuuid: row.wofuuid, workOrderId: row.workOrderId, formId: row.formId, formName: row.formName, vesselId: row.vesselId,
      canAct: gw.approvalActorCanDecide(r, actor.userUuid, actor.role).canDecide, overridden: !!row.overrideAt, waitingSince: r.submittedAt ?? null,
      workOrderNo: wo?.workOrderNo ?? null, component: wo?.component ?? null, jobTitle: wo?.jobTitle ?? null, dueDate: wo?.dueDate ?? null });
  }
  // Work Order Batching: the approvals of one batch are listed together, under their Master.
  try {
    const { batchOfWorkOrders } = await import('../../work-orders/services/workOrderBatchService');
    const marks = await batchOfWorkOrders(out.map((r) => r.workOrderId));
    for (const r of out) Object.assign(r, marks.get(r.workOrderId) ?? {});
    out.sort((a, b) => String(a.batchMasterWouuid ?? `~${a.workOrderId}`).localeCompare(String(b.batchMasterWouuid ?? `~${b.workOrderId}`))
      || Number(b.batchRole === 'master') - Number(a.batchRole === 'master'));
  } catch (e) { console.error('[form-approval] batch marks skipped:', e); }
  return out;
}

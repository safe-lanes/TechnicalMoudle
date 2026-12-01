/**
 * 19-Nov-2026 — Work Order Office Review through the approval workflow.
 *
 * A work order that passed the vessel's completion approval and needs office review goes to
 * "Pending Office Review" exactly as before. What changes is WHO completes that review:
 *
 *   - The WO has its own copy of the Job's Office Reviewer roles + rule (taken when the WO was
 *     generated, migration 197) AND the company has set up "Work Order Office Review" in
 *     Admin → Approval Workflow  →  the review runs through the approval workflow: one approval
 *     per role, Any one / All, only users holding a waiting role on the WO's vessel.
 *   - Anything else (WO generated before this change, Job had no roles then, workflow not set up
 *     or switched off)  →  today's one-click Approve / Reopen. Nothing changes for that WO.
 *
 * The final decision is applied by the SAME functions as before (reviewerApprove /
 * reviewerReopen in workOrderBulkService), called once by the approval card's onDecision.
 * Ships have no approval workflow: the WO waits in Pending Office Review, syncs to the office,
 * and the office starts the review when it arrives (sweepOfficeReviews).
 */
import * as repo from '../repositories/workOrderRepository';
import { ValidationError } from '../../shared/errors';
import { normalizeWorkOrderOfficeReviewConfig } from '@shared/officeReviewer';
import { recordWoEvent } from './woApprovalHistory';

export const OFFICE_REVIEW_SCREEN_ID = 'pms-wo-office-review';
const PENDING = 'Pending Office Review';
const gateway = () => import('../../approvals/engineGateway');

type WoRef = { id: string; wouuid: string; vesselId?: string | null; status?: string | null; officeReviewConfig?: unknown };

/** True when the WO carries its own Office Reviewer roles (its copy from generation). */
export function woHasOfficeReviewRoles(wo: { officeReviewConfig?: unknown } | null | undefined): boolean {
  return normalizeWorkOrderOfficeReviewConfig(wo?.officeReviewConfig) !== null;
}

/**
 * Start the office review of a WO that has just reached Pending Office Review. Returns true when
 * an approval request is now running for it. Never throws: on any fallback (ship, workflow not
 * set up / switched off, WO without roles) the WO simply keeps today's one-click review.
 */
export async function startOfficeReview(wo: WoRef, actorUserId?: string | null): Promise<boolean> {
  try {
    if (!woHasOfficeReviewRoles(wo)) return false;
    const gw = await gateway();
    const outcome = await gw.engineSubmitOutcome(gw.techScope(OFFICE_REVIEW_SCREEN_ID), wo.wouuid,
      { kind: 'wo', workOrderId: wo.wouuid }, wo.vesselId ?? null, actorUserId ?? null);
    return outcome === 'STARTED' || outcome === 'ALREADY_PENDING';
  } catch (e) {
    console.error(`[office-review] could not start the review for WO ${wo.wouuid} (one-click review stays available):`, e);
    return false;
  }
}

/**
 * Office Approve / Reject of a WO in Pending Office Review (the two reviewer routes).
 * With a running approval request the decision goes to the workflow: it is one role's decision,
 * and the WO completes / reopens only when the workflow finishes. Without one, today's
 * one-click functions run unchanged.
 */
export async function decideOfficeReview(
  workOrderId: string, decision: 'approve' | 'reject', comments: string | undefined, actorUuid: string,
): Promise<{ message: string; workOrderId: string; viaWorkflow: boolean; reviewComplete: boolean }> {
  const wo = await repo.findById(workOrderId);
  if (!wo) throw new ValidationError('Work order not found');
  if (wo.status !== PENDING) throw new ValidationError(`Work order is not pending office review (status: ${wo.status})`);

  const gw = await gateway();
  let pending = await gw.pendingEngineRequest(OFFICE_REVIEW_SCREEN_ID, wo.wouuid);
  // Arrived by sync / start missed: start it now, so the first click is already a role decision.
  if (!pending && await startOfficeReview(wo, null)) pending = await gw.pendingEngineRequest(OFFICE_REVIEW_SCREEN_ID, wo.wouuid);

  if (pending) {
    const r = await gw.maybeEngineDecide(OFFICE_REVIEW_SCREEN_ID, wo.wouuid, decision, actorUuid, comments ?? null);
    if (r) {
      const done = r.requestStatus !== 'pending';
      return {
        workOrderId, viaWorkflow: true, reviewComplete: done,
        message: decision === 'reject' ? 'Work order sent back for rework by reviewer'
          : done ? 'Work order approved by reviewer' : 'Your approval is recorded. The work order is waiting for the other reviewer roles.',
      };
    }
  }
  const bulk = await import('./workOrderBulkService');
  const res = decision === 'approve'
    ? await bulk.reviewerApprove(workOrderId, comments, actorUuid)
    : await bulk.reviewerReopen(workOrderId, comments, actorUuid);
  return { ...res, viaWorkflow: false, reviewComplete: true };
}

/**
 * Office, after a sync (and as a retry): for one vessel
 *   1. close review requests whose WO is no longer in Pending Office Review (completion withdrawn
 *      or rejected on the vessel, WO deleted);
 *   2. start the review of every WO waiting in Pending Office Review that has its own roles and no
 *      running request (WOs approved on the vessel arrive this way).
 * A request that finished less than 10 minutes ago is left alone, so a decision that is still
 * being applied is never answered with a second round.
 */
export async function sweepOfficeReviews(vesselId: string): Promise<number> {
  const gw = await gateway();
  if (!gw.isApprovalEngineAvailable()) return 0;
  const scope = gw.techScope(OFFICE_REVIEW_SCREEN_ID);
  let started = 0;

  const open = (await gw.listPendingEngineRequests())
    .filter((r) => r.scope.moduleId === scope.moduleId && r.scope.screenId === scope.screenId && r.vesselId === vesselId);
  for (const req of open) {
    const wo = await repo.findById(req.subjectRef);
    if (wo && wo.status === PENDING && !(wo as { isDeleted?: boolean | null }).isDeleted) continue;
    try {
      await gw.withdrawEngineRequest(req.requuid, null, wo ? `Work order is no longer pending office review (status: ${wo.status})` : 'Work order no longer exists');
      if (wo) await recordWoEvent(wo, 'wo-completion', 'withdrawn', { stepLabel: 'Office review', remarks: 'Office review closed: the work order left Pending Office Review' });
      console.log(`[office-review] closed request ${req.requuid}: WO ${req.subjectRef} is no longer pending office review`);
    } catch (e) {
      console.error(`[office-review] could not close request ${req.requuid} (non-fatal):`, e);
    }
  }

  const waiting = await repo.findPendingOfficeReviewByVessel(vesselId);
  for (const wo of waiting) {
    if (!woHasOfficeReviewRoles(wo)) continue;
    const rows = await gw.approvalRequestsInScopes([scope], wo.wouuid);
    if (rows.some((r) => r.status === 'pending')) continue;
    const lastDone = rows.map((r) => Date.parse(r.finalizedAt ?? '')).filter((t) => !Number.isNaN(t)).sort((a, b) => b - a)[0];
    if (lastDone && Date.now() - lastDone < 10 * 60 * 1000) continue;
    const outcome = await gw.engineSubmitOutcome(scope, wo.wouuid, { kind: 'wo', workOrderId: wo.wouuid }, wo.vesselId ?? null, null);
    if (outcome === 'STARTED') started++;
  }
  return started;
}

// ── WO screen (step 2c): the office review of one WO, as the logged-in user sees it ─────────────
export type OfficeReviewRoleState = 'required' | 'waiting' | 'approved' | 'rejected' | 'not-required';
export interface OfficeReviewRoleView {
  roleId: string; roleName: string; state: OfficeReviewRoleState;
  byName: string | null; byPosition: string | null; at: string | null; remarks: string | null;
  /** Waiting, but no user holds this role for the WO's vessel. */
  noApprover: boolean;
}
export interface OfficeReviewView {
  /** The WO has its own Office Reviewer roles (copied from the Job when the WO was generated). */
  required: boolean;
  rule: 'any' | 'all' | null;
  /** workflow = one approval per role · one-click = today's single Reviewed / Reopen · office = this is a vessel. */
  mode: 'workflow' | 'one-click' | 'office';
  /** not-due = the WO has not reached Pending Office Review yet. */
  reviewStatus: 'not-due' | 'waiting' | 'approved' | 'returned' | 'closed';
  roles: OfficeReviewRoleView[];
  canAct: boolean;
  /** The user may act only as Sail Admin, in place of the reviewer roles. */
  actingAsAdmin: boolean;
  /** Plain reason shown instead of the buttons when the user cannot act. */
  cannotActReason: string | null;
}

type HistoryEvent = { type: string; label: string; byName: string | null; at: string | null; remarks: string | null };

/**
 * Pure: the result of the LAST office review of a work order, read from the last attempt of its
 * approval history (the events after "Approved — sent for office review"). null = that attempt
 * has no office review, or the review has not finished.
 * Used where there is no approval request to read: on the vessel (requests stay in the office) and
 * for a one-click review.
 */
export function finishedOfficeReviewFromHistory(
  lastAttempt: HistoryEvent[], woStatus: string | null | undefined, roleNames: string[],
): { reviewStatus: 'approved' | 'returned'; roles: Array<{ state: OfficeReviewRoleState; byName: string | null; at: string | null; remarks: string | null }> } | null {
  let start = -1;
  lastAttempt.forEach((e, i) => { if (e.type === 'forwarded') start = i; });
  if (start < 0) return null;
  const after = lastAttempt.slice(start + 1);
  const rejected = after.some((e) => e.type === 'rejected');
  const reviewStatus = woStatus === 'Completed' ? 'approved' : rejected ? 'returned' : null;
  if (!reviewStatus) return null;
  const roles = roleNames.map((name) => {
    const e = [...after].reverse().find((x) => (x.type === 'approved' || x.type === 'rejected') && x.label.endsWith(`Office review — ${name}`));
    return e
      ? { state: (e.type === 'approved' ? 'approved' : 'rejected') as OfficeReviewRoleState, byName: e.byName, at: e.at, remarks: e.remarks }
      : { state: 'not-required' as OfficeReviewRoleState, byName: null, at: null, remarks: null };
  });
  return { reviewStatus, roles };
}

async function applyFinishedReviewFromHistory(view: OfficeReviewView, wo: { wouuid: string; status?: string | null }): Promise<void> {
  try {
    const { approvalProcess } = await import('../../approvals/approvalHistoryService');
    const attempts = (await approvalProcess('wo-completion', wo.wouuid)).attempts;
    const done = finishedOfficeReviewFromHistory(attempts[attempts.length - 1]?.events ?? [], wo.status, view.roles.map((r) => r.roleName));
    if (!done) return;
    view.reviewStatus = done.reviewStatus;
    view.roles = view.roles.map((role, i) => ({ ...role, ...done.roles[i] }));
  } catch (e) {
    console.error(`[office-review] could not read the finished review of WO ${wo.wouuid} from the approval history (non-fatal):`, e);
  }
}

export async function getOfficeReviewView(workOrderId: string, actorUuid: string | null): Promise<OfficeReviewView> {
  const wo = await repo.findById(workOrderId);
  if (!wo) throw new ValidationError('Work order not found');
  const config = normalizeWorkOrderOfficeReviewConfig((wo as { officeReviewConfig?: unknown }).officeReviewConfig);
  const isPending = wo.status === PENDING;
  const { isShipInstance } = await import('../../sync/syncRole');
  const onShip = await isShipInstance();

  const view: OfficeReviewView = {
    required: !!config, rule: config?.rule ?? null, mode: onShip ? 'office' : 'one-click',
    reviewStatus: isPending ? 'waiting' : 'not-due', roles: [], canAct: false, actingAsAdmin: false, cannotActReason: null,
  };

  const roleNames = new Map<string, string>();
  if (config) {
    for (const role of await repo.findActiveRoles()) roleNames.set(role.ruid, String(role.assignedRole ?? '').trim());
    view.roles = config.roles.map((roleId) => ({
      roleId, roleName: roleNames.get(roleId) || 'Role no longer active', state: isPending ? 'waiting' : 'required',
      byName: null, byPosition: null, at: null, remarks: null, noApprover: false,
    }));
  }

  if (onShip) {
    view.cannotActReason = 'Office review is done in the office. The result reaches this vessel by sync.';
    // The vessel has no approval request: the result is read from the work order's approval history.
    if (config && !isPending) await applyFinishedReviewFromHistory(view, wo);
    return view;
  }

  const gw = await gateway();
  const scope = gw.techScope(OFFICE_REVIEW_SCREEN_ID);
  const requests = config && gw.isApprovalEngineAvailable() ? await gw.approvalRequestsInScopes([scope], wo.wouuid) : [];
  const pending = requests.find((r) => r.status === 'pending') ?? null;
  // Newest first. A finished request is shown only while the WO is NOT waiting again (a new round
  // starts from "waiting"; earlier rounds are in the approval process list below).
  const shown = pending ?? (isPending ? null : requests[0] ?? null);

  if (shown) {
    const { legacyUser } = await import('../../approvals/approvalHistoryService');
    view.mode = 'workflow';
    view.reviewStatus = shown.status === 'pending' ? 'waiting' : shown.status === 'approved' ? 'approved' : shown.status === 'returned' ? 'returned' : 'closed';
    view.roles = [];
    for (const slot of shown.slots) {
      const who = slot.decidedBy ? await legacyUser(slot.decidedBy) : { byName: null, byPosition: null };
      const state: OfficeReviewRoleState = slot.status === 'approved' ? 'approved' : slot.status === 'rejected' ? 'rejected'
        : slot.status === 'superseded' ? 'not-required' : shown.status === 'pending' ? 'waiting' : 'not-required';
      view.roles.push({
        roleId: slot.roleId, roleName: slot.roleLabel || roleNames.get(slot.roleId) || 'Role', state,
        byName: who.byName, byPosition: who.byPosition, at: slot.decidedAt, remarks: slot.remarks,
        noApprover: slot.status === 'active' && (slot.resolvedApproverIds ?? []).length === 0,
      });
    }
  }

  // A review finished without an approval request (one-click review): shown from the approval history.
  if (!shown && config && !isPending) await applyFinishedReviewFromHistory(view, wo);
  if (!isPending) return view;

  if (pending) {
    const decision = gw.approvalActorCanDecide(pending, actorUuid);
    view.canAct = decision.canDecide;
    const active = pending.slots.filter((slot) => slot.status === 'active');
    const holdsWaitingRole = !!actorUuid && active.some((slot) => (slot.resolvedApproverIds ?? []).includes(actorUuid));
    const alreadyDecided = !!actorUuid && pending.slots.some((slot) => slot.status === 'approved' && slot.decidedBy === actorUuid);
    view.actingAsAdmin = decision.canDecide && !holdsWaitingRole;
    if (!decision.canDecide) {
      view.cannotActReason = alreadyDecided
        ? 'Your approval is recorded. The work order is waiting for the other reviewer roles.'
        : 'You cannot approve or reject this review: you do not hold one of the waiting reviewer roles for this vessel.';
    }
    return view;
  }

  // No running request. With its own roles and the workflow set up, the review starts on the first
  // decision (decideOfficeReview) or on the next sync sweep; otherwise it is today's one-click review.
  if (config && gw.isApprovalEngineAvailable()) {
    const matrix = await gw.engineWorkflowMatrix(scope.moduleId);
    if (matrix.some((row) => row.screenId === OFFICE_REVIEW_SCREEN_ID && row.enabled && row.active)) view.mode = 'workflow';
  }
  view.canAct = true; // the two reviewer routes keep their own role check (Office / PMS Admin / Sail Admin)
  return view;
}

// ── Operation Dashboard (step 2d): running office reviews, as the logged-in user may act on them ──
export interface RunningOfficeReview {
  /** The work order (wouuid). */
  workOrderId: string;
  canAct: boolean;
  /** The user may act only as Sail Admin, in place of the reviewer roles. */
  actingAsAdmin: boolean;
  /** When this review round started (waiting time is counted from here). */
  waitingSince: string | null;
}

/**
 * Every office review running through the approval workflow, with whether THIS user can act on it.
 * A work order in Pending Office Review that is NOT in this list has no running request: it keeps
 * today's one-click review and today's visibility. A vessel has no approval workflow: empty list.
 */
export async function listRunningOfficeReviews(actorUuid: string | null): Promise<RunningOfficeReview[]> {
  const gw = await gateway();
  if (!gw.isApprovalEngineAvailable()) return [];
  const scope = gw.techScope(OFFICE_REVIEW_SCREEN_ID);
  return (await gw.listPendingEngineRequests())
    .filter((r) => r.scope.moduleId === scope.moduleId && r.scope.screenId === scope.screenId)
    .map((r) => {
      const decision = gw.approvalActorCanDecide(r, actorUuid);
      const holdsWaitingRole = !!actorUuid && r.slots.some((slot) => slot.status === 'active' && (slot.resolvedApproverIds ?? []).includes(actorUuid));
      return { workOrderId: r.subjectRef, canAct: decision.canDecide, actingAsAdmin: decision.canDecide && !holdsWaitingRole, waitingSince: r.submittedAt ?? null };
    });
}

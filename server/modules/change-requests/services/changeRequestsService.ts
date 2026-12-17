import * as crRepo from '../repositories/changeRequestsRepository';
import { validateReviewerRule, validateReviewerSelection } from '../../jobs/services/officeReviewerValidation';
import { officeReviewerRoleRuidsSchema } from '@shared/officeReviewer';
import { parseJobDeactivationPermitRequired } from '@shared/deactivationPermit';
import { insertChangeRequestSchema, insertChangeRequestCommentSchema, insertChangeRequestAttachmentSchema } from '@shared/schema';
import { getFieldDefinitions, getEditableFields, type TargetType } from '@shared/changeRequestFields';
import { ValidationError, NotFoundError, ConflictError, ForbiddenError } from '../../shared/errors';

const VALID_TARGET_TYPES: TargetType[] = ['component', 'job', 'work_order', 'spare', 'store'];
const VALID_STATUSES = ['draft', 'submitted', 'returned', 'approved', 'rejected'];

// ── Target ID Resolution ──
// Resolves any target_id (legacy or UUID) to the canonical UUID column value.
// This ensures change_request.target_id always stores UUID values.

async function resolveTargetIdToUuid(targetType: string, targetId: string): Promise<string> {
  switch (targetType) {
    case 'component': {
      const entity = await crRepo.getComponent(targetId);
      return entity?.cuuid || targetId;
    }
    case 'job': {
      const entity = await crRepo.getJob(targetId);
      return entity?.juuid || targetId;
    }
    case 'work_order': {
      const entity = await crRepo.getWorkOrder(targetId);
      return entity?.wouuid || targetId;
    }
    case 'spare': {
      const entity = await crRepo.getSpare(targetId);
      return entity?.suuid || targetId;
    }
    case 'store': {
      const entity = await crRepo.getStoresItem(targetId);
      return entity?.stuuid || targetId;
    }
    default:
      return targetId;
  }
}

// ── Field Definitions ──

export function getFieldDefs(targetType: string, editableOnly: boolean) {
  if (!VALID_TARGET_TYPES.includes(targetType as TargetType)) {
    throw new ValidationError(`Invalid target type: ${targetType}`);
  }

  return editableOnly
    ? getEditableFields(targetType as TargetType)
    : getFieldDefinitions(targetType as TargetType);
}

// ── Target Entity Resolution ──

export async function getTargetEntity(targetType: string, targetId: string) {
  let entity: any = null;

  switch (targetType) {
    case 'component':
      entity = await crRepo.getComponent(targetId);
      break;
    case 'job':
      entity = await crRepo.getJob(targetId);
      break;
    case 'work_order':
      entity = await crRepo.getWorkOrder(targetId);
      break;
    case 'spare':
      entity = await crRepo.getSpare(targetId);
      break;
    case 'store':
      entity = await crRepo.getStoresItem(targetId);
      break;
    default:
      throw new ValidationError(`Invalid target type: ${targetType}`);
  }

  if (!entity) {
    throw new NotFoundError(`${targetType} with ID ${targetId} not found`);
  }

  // Resolve to canonical UUID so frontend always gets the UUID back
  const resolvedTargetId = await resolveTargetIdToUuid(targetType, targetId);

  // Build field values map
  const fields = getFieldDefinitions(targetType as TargetType);
  const fieldValues: Record<string, { displayName: string; currentValue: any; editable: boolean; type: string }> = {};

  for (const field of fields) {
    fieldValues[field.columnName] = {
      displayName: field.displayName,
      currentValue: entity[field.columnName] ?? null,
      editable: field.editable,
      type: field.type
    };
  }

  return { entity, fieldValues, targetType, targetId: resolvedTargetId };
}

// ── Change Request CRUD ──

export async function getChangeRequests(query: { vesselId?: string; status?: string; category?: string; requestedBy?: string; periodFrom?: string; periodTo?: string; pendingForApprover?: string }) {
  const { vesselId, status, category, requestedBy, periodFrom, periodTo, pendingForApprover } = query;

  const filters: { vesselId?: string; pendingForApprover?: string } = {};
  if (vesselId) {
    filters.vesselId = vesselId;
  }
  if (pendingForApprover) {
    filters.pendingForApprover = pendingForApprover;
    // When filtering by approver, return directly — storage handles the filter
    return crRepo.getChangeRequests(filters);
  }

  let requests = await crRepo.getChangeRequests(filters);

  if (status) {
    requests = requests.filter(r => r.status === status);
  }
  if (category) {
    requests = requests.filter(r => r.category === category);
  }
  if (requestedBy) {
    requests = requests.filter(r => r.requestedByUserId === requestedBy);
  }
  if (periodFrom) {
    const from = new Date(periodFrom);
    requests = requests.filter(r => {
      const created = r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt);
      return created >= from;
    });
  }
  if (periodTo) {
    const to = new Date(periodTo);
    requests = requests.filter(r => {
      const created = r.createdAt instanceof Date ? r.createdAt : new Date(r.createdAt);
      return created <= to;
    });
  }

  requests.sort((a, b) => {
    const aTime = a.createdAt instanceof Date ? a.createdAt.getTime() : new Date(a.createdAt).getTime();
    const bTime = b.createdAt instanceof Date ? b.createdAt.getTime() : new Date(b.createdAt).getTime();
    return bTime - aTime;
  });

  return requests;
}

export async function getChangeRequest(id: number) {
  const request = await crRepo.getChangeRequest(id);
  if (!request) {
    throw new NotFoundError('Change request not found');
  }
  return request;
}

export async function createChangeRequest(body: any) {
  if (body.targetType === 'job' && Array.isArray(body.proposedChangesJson)) {
    const job = body.targetId ? await crRepo.getJob(body.targetId) : undefined;
    for (const change of body.proposedChangesJson) {
      if (change.field === 'level2ReviewerRankId') {
        throw new ValidationError('Legacy reviewer configuration is retired');
      }
      if (change.field === 'officeReviewerRoleRuids') {
        officeReviewerRoleRuidsSchema.parse(change.oldValue);
        change.newValue = await validateReviewerSelection(change.newValue, job?.officeReviewerRoleRuids);
      }
      if (change.field === 'officeReviewerRule') change.newValue = validateReviewerRule(change.newValue);
      if (change.field === 'deactivationPermitRequired') {
        try {
          change.newValue = parseJobDeactivationPermitRequired(change.newValue);
        } catch (e: any) {
          throw new ValidationError(e.message || 'Deactivation permit required must be "yes", "no", or empty');
        }
      }
    }
  }
  const validatedData = insertChangeRequestSchema.parse(body);

  if (!validatedData.vesselId) {
    throw new ValidationError('vesselId is required for change requests');
  }

  // Resolve target_id to canonical UUID before storing
  let resolvedTargetId = validatedData.targetId || null;
  if (validatedData.targetType && validatedData.targetId) {
    resolvedTargetId = await resolveTargetIdToUuid(validatedData.targetType, validatedData.targetId);
    if (resolvedTargetId !== validatedData.targetId) {
      console.log(`[CR_CREATE] Resolved target_id from "${validatedData.targetId}" to UUID "${resolvedTargetId}"`);
    }
  }

  const submitAfterCreate = validatedData.status === 'submitted';

  // QA round 2 (CR-01): refuse BEFORE saving when the approval workflow is not ready, so a refused
  // "submit" no longer leaves an orphan draft behind. Same check submitChangeRequestWorkflow makes.
  if (submitAfterCreate) {
    const cls = await classifyChangeRequestScope({ targetType: validatedData.targetType ?? null, targetId: resolvedTargetId });
    if (cls.functionId && cls.variableName) {
      const gw = await import('../../approvals/engineGateway');
      await gw.assertTechnicalApprovalReady(cls.functionId, cls.variableName);
    }
  }

  const requestData = {
    ...validatedData,
    vesselId: validatedData.vesselId,
    targetId: resolvedTargetId,
    status: 'draft' as const,
    requestedByUserId: validatedData.requestedByUserId || 'system'
  };

  const created = await crRepo.createChangeRequest(requestData);

  if (submitAfterCreate) {
    return submitChangeRequestWorkflow(created.id, validatedData.requestedByUserId || 'system');
  }

  return created;
}

// ── Status Updates ──

export async function updateStatus(id: number, body: { status: string; reviewedByUserId?: string; reviewComments?: string }) {
  const { status, reviewedByUserId } = body;

  if (!VALID_STATUSES.includes(status)) {
    throw new ValidationError('Invalid status');
  }

  // When transitioning to 'submitted', run the level-aware workflow setup
  if (status === 'submitted') {
    return submitChangeRequestWorkflow(id, reviewedByUserId || 'system');
  }

  return crRepo.updateChangeRequest(id, {
    status: status as any,
    reviewedByUserId,
    reviewedAt: new Date()
  });
}

// ── Submit Workflow ──
// Classifies the target component, reads the approval workflow config,
// snapshots it on the CR, and creates the required approval step rows.

/**
 * Phase 2 — the CR classification, extracted as the SINGLE SOURCE for both the legacy awc
 * path (below) and the approval-engine card (server/modules/approvals/approvalCard.ts).
 * Behaviour is byte-identical to the previous inline logic:
 *   component: critical/classItem → 'Critical Equipment' else 'Normal Equipment'
 *   spare:     critical text 'Critical'|'Yes' → 'Critical Spares' else 'Normal Spares'
 *   job:       component critical → 'Critical Equipment Jobs'; job criticality 'Yes' →
 *              'Critical Jobs'; else 'Normal Jobs'
 *   store:     flat 'Store Items'
 *   work_order / unresolvable target: no scope (functionId null) — no config, no chain.
 */
export interface CrScopeClassification {
  functionId: 'pms-components-cr' | 'pms-jobs-cr' | 'pms-spares-cr' | 'pms-stores-cr' | null;
  variableName: string | null;
  equipmentClassification: 'normal' | 'critical' | 'unknown';
  spareClassification: 'normal' | 'critical' | 'unknown';
  jobClassification: 'criticalEquipment' | 'critical' | 'normal' | 'unknown';
}
export async function classifyChangeRequestScope(cr: { targetType: string | null; targetId: string | null }): Promise<CrScopeClassification> {
  const out: CrScopeClassification = {
    functionId: null, variableName: null,
    equipmentClassification: 'unknown', spareClassification: 'unknown', jobClassification: 'unknown',
  };
  if (cr.targetType === 'component' && cr.targetId) {
    const component = await crRepo.getComponent(cr.targetId);
    if (component) {
      const isCritical = (component as any).critical === true || (component as any).classItem === true;
      out.equipmentClassification = isCritical ? 'critical' : 'normal';
      out.functionId = 'pms-components-cr';
      out.variableName = isCritical ? 'Critical Equipment' : 'Normal Equipment';
    }
  } else if (cr.targetType === 'spare' && cr.targetId) {
    const spare = await crRepo.getSpare(cr.targetId);
    if (spare) {
      const isCritical = spare.critical === 'Critical' || spare.critical === 'Yes';
      out.spareClassification = isCritical ? 'critical' : 'normal';
      out.functionId = 'pms-spares-cr';
      out.variableName = isCritical ? 'Critical Spares' : 'Normal Spares';
    }
  } else if (cr.targetType === 'job' && cr.targetId) {
    const job = await crRepo.getJob(cr.targetId);
    if (job) {
      let isOnCriticalEquipment = false;
      if (job.componentId) {
        const comp = await crRepo.getComponent(job.componentId);
        isOnCriticalEquipment = (comp as any)?.critical === true;
      }
      out.jobClassification = isOnCriticalEquipment ? 'criticalEquipment' : job.criticality === 'Yes' ? 'critical' : 'normal';
      out.functionId = 'pms-jobs-cr';
      out.variableName =
        out.jobClassification === 'criticalEquipment' ? 'Critical Equipment Jobs'
        : out.jobClassification === 'critical'        ? 'Critical Jobs'
        :                                               'Normal Jobs';
    }
  } else if (cr.targetType === 'store') {
    out.functionId = 'pms-stores-cr';
    out.variableName = 'Store Items';
  }
  return out;
}

async function submitChangeRequestWorkflow(id: number, userId: string) {
  const cr = await crRepo.getChangeRequest(id);
  if (!cr) throw new NotFoundError('Change request not found');

  // Only allow submission from draft or returned status
  if (cr.status !== 'draft' && cr.status !== 'returned') {
    throw new ValidationError(`Cannot submit a change request with status '${cr.status}'. Only draft or returned CRs can be submitted.`);
  }

  const cls = await classifyChangeRequestScope(cr);
  const { equipmentClassification, spareClassification, jobClassification } = cls;

  // 25-Sep-2026 — the old Level 1 / Level 2 ticks (approval_workflow_config) are RETIRED:
  // approval runs on the engine only. On shore, an action with no active chain (or switched
  // off) is BLOCKED here, before anything changes. Ships have no engine — the CR is saved,
  // syncs, and the shore arrival sweep starts its chain once one is set up.
  // Work-Order-target CRs have no engine action by decision (no functionId) — unchanged.
  const gw = await import('../../approvals/engineGateway');
  if (cls.functionId && cls.variableName) {
    await gw.assertTechnicalApprovalReady(cls.functionId, cls.variableName);
  }

  // Snapshot keeps its historical shape; the level flags are always false now.
  const level1Enabled = false;
  const level2Enabled = false;
  const snapshot = cr.targetType === 'spare'
    ? { level1Enabled, level2Enabled, spareClassification }
    : cr.targetType === 'store'
    ? { level1Enabled, level2Enabled, storeClassification: 'standard' as const }
    : cr.targetType === 'job'
    ? { level1Enabled, level2Enabled, jobClassification: jobClassification as 'criticalEquipment' | 'critical' | 'normal' }
    : { level1Enabled, level2Enabled, equipmentClassification };

  // Update CR to submitted with snapshot
  const updated = await crRepo.updateChangeRequest(id, {
    status: 'submitted',
    submittedAt: new Date(),
    requestedByUserId: userId,
    approvalWorkflowSnapshot: snapshot
  } as any);
  // 29-Sep-2026 (Jeevan): approval history — who submitted, and when.
  const { recordApprovalEvent } = await import('../../approvals/approvalHistoryService');
  await recordApprovalEvent({ vesselId: cr.vesselId, subjectType: 'change-request', subjectRef: cr.cruuid, eventType: 'submitted' });

  // Start the engine chain (shore). On a ship this is a no-op — the chain starts on shore.
  if (cls.functionId) {
    const requuid = await gw.maybeEngineSubmit(cls.functionId, cr.cruuid, { kind: 'cr', targetType: cr.targetType, targetId: cr.targetId }, cr.vesselId, userId);
    if (!requuid && gw.isApprovalEngineAvailable()) {
      const pending = await gw.pendingEngineRequest(cls.functionId, cr.cruuid);
      if (!pending) console.error(`[approvals] CR ${cr.cruuid}: submitted but no engine chain started for ${cls.functionId}/${cls.variableName} — the arrival sweep will retry`);
    }
  }

  const classLabel = cr.targetType === 'spare' ? spareClassification
    : cr.targetType === 'store' ? 'standard'
    : cr.targetType === 'job' ? jobClassification
    : equipmentClassification;
  console.log(`[CR_WORKFLOW] CR ${id} (${cr.targetType}) submitted — classification: ${classLabel} (approval via engine)`);
  return updated;
}

// ── Approve / Reject ──

/** CR target type → the PMS table the approved changes are applied to. */
const CR_TARGET_TABLE: Record<string, string> = {
  component: 'components',
  job: 'jobs',
  work_order: 'work_orders',
  spare: 'spares',
  store: 'stores_items',
};

/**
 * Phase 0 / P0.3b (defect D2): a CR whose target table is ONE_WAY_SHORE_TO_SHIP (components,
 * jobs — "managed by office, ship reads only", shared/syncConfig.ts) must not be APPLIED on a
 * ship instance: the ship's write can never travel to shore, while the CR row itself syncs as
 * "approved" — proven divergence (DEFECT-REPRODUCTION-REPORT.md §2.2, D2.5). Shore owns those
 * tables (design §2a); the ship keeps raising and viewing CRs exactly as before.
 */
async function assertTargetApplicableOnThisInstance(targetType: string | null | undefined, crId: number): Promise<void> {
  const table = targetType ? CR_TARGET_TABLE[targetType] : undefined;
  if (!table) return;
  const { getTableSyncConfig } = await import('@shared/syncConfig');
  if (getTableSyncConfig(table)?.category !== 'ONE_WAY_SHORE_TO_SHIP') return;
  const { isShipInstance } = await import('../../sync/syncRole');
  if (!(await isShipInstance())) return;
  throw new ForbiddenError(
    `Change request ${crId} targets ${table}, which is managed by the office and synced to ships one-way. It must be approved on the shore server; the approval will reach this vessel through sync.`,
    { code: 'SHORE_OWNED_TARGET', targetType, table }
  );
}

// 23-Oct-2026 (merge of replit_dev): the approvers' value changes (Nilesh's overrides) must survive the engine.
// - FINAL step: the engine's decision re-enters approveChangeRequest({ viaEngine }) inside the same request, so the
//   final approver's overrides are held here for that one call.
// - EARLIER steps: recorded as a 'partial_approval' entry in the CR's revisionHistory — the same record the old
//   Level 1/2 flow wrote, which the final apply (storage.finaliseApprovedCRWithStep) already collects (later wins).
const pendingEngineOverrides = new Map<number, Array<{ field: string; approverNewValue: string | string[] }>>();

async function recordStepOverrides(id: number, overrides: Array<{ field: string; approverNewValue: string | string[] }>,
  reviewerId: string, comment: string): Promise<void> {
  const fresh = await crRepo.getChangeRequest(id);
  if (!fresh) return;
  const now = new Date().toISOString();
  const proposed = Array.isArray(fresh.proposedChangesJson) ? fresh.proposedChangesJson as any[] : [];
  const entry = {
    type: 'partial_approval', approvedBy: reviewerId, approvedAt: now, approvalLevel: 'Approval step', comments: comment,
    overriddenFields: overrides.map((o) => ({
      field: o.field,
      originalNewValue: proposed.find((c) => (c.field ?? c.columnName) === o.field)?.newValue ?? null,
      approverNewValue: o.approverNewValue, modifiedBy: reviewerId, modifiedAt: now,
    })),
  };
  const history = Array.isArray(fresh.revisionHistory) ? fresh.revisionHistory as any[] : [];
  await crRepo.updateChangeRequest(id, { revisionHistory: [...history, entry] as any });
}

export async function approveChangeRequest(id: number, body: {
  comment: string;
  reviewerId?: string;
  role?: string;
  overriddenChanges?: Array<{ field: string; approverNewValue: string | string[] }>;
}, opts: { viaEngine?: boolean } = {}) {
  const { comment, reviewerId, role } = body;
  const overriddenChanges = body.overriddenChanges ?? (opts.viaEngine ? pendingEngineOverrides.get(id) : undefined);

  if (!comment) {
    throw new ValidationError('Comment is required for approval');
  }

  const existing = await crRepo.getChangeRequest(id);
  if (!existing) throw new NotFoundError('Change request not found');

  // Phase 0 / P0.3c (defect D3): a CR that is already decided cannot be approved again —
  // previously the zero-step (legacy) path re-finalised on every call (revision bump + re-apply).
  if (existing.status === 'approved' || existing.status === 'rejected') {
    throw new ConflictError(
      `Change request ${id} is already ${existing.status} (revision ${existing.revisionNumber ?? 0}); it cannot be approved again.`,
      { code: 'CR_ALREADY_DECIDED', status: existing.status, revisionNumber: existing.revisionNumber ?? 0 }
    );
  }

  await assertTargetApplicableOnThisInstance(existing.targetType, id);

  // Approver value changes are validated BEFORE the decision, so bad input is refused without deciding.
  if (overriddenChanges) {
    const job = existing.targetType === 'job' && existing.targetId ? await crRepo.getJob(existing.targetId) : undefined;
    const proposed = Array.isArray(existing.proposedChangesJson) ? existing.proposedChangesJson as any[] : [];
    for (const override of overriddenChanges) {
      if (override.field === 'officeReviewerRoleRuids') {
        if (!job || !proposed.some(change => change.field === override.field)) {
          throw new ValidationError('Office Reviewer override must target a proposed Job field');
        }
        override.approverNewValue = await validateReviewerSelection(override.approverNewValue, job.officeReviewerRoleRuids);
      } else if (override.field === 'officeReviewerRule') {
        override.approverNewValue = validateReviewerRule(override.approverNewValue);
      } else if (override.field === 'deactivationPermitRequired') {
        try {
          override.approverNewValue = parseJobDeactivationPermitRequired(override.approverNewValue) ?? '';
        } catch (e: any) {
          throw new ValidationError(e.message || 'Deactivation permit required must be "yes", "no", or empty');
        }
      } else if (typeof override.approverNewValue !== 'string') {
        throw new ValidationError('Scalar field overrides must be strings');
      }
    }
  }

  // Phase 2 / W3 — ENGINE-FIRST, after every safety check above. If the approval engine owns
  // a pending chain for this CR, the decision goes through it: the engine enforces
  // whose-turn/quorum (403/409), and on the terminal step its onDecision callback re-enters
  // this function — by then no pending engine request exists, so the legacy path below runs
  // and applies. A non-terminal step returns the CR unchanged (chain progress via the
  // engine status API). No engine request → legacy path exactly as before.
  {
    const gw = await import('../../approvals/engineGateway');
    const cls = await classifyChangeRequestScope(existing);
    if (cls.functionId) {
      if (overriddenChanges && !opts.viaEngine) pendingEngineOverrides.set(id, overriddenChanges);
      let decided;
      try {
        decided = await gw.maybeEngineDecide(cls.functionId, existing.cruuid, 'approve', reviewerId || 'reviewer', comment);
      } finally {
        if (!opts.viaEngine) pendingEngineOverrides.delete(id);
      }
      if (decided) {
        // A non-final step: keep this approver's value changes for the final apply.
        if (!opts.viaEngine && overriddenChanges?.length && decided.requestStatus === 'pending') {
          await recordStepOverrides(id, overriddenChanges, reviewerId || 'reviewer', comment);
        }
        return (await crRepo.getChangeRequest(id))!;
      }
      // 25-Sep-2026: no direct approval any more — only the engine's final decision applies.
      if (!opts.viaEngine) await gw.refuseDirectDecision(cls.functionId, cls.variableName ?? '');
      await supersedeLegacyCrSteps(id, 'approved');
    }
  }

  console.log(`[CR_SERVICE] Approving change request ${id}`, {
    id: existing?.id,
    targetType: existing?.targetType,
    targetId: existing?.targetId,
    proposedChangesCount: Array.isArray(existing?.proposedChangesJson) ? existing.proposedChangesJson.length : 0,
    overriddenFieldCount: overriddenChanges?.length ?? 0
  });

  const updated = await crRepo.approveChangeRequest(id, reviewerId || 'reviewer', comment, role, overriddenChanges);
  console.log(`[CR_SERVICE] Approval complete, status: ${updated.status}`);
  return updated;
}

export async function rejectChangeRequest(id: number, body: { comment: string; reviewerId?: string; role?: string }, opts: { viaEngine?: boolean } = {}) {
  const { comment, reviewerId, role } = body;

  if (!comment) {
    throw new ValidationError('Comment is required for rejection');
  }

  // Phase 0 / P0.3c (defect D3, same class): a decided CR cannot be decided again — observed on
  // the pilot: rejecting an already-approved CR answered 200.
  const existing = await crRepo.getChangeRequest(id);
  if (!existing) throw new NotFoundError('Change request not found');
  if (existing.status === 'approved' || existing.status === 'rejected') {
    throw new ConflictError(
      `Change request ${id} is already ${existing.status}; it cannot be rejected again.`,
      { code: 'CR_ALREADY_DECIDED', status: existing.status, revisionNumber: existing.revisionNumber ?? 0 }
    );
  }

  // Phase 2 / W3 — ENGINE-FIRST (same shape as approveChangeRequest above): a reject on the
  // active step returns the whole request; onDecision re-enters this function to apply.
  {
    const gw = await import('../../approvals/engineGateway');
    const cls = await classifyChangeRequestScope(existing);
    if (cls.functionId) {
      const decided = await gw.maybeEngineDecide(cls.functionId, existing.cruuid, 'reject', reviewerId || 'reviewer', comment);
      if (decided) return (await crRepo.getChangeRequest(id))!;
      if (!opts.viaEngine) await gw.refuseDirectDecision(cls.functionId, cls.variableName ?? '');
      await supersedeLegacyCrSteps(id, 'rejected');
    }
  }

  console.log('Rejecting change request:', id, 'with comment:', comment);
  const updated = await crRepo.rejectChangeRequest(id, reviewerId || 'reviewer', comment, role);
  console.log('Successfully rejected request:', updated);
  return updated;
}

/**
 * 25-Sep-2026 — a CR submitted before the old ticks were retired may still carry Pending
 * Level 1 / Level 2 step rows. The engine's final decision replaces them: mark them
 * Superseded so the storage finalise runs its zero-step branch (direct apply / reject).
 */
async function supersedeLegacyCrSteps(id: number, outcome: 'approved' | 'rejected'): Promise<void> {
  const steps = await crRepo.getChangeRequestApprovalSteps(id);
  for (const step of steps.filter((s) => s.status === 'Pending')) {
    await crRepo.updateChangeRequestApprovalStep(step.id, {
      status: 'Superseded',
      actionAt: new Date(),
      remarks: `Superseded — ${outcome} through the approval workflow`,
    });
  }
}

/**
 * 28-Sep-2026 (Sahil E6): the SENDER withdrew this change request — back to 'draft' so it can be
 * edited and sent again. Called by the approvals withdrawal service AFTER the engine request was
 * withdrawn (or when none was running). Old pending Level 1/2 rows are marked Superseded.
 */
export async function withdrawChangeRequest(id: number): Promise<void> {
  const cr = await crRepo.getChangeRequest(id);
  if (!cr) throw new NotFoundError('Change request not found');
  if (cr.status !== 'submitted') {
    throw new ConflictError(`Change request ${id} is ${cr.status}; only a submitted request can be withdrawn.`, { code: 'CR_NOT_SUBMITTED' });
  }
  await supersedeLegacyCrSteps(id, 'rejected');
  await crRepo.updateChangeRequest(id, { status: 'draft' });
}

/**
 * 29-Sep-2026 (Jeevan): the CR's approval process — who submitted / approved / rejected / withdrew,
 * and when, every attempt. Requests from before this change fall back to the CR's own fields
 * ("Not Recorded" where who or when was never captured).
 */
export async function getChangeRequestApprovalProcess(id: number) {
  const cr = await crRepo.getChangeRequest(id);
  if (!cr) throw new NotFoundError('Change request not found');
  const history = await import('../../approvals/approvalHistoryService');
  const legacy: import('../../approvals/approvalHistoryService').LegacyEvent[] = [];
  const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
  if (cr.submittedAt) legacy.push({ type: 'submitted', at: iso(cr.submittedAt), ...(await history.legacyUser(cr.requestedByUserId)) });
  if (cr.status === 'approved' || cr.status === 'rejected' || cr.status === 'returned') {
    legacy.push({ type: cr.status === 'approved' ? 'approved' : 'rejected', at: iso(cr.reviewedAt), ...(await history.legacyUser(cr.reviewedByUserId)) });
  }
  return history.approvalProcess('change-request', cr.cruuid, legacy);
}

/** The sender of a change request (the user who submitted it). */
export async function changeRequestSender(cruuid: string): Promise<{ id: number; sender: string | null; status: string; vesselId: string | null; functionId: string | null } | null> {
  const cr = await crRepo.getChangeRequestByUuid(cruuid);
  if (!cr) return null;
  const { functionId } = await classifyChangeRequestScope(cr);
  // QA round 2 (WD-01..06): requested_by_user_id holds the sender's DISPLAY NAME, so it never matched the
  // signed-in user's id and Withdraw stayed hidden. The sender is the user id of the latest 'submitted'
  // approval-history event (synced both ways) — no schema change.
  const { latestSubmitterUuid } = await import('../../approvals/approvalHistoryService');
  const sender = await latestSubmitterUuid('change-request', cr.cruuid);
  return { id: cr.id, sender, status: cr.status, vesselId: cr.vesselId ?? null, functionId };
}

// ── Approval Steps ──

export async function getApprovalSteps(changeRequestId: number) {
  const cr = await crRepo.getChangeRequest(changeRequestId);
  if (!cr) throw new NotFoundError('Change request not found');
  return crRepo.getChangeRequestApprovalSteps(changeRequestId);
}

// ── Rejection History ──

export async function getRejectionHistory(id: number) {
  const existing = await crRepo.getChangeRequest(id);
  if (!existing) {
    throw new NotFoundError('Change request not found');
  }

  const entityIds = Array.from(
    new Set([existing.cruuid, String(existing.id)].filter(Boolean) as string[])
  );

  const logs: any[] = [];
  for (const eid of entityIds) {
    const entries = await crRepo.getAuditLogsByEntity('change_request', eid);
    logs.push(...entries);
  }

  const rejections = logs
    .filter((entry: any) => entry.actionType === 'reject')
    .map((entry: any) => {
      const payload = entry.payload || {};
      return {
        rejectedAt: payload.rejectedAt || entry.timestamp,
        rejectedBy: entry.userId,
        rejectionComments: payload.rejectionComments ?? null,
      };
    })
    .sort((a, b) => {
      const ta = new Date(a.rejectedAt).getTime();
      const tb = new Date(b.rejectedAt).getTime();
      return tb - ta;
    });

  return rejections;
}

// ── Comments ──

export async function getComments(changeRequestId: number) {
  return crRepo.getChangeRequestComments(changeRequestId);
}

export async function createComment(changeRequestId: number, body: any) {
  const commentData = { ...body, changeRequestId };
  const validatedData = insertChangeRequestCommentSchema.parse(commentData);
  return crRepo.createChangeRequestComment(validatedData);
}

// ── Attachments ──

export async function getAttachments(changeRequestId: number) {
  return crRepo.getChangeRequestAttachments(changeRequestId);
}

export async function createAttachment(changeRequestId: number, body: any) {
  const attachmentData = { ...body, changeRequestId };
  const validatedData = insertChangeRequestAttachmentSchema.parse(attachmentData);
  return crRepo.createChangeRequestAttachment(validatedData);
}

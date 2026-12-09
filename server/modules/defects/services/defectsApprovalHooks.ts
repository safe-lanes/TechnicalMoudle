/**
 * DEFECTS × APPROVAL ENGINE — the B2(a) gate and its applies (03-Sep-2026).
 *
 * Defects has ONE live write path — the generic PATCH /defects/:id (Phase A finding) —
 * so the approval gate lives INSIDE that path: gateDefectUpdate() inspects the incoming
 * body against the stored row and routes approval-field writes engine-first. A raw PATCH
 * cannot bypass the gate because the PATCH *is* the gate.
 *
 * FALLBACK: since 25-Sep-2026 a shore EXTENSION with no usable chain is BLOCKED (see
 * assertExtensionApprovalReady); verification was already fail-closed — with ONE deliberate, product-approved
 * deviation (Ghazi, 03-Sep-2026): on SHIP instances extension entries are ALWAYS
 * submit-only ('Requested') and extension decisions are refused, chain or no chain. Ships
 * cannot ask the shore-only engine what is configured, and ship-side self-approval is the
 * exact behaviour the product owner asked to end. The ship UI hides the approve radios to
 * match (DefectFormWizard B5).
 *
 * CLOSURE (Part C1) is NOT on the engine: Master-only permission rule, enforced here
 * server-side (rank from the SAILERP-forwarded x-rank header — the platform's only
 * server-visible rank source; same trust level as the rest of Phase-0 auth).
 */
import { AppError } from '../../shared/errors';
import * as defectsRepo from '../repositories/defectsRepository';
import {
  DEFECTS_MODULE_ID, DEFECTS_EXTENSION_SCREEN, DEFECTS_REPEAT_EXTENSION_SCREEN,
  DEFECTS_VERIFICATION_SCREEN, DEFECT_CLASS_CRITICAL, DEFECT_CLASS_NORMAL,
  defectClassificationFactors, deciderIdentity, defectsApprovalCard, type DefectSubject,
} from '../approvalCard';
import {
  scopeFor, engineSubmitOutcome, maybeEngineSubmitScoped, activeWorkflowExistsScoped,
  maybeEngineDecideScoped, pendingEngineRequestScoped, pendingEngineRequestInScopes,
  approvalReadinessScoped,
} from '../../approvals/engineGateway';
import type { Scope } from '../../approval-engine';
import { currentActor } from '../../approvals/approvalHistoryService';

export interface DefectActor {
  userUuid?: string | null;
  rankName?: string | null;
  role?: string | null;
}

const extScope = () => scopeFor(DEFECTS_MODULE_ID, DEFECTS_EXTENSION_SCREEN);
const repeatExtScope = () => scopeFor(DEFECTS_MODULE_ID, DEFECTS_REPEAT_EXTENSION_SCREEN);
const verScope = () => scopeFor(DEFECTS_MODULE_ID, DEFECTS_VERIFICATION_SCREEN);
const extensionScopes = (): Scope[] => [extScope(), repeatExtScope()];

type ExtensionEntry = {
  id: string; existingTargetDate: string; newTargetDate: string; reasonForExtension: string;
  submitForApprovalTo: string; submitForApprovalToName: string;
  status: 'Requested' | 'Approved' | 'Rejected' | 'Withdrawn';
  approved?: boolean; approvalDate: string; approverComments: string;
  electronicConfirmation?: string; requestedAt: string;
  /** 28-Sep-2026 (E6): who asked — set by the SERVER from the verified actor on a new entry. */
  requestedByUserId?: string | null;
  /** Jeevan #6 (22-Oct-2026): who submitted — name + rank/position, set by the SERVER on a new entry. */
  requestedByName?: string | null;
  requestedByPosition?: string | null;
  withdrawnAt?: string;
};
const entriesHaveRequested = (entries: unknown): boolean =>
  Array.isArray(entries) && entries.some((entry: any) => entry?.status === 'Requested');

export interface DefectApprovalRouting {
  scope: Scope;
  classification: string;
  factors: {
    isCoC: boolean;
    isCriticalComponent: boolean;
    approvedExtensionCount: number;
    currentTargetDate: string | null;
    newTargetDate: string | null;
    extensionDays: number | null;
    longExtensionThreshold: number;
    exceedsThreshold: boolean;
  };
  activeWorkflowExists: boolean;
  fellBackFromRepeatScope: boolean;
}

export type ExtensionSubmissionStatus =
  | 'started' | 'already_pending' | 'no_workflow' | 'off' | 'error';

export type ExtensionSubmissionOutcome = {
  status: ExtensionSubmissionStatus;
  error?: string;
};

const calendarDayNumber = (value: string): number => {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const display = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value);
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const year = iso ? Number(iso[1]) : display ? Number(display[3]) : NaN;
  const month = iso ? Number(iso[2]) : display ? months.indexOf(display[2].toLowerCase()) + 1 : NaN;
  const day = iso ? Number(iso[3]) : display ? Number(display[1]) : NaN;
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) || month < 1) {
    throw new AppError(400, `Invalid date '${value}'; expected YYYY-MM-DD or DD-MMM-YYYY`);
  }
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new AppError(400, `Invalid calendar date '${value}'`);
  }
  return Math.floor(utc / 86_400_000);
};

/**
 * Production and diagnostic routing share this function. It is called only when a request
 * is about to be submitted; existing requests use their persisted apprv_requests scope.
 */
export async function resolveDefectApprovalRouting(
  duuid: string,
  action: 'extension' | 'verification',
  newTargetDate: string | null,
  actorUserId?: string | null,
  options: { auditFallback?: boolean } = {},
): Promise<DefectApprovalRouting> {
  const defect: any = await defectsRepo.getDefect(duuid);
  if (!defect) throw new AppError(404, `Defect ${duuid} not found`);
  const subjectRef: string = defect.duuid;
  const settings = await defectsRepo.getDefectApprovalSettings();
  const threshold = settings?.longExtensionDays ?? 90;
  const base = await defectClassificationFactors(subjectRef);
  const entries: any[] = Array.isArray(defect.targetDateExtensions) ? defect.targetDateExtensions : [];
  const approvedExtensionCount = entries.filter((entry) => (entry?.status ?? entry?.state) === 'Approved').length;
  const currentTargetDate = defect.targetCloseDate || null;
  let extensionDays: number | null = null;
  if (action === 'extension') {
    if (!currentTargetDate) throw new AppError(400, 'Current target date is required to route an extension');
    if (!newTargetDate) throw new AppError(400, 'newTargetDate is required when action=extension');
    extensionDays = calendarDayNumber(newTargetDate) - calendarDayNumber(currentTargetDate);
  }
  const exceedsThreshold = extensionDays !== null && extensionDays > threshold;
  const classification = base.isCoC || base.isCriticalComponent || exceedsThreshold
    ? DEFECT_CLASS_CRITICAL
    : DEFECT_CLASS_NORMAL;
  let scope = action === 'verification'
    ? verScope()
    : approvedExtensionCount > 0 ? repeatExtScope() : extScope();
  let activeWorkflowExists = await activeWorkflowExistsScoped(scope, classification);
  let fellBackFromRepeatScope = false;

  if (scope.screenId === DEFECTS_REPEAT_EXTENSION_SCREEN && !activeWorkflowExists) {
    fellBackFromRepeatScope = true;
    const reason = `No active ${DEFECTS_REPEAT_EXTENSION_SCREEN} workflow for classification '${classification}'; using ${DEFECTS_EXTENSION_SCREEN}`;
    console.warn(`[approvals] ${reason} (${subjectRef})`);
    if (options.auditFallback !== false) {
      await defectsRepo.createAuditLog({
        userId: actorUserId || 'system',
        entityType: 'defect_approval_routing',
        entityId: subjectRef,
        actionType: 'fallback',
        fieldName: 'scope',
        oldValue: DEFECTS_REPEAT_EXTENSION_SCREEN,
        newValue: DEFECTS_EXTENSION_SCREEN,
        source: 'system',
        payload: { reason, classification },
      });
    }
    scope = extScope();
    activeWorkflowExists = await activeWorkflowExistsScoped(scope, classification);
  }

  return {
    scope,
    classification,
    factors: {
      isCoC: base.isCoC,
      isCriticalComponent: base.isCriticalComponent,
      approvedExtensionCount,
      currentTargetDate,
      newTargetDate: action === 'extension' ? newTargetDate : null,
      extensionDays,
      longExtensionThreshold: threshold,
      exceedsThreshold,
    },
    activeWorkflowExists,
    fellBackFromRepeatScope,
  };
}

/**
 * 25-Sep-2026 (Ghazi): a Defects extension with NO usable chain is BLOCKED on shore with a
 * message — same rule as Technical. It replaces the legacy self-approve fallback for new
 * extension entries and for deciding a Requested entry that never got a chain. Ships are
 * unaffected (submit-only; the request waits on shore until a chain exists).
 */
async function assertExtensionApprovalReady(routing: DefectApprovalRouting): Promise<void> {
  const readiness = await approvalReadinessScoped(routing.scope, routing.classification);
  if (readiness === 'READY' || readiness === 'SHIP') return;
  const label = defectsApprovalCard.scopes.find((sc) => sc.screenId === routing.scope.screenId)?.label ?? routing.scope.screenId;
  const message = readiness === 'DISABLED'
    ? `Approval for "${label}" is switched off. Ask an administrator to enable it in Admin → Approval Workflow.`
    : readiness === 'OFF'
      ? 'The approval service is not available on this server. Contact your administrator.'
      : `No approval workflow is set up for "${label}" (${routing.classification}). Ask an administrator to set it up in Admin → Approval Workflow.`;
  throw new AppError(409, message, { code: 'EXTENSION_APPROVAL_NOT_SET_UP', readiness });
}

/** Part C1 closeout fields — writing/changing ANY of these is "performing closure". */
export const C1_FIELDS = [
  'confirmCompleted', 'dateCompleted', 'closedByName', 'closedByRank',
  'closedOutByName', 'closedOutByRank', 'closureComment', 'closedBy', 'closedOn', 'closureFiles',
] as const;

const EXTENSION_APPROVAL_OWNED_FIELDS = [
  'approved', 'approvalDate', 'approverComments', 'electronicConfirmation', 'requestedAt',
] as const;
const GOVERNED_REQUEST_FIELDS = [
  'id', 'newTargetDate', 'existingTargetDate', 'reasonForExtension',
  'submitForApprovalTo', 'submitForApprovalToName', 'requestedAt',
] as const;
const VERIFICATION_OWNED_FIELDS = ['dateVerified', 'verifiedByName', 'verifiedByOfficePosition', 'verifiedDate'] as const;
const CLOSURE_STATUSES = new Set(['closed', 'resolved', 'completed', 'cancelled']);
export const isClosingStatusTransition = (current: unknown, incoming: unknown): boolean =>
  typeof incoming === 'string'
  && CLOSURE_STATUSES.has(incoming.trim().toLowerCase())
  && (typeof current !== 'string' || current.trim().toLowerCase() !== incoming.trim().toLowerCase());

const hasInitialProtectedValue = (value: unknown): boolean => {
  if (value === true) return true;
  if (value === false || value === null || value === undefined || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === 'string' ? value.trim().length > 0 : true;
};

/** Reject crafted POST bodies that try to create an already-approved defect. */
export function assertDefectCreationApprovalStateAllowed(body: any): void {
  const extension = Array.isArray(body?.targetDateExtensions) && body.targetDateExtensions.length > 0;
  const verification = body?.verified === true
    || ['dateVerified', 'verifiedByName', 'verifiedByOfficePosition']
      .some((field) => hasInitialProtectedValue(body?.[field]));
  const closeout = C1_FIELDS.some((field) => hasInitialProtectedValue(body?.[field]));
  const status = typeof body?.status === 'string' && ['closed', 'resolved', 'completed', 'cancelled']
    .includes(body.status.trim().toLowerCase());
  if (extension || verification || closeout || status) {
    throw new AppError(409,
      'The defect must be created first; submit approval or closeout through an update.',
      { code: 'DEFECT_APPROVAL_STATE_REQUIRES_EXISTING' });
  }
}

/** Loose change detection: the wizard echoes the WHOLE form on every save, so unchanged
 *  fields (including '' vs null vs undefined vs false noise) must never trip a gate. */
const norm = (v: unknown): unknown => (v === undefined || v === null || v === '' ? null : v);
const changedValue = (incoming: unknown, current: unknown): boolean =>
  incoming !== undefined && JSON.stringify(norm(incoming)) !== JSON.stringify(norm(current));

// Rejection clears closureFiles to null; the wizard echoes that empty selection as [].
// Normalize only this field for change detection, never non-empty evidence or other arrays.
const emptyClosureSelection = (value: unknown): unknown =>
  Array.isArray(value) && value.length === 0 ? null : value;

const isShip = async (): Promise<boolean> => (await import('../../sync/syncRole')).isShipInstance();

/** Shared C1 guard for the legacy /close route as well as generic PATCH. */
export async function assertDefectCloseoutAllowed(current: any, actor: DefectActor): Promise<void> {
  if ((actor.rankName || '').trim() !== 'Master') {
    throw new AppError(403, 'Only the Master may perform defect closure (Part C1 Closeout).', { code: 'CLOSURE_MASTER_ONLY' });
  }
  const requested = Array.isArray(current.targetDateExtensions)
    && current.targetDateExtensions.some((entry: any) => entry?.status === 'Requested');
  // QA round 2 (DF-06): the vessel has no engine, so on board a 'Requested' entry IS the pending
  // extension (the Master closes on board). Ashore the engine request decides, as before.
  if (requested && ((await isShip()) || await pendingEngineRequestInScopes(extensionScopes(), current.duuid))) {
    throw new AppError(409, 'This defect has a pending extension approval; complete that approval before closing the defect.', { code: 'EXTENSION_PENDING_CLOSEOUT' });
  }
}

/**
 * The gate. Returns the (possibly rewritten) body to persist plus post-save submit work.
 * Throws AppError 403/409 where a write must be refused outright.
 */
export async function gateDefectUpdate(
  current: any, body: any, actor: DefectActor,
): Promise<{ body: any; postSave: Array<() => Promise<ExtensionSubmissionOutcome>> }> {
  const postSave: Array<() => Promise<ExtensionSubmissionOutcome>> = [];
  const out = { ...body };
  const duuid: string = current.duuid;
  const vesselId: string | null = current.vesselId ?? null;
  const onShip = await isShip();

  // ── Closure (Part C1) — Master-only permission rule (NOT the engine) ────────────
  const c1Changed = C1_FIELDS.some((f) => f === 'closureFiles'
    ? changedValue(emptyClosureSelection(out[f]), emptyClosureSelection(current[f]))
    : changedValue(out[f], current[f]))
    || isClosingStatusTransition(current.status, out.status);
  if (c1Changed && (actor.rankName || '').trim() !== 'Master') {
    throw new AppError(403, 'Only the Master may perform defect closure (Part C1 Closeout).', { code: 'CLOSURE_MASTER_ONLY' });
  }
  const verificationAttributionChanged = VERIFICATION_OWNED_FIELDS.some((field) =>
    changedValue(out[field], current[field]));
  if (verificationAttributionChanged && !changedValue(out.verified, current.verified)) {
    throw new AppError(409,
      'Verification attribution is approval-owned and may only be written by the verification workflow.',
      { code: 'VERIFICATION_STATE_PROTECTED' });
  }
  if (changedValue(out.verified, current.verified) && current.verified === true && out.verified === false) {
    throw new AppError(409,
      'A verified defect cannot be un-verified through a generic update.',
      { code: 'VERIFICATION_STATE_PROTECTED' });
  }
  // Preflight the effective extension state before *any* C1/C2 check, engine
  // operation, or persistence. This closes the atomic PATCH bypass where a
  // newly-created Approved/Rejected entry would otherwise be self-approved
  // alongside closeout/verification. Routing is cached for the extension pass.
  const preflightRouting = new Map<string, DefectApprovalRouting>();
  const currentExtensionEntries: ExtensionEntry[] = Array.isArray(current.targetDateExtensions)
    ? current.targetDateExtensions : [];
  let pendingExtensionRequest: any | null | undefined;
  const getPendingExtensionRequest = async (): Promise<any | null> => {
    if (pendingExtensionRequest === undefined) {
      pendingExtensionRequest = await pendingEngineRequestInScopes(extensionScopes(), duuid);
    }
    return pendingExtensionRequest;
  };
  let incomingGovernedExtension = false;
  let effectiveIncomingRequestedCount: number | null = null;
  if (Array.isArray(out.targetDateExtensions)) {
    const currentEntries = currentExtensionEntries;
    const currentById = new Map(currentEntries.map((entry) => [entry.id, entry]));
    effectiveIncomingRequestedCount = 0;
    for (const entry of out.targetDateExtensions as ExtensionEntry[]) {
      const previous = currentById.get(entry.id);
      let effectiveStatus = entry.status;
      if (!previous) {
        if (onShip) {
          effectiveStatus = 'Requested';
        } else {
          const routing = await resolveDefectApprovalRouting(
            duuid, 'extension', entry.newTargetDate, actor.userUuid, { auditFallback: false },
          );
          await assertExtensionApprovalReady(routing);
          preflightRouting.set(entry.id, routing);
          if (routing.activeWorkflowExists && entry.status !== 'Requested') {
            effectiveStatus = 'Requested';
          }
          if (routing.activeWorkflowExists && entry.status === 'Requested') {
            incomingGovernedExtension = true;
          } else if (routing.activeWorkflowExists && entry.status !== 'Requested') {
            incomingGovernedExtension = true;
          }
        }
      }
      if (effectiveStatus === 'Requested') {
        effectiveIncomingRequestedCount++;
        if (!previous && !onShip && preflightRouting.get(entry.id)?.activeWorkflowExists) {
          incomingGovernedExtension = true;
        }
      }
    }
  }
  // A pending request governs the oldest Requested entry. Do not let a PATCH
  // delete it (or replace it with an ambiguous/null-id entry) while retaining
  // the engine request. Later orphan Requested entries remain removable.
  if (!onShip && Array.isArray(out.targetDateExtensions) && currentExtensionEntries.length
    && await getPendingExtensionRequest()) {
    const governed = currentExtensionEntries.find((entry) => entry.status === 'Requested');
    if (governed) {
      const governedId = governed.id;
      const incoming = out.targetDateExtensions.find((entry: ExtensionEntry) =>
        governedId != null && entry?.id != null && entry.id === governedId);
      const authorizedDecision = incoming
        && governedId != null
        && governed.status === 'Requested'
        && (incoming.status === 'Approved' || incoming.status === 'Rejected');
      if (!incoming || (incoming.status !== 'Requested' && !authorizedDecision)) {
        throw new AppError(409,
          'The governed extension approval entry cannot be removed or replaced while its approval is pending.',
          { code: 'EXTENSION_GOVERNED_ENTRY_PROTECTED' });
      }
      if (!authorizedDecision) {
        const firstEffectiveRequested = out.targetDateExtensions.find((entry: ExtensionEntry) => {
          if (entry.status === 'Requested') return true;
          const routing = preflightRouting.get(entry.id);
          return !currentExtensionEntries.some((existing) => existing.id === entry.id)
            && routing?.activeWorkflowExists === true
            && (entry.status === 'Approved' || entry.status === 'Rejected');
        });
        if (firstEffectiveRequested?.id !== governedId) {
          throw new AppError(409,
            'The governed extension approval entry must remain first while its approval is pending.',
            { code: 'EXTENSION_GOVERNED_ENTRY_PROTECTED' });
        }
        if (GOVERNED_REQUEST_FIELDS.some((field) =>
          changedValue(incoming[field], governed[field]))) {
          throw new AppError(409,
            'The governed extension request cannot be changed while its approval is pending.',
            { code: 'EXTENSION_GOVERNED_ENTRY_PROTECTED' });
        }
      }
    }
  }
  // QA round 2 (DF-06): on board, a Requested extension (already saved, or in this same save) blocks C1.
  const shipExtensionPending = onShip
    && (entriesHaveRequested(current.targetDateExtensions) || entriesHaveRequested(out.targetDateExtensions));
  if (c1Changed && (shipExtensionPending || (!onShip && (incomingGovernedExtension
    || (entriesHaveRequested(current.targetDateExtensions) && await getPendingExtensionRequest()))))) {
    throw new AppError(409,
      'This defect has a pending extension approval; complete that approval before changing closeout fields.',
      { code: 'EXTENSION_PENDING_CLOSEOUT' });
  }
  if (c1Changed && out.confirmCompleted === true && current.confirmCompleted !== true) {
    if (incomingGovernedExtension) {
      throw new AppError(409, 'This defect has a pending extension approval; complete that approval before closing the defect.', { code: 'EXTENSION_PENDING_CLOSEOUT' });
    }
    await assertDefectCloseoutAllowed(current, actor);
  }

  // ── Verification (Part C2) — engine-governed when a chain is configured ─────────
  if (changedValue(out.verified, current.verified)) {
    const wantVerified = out.verified === true;
    // C2 cannot be completed or reversed while an extension approval is in flight.
    // Deliberately check the engine request, not the Requested JSON status: orphaned
    // Requested entries are non-blocking and are handled by the arrival sweep.
    const hasRequestedExtension = entriesHaveRequested(current.targetDateExtensions);
    if (!onShip && hasRequestedExtension && await getPendingExtensionRequest()) {
      throw new AppError(409, 'This defect has a pending extension approval; complete that approval before verifying the defect.', { code: 'EXTENSION_PENDING_VERIFICATION' });
    }
    if (!onShip && incomingGovernedExtension && wantVerified) {
      throw new AppError(409, 'This defect has a pending extension approval; complete that approval before verifying the defect.', { code: 'EXTENSION_PENDING_VERIFICATION' });
    }
    const subject: DefectSubject = { kind: 'defect-verification', duuid };
    if (wantVerified && !onShip) {
      const stripVerifyFields = () => {
        delete out.verified; delete out.dateVerified; delete out.verifiedByName; delete out.verifiedByOfficePosition;
      };
      const pending = await pendingEngineRequestScoped(verScope(), duuid);
      if (pending) {
        // Approver's Verify click = the decision. Engine refuses non-approvers (403).
        const decided = await maybeEngineDecideScoped(verScope(), duuid, 'approve', actor.userUuid || 'anonymous', out.approverComments ?? null);
        if (!decided) throw new AppError(409, 'The pending verification request changed; refresh and try again.', { code: 'APPROVAL_REQUEST_CHANGED' });
        stripVerifyFields(); // onDecision already wrote the verified fields (synced path)
      } else {
        // Verification is fail-closed on shore: unlike legacy extension writes,
        // a new verification cannot silently self-approve when the engine is
        // unavailable or no active chain is configured.
        const routing = await resolveDefectApprovalRouting(duuid, 'verification', null, actor.userUuid, { auditFallback: false });
        if (!routing.activeWorkflowExists) {
          throw new AppError(409,
            `Verification approval workflow is unavailable for scope '${routing.scope.screenId}' and classification '${routing.classification}'. Contact an administrator.`,
            { code: 'VERIFICATION_WORKFLOW_UNAVAILABLE' });
        }
        const outcome = await engineSubmitOutcome(verScope(), duuid, subject, vesselId, actor.userUuid);
        if (outcome === 'OFF' || outcome === 'ERROR' || outcome === 'NO_WORKFLOW' || outcome === 'DISABLED') {
          throw new AppError(409,
            `Verification approval workflow is unavailable for scope '${routing.scope.screenId}' and classification '${routing.classification}'. Contact an administrator.`,
            { code: 'VERIFICATION_WORKFLOW_UNAVAILABLE' });
        }
        if (outcome === 'STARTED' || outcome === 'ALREADY_PENDING') {
          // One-click for an authorised approver: decide the fresh chain immediately.
          try {
            const decided = await maybeEngineDecideScoped(verScope(), duuid, 'approve', actor.userUuid || 'anonymous', out.approverComments ?? null);
            if (!decided) throw new AppError(409, 'The pending verification request changed; refresh and try again.', { code: 'APPROVAL_REQUEST_CHANGED' });
            stripVerifyFields();
          } catch (e: any) {
            if (e?.statusCode === 403) {
              stripVerifyFields();
              throw new AppError(409, 'Verification is now pending approval — an authorised approver must verify this defect.', { code: 'VERIFICATION_PENDING' });
            }
            throw e;
          }
        }
        // OFF / NO_WORKFLOW / DISABLED / ERROR → legacy passthrough (byte-identical)
      }
    } else if (!wantVerified && !onShip) {
      const pending = await pendingEngineRequestScoped(verScope(), duuid);
      if (pending) throw new AppError(409, 'A verification approval is pending for this defect — it cannot be un-verified now.', { code: 'VERIFICATION_PENDING' });
      // no pending → legacy un-verify passes through
    }
    // ship: engine not mounted — legacy passthrough (client gate unchanged)
  }

  // ── Extension (Part B5) — engine-governed when a chain is configured ────────────
  if (Array.isArray(out.targetDateExtensions)) {
    const currentEntries: ExtensionEntry[] = currentExtensionEntries;
    const currentRequestedCount = currentEntries.filter((entry) => entry.status === 'Requested').length;
    const currentById = new Map(currentEntries.map((e) => [e.id, e]));
    const entries: ExtensionEntry[] = out.targetDateExtensions.map((e: ExtensionEntry) => ({ ...e }));
    let decisionApplied = false;
    const incomingRequestedCount = effectiveIncomingRequestedCount
      ?? entries.filter((entry) => entry.status === 'Requested').length;
    // Transition guard: unchanged/reduced invalid historical states remain editable,
    // but any transition which increases Requested entries beyond one is refused.
    if (incomingRequestedCount > 1 && incomingRequestedCount > currentRequestedCount) {
      throw new AppError(409, 'Only one extension approval may be pending for a defect.', { code: 'EXTENSION_DUPLICATE_REQUESTED' });
    }

    const downgradeToRequested = (e: ExtensionEntry) => {
      e.status = 'Requested';
      delete e.approved; e.approvalDate = ''; e.approverComments = e.approverComments || '';
      delete e.electronicConfirmation;
      // The wizard advances targetCloseDate/isDeferred client-side on approve — a
      // downgraded (now pending) request must not carry that side effect.
      delete out.targetCloseDate; delete out.isDeferred;
    };

    for (const e of entries) {
      const cur = currentById.get(e.id);
      if (!cur) {
        // NEW entry — 28-Sep-2026 (E6): record the requester from the verified actor (never the
        // browser's value), so only that user can later withdraw it.
        e.requestedByUserId = actor.userUuid ?? null;
        // Jeevan #6: "Submitted by <name> (<rank/position>)" — travels with the defect by sync.
        const who = await currentActor().catch(() => null);
        e.requestedByName = who?.name ?? null;
        e.requestedByPosition = who?.position ?? null;
        if (onShip) {
          if (e.status !== 'Requested' || e.approved !== undefined) downgradeToRequested(e); // ship = submit-only (approved deviation)
          continue; // engine is shore-only; the arrival sweep submits after sync
        }
        if (e.status === 'Requested') {
          const routing = preflightRouting.get(e.id)
            ?? await resolveDefectApprovalRouting(duuid, 'extension', e.newTargetDate, actor.userUuid);
          const subject: DefectSubject = {
            kind: 'defect-extension', duuid, extensionId: e.id, classification: routing.classification,
          };
          postSave.push(async () => {
            const outcome = await engineSubmitOutcome(routing.scope, duuid, subject, vesselId, actor.userUuid);
            const status: ExtensionSubmissionStatus = outcome === 'STARTED' ? 'started'
              : outcome === 'ALREADY_PENDING' ? 'already_pending'
                : outcome === 'NO_WORKFLOW' || outcome === 'DISABLED' ? 'no_workflow'
                  : outcome === 'OFF' ? 'off' : 'error';
            return status === 'error'
              ? { status, error: 'The extension was saved, but approval submission failed. Contact an administrator.' }
              : { status };
          });
        } else {
          // Created-and-self-approved in one save. Chain configured → force submit-only.
          const routing = preflightRouting.get(e.id)
            ?? await resolveDefectApprovalRouting(duuid, 'extension', e.newTargetDate, actor.userUuid);
          const subject: DefectSubject = {
            kind: 'defect-extension', duuid, extensionId: e.id, classification: routing.classification,
          };
          const outcome = await engineSubmitOutcome(routing.scope, duuid, subject, vesselId, actor.userUuid);
          if (routing.activeWorkflowExists
            && outcome !== 'STARTED' && outcome !== 'ALREADY_PENDING') {
            throw new AppError(409,
              'The extension approval workflow is active but unavailable; the terminal decision was not saved. Try again or contact an administrator.',
              { code: 'EXTENSION_WORKFLOW_UNAVAILABLE' });
          }
          if (outcome === 'STARTED' || outcome === 'ALREADY_PENDING') downgradeToRequested(e);
          // fallback outcomes → legacy self-approve passes through byte-identically
        }
        continue;
      }
      // E6: the requester / withdrawal stamps are server-owned — keep the stored values whatever the browser sent.
      e.requestedByUserId = cur.requestedByUserId;
      e.requestedByName = cur.requestedByName;
      e.requestedByPosition = cur.requestedByPosition;
      e.withdrawnAt = cur.withdrawnAt;
      if (e.requestedByUserId === undefined) delete e.requestedByUserId;
      if (e.requestedByName === undefined) delete e.requestedByName;
      if (e.requestedByPosition === undefined) delete e.requestedByPosition;
      if (e.withdrawnAt === undefined) delete e.withdrawnAt;
      const isDecision = cur.status === 'Requested' && (e.status === 'Approved' || e.status === 'Rejected');
      if (e.status !== undefined && e.status !== cur.status && !isDecision) {
        throw new AppError(409,
          'Extension approval status is protected; decisions must be made through the approval workflow.',
          { code: 'EXTENSION_APPROVAL_STATE_PROTECTED' });
      }
      if (!isDecision && EXTENSION_APPROVAL_OWNED_FIELDS.some((field) =>
        changedValue(e[field], cur[field]))) {
        throw new AppError(409,
          'Extension approval attribution is protected and may only be written by the approval workflow.',
          { code: 'EXTENSION_APPROVAL_STATE_PROTECTED' });
      }
      if (!isDecision) continue; // non-status edits pass through

      if (onShip) throw new AppError(403, 'Extension approvals are decided ashore.', { code: 'EXTENSION_DECIDED_ASHORE' });
      const governedEntry = currentEntries.find((entry) => entry.status === 'Requested');
      if (governedEntry?.id !== e.id) {
        throw new AppError(409, 'This extension is not the pending approval entry; refresh and decide the oldest pending extension.', { code: 'APPROVAL_REQUEST_CHANGED' });
      }

      const decideAs = e.status === 'Approved' ? 'approve' as const : 'reject' as const;
      const existing = await getPendingExtensionRequest();
      if (existing) {
        // Use the request's persisted scope. Never recompute from the now-mutable extension count.
        const decided = await maybeEngineDecideScoped(existing.scope, duuid, decideAs, actor.userUuid || 'anonymous', e.approverComments ?? null);
        if (!decided) throw new AppError(409, 'The pending extension request changed; refresh and try again.', { code: 'APPROVAL_REQUEST_CHANGED' });
        decisionApplied = true; // onDecision wrote the entry + side effects
      } else {
        const routing = await resolveDefectApprovalRouting(duuid, 'extension', e.newTargetDate, actor.userUuid);
        await assertExtensionApprovalReady(routing);
        const subject: DefectSubject = {
          kind: 'defect-extension', duuid, extensionId: e.id, classification: routing.classification,
        };
        const outcome = await engineSubmitOutcome(routing.scope, duuid, subject, vesselId, actor.userUuid);
        if (routing.activeWorkflowExists
          && outcome !== 'STARTED' && outcome !== 'ALREADY_PENDING') {
          throw new AppError(409,
            'The extension approval workflow is active but unavailable; the terminal decision was not saved. Try again or contact an administrator.',
            { code: 'EXTENSION_WORKFLOW_UNAVAILABLE' });
        }
        if (outcome === 'STARTED' || outcome === 'ALREADY_PENDING') {
          try {
            const decided = await maybeEngineDecideScoped(routing.scope, duuid, decideAs, actor.userUuid || 'anonymous', e.approverComments ?? null);
            if (!decided) throw new AppError(409, 'The pending extension request changed; refresh and try again.', { code: 'APPROVAL_REQUEST_CHANGED' });
            decisionApplied = true;
          } catch (err: any) {
            if (err?.statusCode === 403) {
              downgradeToRequested(e);
              throw new AppError(409, 'Extension submitted for approval — an authorised approver must decide it.', { code: 'EXTENSION_PENDING' });
            }
            throw err;
          }
        }
        // fallback outcomes → legacy self-approve passes through byte-identically
      }
    }

    if (decisionApplied) {
      // onDecision persisted the authoritative entry state (and targetCloseDate/isDeferred
      // on approval) through the synced repo path — the stale client copy must not
      // overwrite it. Refresh from the row as it stands now.
      const fresh = await defectsRepo.getDefect(duuid);
      out.targetDateExtensions = fresh?.targetDateExtensions ?? entries;
      delete out.targetCloseDate; delete out.isDeferred;
    } else {
      out.targetDateExtensions = entries;
    }
  }

  return { body: out, postSave };
}

/** Post-save trigger: C1 closeout just completed (confirmCompleted flipped true) on shore
 *  → raise the verification chain. NO_WORKFLOW → nothing (B7: unconfigured = legacy). */
export async function afterDefectUpdate(previous: any, updated: any, actor: DefectActor): Promise<void> {
  if (await isShip()) return; // shore-only; ship closures reach the chain via the arrival sweep
  if (updated.confirmCompleted === true && previous.confirmCompleted !== true && updated.verified !== true) {
    const subject: DefectSubject = { kind: 'defect-verification', duuid: updated.duuid };
    await maybeEngineSubmitScoped(verScope(), updated.duuid, subject, updated.vesselId ?? null, actor.userUuid);
  }
}

// ── onDecision applies (idempotent; writes via the repo → field-logged → synced) ────────

export async function applyExtensionDecision(duuid: string, approve: boolean, remarks: string, decidedBy: string): Promise<void> {
  const defect: any = await defectsRepo.getDefect(duuid);
  if (!defect) throw new AppError(404, `[approvals] defect ${duuid} not found for extension decision`);
  const entries: ExtensionEntry[] = Array.isArray(defect.targetDateExtensions) ? [...defect.targetDateExtensions] : [];
  // FIFO: the chain governs the OLDEST still-Requested entry (one pending chain per scope).
  const idx = entries.findIndex((e) => e.status === 'Requested');
  if (idx === -1) {
    console.log(`[approvals] defects extension onDecision no-op (no Requested entry) for ${duuid}`);
    return; // idempotent replay / entry withdrawn
  }
  const who = await deciderIdentity(decidedBy);
  const today = new Date().toISOString().split('T')[0];
  const entry = { ...entries[idx] };
  entry.status = approve ? 'Approved' : 'Rejected';
  entry.approved = approve;
  entry.approvalDate = today;
  entry.approverComments = remarks;
  entry.electronicConfirmation = `${approve ? 'Approved' : 'Rejected'} via approval workflow by ${who.name} on ${today}`;
  entries[idx] = entry;
  const update: any = { targetDateExtensions: entries };
  if (approve && entry.newTargetDate) {
    // Mirror of the legacy client-side apply (DefectFormWizard: approve advanced the target date).
    update.targetCloseDate = entry.newTargetDate;
    update.isDeferred = true;
  }
  await defectsRepo.updateDefect(defect.id, update);
  console.log(`[approvals] defect ${defect.id} extension ${entry.id} ${entry.status} by ${who.name}`);
}

export async function applyVerificationDecision(
  duuid: string,
  approve: boolean,
  remarks: string,
  decidedBy: string,
  approvalRequestUuid: string,
): Promise<void> {
  const defect: any = await defectsRepo.getDefect(duuid);
  if (!defect) throw new AppError(404, `[approvals] defect ${duuid} not found for verification decision`);
  if (!approve) {
    const who = await deciderIdentity(decidedBy);
    try {
      const result = await defectsRepo.reopenDefectAfterVerificationReturn({
        defectDuuid: defect.duuid,
        approvalRequestUuid,
        rejectedByUserUuid: decidedBy,
        rejectedByName: who.name,
        rejectedByPosition: who.roleLabel,
        rejectionReason: remarks,
      });
      console.log(
        `[approvals] defect ${defect.id} verification RETURNED; closure attempt ${result.history.attemptNumber} preserved`
        + (result.alreadyApplied ? ' (idempotent replay)' : ''),
      );
    } catch (error: any) {
      // The engine request is already terminal. Record the split state outside
      // the failed Defects transaction, then rethrow so the existing
      // committed-decision callbackError warning reaches the user.
      try {
        await defectsRepo.createAuditLog({
          userId: decidedBy,
          vesselCode: defect.vesselId ?? null,
          entityType: 'defect_verification_reopen',
          entityId: defect.duuid,
          actionType: 'error',
          fieldName: 'verification',
          oldValue: 'returned',
          newValue: defect.status,
          source: 'system',
          payload: {
            approvalRequestUuid,
            defectId: defect.id,
            defectDuuid: defect.duuid,
            reason: remarks,
            reopenError: error?.message || String(error),
            actorLabel: who.name,
            actorRole: who.roleLabel,
          },
        });
      } catch (auditError) {
        console.error(
          `[approvals] CRITICAL: failed to audit verification split state for defect ${defect.id}, request ${approvalRequestUuid}`,
          auditError,
        );
      }
      throw error;
    }
    return;
  }
  if (defect.verified === true) {
    console.log(`[approvals] defects verification onDecision no-op (already verified) for ${duuid}`);
    return; // idempotent replay
  }
  const who = await deciderIdentity(decidedBy);
  await defectsRepo.updateDefect(defect.id, {
    verified: true,
    dateVerified: new Date().toISOString().split('T')[0],
    verifiedByName: who.name,
    verifiedByOfficePosition: who.roleLabel,
  });
  console.log(`[approvals] defect ${defect.id} VERIFIED via approval workflow by ${who.name}`);
}

// ── Arrival sweep leg (called from approvalArrivalSweep per vessel, shore post-sync) ────

export async function sweepDefectsForApproval(vesselId: string): Promise<number> {
  const { getPostgresClient } = await import('../../../postgresClient');
  const { getCurrentTenantContext } = await import('../../../utils/asyncLocalStorage');
  const ctx = getCurrentTenantContext();
  const db = ctx ? ctx.db : getPostgresClient().db;
  const { defects } = await import('@shared/schema');
  const { and, eq, or, isNull, sql } = await import('drizzle-orm');
  let submitted = 0;

  const rows: any[] = await db.select({
    duuid: defects.duuid, vesselId: defects.vesselId,
    targetDateExtensions: defects.targetDateExtensions,
    confirmCompleted: defects.confirmCompleted, verified: defects.verified,
  }).from(defects).where(and(
    eq(defects.vesselId, vesselId),
    or(eq(defects.isDeleted, false), isNull(defects.isDeleted)),
    sql`(
      ${defects.targetDateExtensions}::jsonb @> '[{"status":"Requested"}]'::jsonb
      OR (${defects.confirmCompleted} IS TRUE AND ${defects.verified} IS NOT TRUE)
    )`,
  ));

  // 10-Dec-2026 (Suman, dev): each defect is handled on its own. Before, one defect that could not be routed
  // (for example a Requested extension on a defect without a target date) threw out of this loop, and no other
  // defect of the vessel got its approval started, at every sync. Such a defect is now skipped and logged.
  let skipped = 0;
  for (const d of rows) {
    const hasRequested = Array.isArray(d.targetDateExtensions) && d.targetDateExtensions.some((e: any) => e?.status === 'Requested');
    if (hasRequested) {
      try {
        const extension = d.targetDateExtensions.find((e: any) => e?.status === 'Requested');
        const routing = await resolveDefectApprovalRouting(d.duuid, 'extension', extension?.newTargetDate ?? null, null);
        const subject: DefectSubject = {
          kind: 'defect-extension',
          duuid: d.duuid,
          extensionId: extension?.id,
          classification: routing.classification,
        };
        const requuid = await maybeEngineSubmitScoped(routing.scope, d.duuid, subject, d.vesselId, null);
        if (requuid) submitted++;
      } catch (e) {
        skipped++;
        console.warn(`[approvals] defects arrival sweep: extension of defect ${d.duuid} skipped (${(e as Error)?.message ?? e}); the other defects continue`);
      }
    }
    if (d.confirmCompleted === true && d.verified !== true) {
      try {
        const requuid = await maybeEngineSubmitScoped(verScope(), d.duuid, { kind: 'defect-verification', duuid: d.duuid } as DefectSubject, d.vesselId, null);
        if (requuid) submitted++;
      } catch (e) {
        skipped++;
        console.warn(`[approvals] defects arrival sweep: verification of defect ${d.duuid} skipped (${(e as Error)?.message ?? e}); the other defects continue`);
      }
    }
  }
  if (skipped > 0) console.warn(`[approvals] defects arrival sweep vessel ${vesselId}: ${skipped} defect action(s) skipped, ${submitted} chain(s) started`);
  return submitted;
}

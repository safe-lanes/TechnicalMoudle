import {
  getApprovedEndTime,
  hasLateCancellation,
  isWorkOrderSubmittedForPermitQuestions,
  normalizeDeactivationPermitConfig,
  permitCanEditContents,
  permitGate,
  permitRequirement,
  permitStatus,
  permitStatusLabel,
  waiverStatus,
  waiverStatusLabel,
  type ChecklistAnswerValue,
  type PermitChecklistAnswer,
  type PermitContents,
  type PermitDocumentRef,
  type PermitGateResult,
  type PermitStatus,
} from '@shared/deactivationPermit';
import type { DeactivationPermit, DeactivationPermitChecklistItem, WorkOrder } from '@shared/schema';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';
import { formsAreEditableHere } from '../../form-library/services/workOrderFormService';
import { getBatch } from '../../work-orders/services/workOrderBatchService';
import {
  computeDocumentSha256,
  deleteDocument,
  listPermitDocuments,
  uploadDocument,
} from '../../work-orders/services/woDocumentService';
import {
  DEACTIVATION_APPROVAL_SCREEN,
  DEACTIVATION_PERMIT_SCREENS,
  DEACTIVATION_WAIVER_SCREEN,
} from '../../approvals/jobOfficeReviewers';
import * as settingsRepo from '../repositories/deactivationPermitSettingsRepository';
import * as repo from '../repositories/deactivationPermitRepository';
import * as approvalService from './deactivationPermitApprovalService';

export interface PermitActor {
  userUuid: string | null;
  name: string | null;
  position: string | null;
  role: string;
  userType?: string | null;
  vesselId?: string | null;
}

const isMaster = (actor: PermitActor): boolean =>
  /^master$/i.test(String(actor.position ?? '').trim());

const isChiefEngineer = (actor: PermitActor): boolean =>
  /^chief\s*engineer$/i.test(String(actor.position ?? '').trim()) || /^ce$/i.test(String(actor.position ?? '').trim());

/** Same vessel-user check as workOrderFormService.ts `isShipUser` / `assertVesselAccess`. */
function isShipUser(actor: PermitActor): boolean {
  return actor.userType === 'Ship' || actor.role === 'Ship' || actor.role === 'Vessel';
}

export function assertVesselAccess(actor: PermitActor, vesselId: string): void {
  if (isShipUser(actor) && actor.vesselId && actor.vesselId !== vesselId) {
    throw new ForbiddenError('Cannot access deactivation permits of another vessel.');
  }
}

const MAX_FILES_PER_PERMIT_OR_WAIVER = 5;

async function requireFeatureEnabled() {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (!settings.enabled) {
    throw new ForbiddenError('Critical Equipment Deactivation Permit is switched off.');
  }
  return settings;
}

async function assertEditableHere(vesselId: string) {
  if (!(await formsAreEditableHere(vesselId))) {
    throw new ForbiddenError('This permit is worked on the other side and is read-only here.');
  }
}

async function resolveOriginWorkOrderId(permitUuid: string): Promise<string> {
  const links = await repo.findActiveLinksForPermit(permitUuid);
  const origin = links.find((l) => l.isOrigin) ?? links[0];
  if (!origin) throw new NotFoundError('No work order is linked to this permit.');
  return origin.workOrderId;
}

async function computeCurrentPermitStatus(permit: DeactivationPermit): Promise<{
  status: PermitStatus;
  submissions: Awaited<ReturnType<typeof repo.findSubmissionsForPermit>>;
  officeActions: Awaited<ReturnType<typeof repo.findOfficeActionsForPermit>>;
  onShip: boolean;
}> {
  const [submissions, officeActions, onShip] = await Promise.all([
    repo.findSubmissionsForPermit(permit.dpuuid),
    repo.findOfficeActionsForPermit(permit.dpuuid),
    isShipInstance(),
  ]);

  let hasRunningRequest = false;
  if (!onShip) {
    const latestPermitSub = [...submissions]
      .filter((s) => s.kind === 'permit')
      .sort((a, b) => a.submissionNo - b.submissionNo)
      .pop();
    if (latestPermitSub) {
      const { isApprovalEngineAvailable, approvalRequestsInScopes, scopeFor } = await import('../../approvals/engineGateway');
      if (isApprovalEngineAvailable()) {
        const reqs = await approvalRequestsInScopes(
          DEACTIVATION_PERMIT_SCREENS.map((s) => scopeFor('technical', s)),
          latestPermitSub.dpsuuid,
        );
        hasRunningRequest = reqs.some((r) => r.status === 'pending');
      }
    }
  }

  const status = permitStatus({
    permit,
    submissions,
    officeActions,
    side: onShip ? 'ship' : 'shore',
    hasRunningRequest,
  });
  return { status, submissions, officeActions, onShip };
}

/**
 * Build a server-authoritative checklist from active Admin checklist items,
 * keeping valid answers from existing/client input, adding newly active lines as null,
 * and dropping lines that were switched off.
 */
function buildAuthoritativeChecklist(
  activeItems: DeactivationPermitChecklistItem[],
  incoming?: Array<{ itemUuid?: unknown; answer?: unknown }>,
  existing?: PermitChecklistAnswer[],
): PermitChecklistAnswer[] {
  const answerMap = new Map<string, ChecklistAnswerValue | null>();
  if (Array.isArray(existing)) {
    for (const c of existing) {
      if (c && typeof c.itemUuid === 'string') {
        answerMap.set(c.itemUuid, c.answer === 'yes' || c.answer === 'no' || c.answer === 'na' ? c.answer : null);
      }
    }
  }
  if (Array.isArray(incoming)) {
    for (const c of incoming) {
      if (!c || typeof c.itemUuid !== 'string') continue;
      if (c.answer === 'yes' || c.answer === 'no' || c.answer === 'na') {
        answerMap.set(c.itemUuid, c.answer);
      } else if (c.answer === null || c.answer === undefined || c.answer === '') {
        answerMap.set(c.itemUuid, null);
      }
    }
  }
  return activeItems.map((item) => ({
    itemUuid: item.dpcuuid,
    itemText: item.itemText,
    answer: answerMap.get(item.dpcuuid) ?? null,
  }));
}

/**
 * Allowlist only known PermitContents keys from client input; never allow client to touch
 * server-owned fields like documentIds or extensionDraft, and ignore unknown keys.
 */
function sanitizeDraftContents(
  prev: PermitContents,
  incoming: Record<string, unknown> | undefined,
  activeItems: DeactivationPermitChecklistItem[],
): PermitContents {
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  const strOrPrev = (key: keyof PermitContents): string => {
    if (Object.prototype.hasOwnProperty.call(src, key)) {
      const v = src[key];
      return typeof v === 'string' ? v : '';
    }
    const existing = prev[key];
    return typeof existing === 'string' ? existing : '';
  };

  let vesselLocation = prev.vesselLocation ?? null;
  if (Object.prototype.hasOwnProperty.call(src, 'vesselLocation')) {
    const v = src.vesselLocation;
    vesselLocation = v === 'at_sea' || v === 'in_port' ? v : null;
  }

  const incomingChecklist = Array.isArray(src.checklist)
    ? (src.checklist as Array<{ itemUuid?: unknown; answer?: unknown }>)
    : undefined;

  return {
    place: strOrPrev('place'),
    vesselLocation,
    checklist: buildAuthoritativeChecklist(activeItems, incomingChecklist, prev.checklist),
    reasonForShutdown: strOrPrev('reasonForShutdown'),
    worstCaseScenario: strOrPrev('worstCaseScenario'),
    alternativeBackupEquipment: strOrPrev('alternativeBackupEquipment'),
    recoveryAndMitigatingActions: strOrPrev('recoveryAndMitigatingActions'),
    requiredSparesAndToolsOnBoard: strOrPrev('requiredSparesAndToolsOnBoard'),
    changeToOperatingProcedure: strOrPrev('changeToOperatingProcedure'),
    additionalSafetyProcedures: strOrPrev('additionalSafetyProcedures'),
    documentIds: Array.isArray(prev.documentIds) ? prev.documentIds : [],
    ...(prev.extensionDraft !== undefined ? { extensionDraft: prev.extensionDraft } : {}),
  };
}

/**
 * Used by workOrderBatchService to prevent batching any Work Order that needs a permit
 * or already has an open permit or waiver.
 */
export async function batchBlockReasonForDeactivationPermit(wo: WorkOrder): Promise<string | null> {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (settings.enabled) {
    const req = permitRequirement(
      {
        deactivationPermitConfig: wo.deactivationPermitConfig,
        workOrderType: wo.workOrderType ?? null,
        takesOutOfService: wo.takesOutOfService ?? null,
        estimatedOutOfServiceHours: wo.estimatedOutOfServiceHours ?? null,
      },
      { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
    );
    if (req === 'required') {
      return `Work order ${wo.workOrderNo ?? ''} requires a Critical Equipment Deactivation Permit and cannot be put into a batch.`;
    }
  }
  const openPermit = await repo.findOpenPermitForWorkOrder(wo.wouuid);
  if (openPermit) {
    return `Work order ${wo.workOrderNo ?? ''} has deactivation permit ${openPermit.permitNo} and cannot be put into a batch.`;
  }
  const openWaiver = await repo.findOpenWaiverForWorkOrder(wo.wouuid);
  if (openWaiver) {
    return `Work order ${wo.workOrderNo ?? ''} has a deactivation permit waiver request and cannot be put into a batch.`;
  }
  return null;
}

export async function getWorkOrderPermitContext(workOrderId: string, actor: PermitActor) {
  const settings = await requireFeatureEnabled();
  const wo = await repo.findWorkOrder(workOrderId);
  if (!wo || wo.isDeleted) throw new NotFoundError('Work order not found.');
  if (!wo.vesselId) throw new ValidationError('Work order has no vessel.');
  assertVesselAccess(actor, wo.vesselId);

  const [editableHere, onShip, vessel, comp, batch, allLinkedPermits, allWaivers, activeChecklist] = await Promise.all([
    formsAreEditableHere(wo.vesselId),
    isShipInstance(),
    repo.findVessel(wo.vesselId),
    wo.componentCode ? repo.findComponent(wo.vesselId, wo.componentCode) : Promise.resolve(undefined),
    getBatch(wo.wouuid),
    repo.findAllPermitsForWorkOrder(wo.wouuid),
    repo.findAllWaiversForWorkOrder(wo.wouuid),
    settingsRepo.listChecklistItems(true),
  ]);

  // Sort ALL permits of this Work Order oldest first (Point 1)
  const orderedPermits = [...allLinkedPermits]
    .map((p) => p.permit)
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const openPermit = orderedPermits.find((p) => !p.reactivatedAt && !p.closedUnusedAt) ?? null;

  const req = permitRequirement(
    {
      deactivationPermitConfig: wo.deactivationPermitConfig,
      workOrderType: wo.workOrderType ?? null,
      takesOutOfService: wo.takesOutOfService ?? null,
      estimatedOutOfServiceHours: wo.estimatedOutOfServiceHours ?? null,
    },
    { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
  );

  // Compute waiver history + active/latest waiver
  const { isApprovalEngineAvailable, approvalRequestsInScopes, approvalActorCanDecide, scopeFor } = await import('../../approvals/engineGateway');
  const engineReady = !onShip && isApprovalEngineAvailable();
  const allScopes = DEACTIVATION_PERMIT_SCREENS.map((s) => scopeFor('technical', s));

  const waiverHistory = [];
  for (const w of allWaivers) {
    const wActions = await repo.findOfficeActionsForWaiver(w.dpwvuuid);
    let canDecideWaiver = false;
    let hasRunningWaiverReq = false;
    if (engineReady) {
      const reqs = await approvalRequestsInScopes(allScopes, w.dpwvuuid);
      const pending = reqs.find((r) => r.status === 'pending');
      if (pending) {
        hasRunningWaiverReq = true;
        canDecideWaiver = approvalActorCanDecide(pending, actor.userUuid, actor.role).canDecide;
      }
    }
    const wCode = waiverStatus(w, wActions, onShip ? 'ship' : 'shore', hasRunningWaiverReq);
    const finalAction = wActions.find((a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn');
    waiverHistory.push({
      ...w,
      statusCode: wCode,
      status: waiverStatusLabel(wCode),
      decisionRemarks: finalAction?.remarks ?? null,
      decidedByName: finalAction?.actorName ?? null,
      decidedAt: finalAction?.actedAt ?? null,
      canDecide: canDecideWaiver,
    });
  }
  const latestWaiver = waiverHistory[waiverHistory.length - 1] ?? null;
  const openWaiver = latestWaiver && latestWaiver.statusCode !== 'refused' && latestWaiver.statusCode !== 'withdrawn'
    ? latestWaiver
    : null;

  // Helper: build full details for any permit (open OR finished) so finished permits remain visible (Point 1)
  const buildPermitDetail = async (p: DeactivationPermit) => {
    const computed = await computeCurrentPermitStatus(p);
    const pStatusCode = computed.status;
    const pSubmissions = computed.submissions;
    const pOfficeActions = computed.officeActions;
    const pCanEdit = permitCanEditContents(pStatusCode);
    const pLateCancellation = hasLateCancellation({ permit: p, submissions: pSubmissions, officeActions: pOfficeActions });
    const endDt = getApprovedEndTime(pSubmissions, pOfficeActions);
    const pApprovedEndTimeIso = endDt ? endDt.toISOString() : null;

    const links = await repo.findActiveLinksForPermit(p.dpuuid);
    const permitContents = (p.contents ?? {}) as PermitContents;
    const ownedIds = Array.isArray(permitContents.documentIds) ? permitContents.documentIds : [];
    const pDocuments = await repo.findDocumentsByIds(ownedIds);

    const pForScreen = pCanEdit
      ? {
          ...p,
          contents: {
            ...permitContents,
            checklist: buildAuthoritativeChecklist(activeChecklist, undefined, permitContents.checklist),
          },
        }
      : p;

    const pLinkedWorkOrders: Array<{
      dpwuuid: string;
      workOrderId: string;
      workOrderNo: string;
      jobTitle: string;
      isOrigin: boolean;
      linkStatus: 'approved' | 'waiting' | 'refused';
      linkSubmissionUuid: string | null;
      canDecideLink: boolean;
      linkRemarks: string | null;
    }> = [];

    const linkSubs = pSubmissions.filter((s) => s.kind === 'link');
    let allLinksSubmitted = links.length > 0;
    for (const l of links) {
      const linkedWo = await repo.findWorkOrder(l.workOrderId);
      if (!linkedWo || !isWorkOrderSubmittedForPermitQuestions(linkedWo.status)) {
        allLinksSubmitted = false;
      }
      const linkSub = linkSubs.find((s) => (s.snapshot as { linkUuid?: string })?.linkUuid === l.dpwuuid);
      let linkStatus: 'approved' | 'waiting' | 'refused' = 'approved';
      let canDecideLink = false;
      let linkRemarks: string | null = null;
      if (linkSub) {
        const lActions = pOfficeActions.filter((a) => a.submissionUuid === linkSub.dpsuuid);
        const lFinal = lActions.find((a) => a.action === 'approved' || a.action === 'returned');
        if (lFinal?.action === 'approved') {
          linkStatus = 'approved';
          linkRemarks = lFinal.remarks ?? null;
        } else if (lFinal?.action === 'returned') {
          linkStatus = 'refused';
          linkRemarks = lFinal.remarks ?? null;
        } else {
          linkStatus = 'waiting';
          if (engineReady) {
            const lReqs = await approvalRequestsInScopes(allScopes, linkSub.dpsuuid);
            const lPending = lReqs.find((r) => r.status === 'pending');
            if (lPending) canDecideLink = approvalActorCanDecide(lPending, actor.userUuid, actor.role).canDecide;
          }
        }
      }
      pLinkedWorkOrders.push({
        dpwuuid: l.dpwuuid,
        workOrderId: l.workOrderId,
        workOrderNo: linkedWo?.workOrderNo ?? l.workOrderId,
        jobTitle: linkedWo?.jobTitle ?? '',
        isOrigin: Boolean(l.isOrigin),
        linkStatus,
        linkSubmissionUuid: linkSub?.dpsuuid ?? null,
        canDecideLink,
        linkRemarks,
      });
    }

    let pPendingApproval: {
      subjectRef: string;
      canDecide: boolean;
      steps: Array<{ label: string; roleLabel: string; status: string; decidedByName?: string | null; decidedAt?: string | null; remarks?: string | null }>;
    } | null = null;
    const latestPermitSub = [...pSubmissions]
      .filter((s) => s.kind === 'permit')
      .sort((a, b) => a.submissionNo - b.submissionNo)
      .pop();
    if (latestPermitSub && engineReady) {
      const reqs = await approvalRequestsInScopes(allScopes, latestPermitSub.dpsuuid);
      const pending = reqs.find((r) => r.status === 'pending');
      if (pending) {
        const can = approvalActorCanDecide(pending, actor.userUuid, actor.role);
        pPendingApproval = {
          subjectRef: latestPermitSub.dpsuuid,
          canDecide: can.canDecide,
          steps: pending.slots.map((slot) => ({
            label: slot.nodeKey,
            roleLabel: slot.roleLabel ?? slot.roleId,
            status: slot.status,
            decidedAt: slot.decidedAt ?? null,
            remarks: slot.remarks ?? null,
          })),
        };
      }
    }

    const pExtensions: Array<{
      dpsuuid: string;
      extensionNo: number;
      newEndTime: string | null;
      reason: string;
      documents: PermitDocumentRef[];
      submittedAt: string;
      submittedByName: string | null;
      status: 'waiting' | 'approved' | 'refused' | 'withdrawn';
      remarks: string | null;
      decidedByName: string | null;
      decidedAt: string | null;
      canDecide: boolean;
    }> = [];
    const extSubs = pSubmissions.filter((s) => s.kind === 'extension').sort((a, b) => a.submissionNo - b.submissionNo);
    for (const ext of extSubs) {
      const extActions = pOfficeActions.filter((a) => a.submissionUuid === ext.dpsuuid);
      const final = extActions.find((a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn');
      const snap = (ext.snapshot ?? {}) as { newEndTime?: string | null; reason?: string; documents?: PermitDocumentRef[] };
      let canDecideExt = false;
      if (!final && engineReady) {
        const reqs = await approvalRequestsInScopes(allScopes, ext.dpsuuid);
        const pending = reqs.find((r) => r.status === 'pending');
        if (pending) canDecideExt = approvalActorCanDecide(pending, actor.userUuid, actor.role).canDecide;
      }
      pExtensions.push({
        dpsuuid: ext.dpsuuid,
        extensionNo: ext.submissionNo,
        newEndTime: snap.newEndTime ?? null,
        reason: snap.reason ?? '',
        documents: Array.isArray(snap.documents) ? snap.documents : [],
        submittedAt: ext.submittedAt.toISOString(),
        submittedByName: ext.submittedByName ?? null,
        status: final
          ? final.action === 'approved'
            ? 'approved'
            : final.action === 'returned'
              ? 'refused'
              : 'withdrawn'
          : 'waiting',
        remarks: final?.remarks ?? null,
        decidedByName: final?.actorName ?? null,
        decidedAt: final?.actedAt ? final.actedAt.toISOString() : null,
        canDecide: canDecideExt,
      });
    }

    const extDraftIds = ((p.contents ?? {}) as PermitContents).extensionDraft?.documentIds ?? [];
    const pExtDraftDocs = extDraftIds.length > 0 ? await repo.findDocumentsByIds(extDraftIds) : [];
    const pIsClosed = Boolean(p.reactivatedAt) && allLinksSubmitted;

    return {
      permit: {
        ...pForScreen,
        statusCode: pStatusCode,
        status: pIsClosed ? 'Closed' : permitStatusLabel(pStatusCode),
        isClosed: pIsClosed,
        isFinished: Boolean(p.reactivatedAt || p.closedUnusedAt),
        canEditContents: pCanEdit,
        hasLateCancellation: pLateCancellation,
        approvedEndTime: pApprovedEndTimeIso,
      },
      linkedWorkOrders: pLinkedWorkOrders,
      submissions: pSubmissions,
      officeActions: pOfficeActions,
      extensions: pExtensions,
      extensionDraftDocs: pExtDraftDocs,
      pendingApproval: pPendingApproval,
      documents: pDocuments,
    };
  };

  // Approver preview for P5 before submission (Section 4)
  let approverPreview: { hasApprovers: boolean; label: string } = {
    hasApprovers: true,
    label: 'The office reviewers of this Work Order',
  };
  if (!onShip) {
    const resolved = await approvalService.resolveWorkflowAndApprovers({
      primaryScreenId: DEACTIVATION_APPROVAL_SCREEN,
      originWorkOrderId: openPermit ? await resolveOriginWorkOrderId(openPermit.dpuuid) : wo.wouuid,
      vesselId: wo.vesselId,
    });
    approverPreview = {
      hasApprovers: Boolean(resolved.screenId && resolved.hasApprovers),
      label: resolved.stepRoleLabels.length > 0 ? resolved.stepRoleLabels.join(', ') : 'No approver assigned',
    };
  }

  const allPermitDetails = await Promise.all(orderedPermits.map((p) => buildPermitDetail(p)));
  const openPermitDetail = openPermit
    ? allPermitDetails.find((d) => d.permit.dpuuid === openPermit.dpuuid) ?? null
    : null;

  let documents: Awaited<ReturnType<typeof repo.findDocumentsByIds>> = [];
  if (openPermitDetail) {
    documents = openPermitDetail.documents;
  } else {
    const allPermitDocs = await listPermitDocuments(wo.wouuid);
    const usedByWaivers = new Set<string>();
    for (const w of allWaivers) {
      const wDocs = Array.isArray(w.documents) ? (w.documents as Array<{ id?: string }>) : [];
      for (const d of wDocs) if (d?.id) usedByWaivers.add(d.id);
    }
    documents = allPermitDocs.filter((d) => d.documentType === 'permitWaiverDocument' && !usedByWaivers.has(d.id));
  }

  const isUnplanned = (wo.workOrderType ?? '').trim().toLowerCase() === 'unplanned';
  const gate = await evaluateWorkOrderPermitGate(wo.wouuid);
  const hasPriorReactivatedPermit = !openPermit && orderedPermits.some((p) => Boolean(p.reactivatedAt));
  const wasSentBack = Boolean(wo.wasRejected);

  return {
    enabled: settings.enabled,
    threshold: { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
    requirement: req,
    permitGate: gate,
    editableHere,
    isMaster: isMaster(actor),
    isChiefEngineer: isChiefEngineer(actor),
    isShip: onShip,
    isInBatch: batch !== null,
    workOrderSubmitted: isWorkOrderSubmittedForPermitQuestions(wo.status),
    wasSentBack,
    hasPriorReactivatedPermit,
    vesselName: vessel?.name ?? wo.vesselId,
    equipment: {
      componentId: comp?.cuuid ?? '',
      componentCode: comp?.componentCode ?? wo.componentCode ?? '',
      componentName: comp?.name ?? wo.component ?? '',
      critical: Boolean(comp?.critical),
    },
    maintenanceCase: isUnplanned ? 'Unplanned Maintenance' : 'Planned Maintenance',
    permits: allPermitDetails,
    permit: openPermitDetail?.permit ?? null,
    linkedWorkOrders: openPermitDetail?.linkedWorkOrders ?? [],
    submissions: openPermitDetail?.submissions ?? [],
    officeActions: openPermitDetail?.officeActions ?? [],
    extensions: openPermitDetail?.extensions ?? [],
    extensionDraftDocs: openPermitDetail?.extensionDraftDocs ?? [],
    pendingApproval: openPermitDetail?.pendingApproval ?? null,
    approverPreview,
    waiver: openWaiver,
    waiverHistory,
    documents,
    activeChecklistItems: activeChecklist,
  };
}

export async function raisePermit(workOrderId: string, actor: PermitActor) {
  const settings = await requireFeatureEnabled();
  const wo = await repo.findWorkOrder(workOrderId);
  if (!wo || wo.isDeleted) throw new NotFoundError('Work order not found.');
  if (!wo.vesselId) throw new ValidationError('Work order has no vessel.');
  assertVesselAccess(actor, wo.vesselId);

  await assertEditableHere(wo.vesselId);

  const cfg = normalizeDeactivationPermitConfig(wo.deactivationPermitConfig);
  const comp = wo.componentCode ? await repo.findComponent(wo.vesselId, wo.componentCode) : undefined;
  const isCritical = cfg ? cfg.critical : Boolean(comp?.critical);
  if (!isCritical) {
    throw new ValidationError('A deactivation permit can only be raised for critical equipment.');
  }
  if (!comp) {
    throw new ValidationError('The component for this work order was not found.');
  }
  if (wo.takesOutOfService === 'already') {
    throw new ValidationError('A deactivation permit cannot be raised when the equipment is already out of service.');
  }
  if (isWorkOrderSubmittedForPermitQuestions(wo.status)) {
    throw new ValidationError('Cannot raise a deactivation permit on a submitted or completed work order.');
  }
  if (await getBatch(wo.wouuid)) {
    throw new ValidationError('Cannot raise a deactivation permit on a work order that is part of a batch.');
  }

  const req = permitRequirement(
    {
      deactivationPermitConfig: wo.deactivationPermitConfig,
      workOrderType: wo.workOrderType ?? null,
      takesOutOfService: wo.takesOutOfService ?? null,
      estimatedOutOfServiceHours: wo.estimatedOutOfServiceHours ?? null,
    },
    { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
  );

  const [onShip, vessel, activeChecklist] = await Promise.all([
    isShipInstance(),
    repo.findVessel(wo.vesselId),
    settingsRepo.listChecklistItems(true),
  ]);

  const initialContents: PermitContents = {
    place: '',
    vesselLocation: null,
    checklist: buildAuthoritativeChecklist(activeChecklist),
    reasonForShutdown: '',
    worstCaseScenario: '',
    alternativeBackupEquipment: '',
    recoveryAndMitigatingActions: '',
    requiredSparesAndToolsOnBoard: '',
    changeToOperatingProcedure: '',
    additionalSafetyProcedures: '',
    documentIds: [],
  };

  const { permit } = await repo.createPermitWithNumberInTx({
    vesselId: wo.vesselId,
    vessel: { vCode: vessel?.vCode ?? null, id: vessel?.id ?? wo.vesselId, vuuid: vessel?.vuuid ?? wo.vesselId },
    side: onShip ? 'ship' : 'shore',
    componentId: comp.cuuid,
    voluntary: req !== 'required',
    contents: initialContents as unknown as Record<string, unknown>,
    originWorkOrderId: wo.wouuid,
    actorUuid: actor.userUuid,
    actorName: actor.name,
  });

  return permit;
}

export async function savePermitDraft(
  dpuuid: string,
  body: { contents?: Record<string, unknown>; windowFrom?: string | null; windowTo?: string | null },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const { status } = await computeCurrentPermitStatus(permit);
  if (!permitCanEditContents(status)) {
    throw new ConflictError('This permit is locked and cannot be edited right now.');
  }

  const activeChecklist = await settingsRepo.listChecklistItems(true);
  const prevContents = (permit.contents ?? {}) as PermitContents;
  const nextContents = sanitizeDraftContents(prevContents, body.contents, activeChecklist);

  const parseOptionalDate = (v: string | null | undefined, fallback: Date | null): Date | null => {
    if (v === undefined) return fallback;
    if (v === null || v === '') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new ValidationError('Invalid date/time value.');
    return d;
  };

  const windowFrom = parseOptionalDate(body.windowFrom, permit.windowFrom);
  const windowTo = parseOptionalDate(body.windowTo, permit.windowTo);

  return repo.updatePermitDraft(
    permit,
    {
      contents: nextContents as unknown as Record<string, unknown>,
      windowFrom,
      windowTo,
    },
    actor.userUuid,
  );
}

export async function submitPermit(
  dpuuid: string,
  body: { expectedSubmissionNo?: number },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  if (!isMaster(actor)) {
    throw new ForbiddenError('Only the Master can submit a deactivation permit to the office.');
  }

  const { status, onShip } = await computeCurrentPermitStatus(permit);
  if (!permitCanEditContents(status)) {
    throw new ConflictError('This permit cannot be submitted in its current state.');
  }

  // Office-side submission pre-check (Section 4): refuse immediately when no approver is configured
  const originWoId = await resolveOriginWorkOrderId(permit.dpuuid);
  if (!onShip) {
    const { isApprovalEngineAvailable } = await import('../../approvals/engineGateway');
    if (isApprovalEngineAvailable()) {
      const resolved = await approvalService.resolveWorkflowAndApprovers({
        primaryScreenId: DEACTIVATION_APPROVAL_SCREEN,
        originWorkOrderId: originWoId,
        vesselId: permit.vesselId,
      });
      if (!resolved.screenId || !resolved.hasApprovers) {
        throw new ValidationError(
          'No approver assigned. This permit cannot be submitted until your office assigns an approver. Your draft is saved.',
          { code: 'NO_APPROVER_ASSIGNED' },
        );
      }
    }
  }

  const activeChecklist = await settingsRepo.listChecklistItems(true);
  const activeChecklistMap = new Map(activeChecklist.map((item) => [item.dpcuuid, item.itemText]));
  const expectedSubmissionNo = body.expectedSubmissionNo ?? permit.lastSubmissionNo;

  const result = await repo.submitPermitInTx({
    dpuuid: permit.dpuuid,
    vesselId: permit.vesselId,
    expectedSubmissionNo,
    activeChecklistMap,
    hashDocument: async (docId: string): Promise<PermitDocumentRef> => {
      const hashed = await computeDocumentSha256(docId);
      return {
        id: docId,
        fileName: hashed.fileName,
        fileSize: hashed.fileSize,
        sha256: hashed.sha256,
        documentType: hashed.documentType,
      };
    },
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });

  // When worked in the office, immediately run the approval sweep
  if (!onShip) {
    await approvalService.sweepDeactivationPermits(permit.vesselId).catch((err) => {
      console.error('[deactivation-permits] post-submit sweep error:', err);
    });
  }

  return result;
}

export async function deletePermitDraft(dpuuid: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('A submitted permit cannot be deleted.');
  }

  const links = await repo.findActiveLinksForPermit(permit.dpuuid);
  await repo.softDeleteDraftPermit(permit, links, actor.userUuid);
  return { deleted: true };
}

export async function linkWorkOrderToPermit(dpuuid: string, workOrderId: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const wo = await repo.findWorkOrder(workOrderId);
  if (!wo || wo.isDeleted) throw new NotFoundError('Work order not found.');
  if (wo.vesselId !== permit.vesselId) {
    throw new ValidationError('Only work orders of the same vessel can be linked to this permit.');
  }
  if (isWorkOrderSubmittedForPermitQuestions(wo.status)) {
    throw new ValidationError('Only open work orders can be linked to a deactivation permit.');
  }
  if (await getBatch(wo.wouuid)) {
    throw new ValidationError('A work order that is part of a batch cannot be linked to a deactivation permit.');
  }

  const { status, onShip } = await computeCurrentPermitStatus(permit);

  // Free linking while editable (draft, returned, withdrawn, approval_cancelled, expired_unused)
  if (permitCanEditContents(status)) {
    return repo.addPermitWorkOrderLinkInTx({
      permitUuid: permit.dpuuid,
      workOrderId: wo.wouuid,
      vesselId: permit.vesselId,
      actorUuid: actor.userUuid,
      actorName: actor.name,
    });
  }

  // Section 5: Later linking (approved, deactivated, window_ended, or reactivated) -> Master sends a link request
  const postLinkAllowed = status === 'approved' || status === 'deactivated' || status === 'window_ended' || status === 'reactivated';
  if (!postLinkAllowed) {
    throw new ConflictError('Another work order cannot be linked while this permit is waiting for approval or closed.');
  }
  if (!isMaster(actor)) {
    throw new ForbiddenError('Only the Master can request linking a work order after the permit has been submitted.');
  }

  const { link, submission } = await repo.addPendingLinkSubmissionInTx({
    permitUuid: permit.dpuuid,
    workOrderId: wo.wouuid,
    vesselId: permit.vesselId,
    snapshot: {
      permitNo: permit.permitNo,
      workOrderId: wo.wouuid,
      workOrderNo: wo.workOrderNo ?? wo.id,
      jobTitle: wo.jobTitle ?? '',
      shutdownAt: permit.shutdownAt ? permit.shutdownAt.toISOString() : null,
      reactivatedAt: permit.reactivatedAt ? permit.reactivatedAt.toISOString() : null,
    },
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });

  if (!onShip) {
    await approvalService.sweepDeactivationPermits(permit.vesselId).catch(() => {});
  }

  return { link, submission };
}

export async function unlinkWorkOrderFromPermit(dpuuid: string, workOrderId: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const { status } = await computeCurrentPermitStatus(permit);
  if (!permitCanEditContents(status)) {
    throw new ConflictError('Work orders can only be unlinked while the permit is editable.');
  }

  const links = await repo.findActiveLinksForPermit(permit.dpuuid);
  const target = links.find((l) => l.workOrderId === workOrderId);
  if (!target) throw new NotFoundError('Work order is not linked to this permit.');
  if (target.isOrigin) {
    throw new ValidationError('The origin work order cannot be unlinked from its deactivation permit.');
  }

  return repo.unlinkPermitWorkOrderLink(target, actor.userUuid);
}

export async function listLinkableWorkOrders(dpuuid: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);

  const [allWos, activeLinks] = await Promise.all([
    repo.listOpenWorkOrdersForVessel(permit.vesselId),
    repo.findActiveLinksForPermit(permit.dpuuid),
  ]);
  const linkedSet = new Set(activeLinks.map((l) => l.workOrderId));

  const out: Array<{ wouuid: string; workOrderNo: string; jobTitle: string; component: string }> = [];
  for (const wo of allWos) {
    if (linkedSet.has(wo.wouuid)) continue;
    if (isWorkOrderSubmittedForPermitQuestions(wo.status)) continue;
    out.push({
      wouuid: wo.wouuid,
      workOrderNo: wo.workOrderNo ?? wo.id,
      jobTitle: wo.jobTitle ?? '',
      component: wo.component ?? '',
    });
  }
  return out;
}

export async function uploadPermitDocument(
  dpuuid: string,
  documentType: string,
  file: Express.Multer.File,
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  if (documentType !== 'permitRiskAssessment' && documentType !== 'permitEmailEvidence') {
    throw new ValidationError('Permit document type must be permitRiskAssessment or permitEmailEvidence.');
  }

  const { status } = await computeCurrentPermitStatus(permit);
  // permitEmailEvidence can also be uploaded while waiting for approval (Section 9)
  const emailEvidenceAllowed = documentType === 'permitEmailEvidence' && (status === 'awaiting_sync' || status === 'awaiting_office' || status === 'no_approver');
  if (!permitCanEditContents(status) && !emailEvidenceAllowed) {
    throw new ConflictError('Cannot upload files in the permit’s current state.');
  }

  const originWoId = await resolveOriginWorkOrderId(permit.dpuuid);
  const prevContents = (permit.contents ?? {}) as PermitContents;
  const ownedIds = Array.isArray(prevContents.documentIds) ? prevContents.documentIds : [];
  const ownedDocs = await repo.findDocumentsByIds(ownedIds);
  const sameTypeCount = ownedDocs.filter((d) => d.documentType === documentType).length;
  if (sameTypeCount >= MAX_FILES_PER_PERMIT_OR_WAIVER) {
    throw new ValidationError(`Maximum of ${MAX_FILES_PER_PERMIT_OR_WAIVER} files per permit for this type reached.`);
  }

  const doc = await uploadDocument(originWoId, permit.vesselId, documentType, file, actor.name || actor.userUuid || 'system', {
    skipPerWorkOrderLimit: true,
  });

  const nextContents: PermitContents = {
    ...prevContents,
    documentIds: [...ownedIds, doc.id],
  };
  await repo.updatePermitDraft(
    permit,
    {
      contents: nextContents as unknown as Record<string, unknown>,
      windowFrom: permit.windowFrom,
      windowTo: permit.windowTo,
    },
    actor.userUuid,
  );

  return doc;
}

export async function removePermitDocument(dpuuid: string, documentId: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  // Point 2 & Point 11: Check ownership BEFORE deleting anything!
  const prevContents = (permit.contents ?? {}) as PermitContents;
  const ownedIds = Array.isArray(prevContents.documentIds) ? prevContents.documentIds : [];
  const extDraftIds = Array.isArray(prevContents.extensionDraft?.documentIds)
    ? prevContents.extensionDraft!.documentIds!
    : [];
  const inPermitDocs = ownedIds.includes(documentId);
  const inExtDraftDocs = extDraftIds.includes(documentId);

  if (!inPermitDocs && !inExtDraftDocs) {
    throw new ForbiddenError('This document does not belong to this deactivation permit.');
  }

  const { status } = await computeCurrentPermitStatus(permit);
  if (inPermitDocs && !permitCanEditContents(status)) {
    throw new ConflictError('Cannot remove permit files in the permit’s current state.');
  }
  if (inExtDraftDocs && status !== 'deactivated' && status !== 'window_ended') {
    throw new ConflictError('Cannot remove extension draft files in the permit’s current state.');
  }

  await deleteDocument(documentId);

  const nextContents: PermitContents = {
    ...prevContents,
    documentIds: inPermitDocs ? ownedIds.filter((id) => id !== documentId) : ownedIds,
    ...(inExtDraftDocs && prevContents.extensionDraft
      ? {
          extensionDraft: {
            ...prevContents.extensionDraft,
            documentIds: extDraftIds.filter((id) => id !== documentId),
          },
        }
      : {}),
  };

  if (inPermitDocs && permitCanEditContents(status)) {
    await repo.updatePermitDraft(
      permit,
      {
        contents: nextContents as unknown as Record<string, unknown>,
        windowFrom: permit.windowFrom,
        windowTo: permit.windowTo,
      },
      actor.userUuid,
    );
  } else {
    await repo.updatePermitContents(permit, nextContents as unknown as Record<string, unknown>, actor.userUuid);
  }

  return { deleted: true };
}

export async function uploadWaiverDocument(
  workOrderId: string,
  file: Express.Multer.File,
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const wo = await repo.findWorkOrder(workOrderId);
  if (!wo || wo.isDeleted) throw new NotFoundError('Work order not found.');
  if (!wo.vesselId) throw new ValidationError('Work order has no vessel.');
  assertVesselAccess(actor, wo.vesselId);
  await assertEditableHere(wo.vesselId);

  if (await repo.findOpenWaiverForWorkOrder(wo.wouuid)) {
    throw new ConflictError('A waiver request has already been sent for this work order.');
  }

  const [allPermitDocs, priorWaivers] = await Promise.all([
    listPermitDocuments(wo.wouuid),
    repo.findAllWaiversForWorkOrder(wo.wouuid),
  ]);
  const usedByWaivers = new Set<string>();
  for (const w of priorWaivers) {
    const wDocs = Array.isArray(w.documents) ? (w.documents as Array<{ id?: string }>) : [];
    for (const d of wDocs) if (d?.id) usedByWaivers.add(d.id);
  }
  const unusedWaiverDocs = allPermitDocs.filter(
    (d) => d.documentType === 'permitWaiverDocument' && !usedByWaivers.has(d.id),
  );
  if (unusedWaiverDocs.length >= MAX_FILES_PER_PERMIT_OR_WAIVER) {
    throw new ValidationError(`Maximum of ${MAX_FILES_PER_PERMIT_OR_WAIVER} waiver documents reached.`);
  }

  return uploadDocument(wo.wouuid, wo.vesselId, 'permitWaiverDocument', file, actor.name || actor.userUuid || 'system', {
    skipPerWorkOrderLimit: true,
  });
}

export async function requestWaiver(
  workOrderId: string,
  body: { reason?: string; documentIds?: string[] },
  actor: PermitActor,
) {
  const settings = await requireFeatureEnabled();
  const wo = await repo.findWorkOrder(workOrderId);
  if (!wo || wo.isDeleted) throw new NotFoundError('Work order not found.');
  if (!wo.vesselId) throw new ValidationError('Work order has no vessel.');
  assertVesselAccess(actor, wo.vesselId);
  await assertEditableHere(wo.vesselId);

  if (!isMaster(actor)) {
    throw new ForbiddenError('Only the Master can request a deactivation permit waiver.');
  }

  const req = permitRequirement(
    {
      deactivationPermitConfig: wo.deactivationPermitConfig,
      workOrderType: wo.workOrderType ?? null,
      takesOutOfService: wo.takesOutOfService ?? null,
      estimatedOutOfServiceHours: wo.estimatedOutOfServiceHours ?? null,
    },
    { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
  );
  if (req !== 'required') {
    throw new ValidationError('A waiver can only be requested when a deactivation permit is required.');
  }

  const reason = String(body.reason ?? '').trim();
  if (!reason) {
    throw new ValidationError('Reason is required for a deactivation permit waiver request.');
  }

  const onShip = await isShipInstance();
  if (!onShip) {
    const { isApprovalEngineAvailable } = await import('../../approvals/engineGateway');
    if (isApprovalEngineAvailable()) {
      const resolved = await approvalService.resolveWorkflowAndApprovers({
        primaryScreenId: DEACTIVATION_WAIVER_SCREEN,
        originWorkOrderId: wo.wouuid,
        vesselId: wo.vesselId,
      });
      if (!resolved.screenId || !resolved.hasApprovers) {
        throw new ValidationError(
          'No approver assigned. This waiver cannot be submitted until your office assigns an approver.',
          { code: 'NO_APPROVER_ASSIGNED' },
        );
      }
    }
  }

  const requestedIds = Array.isArray(body.documentIds)
    ? Array.from(new Set(body.documentIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '')))
    : [];
  if (requestedIds.length > MAX_FILES_PER_PERMIT_OR_WAIVER) {
    throw new ValidationError(`Maximum of ${MAX_FILES_PER_PERMIT_OR_WAIVER} waiver documents allowed.`);
  }

  const documentRefs: PermitDocumentRef[] = [];
  if (requestedIds.length > 0) {
    const foundDocs = await repo.findDocumentsByIds(requestedIds);
    const byId = new Map(foundDocs.map((d) => [d.id, d]));
    for (const id of requestedIds) {
      const doc = byId.get(id);
      if (!doc || doc.workOrderId !== wo.wouuid || doc.documentType !== 'permitWaiverDocument') {
        throw new ValidationError(`Document ${id} is not a valid waiver document for this work order.`);
      }
      const hashed = await computeDocumentSha256(doc.id);
      documentRefs.push({
        id: doc.id,
        fileName: hashed.fileName,
        fileSize: hashed.fileSize,
        sha256: hashed.sha256,
        documentType: hashed.documentType,
      });
    }
  }

  const waiver = await repo.createWaiverInTx({
    workOrderId: wo.wouuid,
    vesselId: wo.vesselId,
    reason,
    documents: documentRefs,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });

  if (!onShip) {
    await approvalService.sweepDeactivationPermits(wo.vesselId).catch(() => {});
  }

  return waiver;
}

/**
 * Decide a pending deactivation permit, extension, link, or waiver via the Approval Engine.
 */
export async function decideDeactivationSubject(
  subjectRef: string,
  decision: 'approve' | 'reject',
  remarks: string | null,
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  if (await isShipInstance()) {
    throw new ForbiddenError('Office approval decisions can only be recorded in the office.');
  }
  if (!actor.userUuid) {
    throw new ForbiddenError('Authenticated office user is required.');
  }

  const { approvalRequestsInScopes, maybeEngineDecide, scopeFor } = await import('../../approvals/engineGateway');
  const allScopes = DEACTIVATION_PERMIT_SCREENS.map((s) => scopeFor('technical', s));
  const reqs = await approvalRequestsInScopes(allScopes, subjectRef);
  const pending = reqs.find((r) => r.status === 'pending');
  if (!pending) {
    throw new ConflictError('No pending approval request found for this deactivation permit item.');
  }

  return maybeEngineDecide(pending.scope.screenId, subjectRef, decision, actor.userUuid, remarks);
}

// ── Step E: P6 Shutdown, Close unused, P7 Extensions, P8 Reactivation, permitGate ──

export async function recordShutdown(
  dpuuid: string,
  body: { shutdownAt?: string; confirmEarly?: boolean },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const { status, submissions, officeActions } = await computeCurrentPermitStatus(permit);
  if (status !== 'approved') {
    if (status === 'expired_unused') {
      throw new ConflictError('The approved window has expired without shutdown. Change the window and submit the permit again.');
    }
    throw new ConflictError(`Equipment shutdown can only be recorded when the permit is approved (current status: ${permitStatusLabel(status)}).`);
  }

  const shutdownAt = body.shutdownAt ? new Date(body.shutdownAt) : null;
  if (!shutdownAt || Number.isNaN(shutdownAt.getTime())) {
    throw new ValidationError('Shutdown time (UTC) is required.');
  }

  const now = new Date();
  if (shutdownAt.getTime() > now.getTime()) {
    throw new ValidationError('Shutdown time cannot be in the future.');
  }

  const latestPermitSub = [...submissions]
    .filter((s) => s.kind === 'permit')
    .sort((a, b) => a.submissionNo - b.submissionNo)
    .pop();
  const approvedAction = latestPermitSub
    ? officeActions.find((a) => a.submissionUuid === latestPermitSub.dpsuuid && a.action === 'approved')
    : undefined;
  if (approvedAction?.actedAt && shutdownAt.getTime() < new Date(approvedAction.actedAt).getTime()) {
    throw new ValidationError('Shutdown time cannot be earlier than the office approval time.');
  }

  const approvedEnd = getApprovedEndTime(submissions, officeActions);
  if (approvedEnd && shutdownAt.getTime() > approvedEnd.getTime()) {
    throw new ValidationError('Shutdown time cannot be after the approved end time.');
  }

  const snap = (latestPermitSub?.snapshot ?? {}) as { windowFrom?: string | null };
  const approvedFrom = snap.windowFrom ? new Date(snap.windowFrom) : null;
  if (approvedFrom && !Number.isNaN(approvedFrom.getTime()) && shutdownAt.getTime() < approvedFrom.getTime() && !body.confirmEarly) {
    return {
      requiresEarlyConfirmation: true,
      warning: 'Earlier than the approved start. Continue?',
    };
  }

  const updated = await repo.recordShutdown(permit, {
    shutdownAt,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position ?? actor.role,
  });
  return { requiresEarlyConfirmation: false, permit: updated };
}

export async function closePermitUnused(dpuuid: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  if (!isMaster(actor)) {
    throw new ForbiddenError('Only the Master can close a deactivation permit as not used.');
  }
  if (permit.lastSubmissionNo <= 0) {
    throw new ConflictError('An unsent draft can be deleted instead of closed as not used.');
  }
  if (permit.shutdownAt) {
    throw new ConflictError('Cannot close as not used: equipment shutdown has already been recorded.');
  }

  const { status } = await computeCurrentPermitStatus(permit);
  if (status === 'awaiting_sync' || status === 'awaiting_office' || status === 'no_approver') {
    throw new ConflictError('This permit is waiting for an office decision. Withdraw the request before closing it as not used.');
  }

  return repo.closePermitUnused(permit, actor.userUuid, actor.name);
}

export async function saveExtensionDraft(
  dpuuid: string,
  body: { newEndTime?: string | null; reason?: string },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const { status } = await computeCurrentPermitStatus(permit);
  if (status !== 'deactivated' && status !== 'window_ended') {
    throw new ConflictError('An extension draft can only be edited while the equipment is deactivated.');
  }

  const prevContents = (permit.contents ?? {}) as PermitContents;
  const prevDraft = prevContents.extensionDraft ?? { newEndTime: null, reason: '', documentIds: [] };
  const nextContents: PermitContents = {
    ...prevContents,
    extensionDraft: {
      newEndTime: body.newEndTime !== undefined ? body.newEndTime : prevDraft.newEndTime,
      reason: body.reason !== undefined ? String(body.reason) : prevDraft.reason,
      documentIds: Array.isArray(prevDraft.documentIds) ? prevDraft.documentIds : [],
    },
  };
  return repo.updatePermitContents(permit, nextContents as unknown as Record<string, unknown>, actor.userUuid);
}

export async function uploadExtensionDocument(
  dpuuid: string,
  file: Express.Multer.File,
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const { status } = await computeCurrentPermitStatus(permit);
  if (status !== 'deactivated' && status !== 'window_ended') {
    throw new ConflictError('Extension files can only be uploaded while the equipment is deactivated.');
  }

  const originWoId = await resolveOriginWorkOrderId(permit.dpuuid);
  const prevContents = (permit.contents ?? {}) as PermitContents;
  const prevDraft = prevContents.extensionDraft ?? { newEndTime: null, reason: '', documentIds: [] };
  const extDocIds = Array.isArray(prevDraft.documentIds) ? prevDraft.documentIds : [];
  if (extDocIds.length >= MAX_FILES_PER_PERMIT_OR_WAIVER) {
    throw new ValidationError(`Maximum of ${MAX_FILES_PER_PERMIT_OR_WAIVER} files per extension reached.`);
  }

  const doc = await uploadDocument(
    originWoId,
    permit.vesselId,
    'permitRiskAssessment',
    file,
    actor.name || actor.userUuid || 'system',
    { skipPerWorkOrderLimit: true },
  );

  const nextContents: PermitContents = {
    ...prevContents,
    extensionDraft: {
      ...prevDraft,
      documentIds: [...extDocIds, doc.id],
    },
  };
  await repo.updatePermitContents(permit, nextContents as unknown as Record<string, unknown>, actor.userUuid);
  return doc;
}

export async function submitExtension(
  dpuuid: string,
  body: { newEndTime?: string; reason?: string },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  if (!isMaster(actor)) {
    throw new ForbiddenError('Only the Master can request a deactivation permit extension.');
  }

  const { status, submissions, officeActions, onShip } = await computeCurrentPermitStatus(permit);
  if (status !== 'deactivated' && status !== 'window_ended') {
    throw new ConflictError('An extension can only be requested while the equipment is deactivated.');
  }

  const contents = (permit.contents ?? {}) as PermitContents;
  const draft = contents.extensionDraft ?? { newEndTime: null, reason: '', documentIds: [] };
  const newEndTimeStr = body.newEndTime ?? draft.newEndTime;
  const reason = String(body.reason ?? draft.reason ?? '').trim();

  if (!newEndTimeStr) throw new ValidationError('New end time (UTC) is required.');
  const newEndDate = new Date(newEndTimeStr);
  if (Number.isNaN(newEndDate.getTime())) throw new ValidationError('Invalid new end time.');
  if (newEndDate.getTime() <= Date.now()) {
    throw new ValidationError('New end time must be in the future.');
  }
  const currentApprovedEnd = getApprovedEndTime(submissions, officeActions);
  if (currentApprovedEnd && newEndDate.getTime() <= currentApprovedEnd.getTime()) {
    throw new ValidationError('New end time must be later than the current approved end time.');
  }
  if (!reason) throw new ValidationError('Reason for extension is required.');

  // Must have at least one NEW permitRiskAssessment file uploaded for this extension
  const permitOwnedIds = new Set(Array.isArray(contents.documentIds) ? contents.documentIds : []);
  const extDocIds = (Array.isArray(draft.documentIds) ? draft.documentIds : []).filter((id) => !permitOwnedIds.has(id));
  if (extDocIds.length === 0) {
    throw new ValidationError('At least one new Risk Assessment file must be uploaded for this extension.');
  }

  const documentRefs: PermitDocumentRef[] = [];
  for (const docId of extDocIds) {
    const hashed = await computeDocumentSha256(docId);
    documentRefs.push({
      id: docId,
      fileName: hashed.fileName,
      fileSize: hashed.fileSize,
      sha256: hashed.sha256,
      documentType: hashed.documentType,
    });
  }

  const res = await repo.submitExtensionInTx({
    dpuuid: permit.dpuuid,
    vesselId: permit.vesselId,
    newEndTime: newEndDate.toISOString(),
    reason,
    documents: documentRefs,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });

  if (!onShip) {
    await approvalService.sweepDeactivationPermits(permit.vesselId).catch(() => {});
  }
  return res;
}

export async function recordReactivation(
  dpuuid: string,
  body: { reactivatedAt?: string; otherOfficerName?: string },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  const callerIsMaster = isMaster(actor);
  const callerIsCE = isChiefEngineer(actor);
  if (!callerIsMaster && !callerIsCE) {
    throw new ForbiddenError('Only the Master or Chief Engineer can report job completion and reactivation.');
  }

  if (!permit.shutdownAt) {
    throw new ConflictError('Cannot report reactivation before equipment shutdown is recorded.');
  }
  if (permit.reactivatedAt) {
    throw new ConflictError('Reactivation has already been recorded and cannot be changed.');
  }

  const reactivatedAt = body.reactivatedAt ? new Date(body.reactivatedAt) : null;
  if (!reactivatedAt || Number.isNaN(reactivatedAt.getTime())) {
    throw new ValidationError('Reactivated at (UTC) is required.');
  }
  if (reactivatedAt.getTime() < new Date(permit.shutdownAt).getTime()) {
    throw new ValidationError('Reactivation time cannot be earlier than the shutdown time.');
  }
  if (reactivatedAt.getTime() > Date.now()) {
    throw new ValidationError('Reactivation time cannot be in the future.');
  }

  const otherName = String(body.otherOfficerName ?? '').trim();
  if (!otherName) {
    throw new ValidationError(
      callerIsMaster ? 'Chief Engineer name is required.' : 'Master name is required.',
    );
  }

  const callerName = (actor.name ?? '').trim() || (callerIsMaster ? 'Master' : 'Chief Engineer');
  const updated = await repo.recordReactivation(permit, {
    reactivatedAt,
    reactivatedMasterName: callerIsMaster ? callerName : otherName,
    reactivatedChiefEngName: callerIsCE ? callerName : otherName,
    actorUuid: actor.userUuid,
    actorPosition: callerIsMaster ? 'Master' : 'Chief Engineer',
  });

  // On shore: sweep immediately to close any waiting extension
  if (!(await isShipInstance())) {
    await approvalService.sweepDeactivationPermits(permit.vesselId).catch(() => {});
  }

  return updated;
}

/**
 * Evaluate the pure permitGate for a Work Order (Section 9).
 */
export async function evaluateWorkOrderPermitGate(workOrderId: string): Promise<PermitGateResult> {
  const settings = await settingsRepo.getDeactivationPermitSettings();
  if (!settings.enabled) return { allowed: true, reason: null, code: 'OK' };

  const wo = await repo.findWorkOrder(workOrderId);
  if (!wo || wo.isDeleted) return { allowed: true, reason: null, code: 'OK' };

  const req = permitRequirement(
    {
      deactivationPermitConfig: wo.deactivationPermitConfig,
      workOrderType: wo.workOrderType ?? null,
      takesOutOfService: wo.takesOutOfService ?? null,
      estimatedOutOfServiceHours: wo.estimatedOutOfServiceHours ?? null,
    },
    { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
  );

  const [onShip, allWaivers, allLinkedPermits] = await Promise.all([
    isShipInstance(),
    repo.findAllWaiversForWorkOrder(wo.wouuid),
    repo.findAllPermitsForWorkOrder(wo.wouuid),
  ]);

  let waiverApproved = false;
  for (const w of allWaivers) {
    const wActions = await repo.findOfficeActionsForWaiver(w.dpwvuuid);
    if (waiverStatus(w, wActions, onShip ? 'ship' : 'shore') === 'waived') {
      waiverApproved = true;
      break;
    }
  }

  const linkedPermits = [];
  for (const { link, permit } of allLinkedPermits) {
    const [subs, actions] = await Promise.all([
      repo.findSubmissionsForPermit(permit.dpuuid),
      repo.findOfficeActionsForPermit(permit.dpuuid),
    ]);
    const st = permitStatus({
      permit,
      submissions: subs,
      officeActions: actions,
      side: onShip ? 'ship' : 'shore',
    });

    // Link is accepted if it was part of an approved permit version OR its link request submission was approved
    const linkSub = subs.find((s) => s.kind === 'link' && (s.snapshot as { linkUuid?: string })?.linkUuid === link.dpwuuid);
    let linkAccepted = false;
    if (linkSub) {
      linkAccepted = actions.some((a) => a.submissionUuid === linkSub.dpsuuid && a.action === 'approved');
    } else {
      // Part of a permit submission snapshot that was approved
      linkAccepted = subs.some((s) => {
        if (s.kind !== 'permit') return false;
        const approved = actions.some((a) => a.submissionUuid === s.dpsuuid && a.action === 'approved');
        if (!approved) return false;
        const snap = (s.snapshot ?? {}) as { linkedWorkOrders?: Array<{ workOrderId?: string }> };
        return Array.isArray(snap.linkedWorkOrders) && snap.linkedWorkOrders.some((lw) => lw.workOrderId === wo.wouuid);
      });
    }

    linkedPermits.push({
      permitNo: permit.permitNo,
      status: st,
      lastSubmissionNo: permit.lastSubmissionNo,
      linkAccepted,
    });
  }

  return permitGate({
    enabled: settings.enabled,
    requirement: req,
    waiverApproved,
    linkedPermits,
  });
}

export async function assertWorkOrderPermitGate(workOrderId: string): Promise<void> {
  const gate = await evaluateWorkOrderPermitGate(workOrderId);
  if (!gate.allowed) {
    throw new ValidationError(
      gate.reason || 'Submission locked: report job completion and reactivation in Part P first. You can still save a draft.',
      { code: `DEACTIVATION_PERMIT_${gate.code}` },
    );
  }
}

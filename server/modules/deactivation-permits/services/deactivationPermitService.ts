import {
  calculatePermitStatus,
  calculateWaiverStatus,
  isWorkOrderSubmittedForPermitQuestions,
  normalizeDeactivationPermitConfig,
  permitRequirement,
  type ChecklistAnswerValue,
  type PermitChecklistAnswer,
  type PermitContents,
  type PermitDocumentRef,
} from '@shared/deactivationPermit';
import type { DeactivationPermitChecklistItem, WorkOrder } from '@shared/schema';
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
import * as settingsRepo from '../repositories/deactivationPermitSettingsRepository';
import * as repo from '../repositories/deactivationPermitRepository';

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
    // Server-owned fields preserved intact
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

  const [editableHere, onShip, vessel, comp, batch, openPermit, openWaiver, activeChecklist] = await Promise.all([
    formsAreEditableHere(wo.vesselId),
    isShipInstance(),
    repo.findVessel(wo.vesselId),
    wo.componentCode ? repo.findComponent(wo.vesselId, wo.componentCode) : Promise.resolve(undefined),
    getBatch(wo.wouuid),
    repo.findOpenPermitForWorkOrder(wo.wouuid),
    repo.findOpenWaiverForWorkOrder(wo.wouuid),
    settingsRepo.listChecklistItems(true),
  ]);

  const req = permitRequirement(
    {
      deactivationPermitConfig: wo.deactivationPermitConfig,
      workOrderType: wo.workOrderType ?? null,
      takesOutOfService: wo.takesOutOfService ?? null,
      estimatedOutOfServiceHours: wo.estimatedOutOfServiceHours ?? null,
    },
    { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
  );

  let linkedWorkOrders: Array<{ workOrderId: string; workOrderNo: string; jobTitle: string; isOrigin: boolean }> = [];
  let submissions: Awaited<ReturnType<typeof repo.findSubmissionsForPermit>> = [];
  let documents: Awaited<ReturnType<typeof repo.findDocumentsByIds>> = [];
  let permitStatus: string | null = null;
  let permitForScreen = openPermit;

  if (openPermit) {
    const [links, subs, officeActions] = await Promise.all([
      repo.findActiveLinksForPermit(openPermit.dpuuid),
      repo.findSubmissionsForPermit(openPermit.dpuuid),
      repo.findOfficeActionsForPermit(openPermit.dpuuid),
    ]);
    submissions = subs;

    // Step C #3: show ONLY files owned by this permit (contents.documentIds)
    const permitContents = (openPermit.contents ?? {}) as PermitContents;
    const ownedIds = Array.isArray(permitContents.documentIds) ? permitContents.documentIds : [];
    documents = await repo.findDocumentsByIds(ownedIds);

    // Step C #4: for an unsent draft, sync displayed checklist with currently active Admin items
    if (openPermit.lastSubmissionNo === 0) {
      permitForScreen = {
        ...openPermit,
        contents: {
          ...permitContents,
          checklist: buildAuthoritativeChecklist(activeChecklist, undefined, permitContents.checklist),
        },
      };
    }

    for (const l of links) {
      const linkedWo = await repo.findWorkOrder(l.workOrderId);
      linkedWorkOrders.push({
        workOrderId: l.workOrderId,
        workOrderNo: linkedWo?.workOrderNo ?? l.workOrderId,
        jobTitle: linkedWo?.jobTitle ?? '',
        isOrigin: Boolean(l.isOrigin),
      });
    }

    // Step C #2: remove is_sync from status; use office action `received`
    const latestPermitSub = [...subs].reverse().find((s) => s.kind === 'permit');
    const hasReceivedAction = latestPermitSub
      ? officeActions.some((a) => a.submissionUuid === latestPermitSub.dpsuuid && a.action === 'received')
      : false;
    permitStatus = calculatePermitStatus(openPermit, {
      isShip: onShip,
      hasReceivedAction,
    });
  } else {
    // Only show unused waiver docs (not used by any earlier waiver on this WO)
    const [allPermitDocs, priorWaivers] = await Promise.all([
      listPermitDocuments(wo.wouuid),
      repo.findAllWaiversForWorkOrder(wo.wouuid),
    ]);
    const usedByWaivers = new Set<string>();
    for (const w of priorWaivers) {
      const wDocs = Array.isArray(w.documents) ? (w.documents as Array<{ id?: string }>) : [];
      for (const d of wDocs) if (d?.id) usedByWaivers.add(d.id);
    }
    documents = allPermitDocs.filter((d) => d.documentType === 'permitWaiverDocument' && !usedByWaivers.has(d.id));
  }

  let waiverStatus: string | null = null;
  if (openWaiver) {
    const waiverActions = await repo.findOfficeActionsForWaiver(openWaiver.dpwvuuid);
    const hasReceivedAction = waiverActions.some((a) => a.action === 'received');
    waiverStatus = calculateWaiverStatus({ isShip: onShip, hasReceivedAction });
  }

  const isUnplanned = (wo.workOrderType ?? '').trim().toLowerCase() === 'unplanned';

  return {
    enabled: settings.enabled,
    threshold: { enabled: settings.thresholdEnabled, hours: settings.thresholdHours },
    requirement: req,
    editableHere,
    isMaster: isMaster(actor),
    isShip: onShip,
    isInBatch: batch !== null,
    workOrderSubmitted: isWorkOrderSubmittedForPermitQuestions(wo.status),
    vesselName: vessel?.name ?? wo.vesselId,
    equipment: {
      componentId: comp?.cuuid ?? '',
      componentCode: comp?.componentCode ?? wo.componentCode ?? '',
      componentName: comp?.name ?? wo.component ?? '',
      critical: Boolean(comp?.critical),
    },
    maintenanceCase: isUnplanned ? 'Unplanned Maintenance' : 'Planned Maintenance',
    permit: permitForScreen ? { ...permitForScreen, status: permitStatus } : null,
    linkedWorkOrders,
    submissions,
    waiver: openWaiver ? { ...openWaiver, status: waiverStatus } : null,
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

  // No-open-permit and no-open-waiver checks are enforced INSIDE the transaction after the advisory lock.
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

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('This permit has already been submitted and is locked.');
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

  const activeChecklist = await settingsRepo.listChecklistItems(true);
  const activeChecklistMap = new Map(activeChecklist.map((item) => [item.dpcuuid, item.itemText]));

  const expectedSubmissionNo = body.expectedSubmissionNo ?? 0;

  // Step C #5 & #13: All reads (permit, links, linked WO statuses, documents) and the submission write
  // happen INSIDE one advisory-locked transaction.
  return repo.submitPermitInTx({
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

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('Available after the next update');
  }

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

  return repo.addPermitWorkOrderLinkInTx({
    permitUuid: permit.dpuuid,
    workOrderId: wo.wouuid,
    vesselId: permit.vesselId,
    actorUuid: actor.userUuid,
    actorName: actor.name,
  });
}

export async function unlinkWorkOrderFromPermit(dpuuid: string, workOrderId: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  assertVesselAccess(actor, permit.vesselId);
  await assertEditableHere(permit.vesselId);

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('Available after the next update');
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

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('Cannot upload files after the permit has been submitted.');
  }
  if (documentType !== 'permitRiskAssessment' && documentType !== 'permitEmailEvidence') {
    throw new ValidationError('Permit document type must be permitRiskAssessment or permitEmailEvidence.');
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

  // Record doc.id in permit's own contents.documentIds (server-only)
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

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('Cannot remove files after the permit has been submitted.');
  }

  // Server delete check also verifies the doc is not referenced in any submission/waiver
  await deleteDocument(documentId);

  const prevContents = (permit.contents ?? {}) as PermitContents;
  const ownedIds = Array.isArray(prevContents.documentIds) ? prevContents.documentIds : [];
  if (ownedIds.includes(documentId)) {
    const nextContents: PermitContents = {
      ...prevContents,
      documentIds: ownedIds.filter((id) => id !== documentId),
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

  // Step C #3: take ONLY the documentIds explicitly sent with this waiver request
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

  return repo.createWaiverInTx({
    workOrderId: wo.wouuid,
    vesselId: wo.vesselId,
    reason,
    documents: documentRefs,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });
}

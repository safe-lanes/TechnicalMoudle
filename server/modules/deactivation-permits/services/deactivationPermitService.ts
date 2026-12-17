import {
  calculatePermitStatus,
  calculateWaiverStatus,
  isWorkOrderSubmittedForPermitQuestions,
  normalizeDeactivationPermitConfig,
  permitRequirement,
  type PermitChecklistAnswer,
  type PermitContents,
  type PermitDocumentRef,
  type PermitSubmissionSnapshot,
} from '@shared/deactivationPermit';
import type { WorkOrder } from '@shared/schema';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';
import { formsAreEditableHere } from '../../form-library/services/workOrderFormService';
import { getBatch } from '../../work-orders/services/workOrderBatchService';
import {
  computeDocumentSha256,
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
  let documents: Awaited<ReturnType<typeof listPermitDocuments>> = [];
  let permitStatus: string | null = null;

  if (openPermit) {
    const [links, subs] = await Promise.all([
      repo.findActiveLinksForPermit(openPermit.dpuuid),
      repo.findSubmissionsForPermit(openPermit.dpuuid),
    ]);
    submissions = subs;
    const originLink = links.find((l) => l.isOrigin) ?? links[0];
    if (originLink) {
      documents = await listPermitDocuments(originLink.workOrderId);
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
    const latestSub = subs[subs.length - 1];
    permitStatus = calculatePermitStatus(openPermit, {
      isShip: onShip,
      latestSubmissionSynced: latestSub ? Boolean(latestSub.isSync) : false,
    });
  } else {
    documents = await listPermitDocuments(wo.wouuid);
  }

  const waiverStatus = openWaiver
    ? calculateWaiverStatus({ isShip: onShip, synced: Boolean(openWaiver.isSync) })
    : null;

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
    permit: openPermit ? { ...openPermit, status: permitStatus } : null,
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
  if (await repo.findOpenPermitForWorkOrder(wo.wouuid)) {
    throw new ConflictError('An open deactivation permit already exists for this work order.');
  }
  if (await repo.findOpenWaiverForWorkOrder(wo.wouuid)) {
    throw new ConflictError('A deactivation permit waiver request already exists for this work order.');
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

  const initialChecklist: PermitChecklistAnswer[] = activeChecklist.map((item) => ({
    itemUuid: item.dpcuuid,
    itemText: item.itemText,
    answer: null,
  }));

  const initialContents: PermitContents = {
    place: '',
    vesselLocation: null,
    checklist: initialChecklist,
    reasonForShutdown: '',
    worstCaseScenario: '',
    alternativeBackupEquipment: '',
    recoveryAndMitigatingActions: '',
    requiredSparesAndToolsOnBoard: '',
    changeToOperatingProcedure: '',
    additionalSafetyProcedures: '',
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
  body: { contents?: PermitContents; windowFrom?: string | null; windowTo?: string | null },
  actor: PermitActor,
) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
  await assertEditableHere(permit.vesselId);

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('This permit has already been submitted and is locked.');
  }

  const prevContents = (permit.contents ?? {}) as PermitContents;
  const nextContents: PermitContents = {
    ...prevContents,
    ...(body.contents ?? {}),
  };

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
  await assertEditableHere(permit.vesselId);

  if (!isMaster(actor)) {
    throw new ForbiddenError('Only the Master can submit a deactivation permit to the office.');
  }

  const expectedSubmissionNo = body.expectedSubmissionNo ?? 0;
  if (permit.lastSubmissionNo !== expectedSubmissionNo) {
    throw new ConflictError('This permit was already submitted or changed in the meantime.');
  }

  const contents = (permit.contents ?? {}) as PermitContents;
  const errors: string[] = [];

  if (contents.vesselLocation !== 'at_sea' && contents.vesselLocation !== 'in_port') {
    errors.push('Select Vessel Location (At Sea or In Port / Anchorage).');
  }

  const checklist = Array.isArray(contents.checklist) ? contents.checklist : [];
  if (checklist.length === 0) {
    errors.push('Pre-commencement checklist is empty.');
  } else {
    const unanswered = checklist.filter((c) => c.answer !== 'yes' && c.answer !== 'no' && c.answer !== 'na');
    if (unanswered.length > 0) {
      errors.push(`Answer all pre-commencement checklist items (${unanswered.length} unanswered).`);
    }
  }

  if (!contents.reasonForShutdown?.trim()) errors.push('Reason for shutdown is required.');
  if (!contents.worstCaseScenario?.trim()) errors.push('Worst case scenario is required.');
  if (!contents.alternativeBackupEquipment?.trim()) errors.push('Alternative backup equipment / systems is required.');
  if (!contents.recoveryAndMitigatingActions?.trim()) errors.push('Recovery and mitigating actions is required.');
  if (!contents.requiredSparesAndToolsOnBoard?.trim()) errors.push('Required spares and tools on board is required.');

  if (!permit.windowFrom || !permit.windowTo) {
    errors.push('Requested shutdown window From and To (UTC) are required.');
  } else if (permit.windowTo.getTime() <= permit.windowFrom.getTime()) {
    errors.push('Requested shutdown window To must be later than From.');
  }

  const originWoId = await resolveOriginWorkOrderId(permit.dpuuid);
  const allPermitDocs = await listPermitDocuments(originWoId);
  const raDocs = allPermitDocs.filter((d) => d.documentType === 'permitRiskAssessment');
  if (raDocs.length === 0) {
    errors.push('At least one Risk Assessment file is required.');
  }

  if (errors.length > 0) {
    throw new ValidationError(errors.join(' '), { details: errors });
  }

  // Warnings for any "No" checklist answers — do NOT block submission, keep in snapshot
  const noAnswerWarnings = checklist
    .filter((c) => c.answer === 'no')
    .map((c) => `Checklist item answered "No": ${c.itemText}`);

  // Compute SHA-256 from stored bytes of every permit document attached to the origin WO
  const permitDocsToHash = allPermitDocs.filter(
    (d) => d.documentType === 'permitRiskAssessment' || d.documentType === 'permitEmailEvidence',
  );
  const documentRefs: PermitDocumentRef[] = [];
  for (const doc of permitDocsToHash) {
    const hashed = await computeDocumentSha256(doc.id);
    documentRefs.push({
      id: doc.id,
      fileName: hashed.fileName,
      fileSize: hashed.fileSize,
      sha256: hashed.sha256,
      documentType: hashed.documentType,
    });
  }

  const [vessel, comp, links, originWo] = await Promise.all([
    repo.findVessel(permit.vesselId),
    repo.findComponentByUuid(permit.componentId),
    repo.findActiveLinksForPermit(permit.dpuuid),
    repo.findWorkOrder(originWoId),
  ]);

  const linkedWorkOrders = [];
  for (const l of links) {
    const linkedWo = await repo.findWorkOrder(l.workOrderId);
    linkedWorkOrders.push({
      workOrderId: l.workOrderId,
      workOrderNo: linkedWo?.workOrderNo ?? l.workOrderId,
      jobTitle: linkedWo?.jobTitle ?? '',
      isOrigin: Boolean(l.isOrigin),
    });
  }

  const isUnplanned = (originWo?.workOrderType ?? '').trim().toLowerCase() === 'unplanned';
  const snapshot: PermitSubmissionSnapshot = {
    permitNo: permit.permitNo,
    vesselName: vessel?.name ?? permit.vesselId,
    equipmentName: comp?.name ?? originWo?.component ?? '',
    equipmentCode: comp?.componentCode ?? originWo?.componentCode ?? '',
    maintenanceCase: isUnplanned ? 'Unplanned Maintenance' : 'Planned Maintenance',
    contents,
    windowFrom: permit.windowFrom ? permit.windowFrom.toISOString() : null,
    windowTo: permit.windowTo ? permit.windowTo.toISOString() : null,
    linkedWorkOrders,
    documents: documentRefs,
    noAnswerWarnings,
  };

  const result = await repo.submitPermitInTx({
    before: permit,
    expectedSubmissionNo,
    snapshot: snapshot as unknown as Record<string, unknown>,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });

  return {
    permit: result.permit,
    submission: result.submission,
    warnings: noAnswerWarnings,
  };
}

export async function deletePermitDraft(dpuuid: string, actor: PermitActor) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');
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
  const existingPermit = await repo.findOpenPermitForWorkOrder(wo.wouuid);
  if (existingPermit) {
    throw new ConflictError(
      existingPermit.dpuuid === permit.dpuuid
        ? 'This work order is already linked to this permit.'
        : `This work order is already linked to permit ${existingPermit.permitNo}.`,
    );
  }
  if (await repo.findOpenWaiverForWorkOrder(wo.wouuid)) {
    throw new ConflictError('This work order already has an open waiver request.');
  }

  return repo.addPermitWorkOrderLink({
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

export async function listLinkableWorkOrders(dpuuid: string) {
  await requireFeatureEnabled();
  const permit = await repo.findPermitByUuid(dpuuid);
  if (!permit || permit.isDeleted) throw new NotFoundError('Deactivation permit not found.');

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
  await assertEditableHere(permit.vesselId);

  if (permit.lastSubmissionNo > 0) {
    throw new ConflictError('Cannot upload files after the permit has been submitted.');
  }
  if (documentType !== 'permitRiskAssessment' && documentType !== 'permitEmailEvidence') {
    throw new ValidationError('Permit document type must be permitRiskAssessment or permitEmailEvidence.');
  }

  const originWoId = await resolveOriginWorkOrderId(permit.dpuuid);
  const existing = (await listPermitDocuments(originWoId)).filter((d) => d.documentType === documentType);
  if (existing.length >= MAX_FILES_PER_PERMIT_OR_WAIVER) {
    throw new ValidationError(`Maximum of ${MAX_FILES_PER_PERMIT_OR_WAIVER} files per permit for this type reached.`);
  }

  return uploadDocument(originWoId, permit.vesselId, documentType, file, actor.name || actor.userUuid || 'system', {
    skipPerWorkOrderLimit: true,
  });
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
  await assertEditableHere(wo.vesselId);

  if (await repo.findOpenWaiverForWorkOrder(wo.wouuid)) {
    throw new ConflictError('A waiver request has already been sent for this work order.');
  }

  const existing = (await listPermitDocuments(wo.wouuid)).filter((d) => d.documentType === 'permitWaiverDocument');
  if (existing.length >= MAX_FILES_PER_PERMIT_OR_WAIVER) {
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

  if (await repo.findOpenPermitForWorkOrder(wo.wouuid)) {
    throw new ConflictError('Cannot request a waiver while an open deactivation permit exists on this work order.');
  }
  if (await repo.findOpenWaiverForWorkOrder(wo.wouuid)) {
    throw new ConflictError('A waiver request already exists for this work order.');
  }

  const reason = String(body.reason ?? '').trim();
  if (!reason) {
    throw new ValidationError('Reason is required for a deactivation permit waiver request.');
  }

  const waiverDocs = (await listPermitDocuments(wo.wouuid)).filter((d) => d.documentType === 'permitWaiverDocument');
  const wantedIds = Array.isArray(body.documentIds) && body.documentIds.length > 0
    ? new Set(body.documentIds)
    : new Set(waiverDocs.map((d) => d.id));

  const documentRefs: PermitDocumentRef[] = [];
  for (const doc of waiverDocs.filter((d) => wantedIds.has(d.id))) {
    const hashed = await computeDocumentSha256(doc.id);
    documentRefs.push({
      id: doc.id,
      fileName: hashed.fileName,
      fileSize: hashed.fileSize,
      sha256: hashed.sha256,
      documentType: hashed.documentType,
    });
  }

  return repo.createWaiver({
    workOrderId: wo.wouuid,
    vesselId: wo.vesselId,
    reason,
    documents: documentRefs,
    actorUuid: actor.userUuid,
    actorName: actor.name,
    actorPosition: actor.position,
  });
}

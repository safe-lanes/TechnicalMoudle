/**
 * Forms on the Work Order (Work Order section B1, mig 200) — Stage 3 of Forms on Jobs and Work Orders.
 * Requirement: Jeevan's Form Integration plan v8, Stage 3; plan of 30-Nov/1-Dec-2026 (states Blank / Draft /
 * Completed); decisions of Sahil and Jeevan of 2-Dec-2026.
 *
 * Rules enforced HERE (the only write path for the forms of a Work Order):
 *  - the form list of a Work Order is written when the Work Order is generated (storage layer) and never changes
 *    afterwards, except by "Save as new copy";
 *  - a form is filled where the Work Order is worked: on the vessel's own installation, or in the office when the
 *    vessel has no installation of its own. Elsewhere the forms are read-only (the office never edits a vessel's form);
 *  - Blank: the untouched copy (shows the Job's current copy, so a Blank form always has the latest revision).
 *    Draft: saved with changes; the lock stays closed. Completed: the user pressed Mark form as completed;
 *  - only Word / Excel without macros, the same kind as the blank form, at most 10 MB; every save is its own stored
 *    file (nothing is overwritten) and is kept in the local save history;
 *  - a Blank form cannot be completed; a Completed form takes no more saves; Reopen for editing takes it back to
 *    Draft until it is approved or the Work Order is submitted; Discard draft (reason mandatory) takes it to Blank;
 *  - Reopen and Discard may be used by anyone who can edit the Work Order;
 *  - after the Work Order is submitted its forms are locked; when it is sent back for correction they can be
 *    reopened again (the submitted version stays in the history);
 *  - recording the work and submitting the Work Order wait for the required forms (workOrderFormGate).
 * Only a Completed version goes to the office (file sync); drafts stay where they are made.
 */
import {
  FORM_LEVEL_INFO, workOrderFormReasonInput,
  type FormLevel, type FormLibraryCategory, type WorkOrderFormApproval, type WorkOrderFormEventView, type WorkOrderFormGate,
  type WorkOrderFormList, type WorkOrderFormState, type WorkOrderFormView,
} from '@shared/pmsFormLibraryContracts';
import type { WorkOrder, WorkOrderFormEvent, WorkOrderFormRow } from '@shared/schema';
import * as woRepo from '../repositories/workOrderFormRepository';
import * as repo from '../repositories/formLibraryRepository';
import { checkFormFile } from './formFileCheck';
import { formFileIsHere, keySegment, readFormFile, removeFormFile, saveFormFile } from './formFileStore';
import { NotFoundError, ValidationError, ForbiddenError, ConflictError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';
import { FileSyncProcessor } from '../../sync/fileSyncProcessor';
import { assertCleanUserUpload } from '../../../services/fileScanService';
import { vesselHasOwnInstallation } from '../../work-orders/services/vesselInstallationService';
import type { FormLibraryFileExtension } from '@shared/pmsFormLibraryContracts';

export interface Actor {
  userUuid: string | null; name: string | null; position: string | null;
  role: string; userType?: string | null; vesselId?: string | null;
}
export interface UploadedFile { originalname: string; mimetype?: string | null; buffer: Buffer }

/** Persisted Work Order statuses in which the Work Order is with an approver or finished: its forms are locked. */
const SUBMITTED_STATUSES = new Set(['Pending Approval', 'Pending Office Review', 'Completed', 'Approved', 'Cancelled']);
export const workOrderIsSubmitted = (wo: { status?: string | null }) => SUBMITTED_STATUSES.has(String(wo.status ?? ''));

const isShipUser = (actor: Actor) => actor.role === 'Ship' || actor.userType === 'Ship';
const extensionOf = (fileName: string) => { const dot = fileName.lastIndexOf('.'); return dot >= 0 ? fileName.slice(dot).toLowerCase() : ''; };

const EVENT_LABELS: Record<string, string> = {
  completed: 'Marked as completed', reopened: 'Reopened for editing', discarded: 'Draft discarded', copy_added: 'New copy added',
  approval_requested: 'Sent for office approval', approved: 'Approved', rejected: 'Rejected', withdrawn: 'Approval request withdrawn',
  revoked: 'Approval revoked', overridden: 'Overridden by Master', role_approved: 'Approved by reviewer', role_rejected: 'Rejected by reviewer',
  approval_started: 'Approval request started in the office', copy_removed: 'Copy removed',
};

// ── who may edit, and where ───────────────────────────────────────────────────────────────────────

async function loadWorkOrder(workOrderId: string): Promise<WorkOrder & { wouuid: string; vesselId: string }> {
  const wo = await woRepo.getWorkOrder(workOrderId);
  if (!wo || !wo.wouuid) throw new NotFoundError('Work order not found');
  if (!wo.vesselId) throw new ValidationError('This work order has no vessel.');
  return wo as WorkOrder & { wouuid: string; vesselId: string };
}

function assertVesselAccess(actor: Actor, vesselId: string): void {
  if (isShipUser(actor) && actor.vesselId && actor.vesselId !== vesselId) throw new ForbiddenError('Cannot access the forms of another vessel');
}

/**
 * Forms are filled where the Work Order is worked: on the vessel's own installation, or in the office when the
 * vessel has no installation of its own.
 */
export async function formsAreEditableHere(vesselId: string): Promise<boolean> {
  if (await isShipInstance()) return true;
  return !(await vesselHasOwnInstallation(vesselId));
}

// ── what is blocked ───────────────────────────────────────────────────────────────────────────────

/** Whether the form counts as done for its level. Extra copies and Optional forms never block anything. */
function isSatisfied(row: WorkOrderFormRow): boolean {
  if (row.whenNeeded === 'office_approval') return row.approvalStatus === 'approved' || (!!row.overrideAt && row.approvalStatus !== 'revoked');
  if (row.whenNeeded === 'attach_before_start' || row.whenNeeded === 'attach_before_submit') return row.state === 'completed';
  return true;
}
const isRequired = (row: WorkOrderFormRow) => row.copyNo === 1 && row.whenNeeded !== 'optional';

/**
 * Why the work cannot be recorded yet. When every open before-work form is already completed and only the office
 * approval is missing, the crew is told to wait for the office instead of being told to complete a form.
 */
function workLockReasonOf(open: WorkOrderFormRow[]): string {
  const waiting = open.filter((r) => r.whenNeeded === 'office_approval' && r.state === 'completed' && r.approvalStatus === 'awaiting');
  if (waiting.length === open.length) {
    return `Form approval is pending (${waiting.map((r) => r.formName).join(', ')}). Please wait for office approval before recording or submitting the work.`;
  }
  return 'Complete the before-work forms to record the work.';
}

export function gateOf(rows: WorkOrderFormRow[]): WorkOrderFormGate {
  const required = rows.filter(isRequired);
  const beforeWork = required.filter((r) => r.whenNeeded === 'office_approval' || r.whenNeeded === 'attach_before_start');
  const openBeforeWork = beforeWork.filter((r) => !isSatisfied(r));
  const submitBlockReasons: string[] = [];
  for (const r of required) {
    if (isSatisfied(r)) continue;
    if (r.whenNeeded === 'office_approval') {
      submitBlockReasons.push(r.state === 'completed' ? `${r.formName}: waiting for office approval` : `${r.formName}: complete the form and get it approved by the office`);
    } else submitBlockReasons.push(`${r.formName}: mark the form as completed`);
  }
  const overrideWarnings = rows.filter((r) => r.overrideAt && r.approvalStatus !== 'approved').map((r) =>
    r.approvalStatus === 'rejected'
      ? `${r.formName}: rejected by the office after the Master override. Correct the form and get it approved.`
      : `${r.formName}: unlocked by Master override; the office has not approved the form yet.`);
  return {
    workAllowed: openBeforeWork.length === 0,
    workLockReason: openBeforeWork.length === 0 ? null : workLockReasonOf(openBeforeWork),
    submitAllowed: submitBlockReasons.length === 0, submitBlockReasons, overrideWarnings,
  };
}

/** For the Work Order module: what the forms of a Work Order block right now (no forms = nothing is blocked). */
export async function gateForWorkOrder(workOrderId: string): Promise<WorkOrderFormGate> {
  const own = gateOf(await woRepo.listWorkOrderForms(workOrderId));
  // Work Order Batching (9-Dec-2026): the Master of a batch also waits for the forms of its Inherited work orders.
  const { mergeBatchGate } = await import('../../work-orders/services/workOrderBatchFormService');
  return mergeBatchGate(workOrderId, own);
}

// ── views ─────────────────────────────────────────────────────────────────────────────────────────

function statusLine(row: WorkOrderFormRow): string {
  const approval = row.approvalStatus as WorkOrderFormApproval;
  if (approval === 'approved') return 'Approved - form is locked';
  if (row.state === 'blank') return 'Blank';
  if (row.state === 'draft') return approval === 'rejected' ? 'Rejected by the office - correct and complete again' : approval === 'revoked' ? 'Approval revoked - correct and complete again' : 'Draft, not completed';
  if (approval === 'awaiting') return 'Completed - awaiting office approval';
  if (approval === 'rejected') return 'Rejected by the office';
  return 'Completed';
}

function lockedReason(row: WorkOrderFormRow, wo: WorkOrder, editableHere: boolean, inheritedMasterNo: string | null = null): string | null {
  if (!editableHere) return 'This form is filled on the vessel. The office can read it once it is completed.';
  if (inheritedMasterNo !== null && !workOrderIsSubmitted(wo)) return `This work order is an Inherited work order: its forms are filled on the Master work order ${inheritedMasterNo}. This is its own copy.`;
  if (workOrderIsSubmitted(wo)) return 'The work order is submitted. Its forms are locked.';
  if (row.approvalStatus === 'approved') return 'Approved by the office. The form is locked.';
  return null;
}

function eventView(e: WorkOrderFormEvent): WorkOrderFormEventView {
  return {
    event: e.event, label: EVENT_LABELS[e.event] ?? e.event, versionNo: e.versionNo ?? null, remarks: e.remarks ?? null,
    actorName: e.actorName ?? null, actorPosition: e.actorPosition ?? null, occurredAt: new Date(e.occurredAt).toISOString(),
  };
}

async function fileToShow(row: WorkOrderFormRow) {
  if (row.state !== 'blank' && row.fileKey) return { fileKey: row.fileKey, backend: row.storageBackend ?? 'local', fileName: row.fileName, fileSize: row.fileSize, revisionNo: row.sourceRevisionNo };
  const template = row.jobFormUuid ? await repo.findJobForm(row.jobFormUuid) : undefined;
  if (!template) return null;
  return { fileKey: template.fileKey, backend: template.storageBackend, fileName: null, fileSize: template.fileSize, revisionNo: template.sourceRevisionNo };
}

/** Who saved the current draft last, from the saves kept on this installation (saves are not sent to the other side). */
async function lastSavedOf(row: WorkOrderFormRow): Promise<{ at: string; byName: string | null } | null> {
  if (row.state === 'blank') return null;
  const saves = (await woRepo.listWorkOrderFormSaves(row.wofuuid)).filter((s) => !s.discardedAt);
  const last = saves.reduce<typeof saves[number] | null>((best, s) => (!best || s.saveNo > best.saveNo ? s : best), null);
  return last ? { at: new Date(last.savedAt).toISOString(), byName: last.savedByName ?? null } : null;
}

async function view(row: WorkOrderFormRow, position: number, wo: WorkOrder, editableHere: boolean, events: WorkOrderFormEvent[], actor: Actor, inheritedMasterNo: string | null = null): Promise<WorkOrderFormView> {
  const level = row.whenNeeded as FormLevel;
  const state = row.state as WorkOrderFormState;
  const file = await fileToShow(row);
  const locked = lockedReason(row, wo, editableHere, inheritedMasterNo);
  const open = locked === null;
  return {
    wofuuid: row.wofuuid, workOrderId: row.workOrderId, formId: row.formId, formName: row.formName,
    section: row.section as FormLibraryCategory, whenNeeded: level, whenNeededLabel: FORM_LEVEL_INFO[level]?.label ?? row.whenNeeded,
    position, copyNo: row.copyNo, state, stateLabel: state === 'blank' ? 'Blank' : state === 'draft' ? 'Draft, not completed' : 'Completed',
    approvalStatus: row.approvalStatus as WorkOrderFormApproval, statusLine: statusLine(row),
    satisfied: isSatisfied(row), required: isRequired(row),
    revisionNo: file?.revisionNo ?? null, fileName: row.state === 'blank' ? null : row.fileName, fileSize: file?.fileSize ?? null,
    fileAvailable: !!file && formFileIsHere(file.fileKey, file.backend),
    completedAt: row.completedAt ? new Date(row.completedAt).toISOString() : null, completedByName: row.completedByName ?? null,
    lastSaved: await lastSavedOf(row),
    override: row.overrideAt ? { at: new Date(row.overrideAt).toISOString(), byName: row.overrideByName ?? null, reason: row.overrideReason ?? null } : null,
    can: {
      edit: open && state !== 'completed', upload: open && state !== 'completed',
      complete: open && state === 'draft', reopen: open && state === 'completed', discard: open && state === 'draft',
      addCopy: open && row.copyNo === 1, download: !!file,
      removeCopy: open && row.copyNo > 1 && state !== 'completed',
    },
    lockedReason: locked,
    history: events.filter((e) => e.workOrderFormUuid === row.wofuuid).map(eventView),
    approval: await (await import('./workOrderFormApprovalService')).approvalView(row, actor, wo),
  };
}

export async function listForWorkOrder(workOrderId: string, actor: Actor): Promise<WorkOrderFormList> {
  const wo = await loadWorkOrder(workOrderId);
  assertVesselAccess(actor, wo.vesselId);
  // Work Order Batching: an Inherited work order shows its own copies read-only; a Master waits for the whole batch.
  const batchForms = await import('../../work-orders/services/workOrderBatchFormService');
  // 11-Dec-2026: for a Master, what each of its form rows means for the batch (read first: it also adds the
  // rows the batch needs on the Master, so they are in the list below).
  const leadInfo = await batchForms.leadFormBatchInfo(wo.wouuid, actor as never);
  const rows = await woRepo.listWorkOrderForms(wo.wouuid);
  const events = rows.length ? await woRepo.listWorkOrderFormEvents(wo.wouuid) : [];
  const editableHere = rows.length ? await formsAreEditableHere(wo.vesselId) : false;
  const inherited = rows.length ? await batchForms.inheritedMasterOf(wo.wouuid) : null;
  const inheritedMasterNo = inherited ? inherited.masterNo ?? '' : null;
  const section = async (key: FormLibraryCategory) => {
    // Numbering follows the Job's order; copies of one form share its number.
    const base = rows.filter((r) => r.section === key && r.copyNo === 1);
    const out: WorkOrderFormView[] = [];
    for (const r of rows.filter((x) => x.section === key)) {
      const origin = base.findIndex((b) => b.jobFormUuid === r.jobFormUuid && b.formId === r.formId);
      const one = await view(r, (origin >= 0 ? origin : out.length) + 1, wo, editableHere, events, actor, inheritedMasterNo);
      const info = r.copyNo === 1 ? leadInfo?.get(r.wofuuid) : undefined;
      out.push(info ? { ...one, batch: { masterId: info.masterId, key: info.key, level: info.level as FormLevel, levelLabel: info.levelLabel, requiredBy: info.requiredBy, awaiting: info.awaiting, decidable: info.decidable } } : one);
    }
    return out;
  };
  return { safety: await section('safety'), operational: await section('operational'), gate: await batchForms.mergeBatchGate(wo.wouuid, gateOf(rows)), editableHere };
}

// ── loading a form for a write ────────────────────────────────────────────────────────────────────

/** opts.viaBatch: the call makes an Inherited work order's own copy from its Master's form (Work Order Batching). */
export interface FormWriteOptions { viaBatch?: boolean }

async function loadForWrite(wofuuid: string, actor: Actor, opts: FormWriteOptions = {}) {
  const row = await woRepo.getWorkOrderForm(wofuuid);
  if (!row || row.isDeleted) throw new NotFoundError('Form not found on this work order');
  const wo = await loadWorkOrder(row.workOrderId);
  assertVesselAccess(actor, wo.vesselId);
  if (!opts.viaBatch) {
    const { inheritedMasterOf } = await import('../../work-orders/services/workOrderBatchFormService');
    const inherited = await inheritedMasterOf(wo.wouuid);
    if (inherited && !workOrderIsSubmitted(wo)) {
      throw new ConflictError(`This work order is an Inherited work order: its forms are filled on the Master work order ${inherited.masterNo ?? ''}. Remove it from the batch to fill its forms separately.`,
        { code: 'WO_FORM_FILLED_ON_MASTER', masterWorkOrderId: inherited.masterId });
    }
  }
  if (!(await formsAreEditableHere(wo.vesselId))) {
    throw new ForbiddenError('This form is filled on the vessel. The office can read it once it is completed.', { code: 'WO_FORM_READ_ONLY_HERE' });
  }
  if (workOrderIsSubmitted(wo)) throw new ConflictError('The work order is submitted. Its forms are locked.', { code: 'WO_FORM_WORK_ORDER_SUBMITTED' });
  if (row.approvalStatus === 'approved') throw new ConflictError('The form is approved by the office and is locked.', { code: 'WO_FORM_APPROVED' });
  return { row, wo };
}

const frozen = () => new ConflictError('The form was completed or changed by someone else in the meantime. Nothing was saved.', { code: 'WO_FORM_FROZEN' });

async function addEvent(row: WorkOrderFormRow, event: string, actor: Actor, extra: { versionNo?: number | null; remarks?: string | null; approvalRound?: number | null } = {}) {
  await woRepo.createWorkOrderFormEvent({
    workOrderFormUuid: row.wofuuid, workOrderId: row.workOrderId, vesselId: row.vesselId, event,
    versionNo: extra.versionNo ?? null, approvalRound: extra.approvalRound ?? null, remarks: extra.remarks ?? null,
    actorUuid: actor.userUuid, actorName: actor.name, actorPosition: actor.position,
  });
}

/** <Work Order ID>_<Form ID>[_copy n] with the extension of the form's kind. */
function workOrderFileName(wo: WorkOrder, row: WorkOrderFormRow, extension: string): string {
  const woId = wo.workOrderNo || wo.id || wo.wouuid;
  return `${keySegment(String(woId))}_${keySegment(row.formId)}${row.copyNo > 1 ? `_copy${row.copyNo}` : ''}${extension}`;
}

/** The kind of document the form must stay: the kind of its current file, or of the Job's copy while it is Blank. */
async function requiredExtension(row: WorkOrderFormRow): Promise<FormLibraryFileExtension | undefined> {
  const name = row.state !== 'blank' && row.fileName ? row.fileName : (row.jobFormUuid ? (await repo.findJobForm(row.jobFormUuid))?.fileName : undefined);
  const ext = name ? extensionOf(name) : '';
  return ext === '.docx' || ext === '.xlsx' ? ext : undefined;
}

// ── reads of the file ─────────────────────────────────────────────────────────────────────────────

/** The form's current file: its own file once it was saved, otherwise the blank form (the Job's current copy). */
export async function download(wofuuid: string, actor: Actor): Promise<{ buffer: Buffer; fileName: string; contentType: string; blank: boolean }> {
  const row = await woRepo.getWorkOrderForm(wofuuid);
  if (!row || row.isDeleted) throw new NotFoundError('Form not found on this work order');
  const wo = await loadWorkOrder(row.workOrderId);
  assertVesselAccess(actor, wo.vesselId);
  if (row.state !== 'blank' && row.fileKey) {
    const buffer = await readFormFile(row.fileKey, row.storageBackend ?? 'local');
    if (!buffer) throw new NotFoundError('The form file is not available on this server yet (it arrives by sync once the form is completed).');
    return { buffer, fileName: row.fileName || 'form', contentType: row.contentType || 'application/octet-stream', blank: false };
  }
  const template = row.jobFormUuid ? await repo.findJobForm(row.jobFormUuid) : undefined;
  if (!template) throw new NotFoundError('The blank form is not available.');
  const buffer = await readFormFile(template.fileKey, template.storageBackend);
  if (!buffer) throw new NotFoundError('The blank form is not available on this server yet (it arrives by sync).');
  return { buffer, fileName: workOrderFileName(wo, row, extensionOf(template.fileName)), contentType: template.contentType, blank: true };
}

// ── writes ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Saves one file as the form's current file (from the helper's Save, or from Upload). The form becomes a Draft.
 * Refused once the form is completed, approved, or the Work Order is submitted: the caller is told, nothing changes.
 */
export async function saveFile(wofuuid: string, file: UploadedFile | undefined, actor: Actor, via: 'helper' | 'upload', opts: FormWriteOptions = {}): Promise<WorkOrderFormRow> {
  if (!file) throw new ValidationError('No file received. Choose the filled form to upload.');
  const { row, wo } = await loadForWrite(wofuuid, actor, opts);
  if (row.state === 'completed') throw new ConflictError('The form is marked as completed. Use Reopen for editing to change it.', { code: 'WO_FORM_COMPLETED' });
  const expectedExtension = await requiredExtension(row);
  const checked = checkFormFile({ originalname: file.originalname, mimetype: file.mimetype, buffer: file.buffer }, { expectedExtension });
  const fileName = workOrderFileName(wo, row, checked.extension);
  await assertCleanUserUpload({ buffer: file.buffer, fileName, mimeType: checked.contentType, context: { module: 'form-library', route: `work-order-form-${via}` } });
  const saveNo = row.saveNo + 1;
  const fileKey = `work-orders/${keySegment(wo.vesselId)}/${keySegment(wo.wouuid)}/${keySegment(row.wofuuid)}_s${saveNo}_${Date.now()}_${fileName}`;
  const backend = await saveFormFile(fileKey, file.buffer, checked.contentType);
  const template = row.state === 'blank' && row.jobFormUuid ? await repo.findJobForm(row.jobFormUuid) : undefined;
  const updated = await woRepo.updateWorkOrderForm(row.wofuuid, {
    state: 'draft', fileName, fileKey, storageBackend: backend, contentType: checked.contentType, fileSize: checked.fileSize, sha256: checked.sha256,
    saveNo, ...(row.state === 'blank' ? { sourceRevisionNo: template?.sourceRevisionNo ?? row.sourceRevisionNo ?? null } : {}),
  }, actor.userUuid, ['blank', 'draft']);
  if (!updated) { await removeFormFile(fileKey, backend); throw frozen(); }
  await woRepo.createWorkOrderFormSave({
    workOrderFormUuid: row.wofuuid, saveNo, via, fileName, fileKey, storageBackend: backend, contentType: checked.contentType,
    fileSize: checked.fileSize, sha256: checked.sha256, savedByUuid: actor.userUuid, savedByName: actor.name,
  });
  return updated;
}

/** Mark form as completed: the form now counts as attached, and this exact version goes to the office. */
export async function complete(wofuuid: string, actor: Actor, opts: FormWriteOptions = {}): Promise<WorkOrderFormRow> {
  const { row } = await loadForWrite(wofuuid, actor, opts);
  if (row.state === 'blank') throw new ValidationError('A blank form cannot be marked as completed. Fill the form first.', { code: 'WO_FORM_BLANK' });
  if (row.state === 'completed') return row;
  if (!row.fileKey || !row.fileName || !row.contentType || row.fileSize == null || !row.sha256) throw new ConflictError('The form has no saved file.', { code: 'WO_FORM_NO_FILE' });
  const versionNo = row.completedVersionNo + 1;
  const now = new Date();
  const needsApproval = row.whenNeeded === 'office_approval' && row.copyNo === 1;
  const round = needsApproval ? row.approvalRound + 1 : row.approvalRound;
  const updated = await woRepo.updateWorkOrderForm(row.wofuuid, {
    state: 'completed', completedVersionNo: versionNo, completedAt: now, completedByUuid: actor.userUuid, completedByName: actor.name,
    ...(needsApproval ? { approvalStatus: 'awaiting', approvalRound: round, approvalVersionNo: versionNo, decidedAt: null, decidedByName: null, decisionRemarks: null } : {}),
  }, actor.userUuid, ['draft']);
  if (!updated) throw frozen();
  await woRepo.closeWorkOrderFormSessions(row.wofuuid, 'completed');
  const version = await woRepo.createWorkOrderFormVersion({
    workOrderFormUuid: row.wofuuid, workOrderId: row.workOrderId, vesselId: row.vesselId, versionNo,
    fileName: row.fileName, fileKey: row.fileKey, storageBackend: row.storageBackend ?? 'local', contentType: row.contentType,
    fileSize: row.fileSize, sha256: row.sha256, sourceRevisionNo: row.sourceRevisionNo ?? null,
    completedByUuid: actor.userUuid, completedByName: actor.name, completedAt: now,
  });
  await addEvent(updated, 'completed', actor, { versionNo });
  if (needsApproval) await addEvent(updated, 'approval_requested', actor, { versionNo, approvalRound: round });
  // Only a completed version leaves the installation where it was filled (best effort: never blocks the action).
  try { await FileSyncProcessor.queueFileForSync('work_order_form_versions', version.wfvuuid, version.fileKey, version.fileName, version.fileSize, version.vesselId); }
  catch (e) { console.error('[WorkOrderForms] file sync queue failed (non-fatal):', e); }
  // Where the form is filled in the office the approval request starts at once; from a vessel it starts when the
  // completed form arrives in the office by sync.
  if (needsApproval && !(await isShipInstance())) {
    const approvals = await import('./workOrderFormApprovalService');
    await approvals.startFormApproval(updated, actor.userUuid);
  }
  // Work Order Batching: a form completed on the Master gives every work order of the batch its own copy.
  if (!opts.viaBatch) {
    const { onFormCompleted } = await import('../../work-orders/services/workOrderBatchFormService');
    await onFormCompleted(updated, actor);
  }
  return updated;
}

/** Reopen for editing: back to Draft; the lock closes again. A waiting approval request is withdrawn. */
export async function reopen(wofuuid: string, actor: Actor, opts: FormWriteOptions = {}): Promise<WorkOrderFormRow> {
  const { row } = await loadForWrite(wofuuid, actor, opts);
  if (row.state !== 'completed') throw new ConflictError('Only a completed form can be reopened.', { code: 'WO_FORM_NOT_COMPLETED' });
  const wasAwaiting = row.approvalStatus === 'awaiting';
  const updated = await woRepo.updateWorkOrderForm(row.wofuuid, {
    state: 'draft', completedAt: null, completedByUuid: null, completedByName: null,
    ...(wasAwaiting ? { approvalStatus: 'none' } : {}),
  }, actor.userUuid, ['completed']);
  if (!updated) throw frozen();
  await addEvent(updated, 'reopened', actor, { versionNo: row.completedVersionNo });
  if (wasAwaiting) {
    await addEvent(updated, 'withdrawn', actor, { versionNo: row.completedVersionNo, approvalRound: row.approvalRound });
    const approvals = await import('./workOrderFormApprovalService');
    await approvals.onFormNoLongerWaiting(updated, 'The form was reopened for editing');
  }
  return updated;
}

/** Discard draft (reason mandatory): back to Blank. The discarded saves stay in the save history. */
export async function discard(wofuuid: string, body: unknown, actor: Actor): Promise<WorkOrderFormRow> {
  const { reason } = workOrderFormReasonInput.parse(body);
  const { row } = await loadForWrite(wofuuid, actor);
  if (row.state !== 'draft') throw new ConflictError('Only a draft can be discarded.', { code: 'WO_FORM_NOT_DRAFT' });
  const updated = await woRepo.updateWorkOrderForm(row.wofuuid, {
    state: 'blank', fileName: null, fileKey: null, storageBackend: null, contentType: null, fileSize: null, sha256: null, sourceRevisionNo: null,
    ...(row.approvalStatus === 'rejected' || row.approvalStatus === 'revoked' ? {} : { approvalStatus: 'none' }),
  }, actor.userUuid, ['draft']);
  if (!updated) throw frozen();
  await woRepo.closeWorkOrderFormSessions(row.wofuuid, 'discarded');
  await woRepo.discardWorkOrderFormSaves(row.wofuuid, reason);
  await addEvent(updated, 'discarded', actor, { remarks: reason });
  return updated;
}

/** Save as new copy: a second Blank copy of the same form on the same Work Order, for a second filled sheet. */
export async function addCopy(wofuuid: string, actor: Actor): Promise<WorkOrderFormRow> {
  const { row } = await loadForWrite(wofuuid, actor);
  const siblings = (await woRepo.listWorkOrderForms(row.workOrderId)).filter((r) => r.jobFormUuid === row.jobFormUuid && r.formId === row.formId);
  if (siblings.length >= 5) throw new ConflictError('A form can have at most 5 copies on one work order.', { code: 'WO_FORM_TOO_MANY_COPIES' });
  const copy = await woRepo.createWorkOrderForm({
    workOrderId: row.workOrderId, vesselId: row.vesselId, jobId: row.jobId, jobFormUuid: row.jobFormUuid, formUuid: row.formUuid,
    formId: row.formId, formName: row.formName, section: row.section, whenNeeded: row.whenNeeded, displayOrder: row.displayOrder,
    copyNo: siblings.reduce((max, r) => Math.max(max, r.copyNo), 1) + 1, createdByUuid: actor.userUuid, updatedByUuid: actor.userUuid,
  });
  await addEvent(copy, 'copy_added', actor);
  return copy;
}

/**
 * Remove a copy made by "Save as new copy". Only an extra copy (never the first form of the Job) and only while it
 * is Blank or a Draft; a completed copy is reopened first. The row is kept as removed, with its history.
 */
export async function removeCopy(wofuuid: string, actor: Actor): Promise<WorkOrderFormRow> {
  const { row } = await loadForWrite(wofuuid, actor);
  if (row.copyNo <= 1) throw new ConflictError('The first form of the Job cannot be removed. Only an added copy can be removed.', { code: 'WO_FORM_NOT_A_COPY' });
  if (row.state === 'completed') throw new ConflictError('A completed copy cannot be removed. Reopen it for editing first.', { code: 'WO_FORM_COPY_COMPLETED' });
  const updated = await woRepo.updateWorkOrderForm(row.wofuuid, { isDeleted: true }, actor.userUuid, ['blank', 'draft']);
  if (!updated) throw frozen();
  await woRepo.closeWorkOrderFormSessions(row.wofuuid, 'discarded');
  if (row.state === 'draft') await woRepo.discardWorkOrderFormSaves(row.wofuuid, 'Copy removed');
  await addEvent(updated, 'copy_removed', actor);
  return updated;
}

/**
 * For the SAIL Form Helper: checks that the form can be edited here and now (same checks as a save) and says which
 * file name the editor will see.
 */
export async function assertEditable(wofuuid: string, actor: Actor): Promise<{ fileName: string; formName: string; state: string }> {
  const { row, wo } = await loadForWrite(wofuuid, actor);
  if (row.state === 'completed') throw new ConflictError('The form is marked as completed. Use Reopen for editing to change it.', { code: 'WO_FORM_COMPLETED' });
  const extension = await requiredExtension(row);
  if (!extension) throw new NotFoundError('The blank form is not available.');
  return { fileName: row.state !== 'blank' && row.fileName ? row.fileName : workOrderFileName(wo, row, extension), formName: row.formName, state: row.state };
}

/**
 * 9-Dec-2026 — Work Order Batching, Stage 4: forms in a batch.
 * Requirement: Jeevan's forms logic for a batch of 8-Dec-2026 (after Sahil) and his answers to the 7 questions.
 *
 * As built for single work orders, every work order has its own form list (taken from its Job when it was
 * generated), and every form has its own file, history and approval. In a batch:
 *   - the Master lists every form the batch needs, each once, with the work orders that need it;
 *   - the form is filled ONCE, on the Master (its own form row; when the Master's Job does not need the form
 *     the Master gets a row for it that is Optional for the Master itself). If the Jobs hold different
 *     revisions of the form, the newest one is filled;
 *   - when the Master's form is marked completed, every work order of the batch that has the form gets ITS OWN
 *     COPY of the file, completed. Each copy follows its own Job's "When needed" setting, so only a copy whose
 *     Job asks for office approval goes to the office. A copy that is already approved is never changed; if the
 *     Master's form is completed again, the copies that are not approved are updated;
 *   - the crew can tick other work orders of the batch for a form: they get an Optional copy (no approval);
 *   - recording the work on the Master, and submitting, wait for the forms of EVERY work order (mergeBatchGate);
 *   - a work order whose copy is rejected by the office leaves the batch and is reworked on its own;
 *   - the office reviewer sees all copies in one place and can approve them together (result per work order);
 *   - one Master (captain) override covers every waiting form approval of the batch, recorded on each form.
 * An Inherited work order's own forms are not edited on that work order while it is in the batch.
 */
import { FORM_LEVEL_INFO, type FormLevel, type WorkOrderFormGate } from '@shared/pmsFormLibraryContracts';
import type { WorkOrder, WorkOrderFormRow, WorkOrderLink } from '@shared/schema';
import * as repo from '../repositories/workOrderRepository';
import * as links from '../repositories/workOrderLinkRepository';
import * as formRows from '../../form-library/repositories/workOrderFormRepository';
import * as formLibrary from '../../form-library/repositories/formLibraryRepository';
import { NotFoundError, ValidationError } from '../../shared/errors';
import { BATCH_DONE_STATUSES, releaseLink, workBlockReason, type BatchRole } from './workOrderBatchService';

export interface FormActor { userUuid: string | null; name: string | null; position: string | null; role: string; userType?: string | null; vesselId?: string | null }

const LEVEL_RANK: Record<string, number> = { office_approval: 3, attach_before_start: 2, attach_before_submit: 1, optional: 0 };
const levelLabel = (level: string) => FORM_LEVEL_INFO[level as FormLevel]?.label ?? level;
const groupKey = (row: { formUuid?: string | null; formId: string }) => row.formUuid || `id:${row.formId}`;
const fail = (c: string, message: string, extra: Record<string, unknown> = {}) => new ValidationError(message, { code: c, ...extra });
const no = (wo: WorkOrder) => wo.workOrderNo ?? wo.id;

interface BatchWos { master: WorkOrder; members: Array<{ wo: WorkOrder; link: WorkOrderLink }> }

/** The batch whose Master is `wouuid` (null when it is not the Master of an active batch). */
async function batchOfMaster(wouuid: string): Promise<BatchWos | null> {
  const active = await links.findActiveByMaster(wouuid);
  if (active.length === 0) return null;
  const master = await repo.findById(wouuid);
  if (!master || (master as { isDeleted?: boolean | null }).isDeleted) return null;
  const members: BatchWos['members'] = [];
  for (const link of active) {
    const wo = await repo.findById(link.inheritedWoId);
    if (wo && !(wo as { isDeleted?: boolean | null }).isDeleted) members.push({ wo: wo as WorkOrder, link });
  }
  return { master: master as WorkOrder, members };
}

/** The Master of the batch in which `wouuid` is an Inherited work order that is not completed yet (else null). */
export async function inheritedMasterOf(wouuid: string): Promise<{ masterNo: string | null; masterId: string; link: WorkOrderLink } | null> {
  const touching = await links.findActiveTouching([wouuid]);
  const link = touching.find((l) => l.inheritedWoId === wouuid);
  if (!link) return null;
  const master = await repo.findById(link.masterWoId);
  if (!master || (master as { isDeleted?: boolean | null }).isDeleted) return null;
  return { masterNo: (master as WorkOrder).workOrderNo ?? null, masterId: (master as WorkOrder).id, link };
}

const liveForms = async (wouuid: string) => (await formRows.listWorkOrderForms(wouuid)).filter((r) => !r.isDeleted && r.copyNo === 1);

/** Whether the work order's own Job asks for this form (a row made at generation, not one added by the batch). */
async function neededByOwnJob(row: WorkOrderFormRow, wo: WorkOrder): Promise<boolean> {
  const source = row.jobFormUuid ? await formLibrary.findJobForm(row.jobFormUuid) : undefined;
  if (source && wo.jobId && source.jobId === wo.jobId) return true;
  if (!wo.jobId) return false;
  const ofJob = (await formLibrary.listJobForms(wo.jobId)).filter((f) => !f.isDeleted);
  return ofJob.some((f) => groupKey(f) === groupKey(row));
}

// ── the lock: recording the work and submitting wait for the forms of every work order ─────────

/**
 * For a Master: its own gate plus the gates of its Inherited work orders that are still with the crew
 * (their reasons are prefixed with the work order number). Any other work order: its own gate, unchanged.
 */
export async function mergeBatchGate(wouuid: string, own: WorkOrderFormGate): Promise<WorkOrderFormGate> {
  const batch = await batchOfMaster(wouuid);
  if (!batch) return own;
  const { gateOf } = await import('../../form-library/services/workOrderFormService');
  const merged: WorkOrderFormGate = { ...own, submitBlockReasons: [...own.submitBlockReasons], overrideWarnings: [...own.overrideWarnings] };
  for (const { wo } of batch.members) {
    if (BATCH_DONE_STATUSES.includes(String(wo.status ?? ''))) continue;
    const gate = gateOf(await formRows.listWorkOrderForms(wo.wouuid));
    if (!gate.workAllowed) {
      merged.workAllowed = false;
      merged.workLockReason = merged.workLockReason ?? `${no(wo)}: ${gate.workLockReason ?? 'Complete the before-work forms to record the work.'}`;
    }
    if (!gate.submitAllowed) { merged.submitAllowed = false; merged.submitBlockReasons.push(...gate.submitBlockReasons.map((r) => `${no(wo)} — ${r}`)); }
    merged.overrideWarnings.push(...gate.overrideWarnings.map((r) => `${no(wo)} — ${r}`));
  }
  return merged;
}

// ── the combined form list of a batch ──────────────────────────────────────────────────────────

export interface BatchFormCopy {
  workOrderId: string; wouuid: string; workOrderNo: string | null; role: BatchRole; wofuuid: string;
  /** This work order's own Job asks for the form (false = added by ticking it in the batch: Optional). */
  neededByJob: boolean;
  whenNeeded: string; whenNeededLabel: string; state: string; approvalStatus: string; overridden: boolean;
  /** Its file is the same as the Master's completed form. */
  upToDate: boolean;
  /** The form is done for this work order (completed, and approved when its Job asks for office approval). */
  satisfied: boolean;
  canDecide: boolean;
  statusText: string;
}
export interface BatchFormGroup {
  key: string; formId: string; formName: string; section: string;
  /** The form row on the Master where the form is filled (null only while the list could not be prepared). */
  lead: { wofuuid: string; state: string; approvalStatus: string; revisionNo: number | null; neededByMasterJob: boolean } | null;
  strictestLevel: string; strictestLabel: string; newestRevisionNo: number | null; revisionsDiffer: boolean;
  requiredBy: string[];
  copies: BatchFormCopy[];
  /** Work orders of the batch that do not have the form: they can be ticked (Optional copy). */
  canLink: Array<{ workOrderId: string; wouuid: string; workOrderNo: string | null; jobTitle: string | null; component: string | null }>;
}
export interface BatchFormsView {
  masterId: string; masterNo: string | null; groups: BatchFormGroup[];
  /** Forms can be filled / linked here and now (the right installation, the Master still with the crew). */
  canChange: boolean;
  awaitingApproval: number; canOverride: boolean;
}

const copyStatus = (row: WorkOrderFormRow, upToDate: boolean, leadCompleted: boolean): string => {
  if (row.approvalStatus === 'approved') return 'Approved by the office';
  if (row.approvalStatus === 'rejected') return 'Rejected by the office';
  if (row.state === 'completed' && row.approvalStatus === 'awaiting') return row.overrideAt ? 'Waiting for office approval (Master override used)' : 'Waiting for office approval';
  if (row.state === 'completed') return upToDate || !leadCompleted ? 'Copy made' : 'Copy made from an earlier version';
  return leadCompleted ? 'Copy not made yet' : 'Waiting for the form on the Master';
};
const copySatisfied = (row: WorkOrderFormRow): boolean => {
  if (row.whenNeeded === 'office_approval') return row.approvalStatus === 'approved' || (!!row.overrideAt && row.approvalStatus !== 'revoked');
  if (row.whenNeeded === 'optional') return true;
  return row.state === 'completed';
};

/**
 * Makes the Master ready to carry the forms of its batch (safe to call any number of times):
 *   - a form needed by an Inherited work order but not by the Master's own Job gets a row on the Master
 *     (Optional for the Master itself), so it can be filled once there;
 *   - while the Master's row is still Blank it points to the newest revision found in the batch;
 *   - a row added this way that no work order needs any more, and is still Blank, is removed again.
 */
export async function prepareBatchForms(batch: BatchWos, actorUuid: string | null): Promise<void> {
  const { master, members } = batch;
  if (!master.vesselId) return;
  const masterRows = await liveForms(master.wouuid);
  const memberRows: Array<{ wo: WorkOrder; row: WorkOrderFormRow }> = [];
  for (const m of members) for (const row of await liveForms(m.wo.wouuid)) memberRows.push({ wo: m.wo, row });

  const keys = new Set(memberRows.map((x) => groupKey(x.row)));
  for (const key of Array.from(keys)) {
    const group = memberRows.filter((x) => groupKey(x.row) === key);
    // Newest revision among the Job copies of this form in the batch.
    let newest: { jfruuid: string; revisionNo: number } | null = null;
    const lead = masterRows.find((r) => groupKey(r) === key);
    for (const jf of [lead?.jobFormUuid, ...group.map((g) => g.row.jobFormUuid)]) {
      if (!jf) continue;
      const source = await formLibrary.findJobForm(jf);
      if (source && !source.isDeleted && (!newest || source.sourceRevisionNo > newest.revisionNo)) newest = { jfruuid: source.jfruuid, revisionNo: source.sourceRevisionNo };
    }
    if (!lead) {
      const first = group[0].row;
      await formRows.createWorkOrderForm({
        workOrderId: master.wouuid, vesselId: master.vesselId, jobId: master.jobId ?? null, jobFormUuid: newest?.jfruuid ?? first.jobFormUuid ?? null,
        formUuid: first.formUuid ?? null, formId: first.formId, formName: first.formName, section: first.section, whenNeeded: 'optional',
        displayOrder: 900 + first.displayOrder, copyNo: 1, createdByUuid: actorUuid, updatedByUuid: actorUuid,
      });
    } else if (lead.state === 'blank' && newest && lead.jobFormUuid !== newest.jfruuid) {
      const current = lead.jobFormUuid ? await formLibrary.findJobForm(lead.jobFormUuid) : undefined;
      if (!current || current.sourceRevisionNo < newest.revisionNo) await formRows.updateWorkOrderForm(lead.wofuuid, { jobFormUuid: newest.jfruuid }, actorUuid, ['blank']);
    }
  }
  // A row the batch added to the Master that nobody needs any more.
  for (const row of masterRows) {
    if (keys.has(groupKey(row)) || row.state !== 'blank' || row.whenNeeded !== 'optional') continue;
    if (await neededByOwnJob(row, master)) continue;
    await formRows.updateWorkOrderForm(row.wofuuid, { isDeleted: true }, actorUuid, ['blank']);
  }
}

async function mustBatch(masterRef: string): Promise<BatchWos> {
  const found = await repo.findById(masterRef);
  if (!found || (found as { isDeleted?: boolean | null }).isDeleted) throw new NotFoundError('Work order not found');
  const batch = await batchOfMaster((found as WorkOrder).wouuid);
  if (!batch) throw fail('BATCH_NOT_FOUND', `Work order ${no(found as WorkOrder)} has no batch.`);
  return batch;
}

async function formsWorkedHere(vesselId: string | null | undefined): Promise<boolean> {
  if (!vesselId) return false;
  const { formsAreEditableHere } = await import('../../form-library/services/workOrderFormService');
  return formsAreEditableHere(vesselId);
}

/** The forms of a batch, each once, with the work orders that need it and the state of each copy. */
export async function getBatchForms(masterRef: string, actor: FormActor): Promise<BatchFormsView> {
  let batch = await mustBatch(masterRef);
  const { master } = batch;
  const here = await formsWorkedHere(master.vesselId);
  const canChange = here && workBlockReason(master) === null;
  if (canChange) { await prepareBatchForms(batch, actor.userUuid); batch = await mustBatch(master.wouuid); }

  const { approvalView } = await import('../../form-library/services/workOrderFormApprovalService');
  const all: Array<{ wo: WorkOrder; role: BatchRole }> = [{ wo: master, role: 'master' }, ...batch.members.map((m) => ({ wo: m.wo, role: 'inherited' as BatchRole }))];
  const rowsOf = new Map<string, WorkOrderFormRow[]>();
  for (const x of all) rowsOf.set(x.wo.wouuid, await liveForms(x.wo.wouuid));
  const masterRows = rowsOf.get(master.wouuid) ?? [];

  const order: string[] = [];
  for (const x of all) for (const row of rowsOf.get(x.wo.wouuid) ?? []) if (!order.includes(groupKey(row))) order.push(groupKey(row));

  const groups: BatchFormGroup[] = [];
  let awaitingApproval = 0;
  for (const key of order) {
    const holders = all.map((x) => ({ ...x, row: (rowsOf.get(x.wo.wouuid) ?? []).find((r) => groupKey(r) === key) })).filter((x) => !!x.row) as Array<{ wo: WorkOrder; role: BatchRole; row: WorkOrderFormRow }>;
    if (holders.length === 0) continue;
    // A form only the Master has, and nobody else: it is not a batch form (it stays in the Master's own list).
    const lead = masterRows.find((r) => groupKey(r) === key) ?? null;
    const others = holders.filter((h) => h.role === 'inherited');
    const first = (lead ?? holders[0].row);
    const leadCompleted = lead?.state === 'completed';
    const revisions: number[] = [];
    for (const h of holders) {
      const source = h.row.jobFormUuid ? await formLibrary.findJobForm(h.row.jobFormUuid) : undefined;
      if (source) revisions.push(source.sourceRevisionNo);
    }
    const copies: BatchFormCopy[] = [];
    let strictest = 'optional';
    const requiredBy: string[] = [];
    let leadNeeded = false;
    for (const h of holders) {
      const needed = await neededByOwnJob(h.row, h.wo);
      if (h.role === 'master') leadNeeded = needed;
      if (needed && h.row.whenNeeded !== 'optional') requiredBy.push(no(h.wo));
      if ((LEVEL_RANK[h.row.whenNeeded] ?? 0) > (LEVEL_RANK[strictest] ?? 0)) strictest = h.row.whenNeeded;
      if (h.role === 'master') continue;
      const upToDate = !!lead && leadCompleted && !!h.row.sha256 && h.row.sha256 === lead.sha256;
      const awaiting = h.row.state === 'completed' && h.row.approvalStatus === 'awaiting' && h.row.whenNeeded === 'office_approval';
      if (awaiting) awaitingApproval++;
      copies.push({
        workOrderId: h.wo.id, wouuid: h.wo.wouuid, workOrderNo: h.wo.workOrderNo ?? null, role: h.role, wofuuid: h.row.wofuuid, neededByJob: needed,
        whenNeeded: h.row.whenNeeded, whenNeededLabel: levelLabel(h.row.whenNeeded), state: h.row.state, approvalStatus: h.row.approvalStatus, overridden: !!h.row.overrideAt,
        upToDate, satisfied: copySatisfied(h.row), canDecide: awaiting ? (await approvalView(h.row, actor as never, h.wo)).canDecide : false,
        statusText: copyStatus(h.row, upToDate, !!leadCompleted),
      });
    }
    if (lead && lead.state === 'completed' && lead.approvalStatus === 'awaiting' && lead.whenNeeded === 'office_approval') awaitingApproval++;
    const have = new Set(holders.map((h) => h.wo.wouuid));
    groups.push({
      key, formId: first.formId, formName: first.formName, section: first.section,
      lead: lead ? { wofuuid: lead.wofuuid, state: lead.state, approvalStatus: lead.approvalStatus, revisionNo: lead.sourceRevisionNo ?? null, neededByMasterJob: leadNeeded } : null,
      strictestLevel: strictest, strictestLabel: levelLabel(strictest),
      newestRevisionNo: revisions.length ? Math.max(...revisions) : null, revisionsDiffer: new Set(revisions).size > 1,
      requiredBy, copies,
      canLink: others.length === 0 && !lead ? [] : batch.members.filter((m) => !have.has(m.wo.wouuid) && !BATCH_DONE_STATUSES.includes(String(m.wo.status ?? '')))
        .map((m) => ({ workOrderId: m.wo.id, wouuid: m.wo.wouuid, workOrderNo: m.wo.workOrderNo ?? null,
          jobTitle: (m.wo as { jobTitle?: string | null }).jobTitle ?? null, component: (m.wo as { component?: string | null }).component ?? null })),
    });
  }
  const isMaster = /^master$/i.test(String(actor.position ?? '').trim());
  return { masterId: master.id, masterNo: master.workOrderNo ?? null, groups, canChange, awaitingApproval,
    canOverride: here && isMaster && awaitingApproval > 0 && !BATCH_DONE_STATUSES.includes(String(master.status ?? '')) };
}

/**
 * 11-Dec-2026 (Jeevan, QA round 1) — what the Master's own form rows show about their batch, by form row:
 * the strictest "When needed" setting among the work orders of the batch (the Master's own row is Optional
 * when only an Inherited work order's Job asks for the form), who requires it, and the copies that wait for
 * the office approval of the signed-in user (decided from the form row's Review button, as for a single
 * work order). null when the work order is not the Master of a batch. Never throws.
 */
export interface LeadFormBatchInfo {
  masterId: string; key: string; level: string; levelLabel: string; requiredBy: string[];
  awaiting: number; decidable: Array<{ wofuuid: string; workOrderNo: string | null }>;
}
export async function leadFormBatchInfo(wouuid: string, actor: FormActor): Promise<Map<string, LeadFormBatchInfo> | null> {
  try {
    if (!(await batchOfMaster(wouuid))) return null;
    const view = await getBatchForms(wouuid, actor);
    const out = new Map<string, LeadFormBatchInfo>();
    for (const g of view.groups) {
      if (!g.lead || g.copies.length === 0) continue;
      out.set(g.lead.wofuuid, {
        masterId: view.masterId, key: g.key, level: g.strictestLevel, levelLabel: g.strictestLabel, requiredBy: g.requiredBy,
        awaiting: g.copies.filter((c) => c.state === 'completed' && c.approvalStatus === 'awaiting' && c.whenNeeded === 'office_approval').length,
        decidable: g.copies.filter((c) => c.canDecide).map((c) => ({ wofuuid: c.wofuuid, workOrderNo: c.workOrderNo })),
      });
    }
    return out;
  } catch (e) { console.error('[work-order-batch] leadFormBatchInfo failed:', (e as Error)?.message || e); return null; }
}

// ── one copy per work order ────────────────────────────────────────────────────────────────────

export interface CopyResult { workOrderNo: string | null; wofuuid: string; ok: boolean; message: string }

/** Gives one work order's form row its own copy of the Master's completed form. Never changes an approved copy. */
async function copyLeadTo(lead: WorkOrderFormRow, target: WorkOrderFormRow, targetWo: WorkOrder, actor: FormActor): Promise<CopyResult> {
  const base = { workOrderNo: targetWo.workOrderNo ?? null, wofuuid: target.wofuuid };
  try {
    if (target.approvalStatus === 'approved') return { ...base, ok: true, message: 'Already approved by the office: kept as it is.' };
    if (target.state === 'completed' && target.sha256 && target.sha256 === lead.sha256) return { ...base, ok: true, message: 'Copy is up to date.' };
    if (!lead.fileKey || !lead.fileName) return { ...base, ok: false, message: "The Master's form has no saved file." };
    const forms = await import('../../form-library/services/workOrderFormService');
    const { readFormFile } = await import('../../form-library/services/formFileStore');
    const buffer = await readFormFile(lead.fileKey, lead.storageBackend ?? 'local');
    if (!buffer) return { ...base, ok: false, message: "The Master's form file is not on this server." };
    if (target.state === 'completed') await forms.reopen(target.wofuuid, actor as never, { viaBatch: true });
    const saved = await forms.saveFile(target.wofuuid, { originalname: lead.fileName, mimetype: lead.contentType, buffer }, actor as never, 'upload', { viaBatch: true });
    // The copy holds the revision that was filled on the Master (the newest in the batch).
    if (lead.sourceRevisionNo != null && saved.sourceRevisionNo !== lead.sourceRevisionNo) {
      await formRows.updateWorkOrderForm(target.wofuuid, { sourceRevisionNo: lead.sourceRevisionNo }, actor.userUuid, ['draft']);
    }
    await forms.complete(target.wofuuid, actor as never, { viaBatch: true });
    return { ...base, ok: true, message: 'Copy made.' };
  } catch (e) {
    const message = (e as { message?: string })?.message ?? 'The copy could not be made.';
    console.error(`[work-order-batch] form copy to ${targetWo.workOrderNo ?? targetWo.id} failed:`, message);
    return { ...base, ok: false, message };
  }
}

async function copyGroup(batch: BatchWos, lead: WorkOrderFormRow, actor: FormActor): Promise<CopyResult[]> {
  const out: CopyResult[] = [];
  for (const { wo } of batch.members) {
    if (BATCH_DONE_STATUSES.includes(String(wo.status ?? ''))) continue;
    const target = (await liveForms(wo.wouuid)).find((r) => groupKey(r) === groupKey(lead));
    if (target) out.push(await copyLeadTo(lead, target, wo, actor));
  }
  return out;
}

/** Called after a form was marked completed: when it is a Master's form, the work orders of the batch get their copy. */
export async function onFormCompleted(row: WorkOrderFormRow, actor: FormActor): Promise<CopyResult[]> {
  try {
    if (row.copyNo !== 1) return [];
    const batch = await batchOfMaster(row.workOrderId);
    if (!batch) return [];
    return await copyGroup(batch, row, actor);
  } catch (e) { console.error('[work-order-batch] onFormCompleted failed:', e); return []; }
}

/** Make the copies of one form again (for example after a copy could not be made). */
export async function copyFormAgain(masterRef: string, key: string, actor: FormActor): Promise<{ results: CopyResult[] }> {
  const batch = await mustBatch(masterRef);
  const lead = (await liveForms(batch.master.wouuid)).find((r) => groupKey(r) === key);
  if (!lead) throw fail('BATCH_FORM_NOT_FOUND', 'This form is not in the batch.');
  if (lead.state !== 'completed') throw fail('BATCH_FORM_NOT_COMPLETED', 'Mark the form on the Master as completed first. The copies are made from the completed form.');
  return { results: await copyGroup(batch, lead, actor) };
}

/** Tick other work orders of the batch for a form: each gets an Optional copy (no office approval). */
export async function linkForm(masterRef: string, key: string, workOrderRefs: string[], actor: FormActor): Promise<{ results: CopyResult[] }> {
  const batch = await mustBatch(masterRef);
  const { master } = batch;
  if (!(await formsWorkedHere(master.vesselId))) throw fail('WO_FORM_READ_ONLY_HERE', 'Forms are linked where the work order is worked (on the vessel).');
  const reason = workBlockReason(master);
  if (reason) throw fail('BATCH_LOCKED', `The forms can no longer be changed: the Master work order ${no(master)} is not open. ${reason}`);
  const lead = (await liveForms(master.wouuid)).find((r) => groupKey(r) === key);
  if (!lead) throw fail('BATCH_FORM_NOT_FOUND', 'This form is not in the batch.');
  const results: CopyResult[] = [];
  for (const ref of Array.isArray(workOrderRefs) ? workOrderRefs : []) {
    const member = batch.members.find((m) => m.wo.id === ref || m.wo.wouuid === ref);
    if (!member) throw fail('BATCH_NOT_A_MEMBER', 'One of the work orders is not in this batch.');
    if (BATCH_DONE_STATUSES.includes(String(member.wo.status ?? ''))) throw fail('BATCH_LOCKED', `Work order ${no(member.wo)} is already submitted.`);
    let target = (await liveForms(member.wo.wouuid)).find((r) => groupKey(r) === key);
    if (!target) {
      target = await formRows.createWorkOrderForm({
        workOrderId: member.wo.wouuid, vesselId: member.wo.vesselId ?? master.vesselId!, jobId: member.wo.jobId ?? null, jobFormUuid: lead.jobFormUuid ?? null,
        formUuid: lead.formUuid ?? null, formId: lead.formId, formName: lead.formName, section: lead.section, whenNeeded: 'optional',
        displayOrder: 900 + lead.displayOrder, copyNo: 1, createdByUuid: actor.userUuid, updatedByUuid: actor.userUuid,
      });
    }
    if (lead.state === 'completed') results.push(await copyLeadTo(lead, target, member.wo, actor));
    else results.push({ workOrderNo: member.wo.workOrderNo ?? null, wofuuid: target.wofuuid, ok: true, message: 'Linked. The copy is made when the form on the Master is completed.' });
  }
  return { results };
}

/** Untick: only a copy that was added by ticking (the work order's own Job does not ask for the form). */
export async function unlinkForm(masterRef: string, key: string, workOrderRef: string, actor: FormActor): Promise<{ removed: boolean }> {
  const batch = await mustBatch(masterRef);
  const reason = workBlockReason(batch.master);
  if (reason) throw fail('BATCH_LOCKED', `The forms can no longer be changed: the Master work order ${no(batch.master)} is not open. ${reason}`);
  const member = batch.members.find((m) => m.wo.id === workOrderRef || m.wo.wouuid === workOrderRef);
  if (!member) throw fail('BATCH_NOT_A_MEMBER', 'The work order is not in this batch.');
  if (BATCH_DONE_STATUSES.includes(String(member.wo.status ?? ''))) throw fail('BATCH_LOCKED', `Work order ${no(member.wo)} is already submitted.`);
  const target = (await liveForms(member.wo.wouuid)).find((r) => groupKey(r) === key);
  if (!target) return { removed: false };
  if (await neededByOwnJob(target, member.wo)) throw fail('BATCH_FORM_REQUIRED', `The Job of ${no(member.wo)} asks for this form. It cannot be unlinked.`);
  if (target.state === 'completed') {
    const forms = await import('../../form-library/services/workOrderFormService');
    await forms.reopen(target.wofuuid, actor as never, { viaBatch: true });
  }
  const removed = await formRows.updateWorkOrderForm(target.wofuuid, { isDeleted: true }, actor.userUuid, ['blank', 'draft']);
  return { removed: !!removed };
}

// ── office approval of the copies; Master override; a rejected copy ─────────────────────────────

async function awaitingRows(batch: BatchWos): Promise<Array<{ wo: WorkOrder; row: WorkOrderFormRow }>> {
  const out: Array<{ wo: WorkOrder; row: WorkOrderFormRow }> = [];
  for (const wo of [batch.master, ...batch.members.map((m) => m.wo)]) {
    for (const row of await liveForms(wo.wouuid)) {
      if (row.whenNeeded === 'office_approval' && row.state === 'completed' && row.approvalStatus === 'awaiting') out.push({ wo, row });
    }
  }
  return out;
}

export interface FormDecisionResult { wofuuid: string; workOrderNo: string | null; formName: string; ok: boolean; message: string }

/** Office: approve / reject the waiting form copies of a batch in one action. The result is recorded per work order. */
export async function decideBatchForms(
  masterRef: string, input: { decision?: string; remarks?: unknown; wofuuids?: unknown }, actor: FormActor,
): Promise<{ results: FormDecisionResult[] }> {
  const batch = await mustBatch(masterRef);
  const decision = input?.decision === 'reject' ? 'reject' : input?.decision === 'approve' ? 'approve' : null;
  if (!decision) throw fail('BATCH_DECISION_MISSING', 'Choose Approve or Reject.');
  const only = Array.isArray(input?.wofuuids) ? new Set((input.wofuuids as unknown[]).map(String)) : null;
  const rows = (await awaitingRows(batch)).filter((x) => !only || only.has(x.row.wofuuid));
  if (rows.length === 0) throw fail('BATCH_NOTHING_TO_DECIDE', 'No form of this batch is waiting for office approval.');
  const approvals = await import('../../form-library/services/workOrderFormApprovalService');
  const results: FormDecisionResult[] = [];
  for (const { wo, row } of rows) {
    const base = { wofuuid: row.wofuuid, workOrderNo: wo.workOrderNo ?? null, formName: row.formName };
    try { const r = await approvals.decide(row.wofuuid, decision, input.remarks, actor as never); results.push({ ...base, ok: true, message: r.message }); }
    catch (e) { results.push({ ...base, ok: false, message: (e as { message?: string })?.message ?? 'The decision could not be recorded.' }); }
  }
  return { results };
}

/** One Master (captain) override for every waiting form approval of the batch; recorded on each form. */
export async function overrideBatchForms(masterRef: string, body: unknown, actor: FormActor): Promise<{ results: FormDecisionResult[] }> {
  const batch = await mustBatch(masterRef);
  const rows = (await awaitingRows(batch)).filter((x) => !x.row.overrideAt);
  if (rows.length === 0) throw fail('BATCH_NOTHING_TO_OVERRIDE', 'No form of this batch is waiting for office approval without an override.');
  const approvals = await import('../../form-library/services/workOrderFormApprovalService');
  const results: FormDecisionResult[] = [];
  for (const { wo, row } of rows) {
    const base = { wofuuid: row.wofuuid, workOrderNo: wo.workOrderNo ?? null, formName: row.formName };
    try { await approvals.override(row.wofuuid, body, actor as never); results.push({ ...base, ok: true, message: 'Overridden by the Master.' }); }
    catch (e) {
      const message = (e as { message?: string })?.message ?? 'The override could not be recorded.';
      // Wrong rank or missing reason: the same for every form, so stop at the first.
      if (results.length === 0) throw e;
      results.push({ ...base, ok: false, message });
    }
  }
  return { results };
}

/**
 * The office rejected a form. If it is the copy of an Inherited work order, that work order leaves the batch and
 * is reworked on its own. If it is the Master's own form, the batch stays together and comes back to the crew
 * (the Master's lock closes again for the whole batch). Never throws.
 */
export async function onFormRejected(row: WorkOrderFormRow, decidedBy: string | null): Promise<void> {
  try {
    const inherited = await inheritedMasterOf(row.workOrderId);
    if (!inherited) return;
    const wo = await repo.findById(row.workOrderId);
    if (!wo || BATCH_DONE_STATUSES.includes(String((wo as WorkOrder).status ?? ''))) return;
    await releaseLink(inherited.link, 'form_rejected', { uuid: decidedBy, name: null });
  } catch (e) { console.error('[work-order-batch] onFormRejected failed:', e); }
}

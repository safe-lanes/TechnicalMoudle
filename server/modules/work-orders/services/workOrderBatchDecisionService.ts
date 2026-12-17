/**
 * 9-Dec-2026 — Work Order Batching, Stage 3: submit, approve and reject a batch.
 *
 * SUBMIT (submitBatch): every work order of the batch that is still with the crew is checked first, with the
 * checks of the normal save (updateWorkOrder in check-only mode). If one fails, nothing is submitted and the
 * answer names the work order. Then the Master is submitted, then each Inherited work order: the details
 * entered once on the Master (start / completion date and time, performed by, work carried out) are copied to
 * it, persons / time / manhours are 0, and its own notes, running hours and spares come from its own panel.
 * Stock reduces at this save, as for a single work order. If a save fails half way (the normal save has no
 * all-or-nothing protection), pressing Submit again finishes the remaining work orders: the ones already
 * submitted are skipped.
 *
 * APPROVE / REJECT (decideBatch): each work order goes through the normal single approval, with its own
 * remarks (running hours update, next work order, office review, superintendent lock — all as today).
 *   - an Inherited work order rejected: it leaves the batch, keeps its details and is corrected on its own;
 *   - the Master rejected: every work order waiting in the batch is rejected; the batch stays together.
 * OFFICE REVIEW (decideBatchOfficeReview): the same, through the normal office review of each work order.
 *
 * A work order sent back by the office (office review, or a completed work order rejected / reopened) follows
 * the same rule through onWorkOrderSentBack.
 */
import type { WorkOrder } from '@shared/schema';
import { requiresWoCompletionRh } from '@shared/workOrders/woCompletionRhRequirement';
import { jobRequiresOfficeReview, normalizeWorkOrderOfficeReviewConfig } from '@shared/officeReviewer';
import * as repo from '../repositories/workOrderRepository';
import * as links from '../repositories/workOrderLinkRepository';
import { logFieldChanges } from '../../sync';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { BATCH_DONE_STATUSES, auditBatch, releaseLink, statusBlockReason, workBlockReason, type BatchActor, type BatchRole } from './workOrderBatchService';
import { getBatchFill, type BatchFillMember } from './workOrderBatchFillService';

export interface BatchActionActor extends BatchActor {
  /** Name written on the work order as the acting user (rank / name), and the session role. */
  identity: string | null;
  role: string | null;
}
export interface BatchWorkOrderProblem { workOrderId: string; workOrderNo: string | null; role: BatchRole; message: string; code: string | null }
export interface BatchOutcome {
  workOrderId: string; workOrderNo: string | null; role: BatchRole; action: 'submit' | 'approve' | 'reject' | 'skip';
  ok: boolean; status: string | null; message: string | null; code: string | null; canOverride?: boolean;
}

const fail = (c: string, message: string, extra: Record<string, unknown> = {}) => new ValidationError(message, { code: c, ...extra });
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const no = (wo: WorkOrder) => wo.workOrderNo ?? wo.id;

async function mustFind(ref: string): Promise<WorkOrder> {
  const wo = await repo.findById(ref);
  if (!wo || (wo as { isDeleted?: boolean | null }).isDeleted) throw new NotFoundError('Work order not found');
  return wo as WorkOrder;
}
async function loadBatch(masterRef: string) {
  const master = await mustFind(masterRef);
  const active = await links.findActiveByMaster(master.wouuid);
  if (active.length === 0) throw fail('BATCH_NOT_FOUND', `Work order ${no(master)} has no batch.`);
  const members: Array<{ wo: WorkOrder; link: (typeof active)[number] }> = [];
  for (const link of active) {
    const wo = await repo.findById(link.inheritedWoId);
    if (wo && !(wo as { isDeleted?: boolean | null }).isDeleted) members.push({ wo: wo as WorkOrder, link });
  }
  return { master, members };
}
const actorFields = (actor: BatchActionActor) => ({
  ...(actor.identity ? { userId: actor.identity } : {}),
  ...(actor.uuid ? { userUuid: actor.uuid } : {}),
  userRole: actor.role ?? undefined,
});
const problemOf = (wo: WorkOrder, role: BatchRole, e: unknown): BatchWorkOrderProblem => {
  const err = e as { message?: string; details?: { code?: string; message?: string } };
  return { workOrderId: wo.id, workOrderNo: wo.workOrderNo ?? null, role, message: err?.details?.message || err?.message || 'The check failed.', code: err?.details?.code ?? null };
};
const save = async (id: string, body: Record<string, unknown>, opts: { checkOnly?: boolean; allowZeroPersons?: boolean } = {}) => {
  const { updateWorkOrder } = await import('./workOrderService');
  return updateWorkOrder(id, body, { viaBatch: true, ...opts });
};

// ── Submit ─────────────────────────────────────────────────────────────────────────────────────

/** The details entered once on the Master, read from the form's submit payload or from the stored Master. */
function sharedOf(source: Record<string, unknown>) {
  const completion = text(source.completionDateTime) || text(source.dateOfCompletion) || text(source.dateCompleted);
  return {
    startDateTime: text(source.startDateTime), completionDateTime: completion, performedBy: text(source.performedBy),
    executionAssignedTo: text(source.executionAssignedTo), workCarriedOut: text(source.workCarriedOut),
    reading: text(source.runningHours) || text(source.currentReading), readingDate: text(source.currentReadingDate),
  };
}

/**
 * One reading per meter: work orders that read the same meter share the reading entered for one of them
 * (the Master's own reading when it is the Master's meter).
 */
type MeterReadings = Map<string, { reading: string; date: string }>;
function meterReadingsOf(members: BatchFillMember[]): MeterReadings {
  // The reading of a meter is the highest one entered for a work order on it: a work order that only follows
  // the meter may still carry an old value of its own (for example 0 from when it was generated).
  const out: MeterReadings = new Map();
  for (const m of members) {
    if (!m.readingApplies || !m.meterId || m.sameMeterAsMaster || m.fill.currentReading === '') continue;
    const seen = out.get(m.meterId);
    if (!seen || Number(m.fill.currentReading) > Number(seen.reading)) out.set(m.meterId, { reading: m.fill.currentReading, date: m.fill.currentReadingDate });
  }
  return out;
}
function readingOf(m: BatchFillMember, shared: ReturnType<typeof sharedOf>, meters: MeterReadings): { reading: string; date: string } {
  if (m.sameMeterAsMaster) return { reading: shared.reading, date: shared.readingDate };
  const ofMeter = m.meterId ? meters.get(m.meterId) : undefined;
  return ofMeter ?? { reading: m.fill.currentReading, date: m.fill.currentReadingDate };
}

/**
 * The Yes / No / NA rows of B1 with an upload (Jeevan, 8-Dec-2026, "Case 2"): answered once on the Master and
 * linked to the work orders it applies to. A linked work order gets the same answer and its own copy of the
 * uploaded files; a work order that is not linked gets NA ("NA – not linked").
 */
const B1_ROWS = [
  { key: 'riskAssessment', statusField: 'riskAssessmentStatus', docType: 'riskAssessment' },
  { key: 'safetyChecklists', statusField: 'safetyChecklistsStatus', docType: 'safetyChecklist' },
  { key: 'operationalForms', statusField: 'operationalFormsStatus', docType: 'operationalForm' },
] as const;
type B1Links = Record<string, string[]> | null;
const b1LinksOf = (body: Record<string, unknown> | null): B1Links => {
  const raw = body?.batchB1Links;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string[]> = {};
  for (const row of B1_ROWS) { const list = (raw as Record<string, unknown>)[row.key]; out[row.key] = Array.isArray(list) ? list.map(String) : []; }
  return out;
};
function b1Statuses(m: BatchFillMember, body: Record<string, unknown> | null, b1Links: B1Links): Record<string, unknown> {
  if (!b1Links || !body) return {};
  const out: Record<string, unknown> = {};
  for (const row of B1_ROWS) {
    const answer = text(body[row.statusField]);
    if (!answer) continue; // the row is replaced by configured forms, or not answered
    out[row.statusField] = b1Links[row.key].includes(m.wouuid) || b1Links[row.key].includes(m.id) ? answer : 'NA';
  }
  return out;
}
/** A linked work order gets its own copy of the files uploaded for that answer on the Master. Never throws. */
async function copyB1Documents(master: WorkOrder, member: WorkOrder, body: Record<string, unknown> | null, b1Links: B1Links, actor: BatchActionActor): Promise<string[]> {
  const warnings: string[] = [];
  if (!b1Links || !body || !member.vesselId) return warnings;
  try {
    const docs = await import('./woDocumentService');
    const masterDocs = await docs.listDocuments(master.wouuid);
    const memberDocs = await docs.listDocuments(member.wouuid);
    for (const row of B1_ROWS) {
      if (text(body[row.statusField]) !== 'Yes') continue;
      if (!(b1Links[row.key].includes(member.wouuid) || b1Links[row.key].includes(member.id))) continue;
      for (const doc of masterDocs.filter((d) => d.documentType === row.docType && !d.isDeleted)) {
        if (memberDocs.some((d) => d.documentType === row.docType && !d.isDeleted && d.fileName === doc.fileName)) continue;
        try {
          const file = await docs.downloadDocument(doc.id);
          await docs.uploadDocument(member.wouuid, member.vesselId, row.docType,
            { originalname: doc.fileName, mimetype: doc.fileType, size: file.buffer.length, buffer: file.buffer } as Express.Multer.File, actor.identity ?? 'system');
        } catch (e) {
          warnings.push(`${no(member)}: the file ${doc.fileName} could not be copied (${(e as { message?: string })?.message ?? 'error'}).`);
        }
      }
    }
  } catch (e) { warnings.push(`${no(member)}: the uploaded files could not be copied (${(e as { message?: string })?.message ?? 'error'}).`); }
  return warnings;
}

/** What is saved on one Inherited work order at submit. */
function memberPayload(m: BatchFillMember, shared: ReturnType<typeof sharedOf>, meters: MeterReadings, actor: BatchActionActor): Record<string, unknown> {
  const { reading, date } = readingOf(m, shared, meters);
  const readingDate = date || new Date().toISOString().split('T')[0];
  return {
    status: 'Pending Approval',
    startDateTime: shared.startDateTime, completionDateTime: shared.completionDateTime,
    performedBy: shared.performedBy, ...(shared.executionAssignedTo ? { executionAssignedTo: shared.executionAssignedTo } : {}),
    workCarriedOut: shared.workCarriedOut,
    // The work is recorded once, on the Master: an Inherited work order counts 0 persons, time and manhours.
    noOfPersons: '0', totalTimeHours: '0', manhours: '0',
    jobExperienceNotes: m.fill.jobExperienceNotes,
    consumedSpareParts: clone(m.fill.consumedSpareParts ?? []),
    ...(m.readingApplies && reading !== '' ? { runningHours: reading, currentReading: reading, currentReadingDate: readingDate } : {}),
    ...(m.completionRhShown && m.fill.woCompletionRh !== '' ? { woCompletionRh: m.fill.woCompletionRh } : {}),
    ...actorFields(actor),
  };
}

/** Checks the browser makes for a single work order and the server did not: done here for every work order. */
function ownProblems(m: BatchFillMember, shared: ReturnType<typeof sharedOf>, meters: MeterReadings): string[] {
  const out: string[] = [];
  const { reading } = readingOf(m, shared, meters);
  if (m.readingApplies && m.maintenanceBasis === 'Running Hours' && reading === '') {
    out.push(m.sameMeterAsMaster ? 'Current Reading is required: enter it in B3 of the Master (the same meter).' : 'Current Reading is required.');
  }
  if (m.completionRhRequired && m.fill.woCompletionRh.trim() === '') out.push('WO Completion RH is required.');
  for (const line of m.fill.consumedSpareParts ?? []) {
    const part = text(line.partCode || line.partNo);
    const qty = Number(line.quantityConsumed);
    if (!part) continue;
    if (!Number.isInteger(qty) || qty < 1) out.push(`Qty Used of ${part} must be a whole number of at least 1.`);
    if (!text(line.location).trim()) out.push(`Select a location for spare ${part}.`);
  }
  return out;
}

export interface BatchSubmitResult { submitted: BatchOutcome[]; skipped: BatchOutcome[]; masterStatus: string | null; warnings: string[] }

/**
 * Submit a batch. `masterBody` is what the Work Order form sends for the Master (the same payload as a
 * single submit); it is not needed when the Master is already submitted and the call only finishes the rest.
 */
export async function submitBatch(masterRef: string, masterBody: Record<string, unknown> | null, actor: BatchActionActor): Promise<BatchSubmitResult> {
  const { master, members } = await loadBatch(masterRef);
  const masterDone = BATCH_DONE_STATUSES.includes(String(master.status ?? ''));
  if (!masterDone) {
    const reason = workBlockReason(master);
    if (reason) throw fail('BATCH_MASTER_NOT_OPEN', `The batch cannot be submitted: the Master work order ${no(master)} is not open. ${reason}`);
    if (!masterBody || typeof masterBody !== 'object') throw fail('BATCH_SUBMIT_INVALID', 'The completion details of the Master work order are missing.');
  }

  // Which work orders are still with the crew; a work order that changed after linking stops the submit.
  const fillView = await getBatchFill(master.wouuid);
  const todo: Array<{ wo: WorkOrder; fill: BatchFillMember }> = [];
  const skipped: BatchOutcome[] = [];
  const changed: BatchWorkOrderProblem[] = [];
  for (const { wo } of members) {
    if (BATCH_DONE_STATUSES.includes(String(wo.status ?? ''))) {
      skipped.push({ workOrderId: wo.id, workOrderNo: wo.workOrderNo ?? null, role: 'inherited', action: 'skip', ok: true, status: wo.status ?? null, message: 'Already submitted.', code: null });
      continue;
    }
    const reason = workBlockReason(wo);
    const fill = fillView?.members.find((m) => m.wouuid === wo.wouuid);
    if (reason || wo.status === 'Postponed' || wo.status === 'Postponement Approved' || !fill) {
      changed.push({ workOrderId: wo.id, workOrderNo: wo.workOrderNo ?? null, role: 'inherited', code: 'BATCH_WORK_ORDER_CHANGED',
        message: `${reason ?? statusBlockReason(wo) ?? 'It changed after it was linked.'} Remove it from the batch, then submit again.` });
      continue;
    }
    todo.push({ wo, fill });
  }
  if (changed.length > 0) {
    throw fail('BATCH_WORK_ORDER_CHANGED',
      `The batch was not submitted. ${changed.map((c) => `${c.workOrderNo ?? c.workOrderId}: ${c.message}`).join(' ')}`, { errors: changed });
  }
  if (masterDone && todo.length === 0) throw fail('BATCH_NOTHING_TO_SUBMIT', `The batch of ${no(master)} is already submitted.`);

  const body: Record<string, unknown> | null = masterDone ? null : { ...clone(masterBody as Record<string, unknown>), status: 'Pending Approval', ...actorFields(actor) };
  const b1Links = b1LinksOf(body);
  if (body) { delete body.approvalAction; delete body.draftExecutionData; delete body.superintendentAck; delete body.partBOfficeEdit; delete body.batchB1Links; }
  const shared = sharedOf(body ?? (master as unknown as Record<string, unknown>));

  // ── Check first: nothing is written in this block ──
  const problems: BatchWorkOrderProblem[] = [];
  const { assertWorkOrderPermitGate } = await import('../../deactivation-permits/services/deactivationPermitService');
  if (body) {
    try { await assertWorkOrderPermitGate(master.wouuid); } catch (e) { problems.push(problemOf(master, 'master', e)); }
    const missing: string[] = [];
    if (!shared.startDateTime) missing.push('Start Date / Time');
    if (!shared.completionDateTime) missing.push('Completion Date / Time');
    if (!shared.performedBy.trim()) missing.push('Performed By');
    if (!shared.workCarriedOut.trim()) missing.push('Work Carried Out');
    if (text(body.noOfPersons).trim() === '') missing.push('No. of Persons');
    if (missing.length > 0) {
      problems.push({ workOrderId: master.id, workOrderNo: master.workOrderNo ?? null, role: 'master', code: 'BATCH_REQUIRED_FIELDS', message: `Required on the Master: ${missing.join(', ')}.` });
    } else {
      try { await save(master.id, clone(body), { checkOnly: true }); } catch (e) { problems.push(problemOf(master, 'master', e)); }
    }
  }
  const payloads = new Map<string, Record<string, unknown>>();
  const meters = meterReadingsOf(fillView?.members ?? []);
  for (const { wo, fill } of todo) {
    try { await assertWorkOrderPermitGate(wo.wouuid); } catch (e) { problems.push(problemOf(wo, 'inherited', e)); continue; }
    const own = ownProblems(fill, shared, meters);
    if (own.length > 0) { problems.push({ workOrderId: wo.id, workOrderNo: wo.workOrderNo ?? null, role: 'inherited', code: 'BATCH_REQUIRED_FIELDS', message: Array.from(new Set(own)).join(' ') }); continue; }
    const payload = { ...memberPayload(fill, shared, meters, actor), ...b1Statuses(fill, body, b1Links) };
    payloads.set(wo.id, payload);
    if (problems.some((p) => p.role === 'master')) continue; // the copied details are not valid yet
    try { await save(wo.id, clone(payload), { checkOnly: true, allowZeroPersons: true }); } catch (e) { problems.push(problemOf(wo, 'inherited', e)); }
  }
  if (problems.length > 0) {
    throw fail('BATCH_SUBMIT_CHECK_FAILED',
      `The batch was not submitted. ${problems.map((p) => `${p.workOrderNo ?? p.workOrderId}: ${p.message}`).join(' ')}`, { errors: problems });
  }

  // ── Save: the Master first (this locks the batch), then each Inherited work order ──
  const submitted: BatchOutcome[] = [];
  const done = (wo: WorkOrder, role: BatchRole) => submitted.push({ workOrderId: wo.id, workOrderNo: wo.workOrderNo ?? null, role, action: 'submit', ok: true, status: 'Pending Approval', message: null, code: null });
  const stopped = (wo: WorkOrder, e: unknown) => {
    const p = problemOf(wo, wo.wouuid === master.wouuid ? 'master' : 'inherited', e);
    return new ConflictError(
      `${submitted.length} of ${todo.length + (body ? 1 : 0)} work orders were submitted, then ${p.workOrderNo ?? p.workOrderId} failed: ${p.message} Press Submit batch again to finish the remaining work orders.`,
      { code: 'BATCH_SUBMIT_INCOMPLETE', submitted, errors: [p] });
  };
  if (body) {
    try { await save(master.id, body); done(master, 'master'); } catch (e) {
      // Nothing is submitted yet: report it as a failed check.
      throw fail('BATCH_SUBMIT_CHECK_FAILED', `The batch was not submitted. ${no(master)}: ${problemOf(master, 'master', e).message}`, { errors: [problemOf(master, 'master', e)] });
    }
  }
  const warnings: string[] = [];
  for (const { wo } of todo) {
    try { await save(wo.id, payloads.get(wo.id)!, { allowZeroPersons: true }); done(wo, 'inherited'); } catch (e) { throw stopped(wo, e); }
    warnings.push(...await copyB1Documents(master, wo, body, b1Links, actor));
  }
  await auditBatch(master, 'batch_submitted', actor, { workOrders: submitted.map((s) => s.workOrderNo ?? s.workOrderId) });
  // One notification per batch, to the approver (never blocks the submit).
  { const { notifyBatchSubmitted } = await import('./workOrderBatchNotifyService');
    void notifyBatchSubmitted(master.wouuid, [...skipped, ...submitted].map((s) => s.workOrderNo ?? s.workOrderId), actor); }
  return { submitted, skipped, masterStatus: 'Pending Approval', warnings };
}

// ── Approval view (the Approve batch / Office review dialog) ───────────────────────────────────

export interface BatchDecisionRow {
  id: string; wouuid: string; workOrderNo: string | null; role: BatchRole; jobTitle: string | null; component: string | null;
  status: string | null; maintenanceBasis: string | null; completedOn: string | null;
  missedCycles: number; approvalTier: string | null;
  /** Skipped-cycle justification is required (minimum 30 characters). */
  justificationRequired: boolean;
  /** Minimum length of the approval remarks (0 = optional). */
  remarksMin: number;
  /** Held by the Superintendent lock: cannot be approved until the Superintendent has acknowledged. */
  superintendentLocked: boolean;
  /** After approval on board it goes to office review. */
  officeReviewNext: boolean;
  /** Waiting here: 'approval' (Pending Approval), 'office_review', or null (not waiting). */
  waiting: 'approval' | 'office_review' | null;
  rejectionComments: string | null;
}
export interface BatchDecisionView {
  role: BatchRole;
  master: { id: string; wouuid: string; workOrderNo: string | null; status: string | null };
  rows: BatchDecisionRow[];
  pendingApproval: number; pendingOfficeReview: number;
  /** The submit did not finish: some work orders are still with the crew while the Master is submitted. */
  submitIncomplete: boolean;
}

async function decisionRow(wo: WorkOrder, role: BatchRole): Promise<BatchDecisionRow> {
  const w = wo as unknown as Record<string, unknown>;
  const { isSuperintendentLockEnabled } = await import('./workOrderService');
  const { calculateMissedCycles } = await import('@shared/dateUtils');
  let missed = Number(w.missedCycles ?? 0) || 0;
  if (missed === 0 && wo.maintenanceBasis !== 'Running Hours') {
    const completed = text(w.completionDateTime) || text(w.dateCompleted);
    const due = text(w.nextDueDate) || text(w.dueDate);
    if (completed && due && wo.frequencyValue && wo.frequencyUnit) missed = calculateMissedCycles(due, completed, wo.frequencyValue, wo.frequencyUnit) || 0;
  }
  const tier = text(w.approvalTier) || 'standard';
  const lockOn = tier === 'superintendent_locked' ? await isSuperintendentLockEnabled(wo.vesselId) : false;
  let officeReviewNext = false;
  if (wo.status === 'Pending Approval' && wo.jobId) {
    const own = normalizeWorkOrderOfficeReviewConfig(w.officeReviewConfig);
    const job = own ? null : await repo.findJob(wo.jobId);
    officeReviewNext = !!own || (!!job && jobRequiresOfficeReview(job));
  }
  return {
    id: wo.id, wouuid: wo.wouuid, workOrderNo: wo.workOrderNo ?? null, role, jobTitle: wo.jobTitle ?? null, component: wo.component ?? null,
    status: wo.status ?? null, maintenanceBasis: wo.maintenanceBasis ?? null, completedOn: text(w.completionDateTime) || text(w.dateCompleted) || null,
    missedCycles: missed, approvalTier: tier,
    justificationRequired: wo.status === 'Pending Approval' && missed >= 1,
    remarksMin: wo.status !== 'Pending Approval' ? 0 : tier === 'superintendent_locked' || tier === 'superintendent_notification' ? 20 : tier === 'ce_with_justification' ? 10 : 0,
    superintendentLocked: tier === 'superintendent_locked' && lockOn && !w.superintendentAcknowledged,
    officeReviewNext,
    waiting: wo.status === 'Pending Approval' ? 'approval' : wo.status === 'Pending Office Review' ? 'office_review' : null,
    rejectionComments: text(w.rejectionComments) || null,
  };
}

/** The batch of a work order as the approver / office reviewer sees it. null = not in a batch. */
export async function getBatchDecisionView(woRef: string): Promise<BatchDecisionView | null> {
  const wo = await mustFind(woRef);
  const touching = await links.findActiveTouching([wo.wouuid]);
  if (touching.length === 0) return null;
  const masterId = touching.find((l) => l.masterWoId === wo.wouuid)?.masterWoId ?? touching[0].masterWoId;
  const { master, members } = await loadBatch(masterId);
  const rows = [await decisionRow(master, 'master')];
  for (const m of members) rows.push(await decisionRow(m.wo, 'inherited'));
  const pendingApproval = rows.filter((r) => r.waiting === 'approval').length;
  return {
    role: wo.wouuid === master.wouuid ? 'master' : 'inherited',
    master: { id: master.id, wouuid: master.wouuid, workOrderNo: master.workOrderNo ?? null, status: master.status ?? null },
    rows, pendingApproval, pendingOfficeReview: rows.filter((r) => r.waiting === 'office_review').length,
    submitIncomplete: BATCH_DONE_STATUSES.includes(String(master.status ?? '')) && members.some((m) => !BATCH_DONE_STATUSES.includes(String(m.wo.status ?? ''))),
  };
}

// ── Approve / reject on board ──────────────────────────────────────────────────────────────────

export interface BatchDecisionInput {
  action: 'approve' | 'reject';
  ceApprovalRemarks?: string | null; skippedCyclesJustification?: string | null; rejectionComments?: string | null; adminOverride?: boolean;
}

/** Jeevan, 7-Dec-2026: the details of a work order rejected out of a batch stay filled (the completion date too). */
async function keepDetailsAfterRejection(before: WorkOrder): Promise<void> {
  const b = before as unknown as Record<string, unknown>;
  const completion = text(b.completionDateTime) || text(b.dateCompleted);
  if (!completion) return;
  try {
    const current = await repo.findById(before.id);
    if (!current) return;
    const draft = { ...((current as { draftExecutionData?: Record<string, unknown> | null }).draftExecutionData ?? {}), completionDateTime: completion, dateOfCompletion: completion.split('T')[0] };
    const after = await repo.update(before.id, { draftExecutionData: draft });
    await logFieldChanges('work_orders', before.wouuid, before.vesselId || null, current, after, 'system');
  } catch (e) { console.error(`[work-order-batch] could not keep the completion date of ${no(before)} after rejection:`, e); }
}

export async function decideBatch(
  masterRef: string, decisions: Record<string, BatchDecisionInput>, actor: BatchActionActor,
): Promise<{ results: BatchOutcome[]; masterRejected: boolean }> {
  const { master, members } = await loadBatch(masterRef);
  const all: Array<{ wo: WorkOrder; role: BatchRole; link?: (typeof members)[number]['link'] }> = [{ wo: master, role: 'master' }, ...members.map((m) => ({ wo: m.wo, role: 'inherited' as BatchRole, link: m.link }))];
  const pending = all.filter((x) => x.wo.status === 'Pending Approval');
  if (pending.length === 0) throw fail('BATCH_NOTHING_TO_DECIDE', `No work order of the batch of ${no(master)} is waiting for approval.`);
  if (BATCH_DONE_STATUSES.includes(String(master.status ?? '')) && members.some((m) => !BATCH_DONE_STATUSES.includes(String(m.wo.status ?? '')))) {
    throw fail('BATCH_SUBMIT_INCOMPLETE', `The batch of ${no(master)} is not fully submitted yet. The crew must press Submit batch again to finish it.`);
  }
  const wanted = (wo: WorkOrder): BatchDecisionInput | undefined => (decisions ?? {})[wo.id] ?? (decisions ?? {})[wo.wouuid];
  const missing = pending.filter((x) => !wanted(x.wo) || !['approve', 'reject'].includes(String(wanted(x.wo)?.action)));
  if (missing.length > 0) throw fail('BATCH_DECISION_MISSING', `Choose Approve or Reject for: ${missing.map((x) => no(x.wo)).join(', ')}.`);

  // The Master rejected: every work order waiting in the batch is rejected with it.
  const masterPending = pending.find((x) => x.role === 'master');
  const masterRejected = !!masterPending && wanted(master)?.action === 'reject';
  const plan = pending.map((x) => {
    const d = wanted(x.wo)!;
    if (masterRejected && x.role === 'inherited') {
      const own = d.action === 'reject' ? text(d.rejectionComments).trim() : '';
      return { ...x, action: 'reject' as const, d: { ...d, action: 'reject' as const, rejectionComments: own || `Rejected together with the Master work order ${no(master)}: ${text(wanted(master)?.rejectionComments).trim()}` } };
    }
    return { ...x, action: d.action, d };
  });

  // ── Check first ──
  const problems: BatchWorkOrderProblem[] = [];
  const waitingForSuperintendent = new Set<string>();
  const approveBody = (d: BatchDecisionInput, wo: WorkOrder): Record<string, unknown> => ({
    status: 'Completed', approvalAction: 'approved',
    skippedCyclesJustification: text(d.skippedCyclesJustification).trim() || null,
    ceApprovalRemarks: text(d.ceApprovalRemarks).trim() || null,
    ...((wo as { completionDateTime?: string | null }).completionDateTime ? { dateCompleted: (wo as { completionDateTime?: string | null }).completionDateTime } : {}),
    ...(d.adminOverride ? { adminOverride: true } : {}),
    ...actorFields(actor),
  });
  for (const p of plan) {
    if (p.action === 'reject') {
      const comments = text(p.d.rejectionComments).trim();
      if (!comments) problems.push({ workOrderId: p.wo.id, workOrderNo: p.wo.workOrderNo ?? null, role: p.role, code: 'REJECTION_COMMENTS_REQUIRED', message: 'Rejection comments are required.' });
      else if (comments.length > 500) problems.push({ workOrderId: p.wo.id, workOrderNo: p.wo.workOrderNo ?? null, role: p.role, code: 'REJECTION_COMMENTS_TOO_LONG', message: 'Rejection comments must be 500 characters or fewer.' });
      continue;
    }
    try { await save(p.wo.id, approveBody(p.d, p.wo), { checkOnly: true }); } catch (e) {
      const prob = problemOf(p.wo, p.role, e);
      // Held by the Superintendent lock: it stays in Pending Approval ("waiting for the Superintendent");
      // the other work orders of the batch are decided.
      if (prob.code === 'SUPERINTENDENT_LOCKED') waitingForSuperintendent.add(p.wo.id); else problems.push(prob);
    }
  }
  if (problems.length > 0) {
    throw fail('BATCH_DECISION_CHECK_FAILED',
      `Nothing was approved or rejected. ${problems.map((p) => `${p.workOrderNo ?? p.workOrderId}: ${p.message}`).join(' ')}`, { errors: problems });
  }

  // ── Decide: the Master first, then each Inherited work order through the normal single approval ──
  const results: BatchOutcome[] = [];
  const ordered = [...plan.filter((p) => p.role === 'master'), ...plan.filter((p) => p.role === 'inherited')];
  for (const p of ordered) {
    const base = { workOrderId: p.wo.id, workOrderNo: p.wo.workOrderNo ?? null, role: p.role, action: p.action } as const;
    if (p.action === 'approve' && waitingForSuperintendent.has(p.wo.id)) {
      results.push({ ...base, action: 'skip', ok: true, status: 'Pending Approval', code: 'SUPERINTENDENT_LOCKED',
        message: 'Waiting for the Superintendent\'s acknowledgment. It stays in Pending Approval; approve it after that.' });
      continue;
    }
    try {
      if (p.action === 'approve') {
        const res = await save(p.wo.id, approveBody(p.d, p.wo)) as { workOrder?: { status?: string | null } };
        const status = res?.workOrder?.status ?? 'Completed';
        results.push({ ...base, ok: true, status, code: null, message: status === 'Pending Office Review' ? 'Approved on board; now in office review.' : 'Approved.' });
      } else {
        await save(p.wo.id, { status: 'Rejected', approvalAction: 'rejected', rejectionComments: text(p.d.rejectionComments).trim(), ...actorFields(actor) });
        await keepDetailsAfterRejection(p.wo);
        // An Inherited work order rejected on its own leaves the batch and is corrected as a single work order.
        if (p.role === 'inherited' && !masterRejected && p.link) await releaseLink(p.link, 'rejected', actor);
        results.push({ ...base, ok: true, status: 'Due', code: null,
          message: p.role === 'inherited' && !masterRejected ? 'Rejected. It has left the batch and is corrected on its own.' : 'Rejected. It is back with the crew.' });
      }
    } catch (e) {
      const prob = problemOf(p.wo, p.role, e);
      const details = (e as { details?: { canOverride?: boolean } })?.details;
      results.push({ ...base, ok: false, status: p.wo.status ?? null, code: prob.code, message: prob.message, ...(details?.canOverride !== undefined ? { canOverride: !!details.canOverride } : {}) });
      // The Master could not be decided: stop, so that the batch is not left half decided without its Master.
      if (p.role === 'master') break;
    }
  }
  const okNos = (a: 'approve' | 'reject') => results.filter((r) => r.ok && r.action === a).map((r) => r.workOrderNo ?? r.workOrderId);
  if (okNos('approve').length > 0) await auditBatch(master, 'batch_approved', actor, { workOrders: okNos('approve') });
  if (okNos('reject').length > 0) await auditBatch(master, 'batch_rejected', actor, { workOrders: okNos('reject'), masterRejected });
  { const { notifyBatchDecided } = await import('./workOrderBatchNotifyService'); void notifyBatchDecided(master.wouuid, results, 'approval', actor); }
  return { results, masterRejected };
}

// ── Office review of a batch ───────────────────────────────────────────────────────────────────

/**
 * Office Approve / Reject for the work orders of a batch that wait in Pending Office Review. Each decision
 * goes through the normal office review of that work order (one-click or the approval workflow), so a
 * reviewer who is not a reviewer of one work order gets the refusal for that work order only.
 */
export async function decideBatchOfficeReview(
  masterRef: string, decisions: Record<string, { action: 'approve' | 'reject'; comments?: string | null }>, actor: BatchActionActor,
): Promise<{ results: BatchOutcome[] }> {
  const { master, members } = await loadBatch(masterRef);
  const all: Array<{ wo: WorkOrder; role: BatchRole }> = [{ wo: master, role: 'master' }, ...members.map((m) => ({ wo: m.wo, role: 'inherited' as BatchRole }))];
  const chosen = all.filter((x) => { const d = decisions?.[x.wo.id] ?? decisions?.[x.wo.wouuid]; return d && (d.action === 'approve' || d.action === 'reject'); });
  if (chosen.length === 0) throw fail('BATCH_DECISION_MISSING', 'Choose Approve or Reject for at least one work order.');
  for (const x of chosen) {
    const d = decisions[x.wo.id] ?? decisions[x.wo.wouuid];
    if (d.action === 'reject' && !text(d.comments).trim()) throw fail('REJECTION_COMMENTS_REQUIRED', `${no(x.wo)}: reviewer comments are required to send a work order back.`);
  }
  const { decideOfficeReview } = await import('./workOrderOfficeReviewService');
  const results: BatchOutcome[] = [];
  // A rejected Master takes the other waiting work orders back with it: decide it first.
  const ordered = [...chosen.filter((x) => x.role === 'master'), ...chosen.filter((x) => x.role === 'inherited')];
  for (const x of ordered) {
    const d = decisions[x.wo.id] ?? decisions[x.wo.wouuid];
    const base = { workOrderId: x.wo.id, workOrderNo: x.wo.workOrderNo ?? null, role: x.role, action: d.action } as const;
    try {
      const fresh = await repo.findById(x.wo.id);
      if (fresh?.status !== 'Pending Office Review') {
        results.push({ ...base, action: 'skip', ok: true, status: fresh?.status ?? null, code: null, message: 'No longer waiting for office review.' });
        continue;
      }
      const res = await decideOfficeReview(x.wo.id, d.action, text(d.comments).trim() || undefined, actor.uuid ?? actor.identity ?? 'system');
      const after = await repo.findById(x.wo.id);
      results.push({ ...base, ok: true, status: after?.status ?? null, code: null, message: res.message });
    } catch (e) {
      const prob = problemOf(x.wo, x.role, e);
      results.push({ ...base, ok: false, status: x.wo.status ?? null, code: prob.code, message: prob.message });
    }
  }
  const okNos = (a: 'approve' | 'reject') => results.filter((r) => r.ok && r.action === a).map((r) => r.workOrderNo ?? r.workOrderId);
  if (okNos('approve').length > 0) await auditBatch(master, 'batch_office_review_approved', actor, { workOrders: okNos('approve') });
  if (okNos('reject').length > 0) await auditBatch(master, 'batch_office_review_rejected', actor, { workOrders: okNos('reject') });
  { const { notifyBatchDecided } = await import('./workOrderBatchNotifyService'); void notifyBatchDecided(master.wouuid, results, 'office_review', actor); }
  return { results };
}

/**
 * A work order was sent back by the office: office review rejected it ('office_review'), or a completed work
 * order was rejected / reopened ('completed'). Batch rule:
 *   - an Inherited work order leaves the batch and is reworked on its own;
 *   - the Master sent back from office review takes with it every work order of the batch that still waits in
 *     office review (completed ones stay as they are); the batch stays together. A completed Master that is
 *     rejected / reopened affects that work order only.
 * Never throws: the office decision itself is already saved.
 */
export async function onWorkOrderSentBack(
  wouuid: string, from: 'office_review' | 'completed', comments: string | null, actorUuid: string | null,
): Promise<void> {
  try {
    const touching = await links.findActiveTouching([wouuid]);
    if (touching.length === 0) return;
    const actor: BatchActor = { uuid: actorUuid, name: null };
    const asInherited = touching.find((l) => l.inheritedWoId === wouuid);
    if (asInherited) { await releaseLink(asInherited, 'rejected', actor); return; }
    if (from !== 'office_review') return;
    const master = await repo.findById(wouuid);
    const bulk = await import('./workOrderBulkService');
    for (const link of touching.filter((l) => l.masterWoId === wouuid)) {
      const member = await repo.findById(link.inheritedWoId);
      if (!member || member.status !== 'Pending Office Review') continue;
      try {
        await bulk.reviewerReopen(member.id, `Sent back together with the Master work order ${(master as WorkOrder | undefined)?.workOrderNo ?? ''}${comments ? `: ${comments}` : ''}`,
          actorUuid ?? undefined, { batchCascade: true });
      } catch (e) { console.error(`[work-order-batch] could not send ${member.workOrderNo ?? member.id} back with its Master:`, e); }
    }
  } catch (e) { console.error('[work-order-batch] onWorkOrderSentBack failed:', e); }
}

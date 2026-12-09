/**
 * 9-Dec-2026 — Work Order Batching, Stage 2: filling the Master work order.
 *
 * Entered ONCE on the Master and shared by every work order of the batch: start and completion date / time,
 * performed by, work carried out. They stay on the Master (its own draft / record) until the batch is
 * submitted; an Inherited work order shows them read-only.
 * Entered PER WORK ORDER, in that work order's panel on the Master's form: job experience / notes, uploads,
 * the running hours reading and WO Completion RH, the spares consumed. These are stored on the Inherited work
 * order itself, in its own draft (work_orders.draft_execution_data) through the normal draft save, so each
 * work order keeps its own record and the data travels by sync like any draft. Nothing here touches stock or
 * a running hours counter: as for a single work order, that happens at submit / approval.
 *
 * While a work order is an Inherited work order it cannot be saved, submitted, completed or postponed on its
 * own (assertBatchAllowsDirectUpdate / assertNotInheritedForAction): everything goes through the Master.
 */
import type { WorkOrder, WorkOrderLink } from '@shared/schema';
import { isWorkOrderB3Applicable } from '@shared/workOrderPayload';
import { requiresWoCompletionRh } from '@shared/workOrders/woCompletionRhRequirement';
import * as repo from '../repositories/workOrderRepository';
import * as links from '../repositories/workOrderLinkRepository';
import { NotFoundError, ValidationError } from '../../shared/errors';
import { BATCH_DONE_STATUSES, workBlockReason, type BatchActor, type BatchRole } from './workOrderBatchService';

const code = (c: string, message: string, extra: Record<string, unknown> = {}) => new ValidationError(message, { code: c, ...extra });
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const asObject = (v: unknown): Record<string, unknown> => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === 'string') { try { const p = JSON.parse(v); return p && typeof p === 'object' && !Array.isArray(p) ? p : {}; } catch { return {}; } }
  return {};
};

/** The fields a work order keeps for itself inside a batch (everything else of Part B comes from the Master). */
export const PER_WORK_ORDER_FIELDS = ['jobExperienceNotes', 'woCompletionRh', 'currentReading', 'currentReadingDate', 'consumedSpareParts'] as const;
/** The fields entered once on the Master and shown on every Inherited work order. */
export const SHARED_FIELDS = ['startDateTime', 'completionDateTime', 'dateOfCompletion', 'performedBy', 'executionAssignedTo', 'workCarriedOut'] as const;

export interface FillSpareLine {
  partNo: string; partCode?: string; description?: string; quantityConsumed: string | number;
  location?: string; locationId?: number | null; comments?: string; _deductedQty?: number;
}
export interface MemberFill {
  jobExperienceNotes: string;
  woCompletionRh: string;
  currentReading: string;
  currentReadingDate: string;
  consumedSpareParts: FillSpareLine[];
}
export interface BatchFillMember {
  id: string; wouuid: string; workOrderNo: string | null; jobTitle: string | null; component: string | null;
  componentCode: string | null; status: string | null; assignedTo: string | null; maintenanceBasis: string | null;
  /** Running hours reading (B3) applies: the component runs on a MASTER or INHERITED counter. */
  readingApplies: boolean;
  /** WO Completion RH is shown (Running Hours or Dual Frequency) / must be filled (Running Hours on a counter). */
  completionRhShown: boolean;
  completionRhRequired: boolean;
  /** The meter (counter component) this work order reads. Work orders with the same meter share one reading. */
  meterId: string | null;
  meterName: string | null;
  meterCurrent: string | null;
  sameMeterAsMaster: boolean;
  /** This work order's own details can still be entered (it is not submitted / completed). */
  editable: boolean;
  lastDoneRh: string | null;
  requiredSpareParts: unknown[];
  fill: MemberFill;
}
export interface BatchFillView {
  role: BatchRole;
  /** The Master is still open: details can be entered. */
  canFill: boolean;
  cannotFillReason: string | null;
  master: { id: string; wouuid: string; workOrderNo: string | null; status: string | null; vesselId: string | null; meterId: string | null;
    shared: Record<(typeof SHARED_FIELDS)[number], string> };
  members: BatchFillMember[];
}

async function mustFind(ref: string): Promise<WorkOrder> {
  const wo = await repo.findById(ref);
  if (!wo || (wo as { isDeleted?: boolean | null }).isDeleted) throw new NotFoundError('Work order not found');
  return wo as WorkOrder;
}

/** The counter facts of a work order's component: does B3 apply, and which meter it reads. */
async function meterOf(wo: WorkOrder) {
  const component = wo.componentCode && wo.vesselId ? await repo.findComponentByCode(wo.componentCode, wo.vesselId) : undefined;
  const c = component as { cuuid?: string; name?: string | null; rhCounterType?: string | null; rhMasterComponentId?: string | null;
    rhCounterSource?: string | null; currentCumulativeRH?: string | number | null } | undefined;
  const counterType = c?.rhCounterType ?? null;
  const readingApplies = isWorkOrderB3Applicable(counterType);
  let meter: { cuuid?: string; name?: string | null; currentCumulativeRH?: string | number | null } | undefined = c;
  if (readingApplies && String(counterType ?? '').toUpperCase() === 'INHERITED') {
    let source = c?.rhMasterComponentId ? await repo.findComponent(c.rhMasterComponentId) : undefined;
    if (!source && c?.rhCounterSource && wo.vesselId) source = await repo.findComponentByCode(c.rhCounterSource, wo.vesselId);
    if (source) meter = source as typeof meter;
  }
  return {
    counterType, readingApplies,
    meterId: readingApplies ? meter?.cuuid ?? null : null,
    meterName: readingApplies ? meter?.name ?? null : null,
    meterCurrent: readingApplies && meter?.currentCumulativeRH != null ? String(meter.currentCumulativeRH) : null,
  };
}

function fillOf(wo: WorkOrder): MemberFill {
  const draft = asObject((wo as { draftExecutionData?: unknown }).draftExecutionData);
  const row = wo as unknown as Record<string, unknown>;
  const pick = (k: string) => text(draft[k] ?? row[k]);
  const spares = draft.consumedSpareParts ?? row.consumedSpareParts;
  return {
    jobExperienceNotes: pick('jobExperienceNotes'),
    woCompletionRh: pick('woCompletionRh'),
    currentReading: text(draft.currentReading ?? draft.runningHours ?? row.currentReading ?? row.runningHours ?? ''),
    currentReadingDate: pick('currentReadingDate'),
    consumedSpareParts: Array.isArray(spares) ? (spares as FillSpareLine[]) : [],
  };
}

/** Master / Inherited of a batch, with what is entered so far. null = the work order is not in a batch. */
export async function getBatchFill(woRef: string): Promise<BatchFillView | null> {
  const wo = await mustFind(woRef);
  const touching = await links.findActiveTouching([wo.wouuid]);
  if (touching.length === 0) return null;
  const masterId = touching.find((l) => l.masterWoId === wo.wouuid)?.masterWoId ?? touching[0].masterWoId;
  const master = masterId === wo.wouuid ? wo : await repo.findById(masterId);
  if (!master) return null;
  const m = master as WorkOrder;
  const masterDraft = asObject((m as { draftExecutionData?: unknown }).draftExecutionData);
  const masterRow = m as unknown as Record<string, unknown>;
  const shared = Object.fromEntries(SHARED_FIELDS.map((k) => [k, text(masterDraft[k] ?? masterRow[k])])) as BatchFillView['master']['shared'];
  const masterMeter = await meterOf(m);

  const members: BatchFillMember[] = [];
  for (const link of await links.findActiveByMaster(m.wouuid)) {
    const member = await repo.findById(link.inheritedWoId);
    if (!member) continue;
    const mw = member as WorkOrder;
    const meter = await meterOf(mw);
    const job = mw.jobId ? await repo.findJob(mw.jobId) : undefined;
    const basis = mw.maintenanceBasis ?? null;
    members.push({
      id: mw.id, wouuid: mw.wouuid, workOrderNo: mw.workOrderNo ?? null, jobTitle: mw.jobTitle ?? null, component: mw.component ?? null,
      componentCode: mw.componentCode ?? null, status: mw.status ?? null, assignedTo: mw.assignedTo ?? null, maintenanceBasis: basis,
      readingApplies: meter.readingApplies,
      completionRhShown: basis === 'Running Hours' || basis === 'Dual Frequency',
      completionRhRequired: requiresWoCompletionRh(basis, meter.counterType),
      meterId: meter.meterId, meterName: meter.meterName, meterCurrent: meter.meterCurrent,
      sameMeterAsMaster: !!meter.meterId && meter.meterId === masterMeter.meterId,
      editable: workBlockReason(mw) === null,
      lastDoneRh: job && (job as { lastDoneRH?: string | number | null }).lastDoneRH != null ? String((job as { lastDoneRH?: string | number | null }).lastDoneRH) : null,
      requiredSpareParts: Array.isArray((mw as { requiredSpareParts?: unknown }).requiredSpareParts) ? ((mw as { requiredSpareParts?: unknown[] }).requiredSpareParts as unknown[]) : [],
      fill: fillOf(mw),
    });
  }
  const reason = workBlockReason(m);
  return {
    role: wo.wouuid === m.wouuid ? 'master' : 'inherited',
    canFill: reason === null,
    cannotFillReason: reason === null ? null : `The details can no longer be changed: the Master work order ${m.workOrderNo ?? ''} is not open. ${reason}`,
    master: { id: m.id, wouuid: m.wouuid, workOrderNo: m.workOrderNo ?? null, status: m.status ?? null, vesselId: m.vesselId ?? null, meterId: masterMeter.meterId, shared },
    members,
  };
}

const NUMBER = /^\d+(\.\d{1,2})?$/;
function cleanFill(no: string, input: Record<string, unknown>): Partial<MemberFill> {
  const out: Partial<MemberFill> = {};
  if (input.jobExperienceNotes !== undefined) {
    const v = text(input.jobExperienceNotes);
    if (v.length > 2000) throw code('BATCH_FILL_INVALID', `${no}: Job experience / notes must not be longer than 2000 characters.`);
    out.jobExperienceNotes = v;
  }
  for (const [key, label] of [['woCompletionRh', 'WO Completion RH'], ['currentReading', 'Current reading']] as const) {
    if (input[key] === undefined) continue;
    const v = text(input[key]).trim();
    if (v !== '' && !NUMBER.test(v)) throw code('BATCH_FILL_INVALID', `${no}: ${label} must be a number (at most 2 decimals).`);
    out[key] = v;
  }
  if (input.currentReadingDate !== undefined) {
    const v = text(input.currentReadingDate).trim();
    if (v !== '') {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) throw code('BATCH_FILL_INVALID', `${no}: Reading date is not a valid date.`);
      if (d.getTime() > Date.now() + 24 * 3600 * 1000) throw code('BATCH_FILL_INVALID', `${no}: Reading date cannot be in the future.`);
    }
    out.currentReadingDate = v;
  }
  if (input.consumedSpareParts !== undefined) {
    if (!Array.isArray(input.consumedSpareParts)) throw code('BATCH_FILL_INVALID', `${no}: Spares consumed must be a list.`);
    out.consumedSpareParts = (input.consumedSpareParts as Array<Record<string, unknown>>).map((line, i) => {
      const part = text(line?.partCode || line?.partNo).trim();
      if (!part) throw code('BATCH_FILL_INVALID', `${no}: spare line ${i + 1} has no part.`);
      const qty = Number(line?.quantityConsumed);
      if (!Number.isInteger(qty) || qty < 1) throw code('BATCH_FILL_INVALID', `${no}: quantity of ${part} must be a whole number of at least 1.`);
      return {
        partNo: text(line.partNo || line.partCode), partCode: text(line.partCode), description: text(line.description),
        quantityConsumed: String(qty), location: text(line.location), locationId: line.locationId == null ? null : Number(line.locationId),
        comments: text(line.comments),
        ...(typeof line._deductedQty === 'number' ? { _deductedQty: line._deductedQty } : {}),
      };
    });
  }
  return out;
}

/**
 * Save what was entered for the Inherited work orders on the Master's form. Everything is checked first;
 * then each work order's own draft is saved through the normal draft save. Work orders that read the same
 * meter get the same reading and reading date; a work order on the Master's own meter keeps none (it uses
 * the Master's reading).
 */
export async function saveBatchFill(
  masterRef: string, input: { members?: Record<string, Record<string, unknown>> }, actor: BatchActor,
): Promise<BatchFillView> {
  const master = await mustFind(masterRef);
  const active = await links.findActiveByMaster(master.wouuid);
  if (active.length === 0) throw code('BATCH_NOT_FOUND', `Work order ${master.workOrderNo ?? ''} has no batch.`);
  const reason = workBlockReason(master);
  if (reason) throw code('BATCH_LOCKED', `The details can no longer be changed: the Master work order ${master.workOrderNo ?? ''} is not open. ${reason}`);
  const wanted = input?.members && typeof input.members === 'object' ? input.members : {};

  const masterMeter = await meterOf(master);
  const plan: Array<{ wo: WorkOrder; fields: Partial<MemberFill>; meterId: string | null }> = [];
  for (const [ref, fields] of Object.entries(wanted)) {
    const wo = await mustFind(ref);
    if (!active.some((l: WorkOrderLink) => l.inheritedWoId === wo.wouuid)) {
      throw code('BATCH_NOT_A_MEMBER', `Work order ${wo.workOrderNo ?? ''} is not in the batch of ${master.workOrderNo ?? ''}.`);
    }
    // A work order of the batch that is already submitted / completed keeps what it has (the Master may be reworked alone).
    if (BATCH_DONE_STATUSES.includes(String(wo.status ?? ''))) continue;
    const meter = await meterOf(wo);
    const clean = cleanFill(wo.workOrderNo ?? wo.id, fields ?? {});
    if (!meter.readingApplies || meter.meterId === masterMeter.meterId) { delete clean.currentReading; delete clean.currentReadingDate; }
    plan.push({ wo, fields: clean, meterId: meter.readingApplies ? meter.meterId : null });
  }
  // One reading per meter: the first one entered is used for every work order on that meter.
  const readingByMeter = new Map<string, { reading: string; date: string }>();
  for (const p of plan) {
    if (!p.meterId || p.meterId === masterMeter.meterId || p.fields.currentReading === undefined) continue;
    const seen = readingByMeter.get(p.meterId);
    if (!seen) { if (p.fields.currentReading !== '') readingByMeter.set(p.meterId, { reading: p.fields.currentReading, date: p.fields.currentReadingDate ?? '' }); continue; }
    if (p.fields.currentReading !== '' && p.fields.currentReading !== seen.reading) {
      throw code('BATCH_FILL_METER_MISMATCH', `${p.wo.workOrderNo ?? ''}: work orders on the same meter must have the same current reading (${seen.reading} was entered for another work order).`);
    }
  }
  for (const p of plan) {
    const shared = p.meterId ? readingByMeter.get(p.meterId) : undefined;
    if (shared && p.fields.currentReading !== undefined) { p.fields.currentReading = shared.reading; p.fields.currentReadingDate = shared.date; }
  }

  const { updateWorkOrder } = await import('./workOrderService');
  for (const p of plan) {
    if (Object.keys(p.fields).length === 0) continue;
    const draft = { ...asObject((p.wo as { draftExecutionData?: unknown }).draftExecutionData), ...p.fields };
    try {
      await updateWorkOrder(p.wo.id, { draftExecutionData: draft, ...(actor.uuid ? { userUuid: actor.uuid } : {}) }, { viaBatch: true });
    } catch (e) {
      const err = e as { message?: string; details?: Record<string, unknown>; statusCode?: number };
      throw new ValidationError(`${p.wo.workOrderNo ?? p.wo.id}: ${err?.message ?? 'could not be saved'}`, { ...(err?.details ?? {}), workOrderId: p.wo.id });
    }
  }
  return (await getBatchFill(master.wouuid))!;
}

// ── Guards used by the normal work order actions ───────────────────────────────────────────────

async function activeRoles(wo: { wouuid: string }) {
  const touching = await links.findActiveTouching([wo.wouuid]);
  let inheritedLink = touching.find((l) => l.inheritedWoId === wo.wouuid) ?? null;
  if (inheritedLink) {
    // A Master that no longer exists (removed / cancelled) must not keep its work orders locked: the link ends.
    const master = await repo.findById(inheritedLink.masterWoId);
    if (!master || (master as { isDeleted?: boolean | null }).isDeleted) {
      const { releaseLink } = await import('./workOrderBatchService');
      await releaseLink(inheritedLink, 'master_removed', { uuid: null, name: null });
      inheritedLink = null;
    }
  }
  return {
    inheritedLink,
    members: touching.filter((l) => l.masterWoId === wo.wouuid),
  };
}
async function masterNo(link: WorkOrderLink): Promise<string> {
  const m = await repo.findById(link.masterWoId);
  return (m as WorkOrder | undefined)?.workOrderNo ?? 'its Master work order';
}

/**
 * Normal save of a work order (PATCH): refused for an Inherited work order that is not completed yet — it is
 * filled, submitted and approved through its Master — and a Master cannot be submitted on its own.
 */
export async function assertBatchAllowsDirectUpdate(wo: WorkOrder, body: Record<string, unknown>): Promise<void> {
  // Office actions on one work order that is waiting for approval stay per work order.
  if (body?.superintendentAck || body?.partBOfficeEdit) return;
  const roles = await activeRoles(wo);
  if (roles.inheritedLink && wo.status !== 'Completed') {
    throw code('BATCH_INHERITED_LOCKED',
      `Work order ${wo.workOrderNo ?? ''} is an Inherited work order of ${await masterNo(roles.inheritedLink)}. It is filled and completed from the Master work order. Remove it from the batch to work on it separately.`,
      { masterWoId: roles.inheritedLink.masterWoId });
  }
  if (roles.members.length > 0) {
    const deciding = body?.approvalAction === 'approved' || body?.approvalAction === 'rejected'
      || (wo.status === 'Pending Approval' && (body?.status === 'Completed' || body?.status === 'Rejected'));
    if (deciding) {
      throw code('BATCH_DECIDE_AS_BATCH',
        `Work order ${wo.workOrderNo ?? ''} is the Master of a batch. Approve or reject it from the batch approval, where every work order of the batch is listed.`);
    }
    const submitting = body?.status === 'Pending Approval' || body?.approvalAction === 'submitted' || body?.approvalAction === 'submit'
      || (body?.status === undefined && (body?.completionDateTime !== undefined || body?.dateOfCompletion !== undefined) && body?.draftExecutionData === undefined);
    if (submitting) {
      throw code('BATCH_SUBMIT_AS_BATCH',
        `Work order ${wo.workOrderNo ?? ''} is the Master of a batch of ${roles.members.length + 1} work orders. Submit the batch, not the Master on its own.`);
    }
  }
}

/**
 * Bulk Approve / Bulk Reject (dashboard) do not go through the normal save: a work order of a batch is
 * decided in the batch approval only. Returns the reason to refuse, or null.
 */
export async function batchDecisionBlock(wo: { wouuid: string; workOrderNo?: string | null }): Promise<string | null> {
  const roles = await activeRoles(wo);
  if (!roles.inheritedLink && roles.members.length === 0) return null;
  const master = roles.inheritedLink ? await masterNo(roles.inheritedLink) : wo.workOrderNo ?? '';
  return `Work order ${wo.workOrderNo ?? ''} is in the batch of ${master}. Approve or reject it from the batch approval.`;
}

/** Complete / postpone and similar actions on a single work order: not allowed on an Inherited work order. */
export async function assertNotInheritedForAction(wo: { wouuid: string; workOrderNo?: string | null; status?: string | null }, action: string): Promise<void> {
  const roles = await activeRoles(wo);
  if (roles.inheritedLink && wo.status !== 'Completed') {
    throw code('BATCH_INHERITED_LOCKED',
      `Work order ${wo.workOrderNo ?? ''} is an Inherited work order of ${await masterNo(roles.inheritedLink)}: it cannot be ${action} on its own. Remove it from the batch first.`,
      { masterWoId: roles.inheritedLink.masterWoId });
  }
}

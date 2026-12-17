/**
 * 9-Dec-2026 — Work Order Batching, Stage 1: creating and managing a batch.
 *
 * A batch = one Master work order + up to 20 Inherited work orders (work_order_links, mig 202).
 * Requirement: Jeevan's plan "Work Order Batch Completion, Final 3.2" with his answers of 7-Dec and
 * 8-Dec-2026; build plan docs/output/WO-BATCHING-BUILD-PLAN-2026-12-08.md (approved 9-Dec-2026).
 *
 * Rules enforced HERE (the screens only repeat them):
 *   - same vessel and same department as the Master; different ranks are allowed;
 *   - a work order must be open: Active / Due / Due (Grace P) / Overdue (an Unplanned work order in
 *     one of those statuses is allowed). Not allowed: Pending Approval, Pending Office Review,
 *     Completed, Postponed, postponement waiting for the office, Rejected / Reopened by the office;
 *   - a work order is in ONE batch only, and is either a Master or an Inherited work order, never both;
 *   - at most 20 Inherited work orders;
 *   - work orders can be added or removed only while the Master is still open (not submitted);
 *   - an Inherited work order takes the Master's planned date; when it leaves the batch it gets the
 *     planned date it had before.
 * Whether a work order is Master / Inherited is read from work_order_links only.
 */
import type { WorkOrder, WorkOrderLink } from '@shared/schema';
import * as repo from '../repositories/workOrderRepository';
import * as links from '../repositories/workOrderLinkRepository';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors';

export const MAX_INHERITED = 20;
/** Persisted statuses in which a work order can be put in a batch or taken out of it. */
export const BATCH_OPEN_STATUSES: readonly string[] = ['Active', 'Planned', 'Due', 'Due (Grace P)', 'Overdue'];

export interface BatchActor { uuid: string | null; name: string | null }
export type BatchRole = 'master' | 'inherited';
export interface BatchWorkOrder {
  id: string; wouuid: string; workOrderNo: string | null; jobTitle: string | null;
  component: string | null; componentCode: string | null; status: string | null;
  assignedTo: string | null; department: string | null; maintenanceBasis: string | null; workOrderType: string | null;
}
export interface BatchMember extends BatchWorkOrder {
  linkId: string; createdFrom: string; linkedAt: string | null; linkedByName: string | null;
}
export interface BatchView {
  /** What the asked work order is in this batch. */
  role: BatchRole;
  master: BatchWorkOrder;
  members: BatchMember[];
  /** Work orders can still be added or removed (the Master is not submitted yet). */
  canChange: boolean;
  /** Why not, in plain words (null when canChange). */
  cannotChangeReason: string | null;
  maxInherited: number;
}
export interface BatchCandidate extends BatchWorkOrder {
  /** Same Job or same parent component as the Master: shown first as "Related". */
  related: boolean;
  eligible: boolean;
  /** Why it cannot be linked (null when eligible). */
  reason: string | null;
}

const code = (c: string, message: string, extra: Record<string, unknown> = {}) => new ValidationError(message, { code: c, ...extra });
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const brief = (wo: WorkOrder): BatchWorkOrder => ({
  id: wo.id, wouuid: wo.wouuid, workOrderNo: wo.workOrderNo ?? null, jobTitle: wo.jobTitle ?? null,
  component: wo.component ?? null, componentCode: wo.componentCode ?? null, status: wo.status ?? null,
  assignedTo: wo.assignedTo ?? null, department: (wo as { department?: string | null }).department ?? null,
  maintenanceBasis: wo.maintenanceBasis ?? null, workOrderType: (wo as { workOrderType?: string | null }).workOrderType ?? null,
});
const isOpen = (wo: WorkOrder) => !(wo as { isDeleted?: boolean | null }).isDeleted && BATCH_OPEN_STATUSES.includes(String(wo.status ?? ''));

/** Plain reason why a work order cannot be in a batch on its own account (status), or null. */
export function statusBlockReason(wo: WorkOrder): string | null {
  if ((wo as { isDeleted?: boolean | null }).isDeleted) return 'This work order has been removed.';
  const s = String(wo.status ?? '');
  if (BATCH_OPEN_STATUSES.includes(s)) return null;
  if (s === 'Pending Approval') return 'It is waiting for approval.';
  if (s === 'Pending Office Review') return 'It is waiting for office review.';
  if (s === 'Completed') return 'It is already completed.';
  if (s === 'Postponed' || s === 'Postponement Approved') return 'It is postponed.';
  if (s === 'Awaiting Office Approval') return 'Its postponement is waiting for the office.';
  return `Its status is "${s}".`;
}

/** Statuses in which a work order of a batch is already past the crew: submitted, in office review or completed. */
export const BATCH_DONE_STATUSES: readonly string[] = ['Pending Approval', 'Pending Office Review', 'Completed', 'Approved'];
/** Statuses, besides the open ones, in which a work order ALREADY in a batch can still be worked on by the crew. */
const BATCH_REWORK_STATUSES: readonly string[] = ['Reopened', 'Rejected', 'Postponed', 'Postponement Approved'];

/**
 * Plain reason why the work of a work order that is already in a batch cannot be recorded or submitted, or
 * null. Wider than statusBlockReason: a rejected / reopened work order is reworked, and a postponed Master
 * keeps its batch ("Inherited work orders stay linked and wait") and is completed later.
 */
export function workBlockReason(wo: WorkOrder): string | null {
  if (BATCH_REWORK_STATUSES.includes(String(wo.status ?? '')) && !(wo as { isDeleted?: boolean | null }).isDeleted) return null;
  return statusBlockReason(wo);
}

/** Audit entry of a batch event (created, work order added / removed, cancelled, submitted, approved, rejected). */
export async function auditBatch(master: WorkOrder, action: string, actor: BatchActor, payload: Record<string, unknown> = {}): Promise<void> {
  try {
    await repo.createAuditLog({
      entityType: 'work_order_batch', entityId: master.wouuid, actionType: action,
      userId: actor.name ?? actor.uuid ?? 'system', source: 'web_ui',
      vesselCode: master.vesselId ?? null, componentCode: master.componentCode ?? null,
      fieldName: null, oldValue: null, newValue: null,
      payload: { masterWorkOrderNo: master.workOrderNo ?? null, actorUuid: actor.uuid ?? null, ...payload },
    });
  } catch (e) { console.error('[work-order-batch] audit entry failed:', e); }
}

async function mustFind(ref: string): Promise<WorkOrder> {
  const wo = await repo.findById(ref);
  if (!wo || (wo as { isDeleted?: boolean | null }).isDeleted) throw new NotFoundError('Work order not found');
  return wo as WorkOrder;
}

/** The planner key of a work order (planned dates are kept per Job + component). null = no planned date (Unplanned). */
async function plannerKey(wo: WorkOrder): Promise<{ vesselId: string; jobId: string; componentId: string } | null> {
  if (!wo.vesselId || !wo.jobId || !wo.componentCode) return null;
  const component = await repo.findComponentByCode(wo.componentCode, wo.vesselId);
  const componentId = (component as { cuuid?: string } | undefined)?.cuuid;
  return componentId ? { vesselId: wo.vesselId, jobId: wo.jobId, componentId } : null;
}
const savePlanned = async (key: { vesselId: string; jobId: string; componentId: string }, date: string | null) => {
  const planner = await import('./workOrderPlannerService');
  await planner.savePlannedDate(key.vesselId, key.jobId, key.componentId, date);
};

async function buildView(master: WorkOrder, active: WorkOrderLink[], askedWouuid: string): Promise<BatchView> {
  const members: BatchMember[] = [];
  for (const link of active) {
    const wo = await repo.findById(link.inheritedWoId);
    if (!wo) continue;
    members.push({ ...brief(wo as WorkOrder), linkId: link.woluuid, createdFrom: link.createdFrom,
      linkedAt: link.linkedAt ? new Date(link.linkedAt).toISOString() : null, linkedByName: link.linkedByName ?? null });
  }
  const reason = workBlockReason(master);
  return {
    role: askedWouuid === master.wouuid ? 'master' : 'inherited',
    master: brief(master), members,
    canChange: reason === null,
    cannotChangeReason: reason === null ? null : `The batch can no longer be changed: the Master work order ${master.workOrderNo ?? ''} is not open. ${reason}`,
    maxInherited: MAX_INHERITED,
  };
}

/** The batch a work order is part of (as Master or as Inherited), or null. */
export async function getBatch(woRef: string): Promise<BatchView | null> {
  const wo = await mustFind(woRef);
  const touching = await links.findActiveTouching([wo.wouuid]);
  if (touching.length === 0) return null;
  const masterId = touching.find((l) => l.masterWoId === wo.wouuid)?.masterWoId ?? touching[0].masterWoId;
  const master = masterId === wo.wouuid ? wo : await repo.findById(masterId);
  if (!master) return null;
  return buildView(master as WorkOrder, await links.findActiveByMaster(masterId), wo.wouuid);
}

/** Master / Inherited marks of every work order of a vessel that is in a batch (for lists and the planner). */
export async function batchMarks(vesselId: string): Promise<Map<string, { role: BatchRole; masterWoId: string; size: number }>> {
  const marks = new Map<string, { role: BatchRole; masterWoId: string; size: number }>();
  const active = await links.findActiveByVessel(vesselId);
  const sizes = new Map<string, number>();
  for (const l of active) sizes.set(l.masterWoId, (sizes.get(l.masterWoId) ?? 0) + 1);
  for (const l of active) {
    const size = (sizes.get(l.masterWoId) ?? 0) + 1;
    marks.set(l.masterWoId, { role: 'master', masterWoId: l.masterWoId, size });
    marks.set(l.inheritedWoId, { role: 'inherited', masterWoId: l.masterWoId, size });
  }
  return marks;
}

/** Why `wo` cannot be linked to `master` (null = it can). `touching` = active links of both. */
function linkBlockReason(master: WorkOrder, wo: WorkOrder, touching: WorkOrderLink[]): string | null {
  if (wo.wouuid === master.wouuid) return 'This is the Master work order itself.';
  if (wo.vesselId !== master.vesselId) return 'It belongs to another vessel.';
  if (norm((wo as { department?: string | null }).department) !== norm((master as { department?: string | null }).department)) return 'It belongs to another department.';
  const status = statusBlockReason(wo);
  if (status) return status;
  const own = touching.filter((l) => l.masterWoId === wo.wouuid || l.inheritedWoId === wo.wouuid);
  if (own.some((l) => l.masterWoId === master.wouuid && l.inheritedWoId === wo.wouuid)) return 'It is already in this batch.';
  if (own.length > 0) return 'It is already in another batch.';
  return null;
}

/**
 * Work orders that could be linked to a Master (the "Link WO" list): open work orders of the same vessel
 * and department. Related ones (same Job, the same job title on another component, or the same parent
 * component) come first.
 */
export async function listCandidates(masterRef: string): Promise<BatchCandidate[]> {
  const master = await mustFind(masterRef);
  if (!master.vesselId) return [];
  const all = (await repo.getStorage().getWorkOrders(master.vesselId)) as WorkOrder[];
  const pool = all.filter((wo) => wo.wouuid !== master.wouuid && !(wo as { isDeleted?: boolean | null }).isDeleted
    && isOpen(wo) && norm((wo as { department?: string | null }).department) === norm((master as { department?: string | null }).department));
  const touching = await links.findActiveTouching([master.wouuid, ...pool.map((w) => w.wouuid)]);
  const family = (c: string | null | undefined) => { const p = String(c ?? '').split('.'); return p.length > 1 ? p.slice(0, -1).join('.') : String(c ?? ''); };
  const out = pool.map((wo): BatchCandidate => {
    const reason = linkBlockReason(master, wo, touching);
    const related = (!!master.jobId && wo.jobId === master.jobId)
      || (!!norm(master.jobTitle) && norm(wo.jobTitle) === norm(master.jobTitle))
      || (!!master.componentCode && !!wo.componentCode && family(wo.componentCode) === family(master.componentCode));
    return { ...brief(wo), related, eligible: reason === null, reason };
  });
  return out.sort((a, b) => Number(b.related) - Number(a.related) || String(a.workOrderNo ?? '').localeCompare(String(b.workOrderNo ?? '')));
}

/**
 * Create a batch, or add work orders to an existing one: `masterRef` becomes (or already is) the Master,
 * `inheritedRefs` are linked to it. Everything is checked first; if one work order fails, nothing is linked.
 */
export async function linkWorkOrders(
  masterRef: string, inheritedRefs: string[], source: 'planner' | 'wo_form', actor: BatchActor,
): Promise<BatchView> {
  const master = await mustFind(masterRef);
  if (!Array.isArray(inheritedRefs) || inheritedRefs.length === 0) throw code('BATCH_NOTHING_TO_LINK', 'Select at least one work order to link.');
  const masterStatus = workBlockReason(master);
  if (masterStatus) throw code('BATCH_MASTER_NOT_OPEN', `The Master work order ${master.workOrderNo ?? ''} cannot take a batch: ${masterStatus}`);

  // Migration 205: a Work Order that needs a deactivation permit, or has a permit or waiver, cannot be batched.
  const { batchBlockReasonForDeactivationPermit } = await import('../../deactivation-permits/services/deactivationPermitService');
  const masterPermitBlock = await batchBlockReasonForDeactivationPermit(master);
  if (masterPermitBlock) throw code('BATCH_DEACTIVATION_PERMIT_BLOCKED', masterPermitBlock);

  const wanted: WorkOrder[] = [];
  for (const ref of inheritedRefs) {
    const wo = await mustFind(ref);
    if (!wanted.some((w) => w.wouuid === wo.wouuid)) wanted.push(wo);
  }
  for (const wo of wanted) {
    const woPermitBlock = await batchBlockReasonForDeactivationPermit(wo);
    if (woPermitBlock) throw code('BATCH_DEACTIVATION_PERMIT_BLOCKED', woPermitBlock);
  }
  const touching = await links.findActiveTouching([master.wouuid, ...wanted.map((w) => w.wouuid)]);
  if (touching.some((l) => l.inheritedWoId === master.wouuid)) {
    throw code('BATCH_MASTER_IS_INHERITED', `Work order ${master.workOrderNo ?? ''} is an Inherited work order of another batch. It cannot be a Master.`);
  }
  const failed = wanted.map((wo) => ({ wo, reason: linkBlockReason(master, wo, touching) })).filter((f) => f.reason);
  if (failed.length > 0) {
    throw code('BATCH_WORK_ORDER_NOT_ALLOWED',
      `Cannot link: ${failed.map((f) => `${f.wo.workOrderNo ?? f.wo.id} — ${f.reason}`).join(' ')}`,
      { notAllowed: failed.map((f) => ({ workOrderId: f.wo.id, workOrderNo: f.wo.workOrderNo ?? null, reason: f.reason })) });
  }
  const existing = touching.filter((l) => l.masterWoId === master.wouuid).length;
  const current = existing;
  if (current + wanted.length > MAX_INHERITED) {
    throw code('BATCH_TOO_LARGE', `A batch can have at most ${MAX_INHERITED} Inherited work orders. This batch has ${current}; ${wanted.length} more would make ${current + wanted.length}.`, { max: MAX_INHERITED, current });
  }

  const masterKey = await plannerKey(master);
  const masterDate = masterKey ? await links.findPlannedDate(masterKey.vesselId, masterKey.jobId, masterKey.componentId) : null;
  for (const wo of wanted) {
    const key = await plannerKey(wo);
    const previous = key ? await links.findPlannedDate(key.vesselId, key.jobId, key.componentId) : null;
    try {
      await links.create({
        vesselId: master.vesselId!, masterWoId: master.wouuid, inheritedWoId: wo.wouuid, createdFrom: source,
        hadPlannedDate: !!previous, previousPlannedDate: previous,
        linkedByUuid: actor.uuid, linkedByName: actor.name, createdByUuid: actor.uuid, updatedByUuid: actor.uuid,
      });
    } catch (e) {
      throw new ConflictError(`Work order ${wo.workOrderNo ?? wo.id} could not be linked. Please refresh and try again.`, { code: 'BATCH_LINK_FAILED' });
    }
    // The Inherited work order follows the Master's planned date (also when the Master has none).
    if (key && previous !== masterDate) await savePlanned(key, masterDate);
  }
  await auditBatch(master, existing === 0 ? 'batch_created' : 'batch_work_orders_added', actor,
    { source, workOrders: wanted.map((w) => w.workOrderNo ?? w.id) });
  // Forms: the Master carries every form its batch needs (best effort; the form list prepares itself again when opened).
  try {
    const forms = await import('./workOrderBatchFormService');
    const { formsAreEditableHere } = await import('../../form-library/services/workOrderFormService');
    if (master.vesselId && await formsAreEditableHere(master.vesselId)) {
      const members: Array<{ wo: WorkOrder; link: WorkOrderLink }> = [];
      for (const link of await links.findActiveByMaster(master.wouuid)) { const wo = await repo.findById(link.inheritedWoId); if (wo) members.push({ wo: wo as WorkOrder, link }); }
      await forms.prepareBatchForms({ master, members }, actor.uuid);
    }
  } catch (e) { console.error('[work-order-batch] could not prepare the forms of the batch:', e); }
  return buildView(master, await links.findActiveByMaster(master.wouuid), master.wouuid);
}

/** Release one link (the work order leaves the batch and gets its own planned date back). */
export async function releaseLink(link: WorkOrderLink, reason: string, actor: BatchActor): Promise<boolean> {
  const removed = await links.markRemoved(link.woluuid, reason, actor);
  if (!removed) return false;
  const wo = await repo.findById(link.inheritedWoId);
  const key = wo ? await plannerKey(wo as WorkOrder) : null;
  if (key) {
    const current = await links.findPlannedDate(key.vesselId, key.jobId, key.componentId);
    const back = link.hadPlannedDate ? link.previousPlannedDate ?? null : null;
    if (current !== back) await savePlanned(key, back);
  }
  return true;
}

/** Take one Inherited work order out of a batch. Returns the batch as it is now (null = no batch left). */
export async function removeFromBatch(masterRef: string, woRef: string, actor: BatchActor, reason = 'removed'): Promise<BatchView | null> {
  const master = await mustFind(masterRef);
  const wo = await mustFind(woRef);
  const active = await links.findActiveByMaster(master.wouuid);
  const link = active.find((l) => l.inheritedWoId === wo.wouuid);
  if (!link) throw code('BATCH_NOT_A_MEMBER', `Work order ${wo.workOrderNo ?? ''} is not in the batch of ${master.workOrderNo ?? ''}.`);
  if (reason === 'removed') {
    const masterStatus = workBlockReason(master);
    if (masterStatus) throw code('BATCH_LOCKED', `The batch can no longer be changed: the Master work order ${master.workOrderNo ?? ''} is not open. ${masterStatus}`);
    if (BATCH_DONE_STATUSES.includes(String(wo.status ?? ''))) {
      throw code('BATCH_LOCKED', `Work order ${wo.workOrderNo ?? ''} cannot be removed from the batch: ${statusBlockReason(wo)}`);
    }
  }
  await releaseLink(link, reason, actor);
  await auditBatch(master, 'batch_work_order_removed', actor, { workOrder: wo.workOrderNo ?? wo.id, reason });
  const left = await links.findActiveByMaster(master.wouuid);
  return left.length > 0 ? buildView(master, left, master.wouuid) : null;
}

/** Cancel a whole batch: every Inherited work order is released and gets its own planned date back. */
export async function cancelBatch(masterRef: string, actor: BatchActor): Promise<{ released: number }> {
  const master = await mustFind(masterRef);
  const active = await links.findActiveByMaster(master.wouuid);
  if (active.length === 0) throw code('BATCH_NOT_FOUND', `Work order ${master.workOrderNo ?? ''} has no batch.`);
  const masterStatus = workBlockReason(master);
  if (masterStatus) throw code('BATCH_LOCKED', `The batch can no longer be changed: the Master work order ${master.workOrderNo ?? ''} is not open. ${masterStatus}`);
  for (const link of active) {
    const wo = await repo.findById(link.inheritedWoId);
    if (wo && BATCH_DONE_STATUSES.includes(String((wo as WorkOrder).status ?? ''))) {
      throw code('BATCH_LOCKED', `The batch cannot be cancelled: work order ${(wo as WorkOrder).workOrderNo ?? ''} of it is already submitted or completed.`);
    }
  }
  let released = 0;
  for (const link of active) if (await releaseLink(link, 'batch_cancelled', actor)) released++;
  await auditBatch(master, 'batch_cancelled', actor, { released });
  return { released };
}

// ── Planned date of a work order that is in a batch (Work Order Planner) ─────────────────────────

/** The open work order of one Job + component on a vessel, with its batch mark. */
async function plannedRowBatch(vesselId: string, jobId: string, componentId: string) {
  const component = await repo.findComponent(componentId);
  const componentCode = (component as { componentCode?: string | null } | undefined)?.componentCode;
  if (!componentCode) return null;
  const all = (await repo.getStorage().getWorkOrders(vesselId)) as WorkOrder[];
  const wo = all.find((w) => w.jobId === jobId && w.componentCode === componentCode && isOpen(w));
  if (!wo) return null;
  const touching = await links.findActiveTouching([wo.wouuid]);
  if (touching.length === 0) return null;
  return { wo, asInherited: touching.find((l) => l.inheritedWoId === wo.wouuid) ?? null, asMaster: touching.filter((l) => l.masterWoId === wo.wouuid) };
}

/** Refuses a planned date change on an Inherited work order (its date is the Master's, locked). */
export async function assertPlannedDateEditable(vesselId: string, jobId: string, componentId: string): Promise<void> {
  const row = await plannedRowBatch(vesselId, jobId, componentId);
  if (!row?.asInherited) return;
  const master = await repo.findById(row.asInherited.masterWoId);
  throw code('BATCH_PLANNED_DATE_LOCKED',
    `The planned date of ${row.wo.workOrderNo ?? 'this work order'} follows its Master work order ${(master as WorkOrder | undefined)?.workOrderNo ?? ''}. Change the Master's planned date, or remove this work order from the batch.`);
}

/** After a Master's planned date was saved: its Inherited work orders take the same date. */
export async function followMasterPlannedDate(vesselId: string, jobId: string, componentId: string, plannedDate: string | null): Promise<number> {
  const row = await plannedRowBatch(vesselId, jobId, componentId);
  if (!row || row.asMaster.length === 0) return 0;
  let changed = 0;
  for (const link of row.asMaster) {
    const wo = await repo.findById(link.inheritedWoId);
    const key = wo ? await plannerKey(wo as WorkOrder) : null;
    if (!key) continue;
    if ((await links.findPlannedDate(key.vesselId, key.jobId, key.componentId)) !== (plannedDate || null)) { await savePlanned(key, plannedDate || null); changed++; }
  }
  return changed;
}

// ── Stage 5: lists, dashboard, records ────────────────────────────────────────────────────────

export interface BatchRowMark { batchRole: BatchRole; batchMasterId: string; batchMasterWouuid: string; batchMasterNo: string | null; batchSize: number }

/**
 * Adds the Master / Inherited mark to the rows of a work order list (Work Orders screen, Operation
 * Dashboard). Rows that are not in a batch are returned unchanged. Never fails the list.
 */
export async function markBatchRows<T extends { wouuid?: string | null; id?: string | null; workOrderNo?: string | null }>(rows: T[]): Promise<Array<T & Partial<BatchRowMark>>> {
  try {
    const active = await links.findActiveAll();
    if (active.length === 0) return rows;
    const sizes = new Map<string, number>();
    for (const l of active) sizes.set(l.masterWoId, (sizes.get(l.masterWoId) ?? 0) + 1);
    const byWouuid = new Map<string, T>();
    for (const r of rows) if (r.wouuid) byWouuid.set(r.wouuid, r);
    const marks = new Map<string, BatchRowMark>();
    for (const l of active) {
      const master = byWouuid.get(l.masterWoId);
      const base = { batchMasterId: master?.id ?? l.masterWoId, batchMasterWouuid: l.masterWoId, batchMasterNo: master?.workOrderNo ?? null, batchSize: (sizes.get(l.masterWoId) ?? 0) + 1 };
      marks.set(l.masterWoId, { ...base, batchRole: 'master' });
      marks.set(l.inheritedWoId, { ...base, batchRole: 'inherited' });
    }
    return rows.map((r) => (r.wouuid && marks.has(r.wouuid) ? { ...r, ...marks.get(r.wouuid)! } : r));
  } catch (e) {
    console.error('[work-order-batch] batch marks skipped:', (e as Error)?.message || e);
    return rows;
  }
}

/** Statuses of a Master whose postponement is approved. */
const MASTER_POSTPONED: readonly string[] = ['Postponement Approved', 'Postponed'];
/** An Inherited work order follows its Master's approved postponement only while it is still open itself. */
const FOLLOWS_POSTPONEMENT = (status: unknown) => !BATCH_DONE_STATUSES.includes(String(status ?? ''))
  && !['Awaiting Office Approval', 'Postponement Approved', 'Postponed', 'Cancelled'].includes(String(status ?? ''));

/**
 * 11-Dec-2026 (Jeevan, QA round 1) — an Inherited work order is postponed together with its Master.
 * While the Master's postponement is approved, each open Inherited work order of its batch is SHOWN as
 * Postponement Approved with the Master's "postponed until" date and reason. Nothing is stored on the
 * Inherited work order (work order status is computed on read): when it leaves the batch, or the Master is
 * no longer postponed, it shows its own Due / Overdue status again from its own dates.
 * Rows that are not affected are returned unchanged. Never fails the read.
 */
export async function overlayBatchPostponement<T extends { wouuid?: string | null; status?: string | null }>(rows: T[]): Promise<T[]> {
  try {
    if (rows.length === 0) return rows;
    const active = await links.findActiveAll();
    if (active.length === 0) return rows;
    const masterOf = new Map<string, string>();
    for (const l of active) masterOf.set(l.inheritedWoId, l.masterWoId);
    const byWouuid = new Map<string, T>();
    for (const r of rows) if (r.wouuid) byWouuid.set(r.wouuid, r);
    const masters = new Map<string, Record<string, unknown> | null>();
    const out: T[] = [];
    let changed = false;
    for (const r of rows) {
      const masterId = r.wouuid ? masterOf.get(r.wouuid) : undefined;
      if (!masterId || !FOLLOWS_POSTPONEMENT(r.status)) { out.push(r); continue; }
      if (!masters.has(masterId)) masters.set(masterId, (byWouuid.get(masterId) as Record<string, unknown> | undefined) ?? ((await repo.findById(masterId)) as Record<string, unknown> | undefined) ?? null);
      const master = masters.get(masterId);
      if (!master || master.isDeleted || !MASTER_POSTPONED.includes(String(master.status ?? ''))) { out.push(r); continue; }
      changed = true;
      out.push({
        ...r, computedStatus: 'Postponement Approved', postponedWithMaster: true, postponedWithMasterNo: (master.workOrderNo as string | null) ?? null,
        postponementEndDate: (master.postponementEndDate as string | null) ?? null, postponementReason: (master.postponementReason as string | null) ?? null,
        postponementRemarks: (master.postponementRemarks as string | null) ?? null,
      });
    }
    return changed ? out : rows;
  } catch (e) {
    console.error('[work-order-batch] postponement with the Master skipped:', (e as Error)?.message || e);
    return rows;
  }
}

/** Maintenance history of an Inherited work order says with which Master it was completed. */
export async function withBatchNote(wouuid: string | null | undefined, remarks: string): Promise<string> {
  try {
    if (!wouuid) return remarks;
    const link = (await links.findActiveTouching([wouuid])).find((l) => l.inheritedWoId === wouuid);
    if (!link) return remarks;
    const master = await repo.findById(link.masterWoId);
    const note = `Completed together with Master ${(master as WorkOrder | undefined)?.workOrderNo ?? 'work order'}`;
    return remarks && remarks !== 'Completed on time' ? `${note}. ${remarks}` : note;
  } catch { return remarks; }
}

/** For a set of work orders (wouuid): the batch each one is in (role, the Master's id and number). */
export async function batchOfWorkOrders(wouuids: string[]): Promise<Map<string, { batchRole: BatchRole; batchMasterId: string; batchMasterWouuid: string; batchMasterNo: string | null }>> {
  const out = new Map<string, { batchRole: BatchRole; batchMasterId: string; batchMasterWouuid: string; batchMasterNo: string | null }>();
  const unique = Array.from(new Set(wouuids.filter(Boolean)));
  if (unique.length === 0) return out;
  const touching = await links.findActiveTouching(unique);
  const masters = new Map<string, WorkOrder | undefined>();
  for (const l of touching) if (!masters.has(l.masterWoId)) masters.set(l.masterWoId, (await repo.findById(l.masterWoId)) as WorkOrder | undefined);
  for (const l of touching) {
    const m = masters.get(l.masterWoId);
    const base = { batchMasterId: m?.id ?? l.masterWoId, batchMasterWouuid: l.masterWoId, batchMasterNo: m?.workOrderNo ?? null };
    if (unique.includes(l.masterWoId)) out.set(l.masterWoId, { ...base, batchRole: 'master' });
    if (unique.includes(l.inheritedWoId)) out.set(l.inheritedWoId, { ...base, batchRole: 'inherited' });
  }
  return out;
}

// ── One document for the whole batch (Ghazi, 9-Dec-2026: summary plus the full forms) ──────────

export interface BatchDocumentWorkOrder {
  role: BatchRole; workOrder: Record<string, unknown>;
  forms: Array<{ formId: string; formName: string; section: string; whenNeeded: string; state: string; approvalStatus: string }>;
  documents: Array<{ documentType: string; fileName: string }>;
}
export interface BatchDocument { vesselName: string | null; generatedAt: string; master: BatchDocumentWorkOrder; members: BatchDocumentWorkOrder[] }

/** Everything the batch document prints: the full record of the Master and of every Inherited work order. */
export async function getBatchDocument(woRef: string): Promise<BatchDocument | null> {
  const wo = await mustFind(woRef);
  const touching = await links.findActiveTouching([wo.wouuid]);
  if (touching.length === 0) return null;
  const masterId = touching.find((l) => l.masterWoId === wo.wouuid)?.masterWoId ?? touching[0].masterWoId;
  const master = (masterId === wo.wouuid ? wo : await repo.findById(masterId)) as WorkOrder | undefined;
  if (!master) return null;
  const formRows = await import('../../form-library/repositories/workOrderFormRepository');
  const docs = await import('./woDocumentService');
  const one = async (w: WorkOrder, role: BatchRole): Promise<BatchDocumentWorkOrder> => {
    const forms = (await formRows.listWorkOrderForms(w.wouuid).catch(() => [])).filter((f) => !f.isDeleted)
      .map((f) => ({ formId: f.formId, formName: f.formName, section: f.section, whenNeeded: f.whenNeeded, state: f.state, approvalStatus: f.approvalStatus }));
    const documents = (await docs.listDocuments(w.wouuid).catch(() => [])).filter((d) => !d.isDeleted).map((d) => ({ documentType: d.documentType, fileName: d.fileName }));
    return { role, workOrder: w as unknown as Record<string, unknown>, forms, documents };
  };
  const members: BatchDocumentWorkOrder[] = [];
  for (const link of await links.findActiveByMaster(master.wouuid)) {
    const m = await repo.findById(link.inheritedWoId);
    if (m && !(m as { isDeleted?: boolean | null }).isDeleted) members.push(await one(m as WorkOrder, 'inherited'));
  }
  let vesselName: string | null = null;
  try { vesselName = master.vesselId ? ((await repo.getStorage().getVessel(master.vesselId)) as { name?: string } | undefined)?.name ?? null : null; } catch { /* name only */ }
  return { vesselName, generatedAt: new Date().toISOString(), master: await one(master, 'master'), members };
}

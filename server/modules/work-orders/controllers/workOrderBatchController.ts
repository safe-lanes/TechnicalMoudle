// Work Order Batching (9-Dec-2026) — controllers: parse input, call the service, format the answer.
import type { Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../../middleware/auth';
import { AppError } from '../../shared/errors';
import * as batch from '../services/workOrderBatchService';
import * as fill from '../services/workOrderBatchFillService';
import * as decision from '../services/workOrderBatchDecisionService';
import * as batchForms from '../services/workOrderBatchFormService';

function actorOf(req: Request): batch.BatchActor {
  const user = (req as AuthenticatedRequest).user as Record<string, unknown> | undefined;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const firstLast = [text(user?.firstname), text(user?.lastname)].filter(Boolean).join(' ') || null;
  return {
    uuid: text(user?.userUuid) ?? text(user?.id),
    name: text(user?.fullName) ?? firstLast ?? text(user?.rank_name) ?? text(user?.username),
  };
}

async function answer(res: Response, work: () => Promise<unknown>) {
  try {
    res.json(await work());
  } catch (error) {
    if (error instanceof AppError) return res.status(error.statusCode).json({ error: error.message, ...(error.details || {}) });
    if ((error as { name?: string })?.name === 'ZodError') return res.status(400).json({ error: ((error as { issues?: Array<{ message?: string }> }).issues ?? [])[0]?.message ?? 'Invalid input', code: 'INVALID_INPUT' });
    console.error('[work-order-batch]', error);
    res.status(500).json({ error: 'The batch request failed. Please try again.' });
  }
}

export const getBatch = (req: Request, res: Response) =>
  answer(res, async () => ({ batch: await batch.getBatch(req.params.workOrderId) }));

export const listCandidates = (req: Request, res: Response) =>
  answer(res, async () => ({ candidates: await batch.listCandidates(req.params.masterId), maxInherited: batch.MAX_INHERITED }));

export const listMarks = (req: Request, res: Response) =>
  answer(res, async () => ({ marks: Object.fromEntries(await batch.batchMarks(req.params.vesselId)) }));

export const linkWorkOrders = (req: Request, res: Response) =>
  answer(res, async () => {
    const { masterId, workOrderIds, source } = req.body ?? {};
    return { batch: await batch.linkWorkOrders(String(masterId ?? ''), Array.isArray(workOrderIds) ? workOrderIds.map(String) : [],
      source === 'wo_form' ? 'wo_form' : 'planner', actorOf(req)) };
  });

export const removeFromBatch = (req: Request, res: Response) =>
  answer(res, async () => ({ batch: await batch.removeFromBatch(req.params.masterId, String(req.body?.workOrderId ?? ''), actorOf(req)) }));

export const cancelBatch = (req: Request, res: Response) =>
  answer(res, async () => batch.cancelBatch(req.params.masterId, actorOf(req)));

// Stage 2: what is entered for the Inherited work orders on the Master's form.
export const getBatchFill = (req: Request, res: Response) =>
  answer(res, async () => ({ fill: await fill.getBatchFill(req.params.workOrderId) }));

export const saveBatchFill = (req: Request, res: Response) =>
  answer(res, async () => ({ fill: await fill.saveBatchFill(req.params.masterId, { members: req.body?.members }, actorOf(req)) }));

// Stage 3: submit, approve / reject on board, office review.
function actionActorOf(req: Request): decision.BatchActionActor {
  const user = (req as AuthenticatedRequest).user as Record<string, unknown> | undefined;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const base = actorOf(req);
  const firstLast = [text(user?.firstname), text(user?.lastname)].filter(Boolean).join(' ') || null;
  // Same order as the normal work order save: rank first, then the person's name.
  return { ...base, identity: text(user?.rank_name) ?? text(user?.fullName) ?? firstLast ?? text(user?.username) ?? text(user?.email), role: text(user?.role) };
}

export const submitBatch = (req: Request, res: Response) =>
  answer(res, async () => decision.submitBatch(req.params.masterId, req.body?.master && typeof req.body.master === 'object' ? req.body.master : null, actionActorOf(req)));

export const getBatchDecision = (req: Request, res: Response) =>
  answer(res, async () => ({ decision: await decision.getBatchDecisionView(req.params.workOrderId) }));

export const decideBatch = (req: Request, res: Response) =>
  answer(res, async () => decision.decideBatch(req.params.masterId, req.body?.decisions && typeof req.body.decisions === 'object' ? req.body.decisions : {}, actionActorOf(req)));

export const decideBatchOfficeReview = (req: Request, res: Response) =>
  answer(res, async () => decision.decideBatchOfficeReview(req.params.masterId, req.body?.decisions && typeof req.body.decisions === 'object' ? req.body.decisions : {}, actionActorOf(req)));

// Stage 4: forms in a batch.
function formActorOf(req: Request): batchForms.FormActor {
  const r = req as AuthenticatedRequest & { rbac?: { role?: string; userType?: string } };
  const user = r.user as Record<string, unknown> | undefined;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    userUuid: text(user?.userUuid), name: text(user?.fullName), position: text(user?.rank_name) ?? text(user?.crewDesignation),
    role: r.rbac?.role ?? text(user?.role) ?? '', userType: r.rbac?.userType ?? text(user?.userType), vesselId: text(user?.vesselId),
  };
}

export const getBatchForms = (req: Request, res: Response) =>
  answer(res, async () => ({ forms: await batchForms.getBatchForms(req.params.masterId, formActorOf(req)) }));

export const linkBatchForm = (req: Request, res: Response) =>
  answer(res, async () => batchForms.linkForm(req.params.masterId, String(req.body?.key ?? ''), Array.isArray(req.body?.workOrderIds) ? req.body.workOrderIds.map(String) : [], formActorOf(req)));

export const unlinkBatchForm = (req: Request, res: Response) =>
  answer(res, async () => batchForms.unlinkForm(req.params.masterId, String(req.body?.key ?? ''), String(req.body?.workOrderId ?? ''), formActorOf(req)));

export const copyBatchForm = (req: Request, res: Response) =>
  answer(res, async () => batchForms.copyFormAgain(req.params.masterId, String(req.body?.key ?? ''), formActorOf(req)));

export const decideBatchForms = (req: Request, res: Response) =>
  answer(res, async () => batchForms.decideBatchForms(req.params.masterId, req.body ?? {}, formActorOf(req)));

export const overrideBatchForms = (req: Request, res: Response) =>
  answer(res, async () => batchForms.overrideBatchForms(req.params.masterId, req.body ?? {}, formActorOf(req)));

// One document for the whole batch.
export const getBatchDocument = (req: Request, res: Response) =>
  answer(res, async () => ({ document: await batch.getBatchDocument(req.params.workOrderId) }));

// Work Order Batching (9-Dec-2026) — controllers: parse input, call the service, format the answer.
import type { Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../../middleware/auth';
import { AppError } from '../../shared/errors';
import * as batch from '../services/workOrderBatchService';
import * as fill from '../services/workOrderBatchFillService';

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

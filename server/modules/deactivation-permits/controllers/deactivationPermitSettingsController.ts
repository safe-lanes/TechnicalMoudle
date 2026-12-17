import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../../middleware/auth';
import * as service from '../services/deactivationPermitSettingsService';

export async function getSettings(_req: AuthenticatedRequest, res: Response) {
  res.json(await service.getSettings());
}

export async function updateSettings(req: AuthenticatedRequest, res: Response) {
  const actorUuid = req.user?.userUuid ?? null;
  res.json(await service.updateSettings(req.body ?? {}, actorUuid));
}

export async function addChecklistItem(req: AuthenticatedRequest, res: Response) {
  const actorUuid = req.user?.userUuid ?? null;
  const created = await service.addChecklistItem(req.body?.itemText, actorUuid);
  res.status(201).json(created);
}

export async function editChecklistItem(req: AuthenticatedRequest, res: Response) {
  const actorUuid = req.user?.userUuid ?? null;
  const updated = await service.editChecklistItem(req.params.dpcuuid, req.body ?? {}, actorUuid);
  res.json(updated);
}

export async function reorderChecklist(req: AuthenticatedRequest, res: Response) {
  const actorUuid = req.user?.userUuid ?? null;
  const items = await service.reorderChecklist(req.body?.orderedUuids, actorUuid);
  res.json({ checklistItems: items });
}

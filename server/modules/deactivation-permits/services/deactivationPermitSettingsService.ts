import { ForbiddenError, NotFoundError, ValidationError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';
import * as repo from '../repositories/deactivationPermitSettingsRepository';
import type { DeactivationPermitChecklistItem } from '@shared/schema';

export interface DeactivationPermitSettingsView {
  enabled: boolean;
  thresholdEnabled: boolean;
  thresholdHours: number | null;
  checklistItems: DeactivationPermitChecklistItem[];
}

async function assertShoreOnly(): Promise<void> {
  if (await isShipInstance()) {
    throw new ForbiddenError('Deactivation permit settings can only be changed in the office.');
  }
}

export async function getSettings(): Promise<DeactivationPermitSettingsView> {
  const [settings, checklistItems] = await Promise.all([
    repo.getDeactivationPermitSettings(),
    repo.listChecklistItems(false),
  ]);
  return { ...settings, checklistItems };
}

export async function isFeatureEnabled(): Promise<boolean> {
  const settings = await repo.getDeactivationPermitSettings();
  return settings.enabled;
}

export async function updateSettings(
  input: { enabled?: unknown; thresholdEnabled?: unknown; thresholdHours?: unknown },
  actorUuid: string | null,
): Promise<DeactivationPermitSettingsView> {
  await assertShoreOnly();

  if (typeof input.enabled !== 'boolean') {
    throw new ValidationError('Main switch (enabled) must be true or false.');
  }
  if (typeof input.thresholdEnabled !== 'boolean') {
    throw new ValidationError('Threshold switch (thresholdEnabled) must be true or false.');
  }

  let parsedHours: number | null = null;
  if (input.thresholdHours !== null && input.thresholdHours !== undefined && input.thresholdHours !== '') {
    const n = Number(input.thresholdHours);
    if (!Number.isFinite(n) || n <= 0) {
      throw new ValidationError('Threshold hours must be a number greater than 0.');
    }
    parsedHours = Math.round(n * 100) / 100;
  }

  if (input.thresholdEnabled && (parsedHours === null || parsedHours <= 0)) {
    throw new ValidationError('Threshold hours is required and must be greater than 0 when the threshold is turned on.');
  }

  await repo.saveDeactivationPermitSettings(
    {
      enabled: input.enabled,
      thresholdEnabled: input.thresholdEnabled,
      thresholdHours: parsedHours,
    },
    actorUuid,
  );

  return getSettings();
}

export async function addChecklistItem(
  itemText: unknown,
  actorUuid: string | null,
): Promise<DeactivationPermitChecklistItem> {
  await assertShoreOnly();
  if (typeof itemText !== 'string' || !itemText.trim()) {
    throw new ValidationError('Checklist item text is required.');
  }
  const trimmed = itemText.trim();
  if (trimmed.length > 500) {
    throw new ValidationError('Checklist item text must be 500 characters or fewer.');
  }
  return repo.createChecklistItem(trimmed, actorUuid);
}

export async function editChecklistItem(
  dpcuuid: string,
  patch: { itemText?: unknown; isActive?: unknown },
  actorUuid: string | null,
): Promise<DeactivationPermitChecklistItem> {
  await assertShoreOnly();
  const existing = await repo.findChecklistItem(dpcuuid);
  if (!existing || existing.isDeleted) {
    throw new NotFoundError('Checklist item not found.');
  }

  const update: { itemText?: string; isActive?: boolean } = {};
  if (patch.itemText !== undefined) {
    if (typeof patch.itemText !== 'string' || !patch.itemText.trim()) {
      throw new ValidationError('Checklist item text cannot be empty.');
    }
    const trimmed = patch.itemText.trim();
    if (trimmed.length > 500) {
      throw new ValidationError('Checklist item text must be 500 characters or fewer.');
    }
    update.itemText = trimmed;
  }
  if (patch.isActive !== undefined) {
    if (typeof patch.isActive !== 'boolean') {
      throw new ValidationError('isActive must be true or false.');
    }
    update.isActive = patch.isActive;
  }

  const updated = await repo.updateChecklistItem(dpcuuid, update, actorUuid);
  if (!updated) throw new NotFoundError('Checklist item not found.');
  return updated;
}

export async function reorderChecklist(
  orderedUuids: unknown,
  actorUuid: string | null,
): Promise<DeactivationPermitChecklistItem[]> {
  await assertShoreOnly();
  if (!Array.isArray(orderedUuids) || orderedUuids.some((x) => typeof x !== 'string' || !x.trim())) {
    throw new ValidationError('orderedUuids must be an array of checklist item identifiers.');
  }
  return repo.reorderChecklistItems(orderedUuids, actorUuid);
}

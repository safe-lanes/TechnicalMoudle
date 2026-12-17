import { asc, eq } from 'drizzle-orm';
import {
  companyApprovalSettings,
  deactivationPermitChecklistItems,
  type DeactivationPermitChecklistItem,
} from '@shared/schema';
import { getPostgresClient } from '../../../postgresClient';
import { getCurrentTenantContext } from '../../../utils/asyncLocalStorage';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

export interface DeactivationPermitSettingsRow {
  enabled: boolean;
  thresholdEnabled: boolean;
  thresholdHours: number | null;
}

export async function getDeactivationPermitSettings(): Promise<DeactivationPermitSettingsRow> {
  const row = (
    await db()
      .select({
        enabled: companyApprovalSettings.deactivationPermitEnabled,
        thresholdEnabled: companyApprovalSettings.deactivationThresholdEnabled,
        thresholdHours: companyApprovalSettings.deactivationThresholdHours,
      })
      .from(companyApprovalSettings)
      .limit(1)
  )[0];

  if (!row) {
    return { enabled: false, thresholdEnabled: false, thresholdHours: null };
  }

  const parsedHours =
    row.thresholdHours !== null && row.thresholdHours !== undefined && row.thresholdHours !== ''
      ? Number(row.thresholdHours)
      : null;

  return {
    enabled: Boolean(row.enabled),
    thresholdEnabled: Boolean(row.thresholdEnabled),
    thresholdHours: parsedHours !== null && Number.isFinite(parsedHours) ? parsedHours : null,
  };
}

export async function saveDeactivationPermitSettings(
  input: DeactivationPermitSettingsRow,
  actorUuid: string | null,
): Promise<DeactivationPermitSettingsRow> {
  const existing = (
    await db().select({ id: companyApprovalSettings.id }).from(companyApprovalSettings).limit(1)
  )[0];

  const hoursValue =
    input.thresholdHours !== null && Number.isFinite(input.thresholdHours)
      ? input.thresholdHours.toFixed(2)
      : null;

  if (existing) {
    await db()
      .update(companyApprovalSettings)
      .set({
        deactivationPermitEnabled: input.enabled,
        deactivationThresholdEnabled: input.thresholdEnabled,
        deactivationThresholdHours: hoursValue,
        updatedBy: actorUuid,
        updatedAt: new Date(),
      })
      .where(eq(companyApprovalSettings.id, existing.id));
  } else {
    await db().insert(companyApprovalSettings).values({
      singletonKey: 'ACTIVE',
      deactivationPermitEnabled: input.enabled,
      deactivationThresholdEnabled: input.thresholdEnabled,
      deactivationThresholdHours: hoursValue,
      updatedBy: actorUuid,
    });
  }

  return getDeactivationPermitSettings();
}

export async function listChecklistItems(onlyActive = false): Promise<DeactivationPermitChecklistItem[]> {
  const rows = await db()
    .select()
    .from(deactivationPermitChecklistItems)
    .where(eq(deactivationPermitChecklistItems.isDeleted, false))
    .orderBy(asc(deactivationPermitChecklistItems.sortOrder), asc(deactivationPermitChecklistItems.id));
  return onlyActive ? rows.filter((r) => r.isActive) : rows;
}

export async function findChecklistItem(dpcuuid: string): Promise<DeactivationPermitChecklistItem | undefined> {
  const rows = await db()
    .select()
    .from(deactivationPermitChecklistItems)
    .where(eq(deactivationPermitChecklistItems.dpcuuid, dpcuuid))
    .limit(1);
  return rows[0];
}

export async function createChecklistItem(
  itemText: string,
  actorUuid: string | null,
): Promise<DeactivationPermitChecklistItem> {
  const current = await listChecklistItems(false);
  const maxOrder = current.reduce((acc, item) => Math.max(acc, item.sortOrder ?? 0), 0);
  const [inserted] = await db()
    .insert(deactivationPermitChecklistItems)
    .values({
      itemText,
      isActive: true,
      sortOrder: maxOrder + 1,
      createdByUuid: actorUuid,
      updatedByUuid: actorUuid,
      isDeleted: false,
      isSync: false,
    })
    .returning();
  return inserted;
}

export async function updateChecklistItem(
  dpcuuid: string,
  patch: { itemText?: string; isActive?: boolean },
  actorUuid: string | null,
): Promise<DeactivationPermitChecklistItem | undefined> {
  const [updated] = await db()
    .update(deactivationPermitChecklistItems)
    .set({
      ...(patch.itemText !== undefined ? { itemText: patch.itemText } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      updatedByUuid: actorUuid,
      updatedAt: new Date(),
    })
    .where(eq(deactivationPermitChecklistItems.dpcuuid, dpcuuid))
    .returning();
  return updated;
}

export async function reorderChecklistItems(
  orderedUuids: string[],
  actorUuid: string | null,
): Promise<DeactivationPermitChecklistItem[]> {
  const now = new Date();
  for (let i = 0; i < orderedUuids.length; i++) {
    await db()
      .update(deactivationPermitChecklistItems)
      .set({
        sortOrder: i + 1,
        updatedByUuid: actorUuid,
        updatedAt: now,
      })
      .where(eq(deactivationPermitChecklistItems.dpcuuid, orderedUuids[i]));
  }
  return listChecklistItems(false);
}

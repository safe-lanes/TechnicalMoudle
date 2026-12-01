import { and, eq } from 'drizzle-orm';
import { getDb } from '../../../db';
import { masterLists } from '@shared/schema';
import { ValidationError } from '../../shared/errors';

export class DepartmentMasterListUnavailableError extends Error {
  constructor() {
    super('The Department Master List could not be read, so this department cannot be validated. Please retry.');
    this.name = 'DepartmentMasterListUnavailableError';
  }
}

function normalizeDepartmentValue(value: unknown): unknown {
  return typeof value === 'string' && value.toUpperCase() === 'NULL' ? null : value;
}

/**
 * New selections must use an active canonical master-list key.
 * An unchanged saved value is intentionally accepted even if it is now inactive
 * or the corresponding master-list row has not reached this installation yet.
 */
export async function validateDepartmentValue(
  requestedValue: unknown,
  currentValue: unknown,
  isUpdate: boolean,
): Promise<unknown> {
  const value = normalizeDepartmentValue(requestedValue);

  if (isUpdate && value === currentValue) return value;
  if (value === null || value === undefined || value === '') return value;

  let activeKeys: string[];
  try {
    const db = await getDb();
    const rows = await db
      .select({ listKey: masterLists.listKey })
      .from(masterLists)
      .where(and(
        eq(masterLists.listType, 'department'),
        eq(masterLists.isActive, true),
      ));
    activeKeys = rows.map(row => row.listKey);
  } catch (error) {
    console.error('[COMPONENTS] Could not read Department Master List for validation:', error);
    throw new DepartmentMasterListUnavailableError();
  }

  if (typeof value !== 'string' || !activeKeys.includes(value)) {
    throw new ValidationError('Select an active department from the Department Master List.');
  }

  return value;
}

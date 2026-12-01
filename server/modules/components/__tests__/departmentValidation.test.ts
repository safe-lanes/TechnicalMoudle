import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('../../../db', () => ({ getDb }));

import {
  DepartmentMasterListUnavailableError,
  validateDepartmentValue,
} from '../services/departmentValidation';

function configureDepartmentRows(rows: Array<{ listKey: string }>) {
  getDb.mockResolvedValue({
    select: () => ({
      from: () => ({
        where: async () => rows,
      }),
    }),
  });
}

describe('component department validation', () => {
  beforeEach(() => {
    getDb.mockReset();
  });

  it('accepts an exact active department key for a new component', async () => {
    configureDepartmentRows([{ listKey: 'Engine' }]);

    await expect(validateDepartmentValue('Engine', undefined, false)).resolves.toBe('Engine');
    expect(getDb).toHaveBeenCalledOnce();
  });

  it.each(['engine', ' Engine', 'Engine '])(
    'rejects a new department key with different spelling or spacing (%s)',
    async value => {
      configureDepartmentRows([{ listKey: 'Engine' }]);
      await expect(validateDepartmentValue(value, undefined, false)).rejects.toThrow(
        'Select an active department from the Department Master List.',
      );
    },
  );

  it('accepts a changed value only when it is an active master-list key', async () => {
    configureDepartmentRows([{ listKey: 'Electrical' }]);
    await expect(validateDepartmentValue('Electrical', 'Engine', true)).resolves.toBe('Electrical');
    await expect(validateDepartmentValue('Inactive Dept', 'Engine', true)).rejects.toThrow(
      'Select an active department from the Department Master List.',
    );
  });

  it('accepts unchanged inactive or unavailable values without reading the master list', async () => {
    await expect(validateDepartmentValue('Old Dept', 'Old Dept', true)).resolves.toBe('Old Dept');
    await expect(validateDepartmentValue('Legacy Dept', 'Legacy Dept', true)).resolves.toBe('Legacy Dept');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('keeps the existing NULL sentinel behavior', async () => {
    await expect(validateDepartmentValue('null', undefined, false)).resolves.toBeNull();
    expect(getDb).not.toHaveBeenCalled();
  });

  it('fails clearly if the active department list cannot be read', async () => {
    getDb.mockRejectedValue(new Error('database unavailable'));
    await expect(validateDepartmentValue('Engine', undefined, false)).rejects.toBeInstanceOf(
      DepartmentMasterListUnavailableError,
    );
  });

  it('keeps the parent-component exception and recognizes legacy saved department fields', () => {
    const service = readFileSync('server/modules/components/services/componentService.ts', 'utf8');
    expect(service).toContain("if (isParent) optionalKeys.add('eqptSystemDept')");
    expect(service).toContain("if (effectiveIsParent) patchOptionalKeys.add('eqptSystemDept')");
    expect(service).toContain('(existingComponent as any).deptCategory');
    expect(service).toContain('(existingComponent as any).department');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockedStorage = vi.hoisted(() => ({
  createComponent: vi.fn(),
  updateComponent: vi.fn(),
}));
vi.mock('../../../storage', () => ({ storage: mockedStorage }));

import {
  createComponentFromRow,
  updateComponentFromRow,
} from '../services/importService';

describe('component import department save mapping', () => {
  beforeEach(() => {
    mockedStorage.createComponent.mockReset().mockImplementation(async (data: any) => data);
    mockedStorage.updateComponent.mockReset().mockImplementation(async (_id: string, data: any) => data);
  });

  it('keeps create imports writing the same legacy department fields only', async () => {
    const result = await createComponentFromRow({
      'Component Code': '601.001',
      'Component Name': 'Pump',
      'Equipment / System Department': 'New Department',
    }, 'vessel-1');

    expect(result).toMatchObject({
      department: 'New Department',
      deptCategory: 'New Department',
      equipmentDepartment: 'New Department',
    });
    expect(result).not.toHaveProperty('eqptSystemDept');
  });

  it('keeps update imports writing the same legacy fields and preserves a blank department', async () => {
    const existingComponent = { cuuid: 'component-uuid', componentCode: '601.001' };
    const changed = await updateComponentFromRow(
      '601.001',
      { 'Equipment / System Department': 'New Department' },
      'vessel-1',
      existingComponent,
    );
    const unchanged = await updateComponentFromRow(
      '601.001',
      { 'Equipment / System Department': '' },
      'vessel-1',
      existingComponent,
    );

    expect(changed).toMatchObject({
      department: 'New Department',
      deptCategory: 'New Department',
      equipmentDepartment: 'New Department',
    });
    expect(changed).not.toHaveProperty('eqptSystemDept');
    expect(unchanged).not.toHaveProperty('department');
    expect(unchanged).not.toHaveProperty('deptCategory');
    expect(unchanged).not.toHaveProperty('equipmentDepartment');
  });
});

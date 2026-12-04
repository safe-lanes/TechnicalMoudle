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

  it.each(['MASTER', 'INHERITED'])('saves normalized text and typed %s RH timestamps on create and update', async type => {
    const row = {
      'Component Code': '601.001',
      'Component Name': 'Pump',
      'RH Counter Type': type,
      'RH Counter Source': '601',
      'Running Hours': '100',
      'Last Updated': '2006-07-14T23:30:00-07:00',
    };
    const created = await createComponentFromRow(row, 'vessel-1');
    const updated = await updateComponentFromRow('601.001', row, 'vessel-1', { cuuid: 'component-1' });
    for (const result of [created, updated]) {
      expect(result.lastUpdated).toBe('14-07-2006');
      const timestamp = type === 'MASTER' ? result.rhMasterUpdatedAt : result.rhInheritedUpdatedAt;
      expect(timestamp).toBeInstanceOf(Date);
      expect(timestamp.toISOString()).toBe('2006-07-14T00:00:00.000Z');
      expect(result.currentCumulativeRH).toBe('100');
    }
  });

  it('does not silently save invalid dates as today and preserves absent update dates', async () => {
    await expect(createComponentFromRow({ 'Last Updated': '31-02-2006' }, 'vessel-1')).rejects.toThrow();
    await expect(updateComponentFromRow('601', { 'Last Updated': 'bad' }, 'vessel-1', { cuuid: 'component-1' })).rejects.toThrow();
    expect(mockedStorage.createComponent).not.toHaveBeenCalled();
    expect(mockedStorage.updateComponent).not.toHaveBeenCalled();
    const result = await updateComponentFromRow('601', { 'Last Updated': '' }, 'vessel-1', { cuuid: 'component-1' });
    expect(result).not.toHaveProperty('lastUpdated');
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

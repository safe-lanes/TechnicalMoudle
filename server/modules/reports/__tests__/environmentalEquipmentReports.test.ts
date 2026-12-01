import { readFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixtures = vi.hoisted(() => ({
  vessels: vi.fn(),
  components: vi.fn(),
  jobs: vi.fn(),
  workOrders: vi.fn(),
}));

vi.mock('../repositories/reportRepository', () => ({
  getVessels: fixtures.vessels,
  getComponents: fixtures.components,
  getJobs: fixtures.jobs,
}));

vi.mock('../../work-orders/services/workOrderService', () => ({
  getWorkOrdersWithComputedStatus: fixtures.workOrders,
}));

import {
  getEnvironmentalEquipmentMaintenanceSchedule,
  getEnvironmentalEquipmentMasterList,
  getLsaFfaMasterList,
  getLsaFfaMaintenanceSchedule,
} from '../services/equipmentReportService';
import { getEnvironmentalEquipmentMasterList as getEnvironmentalMasterListController } from '../controllers/equipmentReportsController';

const root = process.cwd();
const componentFixtures = {
  'vessel-a': [
    { id: 'env-a', cuuid: 'env-uuid-a', vesselId: 'vessel-a', componentCode: 'ENV-A', name: 'Environmental Pump', eqptSystemDept: 'Environmental', department: 'Engine', isActive: true },
    { id: 'env-b', vesselId: 'vessel-a', componentCode: 'ENV-B', name: 'Water Treatment', deptCategory: 'Environmental', isActive: false },
    { id: 'lsa-a', vesselId: 'vessel-a', componentCode: 'LSA-A', name: 'Lifeboat', eqptSystemDept: 'LSA', isActive: true },
    { id: 'ffa-a', vesselId: 'vessel-a', componentCode: 'FFA-A', name: 'Fire Pump', eqptSystemDept: 'FFA', isActive: true },
    { id: 'noncanonical', vesselId: 'vessel-a', componentCode: 'ENV-C', name: 'Wrong Case', eqptSystemDept: 'environmental', department: 'Environmental', isActive: true },
  ],
  'vessel-b': [
    { id: 'env-c', vesselId: 'vessel-b', componentCode: 'ENV-OTHER', name: 'Other Vessel Unit', department: 'Environmental', isActive: true },
  ],
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.vessels.mockResolvedValue([
    { id: 'vessel-a', name: 'Vessel A' },
    { id: 'vessel-b', name: 'Vessel B' },
  ]);
  fixtures.components.mockImplementation(async (vesselId: string) => [...(componentFixtures[vesselId as keyof typeof componentFixtures] || [])]);
  fixtures.jobs.mockResolvedValue([]);
  fixtures.workOrders.mockImplementation(async (vesselId: string) => {
    if (vesselId === 'vessel-a') {
      return [
        { wouuid: 'wo-env', vesselId, componentCode: 'ENV-A', workOrderNo: 'WO-ENV', dueDate: '2027-02-15', status: 'Due' },
        { wouuid: 'wo-lsa', vesselId, componentCode: 'LSA-A', workOrderNo: 'WO-LSA', dueDate: '2027-02-15', status: 'Due' },
      ];
    }
    return [{ wouuid: 'wo-env-b', vesselId, componentCode: 'ENV-OTHER', workOrderNo: 'WO-ENV-B', dueDate: '2027-03-01', status: 'Active' }];
  });
});

describe('Environmental Equipment reports', () => {
  it('filters the master list by the canonical effective department and requested vessel scope', async () => {
    const result = await getEnvironmentalEquipmentMasterList('all', 'json', ['vessel-a']);

    expect(result.type).toBe('json');
    if (result.type !== 'json') throw new Error('Expected JSON report');
    expect(result.components.map(row => row.componentCode)).toEqual(['ENV-A', 'ENV-B']);
    expect(result.components[0]).toMatchObject({
      componentId: 'env-uuid-a',
      equipmentType: 'Environmental',
      vesselId: 'vessel-a',
    });
    expect(result.summary).toMatchObject({
      total: 2,
      environmentalCount: 2,
      activeCount: 1,
      inactiveCount: 1,
    });
    expect(fixtures.components).toHaveBeenCalledTimes(1);
    expect(fixtures.components).toHaveBeenCalledWith('vessel-a');
  });

  it('exports an Environmental-only master list workbook', async () => {
    const result = await getEnvironmentalEquipmentMasterList('vessel-a', 'excel');
    expect(result.type).toBe('excel');
    if (result.type !== 'excel') throw new Error('Expected Excel report');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer);
    const sheet = workbook.getWorksheet('Environmental Equipment');
    expect(sheet).toBeDefined();
    expect(result.filename).toContain('PMS_EnvironmentalEquipmentMasterList');
    const values: string[] = [];
    sheet?.eachRow(row => row.eachCell(cell => values.push(String(cell.value ?? ''))));
    expect(values).toContain('Environmental Equipment Master List');
    expect(values).toContain('ENV-A');
    expect(values).not.toContain('LSA-A');
  });

  it('includes vessel names in the multi-vessel Environmental Excel export', async () => {
    const result = await getEnvironmentalEquipmentMasterList('all', 'excel', ['vessel-a', 'vessel-b']);
    expect(result.type).toBe('excel');
    if (result.type !== 'excel') throw new Error('Expected Excel report');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer);
    const sheet = workbook.getWorksheet('Environmental Equipment');
    const values: string[] = [];
    sheet?.eachRow(row => row.eachCell(cell => values.push(String(cell.value ?? ''))));
    expect(values).toContain('Vessel');
    expect(values).toContain('Vessel A');
    expect(values).toContain('Vessel B');
    expect(values).not.toContain('LSA-A');
  });

  it('includes work orders only for components whose effective department is Environmental', async () => {
    const result = await getEnvironmentalEquipmentMaintenanceSchedule('vessel-a', 'all', 'json');

    expect(result.type).toBe('json');
    if (result.type !== 'json') throw new Error('Expected JSON report');
    expect(result.scheduleItems.map(item => item.wouuid)).toEqual(['wo-env']);
    expect(result.scheduleItems[0]).toMatchObject({
      componentCode: 'ENV-A',
      equipmentType: 'Environmental',
      status: 'Due',
    });
  });

  it('applies the existing vessel, status and due-date filters to the Environmental schedule', async () => {
    const result = await getEnvironmentalEquipmentMaintenanceSchedule(
      'all',
      'active',
      'json',
      '2027-03-01T00:00:00.000Z',
      '2027-03-31T23:59:59.999Z',
      ['vessel-b'],
    );

    expect(result.type).toBe('json');
    if (result.type !== 'json') throw new Error('Expected JSON report');
    expect(result.scheduleItems.map(item => item.wouuid)).toEqual(['wo-env-b']);
    expect(result.scheduleItems[0]).toMatchObject({ vesselId: 'vessel-b', status: 'Active' });
    expect(fixtures.workOrders).toHaveBeenCalledTimes(1);
    expect(fixtures.workOrders).toHaveBeenCalledWith('vessel-b', undefined);
  });

  it('exports an Environmental-only maintenance schedule workbook', async () => {
    const result = await getEnvironmentalEquipmentMaintenanceSchedule('vessel-a', 'all', 'excel');
    expect(result.type).toBe('excel');
    if (result.type !== 'excel') throw new Error('Expected Excel report');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer);
    const sheet = workbook.getWorksheet('Environmental Maint Schedule');
    expect(sheet).toBeDefined();
    expect(result.filename).toContain('PMS_EnvironmentalMaintenanceSchedule');
    const values: string[] = [];
    sheet?.eachRow(row => row.eachCell(cell => values.push(String(cell.value ?? ''))));
    expect(values).toContain('Environmental Equipment Maintenance Schedule & Status');
    expect(values).toContain('WO-ENV');
    expect(values).not.toContain('WO-LSA');
  });

  it('keeps LSA/FFA master-list classification unchanged', async () => {
    const result = await getLsaFfaMasterList('vessel-a', undefined, 'json');

    expect(result.type).toBe('json');
    if (result.type !== 'json') throw new Error('Expected JSON report');
    expect(result.components.map(row => row.componentCode)).toEqual(['LSA-A', 'FFA-A']);
    expect(result.summary).toMatchObject({ lsaCount: 1, ffaCount: 1, total: 2 });
    expect(result.summary).not.toHaveProperty('environmentalCount');
  });

  it('keeps LSA/FFA schedule selection scoped to LSA and FFA components', async () => {
    const result = await getLsaFfaMaintenanceSchedule('vessel-a', 'all', undefined, 'json');

    expect(result.type).toBe('json');
    if (result.type !== 'json') throw new Error('Expected JSON report');
    expect(result.scheduleItems.map(item => item.wouuid)).toEqual(['wo-lsa']);
  });

  it('preserves the existing LSA/FFA master-list Excel worksheet name', async () => {
    const result = await getLsaFfaMasterList('vessel-a', undefined, 'excel');
    expect(result.type).toBe('excel');
    if (result.type !== 'excel') throw new Error('Expected Excel report');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result.buffer);
    expect(workbook.getWorksheet('LSA-FFA Equipment')).toBeDefined();
    expect(result.filename).toContain('PMS_LSAFFAEquipmentMasterList');
  });

  it('returns the Environmental master list from its dedicated read-only route handler', async () => {
    const request = {
      query: { vesselId: 'vessel-a', format: 'json' },
    } as any;
    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      setHeader: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
    } as any;

    await getEnvironmentalMasterListController(request, response);

    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      components: expect.arrayContaining([expect.objectContaining({ componentCode: 'ENV-A' })]),
      summary: expect.objectContaining({ environmentalCount: 2 }),
    }));
    expect(response.status).not.toHaveBeenCalled();
  });

  it('registers both dedicated endpoints and report IDs across the report UI', () => {
    const source = (file: string) => readFileSync(path.join(root, file), 'utf8');
    const routes = source('server/modules/reports/routes.ts');
    const reportsModule = source('client/src/pages/reports/ReportsModule.tsx');
    const reportActions = source('client/src/lib/reportActions.tsx');
    const snapshotService = source('server/modules/reports/services/snapshotService.ts');
    const environmentalReports = source('client/src/pages/reports/EnvironmentalEquipmentReports.tsx');
    const equipmentReportService = source('server/modules/reports/services/equipmentReportService.ts');

    expect(routes).toContain("'/reports/environmental-equipment-master-list'");
    expect(routes).toContain("'/reports/environmental-equipment-maintenance-schedule'");
    expect(reportsModule).toContain('id: "environmental-equipment"');
    expect(reportsModule).toContain('environmental-equipment-master-list');
    expect(reportsModule).toContain('environmental-equipment-maintenance-schedule');
    expect(reportActions).toContain('"environmental-equipment-master-list"');
    expect(reportActions).toContain('"environmental-equipment-maintenance-schedule"');
    expect(snapshotService).toContain("'environmental-equipment-master-list'");
    expect(snapshotService).toContain("'environmental-equipment-maintenance-schedule'");
    expect(environmentalReports).toContain('/technical/api/reports/environmental-equipment-master-list');
    expect(environmentalReports).toContain('/technical/api/reports/environmental-equipment-maintenance-schedule');
    expect(equipmentReportService).toContain("['Environmental'], 'Environmental', 'Environmental'");
  });
});

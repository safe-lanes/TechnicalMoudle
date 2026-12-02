import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { SPARES_TEMPLATE_FIELDS, getSparesExcelColumns, getSparesHeaders } from '@shared/sparesTemplateFields';

const mocks = vi.hoisted(() => ({
  getMasterLists: vi.fn(), getComponents: vi.fn(), getSpares: vi.fn(), getLocations: vi.fn(),
  getMakerList: vi.fn(), getDb: vi.fn(), createSpare: vi.fn(),
  getSpareComponentLinksBySpare: vi.fn(), createSpareComponentLink: vi.fn(),
  getSpareComponentLinkCountByVessel: vi.fn(), tenantScopes: [] as string[],
}));
vi.mock('../../../storage', () => ({ storage: mocks }));
vi.mock('../../../db', () => ({ getDb: mocks.getDb }));
vi.mock('../../sync', () => ({ logFieldChanges: vi.fn(), logFieldChangesBatch: vi.fn() }));
vi.mock('../../../utils/tenantConnectionManager', () => ({
  captureTenant: () => (fn: () => unknown) => fn(),
  captureTenantFromReq: (req: any) => async (fn: () => unknown) => {
    mocks.tenantScopes.push(req.tenantTuid);
    return fn();
  },
}));
import { generateSparesTemplate, generateFleetMasterTemplate } from '../services/templateService';
import { checkTemplateVersion, extractRawExcelData, TEMPLATE_VERSION, TEMPLATE_VERSION_CELL } from '../services/helpers';
import { getTemplate, dryRun } from '../controllers/bulkController';
import { dryRunCache } from '../services/dryRunCache';
import { performImport } from '../services/importService';

const uoms = [
  { listKey: 'SET', listValue: 'Set, special', displayOrder: 2, isActive: true },
  { listKey: 'PCS', listValue: 'Piece', displayOrder: 1, isActive: true },
  { listKey: 'OLD', listValue: 'Retired UOM', displayOrder: 0, isActive: false },
];
const categories = [
  { listKey: 'general', listValue: 'General', displayOrder: 2, isActive: true },
  { listKey: 'optimum', listValue: 'Target Stock', displayOrder: 1, isActive: true },
  { listKey: 'old', listValue: 'Retired category', displayOrder: 0, isActive: false },
];
const component = {
  id: 'component-fixture', cuuid: 'component-fixture', componentCode: '001.02',
  name: 'Fixture Pump', vesselId: 'vessel-fixture', fleetEquipmentCode: 'FE-1', fleetEquipmentName: 'Fleet Pump',
};
function response() {
  const res: any = { statusCode: 200, body: undefined, headers: {} };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  res.send = (body: unknown) => { res.body = body; return res; };
  res.setHeader = (key: string, value: string) => { res.headers[key] = value; return res; };
  return res;
}
async function load(buffer: any) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}
const column = (key: string) => SPARES_TEMPLATE_FIELDS.findIndex(field => field.key === key) + 1;
function headers(sheet: ExcelJS.Worksheet) {
  return SPARES_TEMPLATE_FIELDS.map((_, index) => sheet.getCell(1, index + 1).value);
}
function masterValues(workbook: ExcelJS.Workbook, name: string, column: number) {
  const sheet = workbook.getWorksheet(name)!;
  const values: unknown[] = [];
  for (let row = 2; row <= sheet.rowCount; row++) {
    const value = sheet.getCell(row, column).value;
    if (value != null) values.push(value);
  }
  return values;
}
async function filledWorkbook() {
  const workbook = await load(await generateSparesTemplate('vessel-fixture'));
  const sheet = workbook.getWorksheet('Spares')!;
  const values: Record<string, any> = {
    partCode: 'PT-FIXTURE', partName: 'Seal kit', uom: 'Piece',
    spareCategory: 'Target Stock', optimumQty: 4, isRotationItem: 'Yes', criticality: 'No',
  };
  for (const [key, value] of Object.entries(values)) sheet.getCell(2, column(key)).value = value;
  return workbook;
}
async function runDry(workbook: ExcelJS.Workbook) {
  const res = response();
  await dryRun({
    params: {}, tenantTuid: 'tenant-fixture',
    body: { type: 'spares', mode: 'add', vesselId: 'vessel-fixture', sheetName: 'Spares' },
    file: { originalname: 'spares.xlsx', buffer: Buffer.from(await workbook.xlsx.writeBuffer()) },
  } as any, res);
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  dryRunCache.clear();
  mocks.tenantScopes.length = 0;
  mocks.getMasterLists.mockImplementation(async type => type === 'unitOfMeasurement' ? uoms : categories);
  mocks.getComponents.mockResolvedValue([component]);
  mocks.getSpares.mockResolvedValue([]);
  mocks.getLocations.mockResolvedValue([]);
  mocks.getMakerList.mockResolvedValue([]);
  mocks.getDb.mockResolvedValue({
    select: () => ({ from: () => ({ where: async () => categories.filter(item => item.isActive) }) }),
  });
  mocks.createSpare.mockImplementation(async data => ({ ...data, id: 123, suuid: 'spare-fixture' }));
  mocks.getSpareComponentLinksBySpare.mockResolvedValue([]);
  mocks.createSpareComponentLink.mockResolvedValue({});
  mocks.getSpareComponentLinkCountByVessel.mockResolvedValue(0);
});

describe('Spares template layout and genuine XLSX dropdowns', () => {
  it('removes Reserved, preserves prefilled fields and never overwrites category with the version', async () => {
    const workbook = await load(await generateSparesTemplate('vessel-fixture'));
    const sheet = workbook.getWorksheet('Spares')!;
    expect(headers(sheet)).toEqual(getSparesHeaders());
    expect(headers(sheet)).not.toContain('Reserved');
    expect(sheet.getCell('B1').value).toBe('Fleet Equipment Code');
    expect(sheet.getCell('AA1').value).toBe('Rotation Item');
    expect(sheet.getCell('AB1').value).toBe('Spare Category');
    expect(sheet.getCell('AC1').value).toBe('Optimum Qty');
    expect(sheet.getCell('AD1').value).toBe(`${TEMPLATE_VERSION_CELL}${TEMPLATE_VERSION}`);
    expect(sheet.getCell('B2').value).toBe('FE-1');
    expect(sheet.getCell('C2').value).toBe('Fleet Pump');
    expect(sheet.getCell('D2').value).toBe('001.02');
    expect(sheet.getCell('E2').value).toBe('Fixture Pump');
    expect(masterValues(workbook, 'Lists', 1)).toEqual(['Piece', 'Set, special']);
    expect(masterValues(workbook, 'Lists', 3)).toEqual(['Target Stock', 'General']);
    expect(sheet.getCell('H2').dataValidation.formulae).toEqual(['VesselSpare_UOM']);
    expect(sheet.getCell('AB2').dataValidation.formulae).toEqual(['VesselSpare_Category']);
    expect(workbook.definedNames.getRanges('VesselSpare_UOM').ranges).toEqual(["Lists!$A$2:$A$3"]);
    for (const address of ['Q2', 'X2', 'Y2', 'AA2']) {
      expect(sheet.getCell(address).dataValidation.formulae).toEqual(['VesselSpare_YesNo']);
    }
    for (const address of ['I2', 'R2', 'Z2', 'AC2', 'AD2']) {
      expect(sheet.getCell(address).dataValidation?.type).toBeUndefined();
    }
  });

  it('supports long lists, fresh master entries and every prefilled row beyond 1000', async () => {
    const longUoms = Array.from({ length: 350 }, (_, i) => ({
      listKey: `KEY-${i}`, listValue: `Custom measure ${i}, quoted "unit"`, displayOrder: i, isActive: true,
    }));
    mocks.getMasterLists.mockImplementation(async type => type === 'unitOfMeasurement' ? longUoms : categories);
    mocks.getComponents.mockResolvedValue(Array.from({ length: 1002 }, (_, i) => ({ ...component, componentCode: `C-${i}` })));
    const workbook = await load(await generateSparesTemplate('vessel-fixture'));
    expect(masterValues(workbook, 'Lists', 1)).toHaveLength(350);
    expect(workbook.definedNames.getRanges('VesselSpare_UOM').ranges).toEqual(["Lists!$A$2:$A$351"]);
    const sheet = workbook.getWorksheet('Spares')!;
    expect(sheet.getCell('H1003').dataValidation.formulae).toEqual(['VesselSpare_UOM']);
    expect(sheet.getCell('AB1003').dataValidation.formulae).toEqual(['VesselSpare_Category']);
    mocks.getMasterLists.mockImplementation(async type => type === 'unitOfMeasurement' ? [...uoms, {
      listKey: 'NEW', listValue: 'New unit', displayOrder: 3, isActive: true,
    }] : categories);
    const refreshed = await load(await generateSparesTemplate('vessel-fixture'));
    expect(masterValues(refreshed, 'Lists', 1)).toContain('New unit');
  });

  it.each(['empty', 'failed'] as const)('downloads when both master lists are %s without dummy or broken ranges', async mode => {
    if (mode === 'failed') mocks.getMasterLists.mockRejectedValue(new Error('Fixture master outage'));
    else mocks.getMasterLists.mockResolvedValue([]);
    const res = response();
    await getTemplate({ params: {}, query: { type: 'spares', vesselId: 'vessel-fixture' }, tenantTuid: 'tenant-fixture' } as any, res);
    expect(res.statusCode).toBe(200);
    expect(mocks.tenantScopes).toContain('tenant-fixture');
    const workbook = await load(res.body);
    expect(masterValues(workbook, 'Lists', 1)).toEqual([]);
    expect(masterValues(workbook, 'Lists', 3)).toEqual([]);
    expect(workbook.getWorksheet('Spares')!.getCell('H2').dataValidation?.type).toBeUndefined();
    expect(workbook.getWorksheet('Spares')!.getCell('AB2').dataValidation?.type).toBeUndefined();
    expect(workbook.definedNames.getRanges('VesselSpare_UOM').ranges).toEqual([]);
    expect(workbook.getWorksheet('Lists')!.getCell('D2').text).toContain(mode === 'failed' ? 'could not be loaded' : 'No active');
    expect(masterValues(workbook, 'Lists', 2)).toEqual(['Yes', 'No']);
  });

  it.each(['unitOfMeasurement', 'spareCategory'])('retains the other list when %s is unavailable', async failedType => {
    mocks.getMasterLists.mockImplementation(async type => {
      if (type === failedType) throw new Error('Fixture outage');
      return type === 'unitOfMeasurement' ? uoms : categories;
    });
    const workbook = await load(await generateSparesTemplate('vessel-fixture'));
    const uomFailed = failedType === 'unitOfMeasurement';
    expect(masterValues(workbook, 'Lists', uomFailed ? 1 : 3)).toEqual([]);
    expect(masterValues(workbook, 'Lists', uomFailed ? 3 : 1)).toEqual(
      uomFailed ? ['Target Stock', 'General'] : ['Piece', 'Set, special'],
    );
  });

  it.each(['unitOfMeasurement', 'spareCategory'])('retains the other list when %s is empty', async emptyType => {
    mocks.getMasterLists.mockImplementation(async type =>
      type === emptyType ? [] : type === 'unitOfMeasurement' ? uoms : categories);
    const workbook = await load(await generateSparesTemplate('vessel-fixture'));
    const uomEmpty = emptyType === 'unitOfMeasurement';
    expect(masterValues(workbook, 'Lists', uomEmpty ? 1 : 3)).toEqual([]);
    expect(masterValues(workbook, 'Lists', uomEmpty ? 3 : 1)).toHaveLength(2);
  });

  it('keeps the comprehensive Vessel_Spare consumer aligned without shifting other sheets', async () => {
    const workbook = await load(await generateFleetMasterTemplate());
    const sheet = workbook.getWorksheet('Vessel_Spare')!;
    expect(headers(sheet)).toEqual(getSparesHeaders());
    expect(sheet.getCell('AD1').text).toBe(`${TEMPLATE_VERSION_CELL}${TEMPLATE_VERSION}`);
    expect(sheet.getCell('H2').dataValidation.formulae).toEqual(['VesselSpare_UOM']);
    expect(masterValues(workbook, 'Spare Lists', 3)).toEqual(['Target Stock', 'General']);
    expect(workbook.getWorksheet('Fleet_Spare')!.getCell('A1').text).toBe('Fleet Equipment Code');
    expect(workbook.getWorksheet('Vessel_Store')!.getCell('A1').text).toBe('Item Code');
  });
});

describe('template version and supported dry-run/import path', () => {
  it('detects shifted version metadata and excludes it from extracted business fields', async () => {
    const workbook = await filledWorkbook();
    const bytes = await workbook.xlsx.writeBuffer();
    const sheet = XLSX.read(bytes).Sheets.Spares;
    expect(checkTemplateVersion(sheet, { scanHeader: true })).toMatchObject({ valid: true, version: TEMPLATE_VERSION });
    const data = extractRawExcelData(sheet, { skipTemplateMetadata: true });
    expect(Object.keys(data[0])).toEqual(getSparesHeaders());
    sheet.AD1.v = `${TEMPLATE_VERSION_CELL}1.0.0`;
    expect(checkTemplateVersion(sheet, { scanHeader: true })).toMatchObject({ valid: false, version: '1.0.0' });
    // Non-Spare callers retain the previous fixed-cell behavior.
    expect(checkTemplateVersion(sheet).version).toBeUndefined();
  });

  it('rejects outdated versions through the upload handler at the new metadata position', async () => {
    const workbook = await filledWorkbook();
    workbook.getWorksheet('Spares')!.getCell('AD1').value = `${TEMPLATE_VERSION_CELL}1.0.0`;
    const res = await runDry(workbook);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ outdatedTemplate: true, uploadedVersion: '1.0.0' });
    expect(mocks.createSpare).not.toHaveBeenCalled();
  });

  it('round-trips generated XLSX through the real dry run and importer with fixture-only writes', async () => {
    const res = await runDry(await filledWorkbook());
    expect(res.statusCode).toBe(200);
    expect(res.body.summary.errors).toBe(0);
    expect(res.body.rows[0].normalized).toMatchObject({
      'Spare Category': 'optimum', 'Optimum Qty': 4, 'UOM': 'Piece', 'Component Code': '001.02',
    });
    const cached = [...dryRunCache.values()][0];
    expect(cached.results.columns).not.toContain(`${TEMPLATE_VERSION_CELL}${TEMPLATE_VERSION}`);
    const result = await performImport('spares', cached.normalizedData, 'add', false, 'vessel-fixture', 'fixture-user');
    expect(result.created).toBe(1);
    expect(mocks.createSpare).toHaveBeenCalledWith(expect.objectContaining({
      partName: 'Seal kit', componentId: 'component-fixture',
      spareCategory: 'optimum', optimumQty: 4, uom: 'PIECE', isRotationItem: true,
    }), expect.anything());
  });

  it.each([
    ['UOM', 'Not a master unit', 'UOM'],
    ['Spare Category', 'Retired category', 'Spare Category'],
    ['Spare Category', '', 'Spare Category'],
    ['Optimum Qty', 0, 'Optimum Qty'],
  ])('rejects pasted invalid %s despite workbook dropdowns', async (header, value, errorField) => {
    const workbook = await filledWorkbook();
    const sheet = workbook.getWorksheet('Spares')!;
    const index = SPARES_TEMPLATE_FIELDS.findIndex(field => field.header === header) + 1;
    sheet.getCell(2, index).value = value;
    const res = await runDry(workbook);
    expect(res.statusCode).toBe(200);
    expect(res.body.summary.errors).toBeGreaterThan(0);
    expect(res.body.rows[0].errors.join(' ')).toContain(errorField);
    expect(mocks.createSpare).not.toHaveBeenCalled();
  });

  it('still rejects a quantity for a non-Optimum category', async () => {
    const workbook = await filledWorkbook();
    workbook.getWorksheet('Spares')!.getCell('AB2').value = 'General';
    const res = await runDry(workbook);
    expect(res.body.rows[0].errors.join(' ')).toContain('Optimum Qty must be blank');
  });

  it('accepts old Reserved-column legacy workbooks but rejects partial classification headers', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Spares');
    sheet.columns = [
      getSparesExcelColumns()[0], { header: 'Reserved', key: 'reserved' },
      ...getSparesExcelColumns().slice(1).filter(field => !['spareCategory', 'optimumQty'].includes(field.key)),
    ];
    sheet.addRow({ reserved: '', partCode: 'PT-OLD', componentCode: '001.02', partName: 'Old format', uom: 'Piece', isActive: 'Yes' });
    const res = await runDry(workbook);
    expect(res.statusCode).toBe(200);
    expect(res.body.summary.errors).toBe(0);
    expect(res.body.rows[0].normalized['Spare Category']).toBeUndefined();
    expect(res.body.rows[0].errors.join(' ')).toContain('Legacy template');
    sheet.getCell(1, sheet.columnCount + 1).value = 'Spare Category';
    const partial = await runDry(workbook);
    expect(partial.body.rows[0].errors.join(' ')).toContain('both be mapped');
  });
});

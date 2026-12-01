import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { PgDialect } from 'drizzle-orm/pg-core';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getComponents: vi.fn(),
  getMakerList: vi.fn(),
  getFleetComponents: vi.fn(),
  tenantScopes: [] as string[],
}));
vi.mock('../../../db', () => ({ getDb: mocks.getDb }));
vi.mock('../../../storage', () => ({
  storage: {
    getComponents: mocks.getComponents,
    getMakerList: mocks.getMakerList,
    getFleetComponents: mocks.getFleetComponents,
  },
}));
vi.mock('../../../utils/tenantConnectionManager', () => ({
  captureTenant: () => (fn: () => unknown) => fn(),
  captureTenantFromReq: (req: any) => async (fn: () => unknown) => {
    mocks.tenantScopes.push(req.tenantTuid);
    return fn();
  },
}));
vi.mock('../../rotational-items/services/rotationalItemService', () => ({
  listByVessel: async () => [],
}));
vi.mock('../../rotational-items/repositories/rotationalItemRepository', () => ({
  getComponentsWithStamps: async () => [],
}));

import { dryRun, getTemplate } from '../controllers/bulkController';
import { dryRunCache } from '../services/dryRunCache';

function response() {
  const res: any = { statusCode: 200, body: undefined, headers: {} };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: unknown) => { res.body = body; return res; };
  res.send = (body: unknown) => { res.body = body; return res; };
  res.setHeader = (key: string, value: string) => { res.headers[key] = value; return res; };
  return res;
}

function request(department: string, mode = 'add') {
  return {
    body: { type: 'components', mode, vesselId: 'vessel-1' },
    tenantTuid: 'tenant-1',
    file: {
      originalname: 'components.csv',
      buffer: Buffer.from(
        `Component Code,Component Name,Vessel Code,IS Active,Equipment / System Department\n6,Pump,vessel-1,Yes,${department}\n`,
      ),
    },
  } as any;
}

describe('component department template and dry-run handlers', () => {
  beforeEach(() => {
    dryRunCache.clear();
    mocks.tenantScopes.length = 0;
    mocks.getComponents.mockReset().mockResolvedValue([]);
    mocks.getMakerList.mockReset().mockResolvedValue([]);
    mocks.getFleetComponents.mockReset().mockResolvedValue([]);
    mocks.getDb.mockReset().mockResolvedValue({
      select: () => ({ from: () => ({ where: async (condition: any) => {
        const query = new PgDialect().sqlToQuery(condition);
        // Category loading is an existing separate read.
        return query.params.includes('department') ? [{ listKey: 'Environmental' }] : [];
      } }) }),
    });
  });

  it('returns a real workbook with active keys and the hidden-range dropdown', async () => {
    const res = response();
    await getTemplate({
      params: {}, query: { type: 'components' }, tenantTuid: 'tenant-1',
    } as any, res);
    expect(res.statusCode).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Data', 'Meta', 'Department Values']);
    expect(workbook.getWorksheet('Data')?.getCell('S1').value).toBe('Equipment / System Department');
    expect(workbook.getWorksheet('Data')?.getCell('S2').dataValidation.formulae).toEqual(['=ActiveDepartmentKeys']);
    expect(workbook.getWorksheet('Department Values')?.state).toBe('hidden');
    expect(workbook.getWorksheet('Department Values')?.getCell('A1').value).toBe('Environmental');
    expect(mocks.tenantScopes).toEqual(['tenant-1']);
  });

  it('passes active keys into actual row validation and retains normalized legacy input', async () => {
    const res = response();
    await dryRun(request(' Environmental '), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.summary.errors).toBe(0);
    expect(res.body.rows[0].normalized['Equipment / System Department']).toBe('Environmental');
    expect(mocks.tenantScopes).toEqual(['tenant-1', 'tenant-1']);
    expect(mocks.getComponents).toHaveBeenCalledWith('vessel-1');
  });

  it('returns a row-specific error for a new inactive/unknown value', async () => {
    const res = response();
    await dryRun(request('Inactive'), res);
    expect(res.body.summary.errors).toBe(1);
    expect(res.body.rows[0].errors.join(' ')).toContain(
      "Row 2: Invalid Equipment / System Department 'Inactive'",
    );
  });

  it.each(['/', '\\', '&', '_', ':', ';', "'", '"', '#', '+', '%', '[', ']', '{', '}', '.', ',', '-', '(', ')'])(
    'accepts %s in Component Name during the actual CSV dry run',
    async character => {
      const name = `Pump ${character} No. 1`;
      const req = request('Environmental');
      req.file.buffer = Buffer.from(
        `Component Code,Component Name,Vessel Code,IS Active,Equipment / System Department\n6,"${name.replace(/"/g, '""')}",vessel-1,Yes,Environmental\n`,
      );
      const res = response();
      await dryRun(req, res);
      expect(res.body.summary.errors).toBe(0);
      expect(res.body.rows[0].normalized['Component Name']).toBe(name);
    },
  );

  it.each(['@', '*', '=', '`', '\t', 'é'])(
    'continues rejecting unapproved character %s in Component Name',
    async character => {
      const req = request('Environmental');
      req.file.buffer = Buffer.from(
        `Component Code,Component Name,Vessel Code,IS Active,Equipment / System Department\n6,"Pump ${character} No. 1",vessel-1,Yes,Environmental\n`,
      );
      const res = response();
      await dryRun(req, res);
      expect(res.body.summary.errors).toBe(1);
      expect(res.body.rows[0].errors.join(' ')).toContain('Component Name contains invalid characters');
    },
  );

  it.each(['eqptSystemDept', 'deptCategory', 'department'])(
    'uses existing vessel components to allow unchanged inactive %s during upsert',
    async field => {
      mocks.getComponents.mockResolvedValue([
        { componentCode: '6', name: 'Pump', [field]: 'Inactive' },
      ]);
      const res = response();
      await dryRun(request('Inactive', 'upsert'), res);
      expect(res.body.summary.errors).toBe(0);
    },
  );

  it('blocks both handlers clearly on list-read failure without caching an import', async () => {
    mocks.getDb.mockRejectedValue(new Error('unavailable'));
    const templateRes = response();
    const dryRunRes = response();
    await getTemplate({
      params: {}, query: { type: 'components' }, tenantTuid: 'tenant-1',
    } as any, templateRes);
    await dryRun(request('Environmental'), dryRunRes);
    expect(templateRes.statusCode).toBe(500);
    expect(dryRunRes.statusCode).toBe(500);
    expect(templateRes.body.error).toContain('Unable to load the active Department Master List');
    expect(dryRunRes.body.error).toContain('Unable to load the active Department Master List');
    expect(dryRunCache.size).toBe(0);
  });

  it('does not introduce the department list dependency into Fleet Component templates', async () => {
    mocks.getDb.mockRejectedValue(new Error('unavailable'));
    const res = response();
    await getTemplate({ params: {}, query: { type: 'fleet-components' } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(mocks.getDb).not.toHaveBeenCalled();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body);
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Data', 'Meta']);
  });
});

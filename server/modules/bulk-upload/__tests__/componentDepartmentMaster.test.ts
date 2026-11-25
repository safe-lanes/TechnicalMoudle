import { beforeEach, describe, expect, it, vi } from 'vitest';
import XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import { PgDialect } from 'drizzle-orm/pg-core';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('../../../db', () => ({ getDb }));

import {
  addDepartmentDropdownToComponentTemplate,
  loadActiveDepartmentKeys,
  validateComponentDepartment,
} from '../services/componentDepartmentMaster';
import { getTemplateDownloadErrorMessage } from '../../../../client/src/lib/bulkTemplateError';

function validateDepartment(
  rawValue: unknown,
  options: Partial<Parameters<typeof validateComponentDepartment>[0]> = {},
) {
  return validateComponentDepartment({
    rowNum: 2,
    rawValue,
    mode: 'add',
    activeDepartmentKeys: ['Engine', 'New Department'],
    existingComponentsByCode: new Map(),
    existingComponentsLoadFailed: false,
    ...options,
  });
}

describe('component department Master List', () => {
  beforeEach(() => getDb.mockReset());

  it('reads only active department keys from the current database client', async () => {
    const where = vi.fn().mockResolvedValue([{ listKey: 'Engine' }, { listKey: 'New Department' }]);
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    getDb.mockResolvedValue({ select });

    await expect(loadActiveDepartmentKeys()).resolves.toEqual(['Engine', 'New Department']);
    expect(select).toHaveBeenCalledOnce();
    expect(from).toHaveBeenCalledOnce();
    expect(where).toHaveBeenCalledOnce();
    expect(new PgDialect().sqlToQuery(where.mock.calls[0][0]).params).toEqual(['department', true]);
  });

  it('does not reuse another database client’s department values', async () => {
    const makeDb = (key: string) => ({
      select: () => ({ from: () => ({ where: async () => [{ listKey: key }] }) }),
    });
    getDb
      .mockResolvedValueOnce(makeDb('Shore Department'))
      .mockResolvedValueOnce(makeDb('Vessel Department'));

    await expect(loadActiveDepartmentKeys()).resolves.toEqual(['Shore Department']);
    await expect(loadActiveDepartmentKeys()).resolves.toEqual(['Vessel Department']);
  });

  it('fails explicitly when the Master List cannot be read', async () => {
    const where = vi.fn().mockRejectedValue(new Error('database unavailable'));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    getDb.mockResolvedValue({ select });
    await expect(loadActiveDepartmentKeys()).rejects.toThrow('database unavailable');
  });

  it('accepts exact active keys, trims surrounding spaces and keeps case-sensitive matching', () => {
    expect(validateDepartment('New Department')).toBeUndefined();
    expect(validateDepartment('  Engine  ')).toBeUndefined();
    expect(validateDepartment('engine')).toContain('not an active Department Master List value');
    expect(validateDepartment('New  Department')).toContain('not an active Department Master List value');
  });

  it.each(['', '   ', null, undefined, 'Null', 'null', 'NULL', ' Null '])(
    'keeps blank and Null handling for %s',
    (value) => {
      expect(validateDepartment(value)).toBeUndefined();
    },
  );

  it('rejects unknown or inactive values for new rows with a row-specific message', () => {
    expect(validateDepartment('Inactive Department')).toBe(
      "Row 2: Invalid Equipment / System Department 'Inactive Department'. It is not an active Department Master List value.",
    );
  });

  it.each([
    ['eqptSystemDept', 'update'],
    ['deptCategory', 'update'],
    ['department', 'update'],
    ['eqptSystemDept', 'upsert'],
    ['deptCategory', 'upsert'],
    ['department', 'upsert'],
  ] as const)('allows an unchanged inactive value from %s during %s', (field, mode) => {
    const existingComponentsByCode = new Map([
      ['601.001', { componentCode: '601.001', [field]: 'Inactive Department' }],
    ]);

    expect(validateDepartment(' Inactive Department ', {
      mode,
      componentCode: ' 601.001 ',
      existingComponentsByCode,
    })).toBeUndefined();
  });

  it('uses the displayed effective-value precedence without accepting a lower-priority match', () => {
    const existingComponentsByCode = new Map([
      ['601.001', {
        componentCode: '601.001',
        eqptSystemDept: 'Current Department',
        deptCategory: 'Inactive Department',
        department: 'Older Department',
      }],
    ]);

    expect(validateDepartment('Current Department', {
      mode: 'update', componentCode: '601.001', existingComponentsByCode,
    })).toBeUndefined();
    expect(validateDepartment('Inactive Department', {
      mode: 'update', componentCode: '601.001', existingComponentsByCode,
    })).toContain('not an active Department Master List value');
  });

  it('fails the unchanged-value comparison clearly if existing components could not be read', () => {
    expect(validateDepartment('Inactive Department', {
      mode: 'upsert',
      componentCode: '601.001',
      existingComponentsLoadFailed: true,
    })).toContain('existing vessel components are unavailable');
  });

  it('writes active keys to a hidden worksheet and points the department dropdown at its range', async () => {
    const baseWorkbook = XLSX.utils.book_new();
    const dataSheet = XLSX.utils.aoa_to_sheet([
      ['Component Code', 'Department'],
      ['', 'Active Department Master List values'],
    ]);
    XLSX.utils.book_append_sheet(baseWorkbook, dataSheet, 'Data');
    const baseBuffer = XLSX.write(baseWorkbook, { bookType: 'xlsx', type: 'buffer' }) as Buffer;

    const result = await addDepartmentDropdownToComponentTemplate(baseBuffer, [
      'Engine', 'Marine Operations', 'Deck & Safety',
    ]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(result);

    const listSheet = workbook.getWorksheet('Department Values');
    const outputData = workbook.getWorksheet('Data');
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Data', 'Department Values']);
    expect(listSheet?.state).toBe('hidden');
    expect([1, 2, 3].map(row => listSheet?.getCell(row, 1).value)).toEqual([
      'Engine', 'Marine Operations', 'Deck & Safety',
    ]);
    expect(outputData?.getCell('B1').value).toBe('Department');
    expect(outputData?.getCell('B2').value).toBe('Active Department Master List values');
    expect(outputData?.getCell('S2').dataValidation).toMatchObject({
      type: 'list',
      formulae: ['=ActiveDepartmentKeys'],
      allowBlank: true,
    });
    expect(outputData?.getCell('S1000').dataValidation).toMatchObject({
      type: 'list',
      formulae: ['=ActiveDepartmentKeys'],
      allowBlank: true,
    });
    expect(workbook.definedNames.model).toContainEqual({
      name: 'ActiveDepartmentKeys',
      ranges: ["'Department Values'!$A$1:$A$3"],
    });
  });

  it('surfaces the component template error while retaining the generic message for other types', async () => {
    const componentResponse = new Response(JSON.stringify({
      error: 'Unable to load the active Department Master List. Please try again after checking the Master List.',
    }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    const otherResponse = new Response(JSON.stringify({ error: 'Internal details' }), { status: 500 });

    await expect(getTemplateDownloadErrorMessage(componentResponse, 'components')).resolves.toBe(
      'Unable to load the active Department Master List. Please try again after checking the Master List.',
    );
    await expect(getTemplateDownloadErrorMessage(otherResponse, 'spares')).resolves.toBe(
      'Failed to download template.',
    );
  });
});

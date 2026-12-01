import ExcelJS from 'exceljs';
import { and, eq } from 'drizzle-orm';
import { masterLists } from '@shared/schema';
import { getDb } from '../../../db';

export async function loadActiveDepartmentKeys(): Promise<string[]> {
  const db = await getDb();
  const rows = await db
    .select({ listKey: masterLists.listKey })
    .from(masterLists)
    .where(and(eq(masterLists.listType, 'department'), eq(masterLists.isActive, true)));

  return rows.map(({ listKey }) => listKey);
}

export function validateComponentDepartment(options: {
  rowNum: number;
  rawValue: unknown;
  mode: string;
  componentCode?: unknown;
  activeDepartmentKeys: readonly string[];
  existingComponentsByCode: ReadonlyMap<string, any>;
  existingComponentsLoadFailed: boolean;
}): string | undefined {
  const value = options.rawValue == null ? '' : String(options.rawValue).trim();
  if (!value || value.toLowerCase() === 'null') return undefined;
  if (options.activeDepartmentKeys.includes(value)) return undefined;

  if (options.mode === 'update' || options.mode === 'upsert') {
    const code = options.componentCode == null ? '' : String(options.componentCode).trim().toUpperCase();
    if (options.existingComponentsLoadFailed) {
      return `Row ${options.rowNum}: Could not verify whether Equipment / System Department '${value}' is unchanged because the existing vessel components are unavailable. Please retry the dry run.`;
    }

    const existing = options.existingComponentsByCode.get(code);
    if (existing) {
      // Keep in sync with the Component Register's displayed-value precedence.
      const currentValue = existing.eqptSystemDept || existing.deptCategory || existing.department;
      if (currentValue != null && String(currentValue).trim() === value) return undefined;
    }
  }

  return `Row ${options.rowNum}: Invalid Equipment / System Department '${value}'. It is not an active Department Master List value.`;
}

export async function addDepartmentDropdownToComponentTemplate(
  templateBuffer: Buffer,
  activeDepartmentKeys: readonly string[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(templateBuffer);

  const dataSheet = workbook.getWorksheet('Data');
  if (!dataSheet) throw new Error('Component template is missing its Data worksheet.');

  const listSheet = workbook.addWorksheet('Department Values');
  listSheet.state = 'hidden';
  const values = activeDepartmentKeys.length ? activeDepartmentKeys : [''];
  values.forEach((key, index) => {
    listSheet.getCell(index + 1, 1).value = key;
  });

  const lastRow = Math.max(values.length, 1);
  workbook.definedNames.add(
    `'Department Values'!$A$1:$A$${lastRow}`,
    'ActiveDepartmentKeys',
  );
  (dataSheet as any).dataValidations.add('S2:S1000', {
    type: 'list',
    formulae: ['=ActiveDepartmentKeys'],
    allowBlank: true,
    showErrorMessage: true,
    errorTitle: 'Invalid Department',
    error: 'Select an active Department Master List value.',
  });

  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}

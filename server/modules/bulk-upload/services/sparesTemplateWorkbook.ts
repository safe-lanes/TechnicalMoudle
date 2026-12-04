import type ExcelJS from 'exceljs';
import { SPARES_TEMPLATE_FIELDS } from '@shared/sparesTemplateFields';
import { storage } from '../../../storage';
import { addVersionInfoToSheet } from './helpers';

/** Shared by the dedicated Spares download and the comprehensive Vessel_Spare sheet. */
export async function configureSparesTemplate(
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
  referenceSheetName = 'Spare Lists',
): Promise<void> {
  const listTypes = ['unitOfMeasurement', 'spareCategory'] as const;
  const loaded = await Promise.allSettled(listTypes.map(async type => storage.getMasterLists(type)));
  const lists = loaded.map(result => result.status === 'fulfilled'
    ? Array.from(new Set((result.value || [])
      .filter(item => item.isActive && !(item as any).isDeleted && item.listValue.trim() !== '')
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map(item => item.listValue.trim())))
    : []);
  const reference = workbook.addWorksheet(referenceSheetName);
  reference.columns = [
    { header: 'UOM', key: 'uom', width: 25 },
    { header: 'Yes/No', key: 'yesNo', width: 14 },
    { header: 'Spare Category', key: 'spareCategory', width: 30 },
    { header: 'Master List Status', key: 'status', width: 100 },
  ];
  reference.getRow(1).font = { bold: true };
  lists[0].forEach((value, index) => { reference.getCell(index + 2, 1).value = value; });
  reference.getCell('B2').value = 'Yes';
  reference.getCell('B3').value = 'No';
  lists[1].forEach((value, index) => { reference.getCell(index + 2, 3).value = value; });

  const column = (key: string) => SPARES_TEMPLATE_FIELDS.findIndex(field => field.key === key) + 1;
  const lastRow = Math.max(1000, sheet.rowCount);
  const bindList = (key: string, name: string, referenceColumn: string, length: number) => {
    // No reversed ranges, dummy values or fallback lists when the master is empty/unavailable.
    if (!length) return;
    workbook.definedNames.add(`'${referenceSheetName}'!$${referenceColumn}$2:$${referenceColumn}$${length + 1}`, name);
    for (let row = 2; row <= lastRow; row++) {
      sheet.getCell(row, column(key)).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [name],
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: 'Invalid value',
        error: 'Select a value from the dropdown. Import validation also checks pasted values.',
      };
    }
  };
  bindList('uom', 'VesselSpare_UOM', 'A', lists[0].length);
  bindList('spareCategory', 'VesselSpare_Category', 'C', lists[1].length);
  for (const key of ['criticality', 'isActive', 'ihm', 'isRotationItem']) {
    bindList(key, 'VesselSpare_YesNo', 'B', 2);
  }
  listTypes.forEach((type, index) => {
    const label = index === 0 ? 'UOM' : 'Spare Category';
    const message = loaded[index].status === 'rejected'
      ? `${label}: Master List could not be loaded. Its dropdown list is empty; other lists remain available. Download again after the Master List is available.`
      : lists[index].length === 0
        ? `${label}: No active Master List values. Its dropdown list is empty. Add or activate entries and download a new template.`
        : `${label}: ${lists[index].length} active Master List values at download time.`;
    reference.getCell(index + 2, 4).value = message;
    sheet.getCell(1, column(index === 0 ? 'uom' : 'spareCategory')).note = message;
    if (loaded[index].status === 'rejected') {
      console.warn(`[Spares template] ${type} unavailable; workbook downloaded with that list empty.`);
    }
  });
  sheet.getCell(1, column('optimumQty')).note =
    'Required only for Optimum: positive whole number 1–2147483647. Leave blank for other categories. Dry-run/import rules are unchanged.';
  addVersionInfoToSheet(sheet, SPARES_TEMPLATE_FIELDS.length + 1);
}

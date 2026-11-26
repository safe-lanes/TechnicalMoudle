import ExcelJS from 'exceljs';
import * as repo from '../repositories/reportRepository';
import { isUnplannedWorkOrderNo } from '../../../utils/workOrderStatus';
import {
  COLORS,
  applyStandardHeader,
  applyStandardTableHeader,
  applyStandardDataRows,
  applyStandardPageSetup,
  generateFilename,
  getLastColumnLetter,
  type ColumnDef,
  type ConditionalStyle,
} from '../../../lib/excelReportStyles';

// Compute-on-read seam. WO status is no longer persisted, so report band logic
// (Overdue / Due / Active counts) must use the COMPUTED lifecycle band. This
// returns the same work-order row set as repo.getWorkOrders (both delegate to
// storage.getWorkOrders) but with `status` set to the computed band; authored
// statuses (Completed, etc.) are preserved. Used in place of repo.getWorkOrders
// for every band-reading report in this file.
async function getWorkOrdersComputed(vesselId?: string, vesselIds?: string[]) {
  const { getWorkOrdersWithComputedStatus } = await import('../../work-orders/services/workOrderService');
  return getWorkOrdersWithComputedStatus(vesselId, vesselIds);
}

function filterByComponent<T extends Record<string, any>>(items: T[], componentFilter?: string): T[] {
  if (!componentFilter) return items;
  const q = componentFilter.toLowerCase();
  return items.filter(item => {
    const compName = (item.componentName || item.component || "").toLowerCase();
    const compCode = (item.componentCode || "").toLowerCase();
    return compName.includes(q) || compCode.includes(q);
  });
}

function filterByDepartment<T extends Record<string, any>>(items: T[], departmentFilter?: string): T[] {
  if (!departmentFilter) return items;
  const q = departmentFilter.toLowerCase();
  return items.filter(item => (item.department || "").toLowerCase() === q);
}

// ═══════════════════════════════════════════════════════════════
// TEMPLATE BUILDER
// ═══════════════════════════════════════════════════════════════

export async function getTemplate(templateType: string) {
  // Mock response for template builder
  const template = {
    id: templateType,
    name: `${templateType} Template`,
    description: `Template for ${templateType}`,
    fields: [],
    lastModified: new Date().toISOString()
  };

  return template;
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL EQUIPMENT STATUS - PREVIEW
// ═══════════════════════════════════════════════════════════════

export async function getCriticalEquipmentStatus(vesselId: string, startDateStr?: string, endDateStr?: string, vesselIds?: string[]) {
  const allVesselsForLookup = await repo.getVessels();
  const vesselMap = new Map(allVesselsForLookup.map(v => [v.id, v.name || v.id]));
  const allComponents = await repo.getComponents(vesselId, vesselIds);
  const criticalComponents = allComponents.filter(c =>
    c.isActive !== false && (c.critical === true || c.classItem === true)
  );

  const allWorkOrders = await getWorkOrdersComputed(vesselId, vesselIds);

  const parseDate = (dateStr: string | null | undefined): Date | null => {
    if (!dateStr) return null;
    try {
      const d = new Date(dateStr);
      return isNaN(d.getTime()) ? null : d;
    } catch {
      return null;
    }
  };

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const filterStartDate = startDateStr ? new Date(startDateStr) : null;
  if (filterStartDate) filterStartDate.setHours(0, 0, 0, 0);
  const filterEndDate = endDateStr ? new Date(endDateStr) : null;
  if (filterEndDate) filterEndDate.setHours(23, 59, 59, 999);

  const dueSoonStart = filterStartDate || today;
  const dueSoonEnd = filterEndDate || new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);

  const reportData = criticalComponents.map((component, index) => {
    const componentWOs = allWorkOrders.filter(wo =>
      wo.componentCode === component.componentCode ||
      wo.componentCode === component.id ||
      wo.component === component.name
    );

    const activeWOs = componentWOs.filter(wo =>
      wo.status !== 'Completed' && wo.isActive !== false
    );

    let relevantWOs = activeWOs;
    if (filterStartDate || filterEndDate) {
      relevantWOs = activeWOs.filter(wo => {
        const dueDate = parseDate(wo.dueDate || wo.nextDueDate);
        if (!dueDate) return false;
        if (filterStartDate && dueDate < filterStartDate) return false;
        if (filterEndDate && dueDate > filterEndDate) return false;
        return true;
      });
    }

    const overdueCount = relevantWOs.filter(wo => wo.status === 'Overdue').length;
    const dueSoonCount = relevantWOs.filter(wo => {
      const dueDate = parseDate(wo.dueDate || wo.nextDueDate);
      if (!dueDate) return false;
      return dueDate >= dueSoonStart && dueDate <= dueSoonEnd;
    }).length;
    const totalActiveWOs = relevantWOs.length;

    const dueDates = relevantWOs
      .map(wo => parseDate(wo.dueDate || wo.nextDueDate))
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime());
    const nextDueDate = dueDates.length > 0 ? dueDates[0] : null;

    const completedWOs = componentWOs.filter(wo => wo.status === 'Completed');
    const completionDates = completedWOs
      .map(wo => parseDate(wo.dateCompleted))
      .filter((d): d is Date => d !== null)
      .sort((a, b) => b.getTime() - a.getTime());
    const lastDoneDate = completionDates.length > 0 ? completionDates[0] : null;

    const daysUntilDue = nextDueDate
      ? Math.ceil((nextDueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
      : null;

    return {
      sNo: index + 1,
      componentId: (component as any).cuuid || component.id,
      componentCode: component.componentCode || component.id,
      componentName: component.name || 'Unnamed Component',
      isCritical: component.critical ? 'Yes' : 'No',
      isClassItem: component.classItem ? 'Yes' : 'No',
      department: component.department || component.eqptSystemDept || '-',
      location: component.location || '-',
      totalWorkOrders: totalActiveWOs,
      overdueJobs: overdueCount,
      dueSoonJobs: dueSoonCount,
      nextDueDate: nextDueDate ? nextDueDate.toISOString().split('T')[0] : null,
      daysUntilDue,
      vesselName: vesselMap.get(component.vesselId || '') || '-',
    };
  });

  const hasDateFilter = !!(filterStartDate || filterEndDate);
  const filteredReportData = hasDateFilter
    ? reportData.filter(r => r.totalWorkOrders > 0 || r.overdueJobs > 0 || r.dueSoonJobs > 0)
    : reportData;

  filteredReportData.sort((a, b) => {
    if (a.overdueJobs !== b.overdueJobs) {
      return b.overdueJobs - a.overdueJobs;
    }

    if (a.daysUntilDue === null && b.daysUntilDue === null) return 0;
    if (a.daysUntilDue === null) return 1;
    if (b.daysUntilDue === null) return -1;
    return a.daysUntilDue - b.daysUntilDue;
  });

  filteredReportData.forEach((item, idx) => { item.sNo = idx + 1; });

  const metadata = {
    totalCriticalEquipment: filteredReportData.length,
    criticalOnly: filteredReportData.filter(r => r.isCritical === 'Yes' && r.isClassItem === 'No').length,
    classItemOnly: filteredReportData.filter(r => r.isClassItem === 'Yes' && r.isCritical === 'No').length,
    bothCriticalAndClass: filteredReportData.filter(r => r.isCritical === 'Yes' && r.isClassItem === 'Yes').length,
    equipmentWithOverdue: filteredReportData.filter(r => r.overdueJobs > 0).length,
    equipmentDueSoon: filteredReportData.filter(r => r.dueSoonJobs > 0 && r.overdueJobs === 0).length,
    totalOverdueJobs: filteredReportData.reduce((sum, r) => sum + r.overdueJobs, 0),
    totalTrackedWorkOrders: filteredReportData.reduce((sum, r) => sum + r.totalWorkOrders, 0),
    reportDate: new Date().toISOString()
  };

  return {
    success: true,
    data: filteredReportData,
    metadata
  };
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL EQUIPMENT STATUS - EXCEL EXPORT
// ═══════════════════════════════════════════════════════════════

export async function exportCriticalEquipmentStatusExcel(
  vesselId: string,
  startDateStr?: string,
  endDateStr?: string,
  componentFilter?: string,
  departmentFilter?: string,
): Promise<{ buffer: Buffer; filename: string }> {
  const result = await getCriticalEquipmentStatus(vesselId, startDateStr, endDateStr);
  const reportData = filterByDepartment(filterByComponent(result.data.map((item: any) => ({
    ...item,
    nextDueDate: item.nextDueDate || '-',
    daysUntilDue: item.daysUntilDue !== null ? item.daysUntilDue : '-'
  })), componentFilter), departmentFilter);
  const metadata = result.metadata;

  const allVessels = await repo.getVessels();
  const vessel = allVessels.find(v => v.id === vesselId);
  const vesselName = vessel?.name || vesselId;

  // Generate Excel workbook
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Critical Equipment Status');

  // Define columns matching specification (12 columns)
  const columns: ColumnDef[] = [
    { header: 'S.No', key: 'sNo', width: 6 },
    { header: 'Comp. Code', key: 'componentCode', width: 15 },
    { header: 'Component Name', key: 'componentName', width: 30 },
    { header: 'Critical', key: 'isCritical', width: 10 },
    { header: 'Class Item', key: 'isClassItem', width: 10 },
    { header: 'Dept', key: 'department', width: 12 },
    { header: 'Location', key: 'location', width: 15 },
    { header: 'Total WOs', key: 'totalWorkOrders', width: 10 },
    { header: 'Overdue', key: 'overdueJobs', width: 10 },
    { header: 'Due Soon', key: 'dueSoonJobs', width: 10 },
    { header: 'Next Due', key: 'nextDueDate', width: 12 },
    { header: 'Days', key: 'daysUntilDue', width: 8 }
  ];

  const lastCol = getLastColumnLetter(columns.length);

  // Apply standard header (rows 1-6)
  applyStandardHeader(
    worksheet,
    'CRITICAL EQUIPMENT STATUS REPORT',
    'SOLAS-critical and class-critical equipment',
    vesselName,
    reportData.length,
    lastCol
  );

  // Apply table headers at row 7
  applyStandardTableHeader(worksheet, columns, 7);

  // Data rows with conditional formatting based on overdue/due soon status
  reportData.forEach((row, index) => {
    const dataRow = worksheet.getRow(8 + index);
    const rowData = [
      row.sNo,
      row.componentCode,
      row.componentName,
      row.isCritical,
      row.isClassItem,
      row.department,
      row.location,
      row.totalWorkOrders,
      row.overdueJobs,
      row.dueSoonJobs,
      row.nextDueDate,
      row.daysUntilDue
    ];

    rowData.forEach((value, colIdx) => {
      dataRow.getCell(colIdx + 1).value = value;
    });

    // Determine row background color based on status
    let fillColor: string;
    if (row.overdueJobs > 0) {
      fillColor = COLORS.bgDanger; // RED for overdue
    } else if (row.dueSoonJobs > 0) {
      fillColor = COLORS.bgWarning; // YELLOW/ORANGE for due soon
    } else {
      fillColor = index % 2 === 0 ? COLORS.bgWhite : COLORS.bgLight;
    }

    dataRow.eachCell((cell, colNumber) => {
      if (colNumber <= columns.length) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillColor } };
        cell.border = {
          top: { style: 'thin', color: { argb: COLORS.border } },
          left: { style: 'thin', color: { argb: COLORS.border } },
          bottom: { style: 'thin', color: { argb: COLORS.border } },
          right: { style: 'thin', color: { argb: COLORS.border } }
        };
      }
    });

    // Apply conditional formatting to Overdue column (column 9)
    if (row.overdueJobs > 0) {
      dataRow.getCell(9).font = { color: { argb: COLORS.danger }, bold: true };
    }

    // Apply conditional formatting to Days column (column 12)
    const daysValue = row.daysUntilDue;
    if (typeof daysValue === 'number') {
      if (daysValue < 0) {
        dataRow.getCell(12).font = { color: { argb: COLORS.danger }, bold: true };
      } else if (daysValue <= 7) {
        dataRow.getCell(12).font = { color: { argb: COLORS.warning }, bold: true };
      }
    }
  });

  // Apply auto-filter
  worksheet.autoFilter = {
    from: { row: 7, column: 1 },
    to: { row: 7 + reportData.length, column: columns.length }
  };

  // Apply standard page setup
  applyStandardPageSetup(worksheet, 7, columns.length, 7 + reportData.length, vesselName);

  // Generate buffer and send
  const buffer = await workbook.xlsx.writeBuffer();
  const dateStr = new Date().toISOString().split('T')[0].replace(/-/g, '');
  const filename = `Critical_Equipment_Status_${vesselName.replace(/[^a-z0-9]/gi, '_')}_${dateStr}.xlsx`;

  return { buffer: Buffer.from(buffer as ArrayBuffer), filename };
}

// ═══════════════════════════════════════════════════════════════
// UNPLANNED/BREAKDOWN JOBS - PREVIEW
// ═══════════════════════════════════════════════════════════════

export async function getUnplannedBreakdownJobs(
  vesselId: string,
  startDate: string,
  endDate: string,
  vesselIds?: string[],
) {
  // Get all work orders for the vessel
  const allVesselsForLookup = await repo.getVessels();
  const vesselMap = new Map(allVesselsForLookup.map(v => [v.id, v.name || v.id]));
  const allWorkOrders = await getWorkOrdersComputed(vesselId, vesselIds);

  // Parse date helper
  const parseDate = (dateStr: string | null | undefined): Date | null => {
    if (!dateStr) return null;
    try {
      const d = new Date(dateStr);
      return isNaN(d.getTime()) ? null : d;
    } catch {
      return null;
    }
  };

  const startDateObj = new Date(startDate);
  startDateObj.setHours(0, 0, 0, 0);
  const endDateObj = new Date(endDate);
  endDateObj.setHours(23, 59, 59, 999);

  // Filter for unplanned/breakdown jobs that are completed
  const unplannedBreakdownJobs = allWorkOrders.filter(wo => {
    // Check if it's an unplanned or breakdown job
    const isUnplanned =
      wo.workOrderType === 'Unplanned' ||
      (wo.taskType && (
        wo.taskType.toLowerCase().includes('unplanned') ||
        wo.taskType.toLowerCase().includes('breakdown')
      )) ||
      isUnplannedWorkOrderNo(wo.workOrderNo);

    if (!isUnplanned) return false;

    // Check if completed
    if (wo.status !== 'Completed') return false;

    // Filter by dateCompleted for completed jobs report
    const completedDateStr = wo.dateCompleted ? ((wo.dateCompleted as any) instanceof Date ? (wo.dateCompleted as any).toISOString() : String(wo.dateCompleted)) : null;
    const completedDate = parseDate(completedDateStr);
    if (!completedDate) return false;

    return completedDate >= startDateObj && completedDate <= endDateObj;
  });

  // Format date for display
  const formatDateDisplay = (dateVal: string | Date | null | undefined): string => {
    if (!dateVal) return '-';
    try {
      const dateStr = (dateVal as any) instanceof Date ? (dateVal as Date).toISOString() : String(dateVal);
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return '-';
      return d.toISOString().split('T')[0];
    } catch {
      return '-';
    }
  };

  // Build report data
  const reportData = unplannedBreakdownJobs.map((wo, index) => ({
    sNo: index + 1,
    workOrderNo: wo.workOrderNo || wo.id || '-',
    componentCode: wo.componentCode || '-',
    componentName: wo.component || '-',
    jobTitle: wo.jobTitle || '-',
    briefDescription: wo.briefWorkDescription || '-',
    createdDate: formatDateDisplay(wo.createdAt),
    completedDate: formatDateDisplay(wo.dateCompleted),
    performedBy: wo.performedBy || wo.assignedTo || '-',
    totalHours: wo.totalTimeHours ? parseFloat(wo.totalTimeHours).toFixed(1) : '0',
    manhours: wo.manhours ? parseFloat(wo.manhours).toFixed(1) : '0',
    department: wo.department || '-',
    vesselName: vesselMap.get((wo as any).vesselId || '') || '-',
  }));

  // Calculate metadata
  const totalManhours = unplannedBreakdownJobs.reduce((sum, wo) => {
    return sum + (parseFloat(wo.manhours || '0') || 0);
  }, 0);

  const totalHours = unplannedBreakdownJobs.reduce((sum, wo) => {
    return sum + (parseFloat(wo.totalTimeHours || '0') || 0);
  }, 0);

  const avgTimeTaken = unplannedBreakdownJobs.length > 0
    ? (totalHours / unplannedBreakdownJobs.length).toFixed(2)
    : '0';

  // Group by department
  const byDepartment: Record<string, number> = {};
  unplannedBreakdownJobs.forEach(wo => {
    const dept = wo.department || 'Not Specified';
    byDepartment[dept] = (byDepartment[dept] || 0) + 1;
  });

  // Group by priority
  const byPriority: Record<string, number> = {};
  unplannedBreakdownJobs.forEach(wo => {
    const priority = wo.jobPriority || 'Not Specified';
    byPriority[priority] = (byPriority[priority] || 0) + 1;
  });

  const metadata = {
    totalUnplannedJobs: reportData.length,
    totalManhours: totalManhours.toFixed(1),
    avgTimeTaken,
    byDepartment,
    byPriority,
    reportDate: new Date().toISOString(),
    dateRange: { start: startDate, end: endDate }
  };

  return {
    success: true,
    data: reportData,
    metadata
  };
}

// ═══════════════════════════════════════════════════════════════
// UNPLANNED/BREAKDOWN JOBS - EXCEL EXPORT
// ═══════════════════════════════════════════════════════════════

export async function exportUnplannedBreakdownJobsExcel(
  vesselId: string,
  startDate: string,
  endDate: string,
  componentFilter?: string,
): Promise<{ buffer: Buffer; filename: string }> {
  const allWorkOrdersRaw = await getWorkOrdersComputed(vesselId);
  const allWorkOrders = componentFilter
    ? allWorkOrdersRaw.filter(wo => {
        const compName = ((wo as Record<string, any>).componentName || (wo as Record<string, any>).component || "").toLowerCase();
        const compCode = ((wo as Record<string, any>).componentCode || "").toLowerCase();
        const q = componentFilter.toLowerCase();
        return compName.includes(q) || compCode.includes(q);
      })
    : allWorkOrdersRaw;
  const allVessels = await repo.getVessels();
  const vessel = allVessels.find(v => v.id === vesselId);
  const vesselName = vessel?.name || vesselId;

  // Parse date helper
  const parseDate = (dateStr: string | null | undefined): Date | null => {
    if (!dateStr) return null;
    try {
      const d = new Date(dateStr);
      return isNaN(d.getTime()) ? null : d;
    } catch {
      return null;
    }
  };

  const startDateObj = new Date(startDate);
  startDateObj.setHours(0, 0, 0, 0);
  const endDateObj = new Date(endDate);
  endDateObj.setHours(23, 59, 59, 999);

  // Filter for unplanned/breakdown jobs that are completed
  const unplannedBreakdownJobs = allWorkOrders.filter(wo => {
    const isUnplanned =
      wo.workOrderType === 'Unplanned' ||
      (wo.taskType && (
        wo.taskType.toLowerCase().includes('unplanned') ||
        wo.taskType.toLowerCase().includes('breakdown')
      )) ||
      isUnplannedWorkOrderNo(wo.workOrderNo);

    if (!isUnplanned) return false;
    if (wo.status !== 'Completed') return false;

    // Filter by dateCompleted for completed jobs report
    const completedDateStr = wo.dateCompleted ? ((wo.dateCompleted as any) instanceof Date ? (wo.dateCompleted as any).toISOString() : String(wo.dateCompleted)) : null;
    const completedDate = parseDate(completedDateStr);
    if (!completedDate) return false;

    return completedDate >= startDateObj && completedDate <= endDateObj;
  });

  // Format date for display
  const formatDateDisplay = (dateVal: string | Date | null | undefined): string => {
    if (!dateVal) return '-';
    try {
      const dateStr = (dateVal as any) instanceof Date ? (dateVal as Date).toISOString() : String(dateVal);
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return '-';
      return d.toISOString().split('T')[0];
    } catch {
      return '-';
    }
  };

  // Build report data
  const reportData = unplannedBreakdownJobs.map((wo, index) => ({
    sNo: index + 1,
    workOrderNo: wo.workOrderNo || wo.id || '-',
    componentCode: wo.componentCode || '-',
    componentName: wo.component || '-',
    jobTitle: wo.jobTitle || '-',
    briefDescription: wo.briefWorkDescription || '-',
    createdDate: formatDateDisplay(wo.createdAt),
    completedDate: formatDateDisplay(wo.dateCompleted),
    performedBy: wo.performedBy || wo.assignedTo || '-',
    totalHours: wo.totalTimeHours ? parseFloat(wo.totalTimeHours).toFixed(1) : '0',
    manhours: wo.manhours ? parseFloat(wo.manhours).toFixed(1) : '0',
    department: wo.department || '-'
  }));

  // Calculate metadata
  const totalManhours = unplannedBreakdownJobs.reduce((sum, wo) => {
    return sum + (parseFloat(wo.manhours || '0') || 0);
  }, 0);

  const totalHours = unplannedBreakdownJobs.reduce((sum, wo) => {
    return sum + (parseFloat(wo.totalTimeHours || '0') || 0);
  }, 0);

  const avgTimeTaken = unplannedBreakdownJobs.length > 0
    ? (totalHours / unplannedBreakdownJobs.length).toFixed(2)
    : '0';

  // Create Excel workbook
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Unplanned Breakdown Jobs');

  // Define columns (11 columns as specified)
  const columns = [
    { header: 'S.No', key: 'sNo', width: 8 },
    { header: 'WO Number', key: 'workOrderNo', width: 18 },
    { header: 'Comp. Code', key: 'componentCode', width: 15 },
    { header: 'Component Name', key: 'componentName', width: 30 },
    { header: 'Job Title', key: 'jobTitle', width: 25 },
    { header: 'Description', key: 'briefDescription', width: 35 },
    { header: 'Created Date', key: 'createdDate', width: 14 },
    { header: 'Completed Date', key: 'completedDate', width: 14 },
    { header: 'Performed By', key: 'performedBy', width: 18 },
    { header: 'Hours', key: 'totalHours', width: 10 },
    { header: 'Manhours', key: 'manhours', width: 12 }
  ];

  worksheet.columns = columns;
  const lastColLetter = getLastColumnLetter(columns.length);

  // Apply standard header using helper from excelReportStyles
  applyStandardHeader(
    worksheet,
    'UNPLANNED/BREAKDOWN JOBS REPORT',
    `Analysis of breakdown maintenance and unplanned work (${startDate} to ${endDate})`,
    vesselName,
    reportData.length,
    lastColLetter,
    `${startDate} to ${endDate}`
  );

  // Apply table headers at row 7
  applyStandardTableHeader(worksheet, columns, 7);

  // Data rows
  reportData.forEach((row, index) => {
    const dataRow = worksheet.getRow(8 + index);
    const rowData = [
      row.sNo,
      row.workOrderNo,
      row.componentCode,
      row.componentName,
      row.jobTitle,
      row.briefDescription,
      row.createdDate,
      row.completedDate,
      row.performedBy,
      row.totalHours,
      row.manhours
    ];

    rowData.forEach((value, colIdx) => {
      dataRow.getCell(colIdx + 1).value = value;
    });

    // Alternating row colors
    const fillColor = index % 2 === 0 ? COLORS.bgWhite : COLORS.bgLight;

    dataRow.eachCell((cell: any, colNumber: number) => {
      if (colNumber <= columns.length) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillColor } };
        cell.border = {
          top: { style: 'thin', color: { argb: COLORS.border } },
          left: { style: 'thin', color: { argb: COLORS.border } },
          bottom: { style: 'thin', color: { argb: COLORS.border } },
          right: { style: 'thin', color: { argb: COLORS.border } }
        };
      }
    });
  });

  // Apply auto-filter
  worksheet.autoFilter = {
    from: { row: 7, column: 1 },
    to: { row: 7 + reportData.length, column: columns.length }
  };

  // Apply standard page setup
  applyStandardPageSetup(worksheet, 7, columns.length, 7 + reportData.length, vesselName);

  // Generate buffer and send
  const buffer = await workbook.xlsx.writeBuffer();
  const dateStr = new Date().toISOString().split('T')[0].replace(/-/g, '');
  const filename = `Unplanned_Breakdown_Jobs_${vesselName.replace(/[^a-z0-9]/gi, '_')}_${dateStr}.xlsx`;

  return { buffer: Buffer.from(buffer as ArrayBuffer), filename };
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL COMPONENTS LIST
// ═══════════════════════════════════════════════════════════════

export async function getCriticalComponentsList(
  vesselId: string,
  category: string | undefined,
  classItemFilter: string | undefined,
  format: string,
  vesselIds?: string[],
) {
  const allVessels = await repo.getVessels();
  const vesselMap = new Map(allVessels.map((v: any) => [v.id, v.name || v.id]));
  let allComponents: any[] = [];
  if (vesselId === 'all') {
    const scopedVessels = vesselIds?.length ? allVessels.filter((v: any) => vesselIds.includes(v.id)) : allVessels;
    for (const v of scopedVessels) {
      allComponents = allComponents.concat(await repo.getComponents(v.id));
    }
  } else {
    allComponents = await repo.getComponents(vesselId);
  }

  let filteredComponents = allComponents.filter((c: any) => c.critical === true);

  if (category) {
    filteredComponents = filteredComponents.filter((c: any) => c.category === category);
  }

  if (classItemFilter === 'class') {
    filteredComponents = filteredComponents.filter((c: any) => c.classItem === true);
  } else if (classItemFilter === 'non-class') {
    filteredComponents = filteredComponents.filter((c: any) => c.classItem === false);
  }

  const data = filteredComponents.map((c: any, i: number) => {
    const parent = allComponents.find((p: any) => p.id === c.parentId);
    return {
      sno: i + 1,
      componentId: c.cuuid || c.id,
      vesselName: vesselMap.get(c.vesselId || '') || '-',
      componentCode: c.componentCode || '-',
      componentName: c.name || '-',
      parentCode: parent?.componentCode || '-',
      parentName: parent?.name || '-',
      category: c.category || '-',
      location: c.location || '-',
      maker: c.maker || '-',
      model: c.model || '-',
      serialNo: c.serialNo || '-',
      installationDate: c.installationDate || '-',
      classItem: c.classItem ? 'Yes' : 'No',
      conditionBased: c.conditionBased ? 'Yes' : 'No',
      isActive: c.isActive !== false ? 'Yes' : 'No'
    };
  });

  const classItemCount = filteredComponents.filter(c => c.classItem === true).length;
  const nonClassCount = filteredComponents.filter(c => c.classItem !== true).length;
  const activeCount = filteredComponents.filter(c => c.isActive !== false).length;
  const inactiveCount = filteredComponents.filter(c => c.isActive === false).length;

  const byCategory: Record<string, number> = {};
  filteredComponents.forEach(c => {
    const cat = c.category || 'Uncategorized';
    byCategory[cat] = (byCategory[cat] || 0) + 1;
  });

  if (format === 'excel') {
    const columns: ColumnDef[] = [
      { key: 'sno', header: 'S.No', width: 6, type: 'number', align: 'center' },
      { key: 'componentCode', header: 'Component Code', width: 18, type: 'text' },
      { key: 'componentName', header: 'Component Name', width: 35, type: 'text' },
      { key: 'parentCode', header: 'Parent Code', width: 18, type: 'text' },
      { key: 'parentName', header: 'Parent Name', width: 30, type: 'text' },
      { key: 'category', header: 'Category', width: 25, type: 'text' },
      { key: 'location', header: 'Location', width: 20, type: 'text' },
      { key: 'maker', header: 'Maker', width: 20, type: 'text' },
      { key: 'model', header: 'Model', width: 20, type: 'text' },
      { key: 'serialNo', header: 'Serial No', width: 18, type: 'text' },
      { key: 'installationDate', header: 'Installation Date', width: 16, type: 'text' },
      { key: 'classItem', header: 'Class Item', width: 12, type: 'text', align: 'center' },
      { key: 'conditionBased', header: 'Condition Based', width: 14, type: 'text', align: 'center' },
      { key: 'isActive', header: 'Active', width: 10, type: 'text', align: 'center' }
    ];

    const vesselName = vesselId !== 'all' ? (allVessels.find(v => v.id === vesselId)?.name || vesselId) : 'All Vessels';
    const lastCol = getLastColumnLetter(columns.length);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Critical Components');

    applyStandardHeader(ws, 'Critical Components Master List', `${data.length} critical components`, vesselName, data.length, lastCol);
    applyStandardTableHeader(ws, columns);
    applyStandardDataRows(ws, data, columns);

    const lastDataRow = 7 + data.length;
    applyStandardPageSetup(ws, 7, columns.length, lastDataRow, vesselName);

    const buffer = await wb.xlsx.writeBuffer();
    const filename = generateFilename('Critical_Components_List', vesselName);

    return {
      type: 'excel' as const,
      buffer: Buffer.from(buffer as ArrayBuffer),
      filename
    };
  }

  return {
    type: 'json' as const,
    components: data,
    summary: {
      total: filteredComponents.length,
      byCategory,
      classItems: classItemCount,
      nonClassItems: nonClassCount,
      activeCount,
      inactiveCount
    }
  };
}

// ═══════════════════════════════════════════════════════════════
// LSA/FFA MASTER LIST
// ═══════════════════════════════════════════════════════════════

export async function getLsaFfaMasterList(
  vesselId: string,
  equipmentType: string | undefined,
  format: string,
  vesselIds?: string[],
  departmentKeys: string[] = ['LSA', 'FFA'],
  departmentLabel = 'LSA/FFA',
  filenamePrefix = 'LSA_FFA',
  includeVesselColumnWhenAll = false,
  worksheetName = 'LSA-FFA Equipment',
) {
  const allVessels = await repo.getVessels();
  let allComponents: any[] = [];
  if (vesselId === 'all') {
    const vessels = vesselIds?.length ? allVessels.filter(v => vesselIds.includes(v.id)) : allVessels;
    for (const v of vessels) {
      allComponents = allComponents.concat(await repo.getComponents(v.id));
    }
  } else {
    allComponents = await repo.getComponents(vesselId);
  }

  const getEffectiveDept = (c: any) => c.eqptSystemDept || c.deptCategory || c.department || '';

  let filteredComponents = allComponents.filter((c: any) => {
    const dept = getEffectiveDept(c);
    return departmentKeys.includes(dept);
  });

  if (equipmentType && equipmentType !== 'all') {
    filteredComponents = filteredComponents.filter((c: any) => getEffectiveDept(c) === equipmentType);
  }

  const data = filteredComponents.map((c: any, i: number) => ({
    sno: i + 1,
    componentId: c.cuuid || c.id,
    componentCode: c.componentCode || '-',
    componentName: c.name || '-',
    equipmentType: getEffectiveDept(c) || '-',
    location: c.location || '-',
    maker: c.maker || '-',
    model: c.model || '-',
    serialNo: c.serialNo || '-',
    installationDate: c.installationDate || '-',
    critical: c.critical ? 'Yes' : 'No',
    classItem: c.classItem ? 'Yes' : 'No',
    isActive: c.isActive !== false ? 'Yes' : 'No',
    vesselId: c.vesselId || '-',
    ...(includeVesselColumnWhenAll && vesselId === 'all'
      ? { vesselName: allVessels.find(v => v.id === c.vesselId)?.name || c.vesselId || '-' }
      : {}),
  }));

  const lsaCount = filteredComponents.filter(c => getEffectiveDept(c) === 'LSA').length;
  const ffaCount = filteredComponents.filter(c => getEffectiveDept(c) === 'FFA').length;
  const environmentalCount = filteredComponents.filter(c => getEffectiveDept(c) === 'Environmental').length;
  const activeCount = filteredComponents.filter(c => c.isActive !== false).length;
  const inactiveCount = filteredComponents.filter(c => c.isActive === false).length;

  if (format === 'excel') {
    const columns: ColumnDef[] = [
      { key: 'sno', header: 'S.No', width: 6, type: 'number', align: 'center' },
      { key: 'componentCode', header: 'Component Code', width: 20, type: 'text' },
      { key: 'componentName', header: 'Component Name', width: 40, type: 'text' },
      { key: 'equipmentType', header: 'Equipment Type', width: 16, type: 'text', align: 'center' },
      { key: 'location', header: 'Location', width: 20, type: 'text' },
      { key: 'maker', header: 'Maker', width: 20, type: 'text' },
      { key: 'model', header: 'Model', width: 20, type: 'text' },
      { key: 'serialNo', header: 'Serial No', width: 18, type: 'text' },
      { key: 'installationDate', header: 'Installation Date', width: 16, type: 'text' },
      { key: 'critical', header: 'Criticality', width: 12, type: 'text', align: 'center' },
      { key: 'classItem', header: 'Class Item', width: 12, type: 'text', align: 'center' },
      { key: 'isActive', header: 'Active', width: 10, type: 'text', align: 'center' }
    ];
    if (includeVesselColumnWhenAll && vesselId === 'all') {
      columns.splice(1, 0, { key: 'vesselName', header: 'Vessel', width: 22, type: 'text' });
    }

    const vesselName = vesselId !== 'all' ? (allVessels.find(v => v.id === vesselId)?.name || vesselId) : 'All Vessels';
    const lastCol = getLastColumnLetter(columns.length);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(worksheetName.slice(0, 31));

    const subtitle = departmentKeys.length === 1
      ? `${data.length} components (${departmentLabel}: ${data.length})`
      : `${data.length} components (LSA: ${lsaCount}, FFA: ${ffaCount})`;
    applyStandardHeader(ws, `${departmentLabel} Equipment Master List`, subtitle, vesselName, data.length, lastCol);
    applyStandardTableHeader(ws, columns);
    applyStandardDataRows(ws, data, columns);

    const lastDataRow = 7 + data.length;
    applyStandardPageSetup(ws, 7, columns.length, lastDataRow, vesselName);

    const buffer = await wb.xlsx.writeBuffer();
    const filename = generateFilename(`${filenamePrefix}_Equipment_Master_List`, vesselName);

    return {
      type: 'excel' as const,
      buffer: Buffer.from(buffer as ArrayBuffer),
      filename
    };
  }

  return {
    type: 'json' as const,
    components: data,
    summary: {
      total: filteredComponents.length,
      lsaCount,
      ffaCount,
      ...(departmentKeys.length === 1 && departmentKeys[0] === 'Environmental' ? { environmentalCount } : {}),
      activeCount,
      inactiveCount
    }
  };
}

// ═══════════════════════════════════════════════════════════════
// LSA/FFA MAINTENANCE SCHEDULE
// ═══════════════════════════════════════════════════════════════

export async function getLsaFfaMaintenanceSchedule(
  vesselId: string,
  statusFilter: string | undefined,
  equipmentType: string | undefined,
  format: string,
  startDate?: string,
  endDate?: string,
  vesselIds?: string[],
  departmentKeys: string[] = ['LSA', 'FFA'],
  departmentLabel = 'LSA/FFA',
  filenamePrefix = 'LSA_FFA',
  worksheetName = 'LSA-FFA Maintenance Schedule',
  reportTitle = 'LSA/FFA Maintenance Schedule & Status',
) {
  const allVessels = await repo.getVessels();
  const scopedVessels = vesselId === 'all' && vesselIds?.length
    ? allVessels.filter(v => vesselIds.includes(v.id))
    : allVessels;
  let allComponents: any[] = [];
  if (vesselId === 'all') {
    for (const v of scopedVessels) {
      allComponents = allComponents.concat(await repo.getComponents(v.id));
    }
  } else {
    allComponents = await repo.getComponents(vesselId);
  }

  const getEffectiveDept = (c: any) => c.eqptSystemDept || c.deptCategory || c.department || '';

  let lsaFfaComponents = allComponents.filter((c: any) => {
    const dept = getEffectiveDept(c);
    return departmentKeys.includes(dept);
  });

  if (equipmentType && equipmentType !== 'all') {
    lsaFfaComponents = lsaFfaComponents.filter((c: any) => getEffectiveDept(c) === equipmentType);
  }

  // Build lookup: componentCode → component (WOs are vessel-scoped so code lookup is safe)
  const lsaFfaCompByCode = new Map<string, any>();
  for (const comp of lsaFfaComponents) {
    if (comp.componentCode && !lsaFfaCompByCode.has(comp.componentCode)) {
      lsaFfaCompByCode.set(comp.componentCode, comp);
    }
  }

  const lsaVesselMap = new Map(allVessels.map(v => [v.id, v.name || v.id]));

  // Fetch jobs — used only for jobNo (job code) lookup via wo.jobId
  let allJobs: any[] = [];
  if (vesselId === 'all') {
    for (const v of scopedVessels) {
      const vJobs = await repo.getJobs(v.id);
      allJobs = allJobs.concat(vJobs);
    }
  } else {
    allJobs = await repo.getJobs(vesselId);
  }
  const jobMap = new Map(allJobs.map((j: any) => [j.juuid, j]));

  // Fetch all work orders — primary data source
  let allWorkOrders: any[] = [];
  if (vesselId === 'all') {
    for (const v of scopedVessels) {
      const wos = await getWorkOrdersComputed(v.id);
      allWorkOrders = allWorkOrders.concat(wos);
    }
  } else {
    allWorkOrders = await getWorkOrdersComputed(vesselId);
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const formatDateStr = (d: string | null | undefined) => {
    if (!d) return '-';
    try {
      const date = new Date(d);
      if (isNaN(date.getTime())) return d;
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return `${date.getDate().toString().padStart(2,'0')}-${months[date.getMonth()]}-${date.getFullYear()}`;
    } catch { return d; }
  };

  const scheduleItems: any[] = [];

  for (const wo of allWorkOrders) {
    if (!wo.componentCode) continue;

    const comp = lsaFfaCompByCode.get(wo.componentCode);
    if (!comp) continue;

    // Optional job lookup for job code only
    const job = wo.jobId ? jobMap.get(wo.jobId) : undefined;

    const dueDateStr = wo.dueDate;
    let daysUntilDue: number | null = null;

    if (dueDateStr) {
      try {
        const dueDate = new Date(dueDateStr);
        if (!isNaN(dueDate.getTime())) {
          dueDate.setHours(0, 0, 0, 0);
          daysUntilDue = Math.ceil((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        }
      } catch { /* ignore */ }
    }

    const freq = wo.frequencyValue ? `${wo.frequencyValue} ${wo.frequencyUnit || ''}`.trim() : '-';

    scheduleItems.push({
      wouuid: wo.wouuid,
      workOrderId: wo.wouuid,
      componentCode: wo.componentCode || '-',
      componentName: wo.component || comp.name || '-',
      equipmentType: getEffectiveDept(comp) || '-',
      location: comp.location || '-',
      jobCode: job?.jobNo || '-',
      jobTitle: wo.jobTitle || '-',
      taskType: wo.taskType || wo.maintenanceType || '-',
      maintenanceBasis: wo.maintenanceBasis || '-',
      frequency: freq,
      nextDueDate: formatDateStr(dueDateStr),
      daysUntilDue: daysUntilDue !== null ? daysUntilDue : '-',
      status: wo.status || 'Active',
      lastDoneDate: formatDateStr(wo.dateCompleted),
      lastWONumber: wo.workOrderNo || '-',
      assignedTo: wo.assignedTo || '-',
      vesselId: wo.vesselId,
      vesselName: lsaVesselMap.get(wo.vesselId || '') || '-',
    });
  }

  if (startDate || endDate) {
    const startD = startDate ? new Date(startDate) : null;
    const endD = endDate ? new Date(endDate) : null;
    if (endD) endD.setHours(23, 59, 59, 999);
    const dateFiltered = scheduleItems.filter(item => {
      const rawDate = item.nextDueDate;
      if (!rawDate || rawDate === '-') return false;
      const d = new Date(rawDate);
      if (isNaN(d.getTime())) return false;
      if (startD && d < startD) return false;
      if (endD && d > endD) return false;
      return true;
    });
    scheduleItems.length = 0;
    scheduleItems.push(...dateFiltered);
  }

  if (statusFilter && statusFilter !== 'all') {
    const statusMap: Record<string, string[]> = {
      'overdue':          ['Overdue'],
      'due':              ['Due', 'Due (Grace P)'],
      'active':           ['Active'],
      'completed':        ['Completed'],
      'pending-approval': ['Pending Approval'],
      'postponed':        ['Postponed'],
    };
    const filterValues = statusMap[statusFilter];
    if (filterValues) {
      const filtered = scheduleItems.filter(item => filterValues.includes(item.status));
      scheduleItems.length = 0;
      scheduleItems.push(...filtered);
    }
  }

  scheduleItems.sort((a, b) => {
    const dateA = a.nextDueDate !== '-' ? new Date(a.nextDueDate).getTime() : Infinity;
    const dateB = b.nextDueDate !== '-' ? new Date(b.nextDueDate).getTime() : Infinity;
    if (dateA !== dateB) return dateA - dateB;
    return (a.componentCode || '').localeCompare(b.componentCode || '');
  });

  scheduleItems.forEach((item, i) => { item.sno = i + 1; });

  const overdueCount = scheduleItems.filter(i => i.status === 'Overdue').length;
  const dueCount = scheduleItems.filter(i => i.status === 'Due' || i.status === 'Due (Grace P)').length;
  const activeCount = scheduleItems.filter(i => i.status === 'Active').length;
  const completedCount = scheduleItems.filter(i => i.status === 'Completed').length;
  const numericDays = scheduleItems.filter(i => typeof i.daysUntilDue === 'number').map(i => i.daysUntilDue as number);
  const avgDaysUntilDue = numericDays.length > 0 ? Math.round(numericDays.reduce((a: number, b: number) => a + b, 0) / numericDays.length) : 0;

  if (format === 'excel') {
    const columns: ColumnDef[] = [
      { key: 'sno', header: 'S.No', width: 6, type: 'number', align: 'center' },
      { key: 'componentCode', header: 'Comp Code', width: 16, type: 'text' },
      { key: 'componentName', header: 'Component Name', width: 30, type: 'text' },
      { key: 'equipmentType', header: 'Equipment Type', width: 14, type: 'text', align: 'center' },
      { key: 'location', header: 'Location', width: 18, type: 'text' },
      { key: 'jobCode', header: 'Job Code', width: 16, type: 'text' },
      { key: 'jobTitle', header: 'Job Title', width: 35, type: 'text' },
      { key: 'taskType', header: 'Task Type', width: 16, type: 'text' },
      { key: 'maintenanceBasis', header: 'Basis', width: 14, type: 'text' },
      { key: 'frequency', header: 'Frequency', width: 14, type: 'text' },
      { key: 'nextDueDate', header: 'Due Date', width: 16, type: 'text' },
      { key: 'daysUntilDue', header: 'Days Until Due', width: 14, type: 'number', align: 'center' },
      { key: 'status', header: 'Status', width: 16, type: 'text', align: 'center' },
      { key: 'lastDoneDate', header: 'Completed Date', width: 16, type: 'text' },
      { key: 'lastWONumber', header: 'WO Number', width: 22, type: 'text' },
      { key: 'assignedTo', header: 'Assigned To', width: 16, type: 'text' },
    ];

    const conditionalStyles: ConditionalStyle[] = [
      {
        condition: (row: any) => row.status === 'Overdue',
        style: 'danger'
      },
      {
        condition: (row: any) => row.status === 'Due' || row.status === 'Due (Grace P)',
        style: 'warning'
      }
    ];

    const vesselName = vesselId !== 'all' ? (allVessels.find(v => v.id === vesselId)?.name || vesselId) : 'All Vessels';
    const lastCol = getLastColumnLetter(columns.length);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(worksheetName.slice(0, 31));

    applyStandardHeader(ws, reportTitle, `${scheduleItems.length} work orders`, vesselName, scheduleItems.length, lastCol);
    applyStandardTableHeader(ws, columns);
    applyStandardDataRows(ws, scheduleItems, columns, 8, conditionalStyles);

    const lastDataRow = 7 + scheduleItems.length;
    applyStandardPageSetup(ws, 7, columns.length, lastDataRow, vesselName);

    const buffer = await wb.xlsx.writeBuffer();
    const filename = generateFilename(`${filenamePrefix}_Maintenance_Schedule`, vesselName);

    return {
      type: 'excel' as const,
      buffer: Buffer.from(buffer as ArrayBuffer),
      filename
    };
  }

  return {
    type: 'json' as const,
    scheduleItems,
    summary: {
      total: scheduleItems.length,
      overdue: overdueCount,
      due: dueCount,
      active: activeCount,
      completed: completedCount,
      avgDaysUntilDue
    }
  };
}

export async function getEnvironmentalEquipmentMasterList(
  vesselId: string,
  format: string,
  vesselIds?: string[],
) {
  return getLsaFfaMasterList(vesselId, undefined, format, vesselIds, ['Environmental'], 'Environmental', 'Environmental', true, 'Environmental Equipment');
}

export async function getEnvironmentalEquipmentMaintenanceSchedule(
  vesselId: string,
  statusFilter: string | undefined,
  format: string,
  startDate?: string,
  endDate?: string,
  vesselIds?: string[],
) {
  return getLsaFfaMaintenanceSchedule(
    vesselId,
    statusFilter,
    undefined,
    format,
    startDate,
    endDate,
    vesselIds,
    ['Environmental'],
    'Environmental',
    'Environmental',
    'Environmental Maint Schedule',
    'Environmental Equipment Maintenance Schedule & Status',
  );
}

// ═══════════════════════════════════════════════════════════════
// CRITICAL EQUIPMENT SCHEDULE
// ═══════════════════════════════════════════════════════════════

export async function getCriticalEquipmentSchedule(
  vesselId: string,
  statusFilter: string | undefined,
  category: string | undefined,
  format: string,
  startDate?: string,
  endDate?: string,
  vesselIds?: string[],
) {
  const allVessels = await repo.getVessels();
  const scopedVessels = vesselId === 'all' && vesselIds?.length
    ? allVessels.filter(v => vesselIds.includes(v.id))
    : allVessels;

  let allComponents: any[] = [];
  if (vesselId === 'all') {
    for (const v of scopedVessels) {
      allComponents = allComponents.concat(await repo.getComponents(v.id));
    }
  } else {
    allComponents = await repo.getComponents(vesselId);
  }

  let criticalComponents = allComponents.filter((c: any) => c.critical === true);
  if (category) {
    criticalComponents = criticalComponents.filter((c: any) => c.category === category);
  }

  // Build lookup: componentCode → component (WOs are vessel-scoped so code lookup is safe)
  const criticalCompByCode = new Map<string, any>();
  for (const comp of criticalComponents) {
    if (comp.componentCode && !criticalCompByCode.has(comp.componentCode)) {
      criticalCompByCode.set(comp.componentCode, comp);
    }
  }

  // Fetch jobs — used only for jobNo (job code) lookup via wo.jobId
  let allJobs: any[] = [];
  if (vesselId === 'all') {
    for (const v of scopedVessels) {
      const vJobs = await repo.getJobs(v.id);
      allJobs = allJobs.concat(vJobs);
    }
  } else {
    allJobs = await repo.getJobs(vesselId);
  }
  const jobMap = new Map(allJobs.map((j: any) => [j.juuid, j]));

  // Fetch all work orders — primary data source
  let allWorkOrders: any[] = [];
  if (vesselId === 'all') {
    for (const v of scopedVessels) {
      const wos = await getWorkOrdersComputed(v.id);
      allWorkOrders = allWorkOrders.concat(wos);
    }
  } else {
    allWorkOrders = await getWorkOrdersComputed(vesselId);
  }

  const vesselMap = new Map(allVessels.map(v => [v.id, v.name || v.id]));

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const formatDateStr = (d: string | null | undefined) => {
    if (!d) return '-';
    try {
      const date = new Date(d);
      if (isNaN(date.getTime())) return d;
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return `${date.getDate().toString().padStart(2,'0')}-${months[date.getMonth()]}-${date.getFullYear()}`;
    } catch { return d; }
  };

  const scheduleItems: any[] = [];

  for (const wo of allWorkOrders) {
    if (!wo.componentCode) continue;

    const comp = criticalCompByCode.get(wo.componentCode);
    if (!comp) continue;

    // Optional job lookup for job code only
    const job = wo.jobId ? jobMap.get(wo.jobId) : undefined;

    const dueDateStr = wo.dueDate;
    let daysUntilDue: number | null = null;

    if (dueDateStr) {
      try {
        const dueDate = new Date(dueDateStr);
        if (!isNaN(dueDate.getTime())) {
          dueDate.setHours(0, 0, 0, 0);
          daysUntilDue = Math.ceil((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        }
      } catch { /* ignore */ }
    }

    const freq = wo.frequencyValue ? `${wo.frequencyValue} ${wo.frequencyUnit || ''}`.trim() : '-';

    scheduleItems.push({
      wouuid: wo.wouuid,
      workOrderId: wo.wouuid,
      componentCode: wo.componentCode || '-',
      componentName: wo.component || comp.name || '-',
      location: comp.location || '-',
      jobCode: job?.jobNo || '-',
      jobTitle: wo.jobTitle || '-',
      taskType: wo.taskType || wo.maintenanceType || '-',
      maintenanceBasis: wo.maintenanceBasis || '-',
      frequency: freq,
      nextDueDate: formatDateStr(dueDateStr),
      daysUntilDue: daysUntilDue !== null ? daysUntilDue : '-',
      status: wo.status || 'Active',
      lastDoneDate: formatDateStr(wo.dateCompleted),
      lastWONumber: wo.workOrderNo || '-',
      assignedTo: wo.assignedTo || '-',
      vesselId: wo.vesselId,
      vesselName: vesselMap.get(wo.vesselId || '') || '-',
    });
  }

  if (startDate || endDate) {
    const startD = startDate ? new Date(startDate) : null;
    const endD = endDate ? new Date(endDate) : null;
    if (endD) endD.setHours(23, 59, 59, 999);
    const dateFiltered = scheduleItems.filter(item => {
      const rawDate = item.nextDueDate;
      if (!rawDate || rawDate === '-') return false;
      const d = new Date(rawDate);
      if (isNaN(d.getTime())) return false;
      if (startD && d < startD) return false;
      if (endD && d > endD) return false;
      return true;
    });
    scheduleItems.length = 0;
    scheduleItems.push(...dateFiltered);
  }

  if (statusFilter && statusFilter !== 'all') {
    const statusMap: Record<string, string[]> = {
      'overdue':          ['Overdue'],
      'due':              ['Due', 'Due (Grace P)'],
      'active':           ['Active'],
      'completed':        ['Completed'],
      'pending-approval': ['Pending Approval'],
      'postponed':        ['Postponed'],
    };
    const filterValues = statusMap[statusFilter];
    if (filterValues) {
      const filtered = scheduleItems.filter(item => filterValues.includes(item.status));
      scheduleItems.length = 0;
      scheduleItems.push(...filtered);
    }
  }

  scheduleItems.sort((a, b) => {
    const dateA = a.nextDueDate !== '-' ? new Date(a.nextDueDate).getTime() : Infinity;
    const dateB = b.nextDueDate !== '-' ? new Date(b.nextDueDate).getTime() : Infinity;
    if (dateA !== dateB) return dateA - dateB;
    return (a.componentCode || '').localeCompare(b.componentCode || '');
  });

  scheduleItems.forEach((item, i) => { item.sno = i + 1; });

  const overdueCount = scheduleItems.filter(i => i.status === 'Overdue').length;
  const dueCount = scheduleItems.filter(i => i.status === 'Due' || i.status === 'Due (Grace P)').length;
  const activeCount = scheduleItems.filter(i => i.status === 'Active').length;
  const completedCount = scheduleItems.filter(i => i.status === 'Completed').length;
  const numericDays = scheduleItems.filter(i => typeof i.daysUntilDue === 'number').map(i => i.daysUntilDue as number);
  const avgDaysUntilDue = numericDays.length > 0 ? Math.round(numericDays.reduce((a: number, b: number) => a + b, 0) / numericDays.length) : 0;

  if (format === 'excel') {
    const columns: ColumnDef[] = [
      { key: 'sno', header: 'S.No', width: 6, type: 'number', align: 'center' },
      { key: 'componentCode', header: 'Comp Code', width: 16, type: 'text' },
      { key: 'componentName', header: 'Component Name', width: 30, type: 'text' },
      { key: 'location', header: 'Location', width: 18, type: 'text' },
      { key: 'jobCode', header: 'Job Code', width: 16, type: 'text' },
      { key: 'jobTitle', header: 'Job Title', width: 35, type: 'text' },
      { key: 'taskType', header: 'Task Type', width: 16, type: 'text' },
      { key: 'maintenanceBasis', header: 'Maint. Basis', width: 14, type: 'text' },
      { key: 'frequency', header: 'Frequency', width: 14, type: 'text' },
      { key: 'nextDueDate', header: 'Due Date', width: 16, type: 'text' },
      { key: 'daysUntilDue', header: 'Days Until Due', width: 14, type: 'number', align: 'center' },
      { key: 'status', header: 'Status', width: 16, type: 'text', align: 'center' },
      { key: 'lastDoneDate', header: 'Completed Date', width: 16, type: 'text' },
      { key: 'lastWONumber', header: 'WO Number', width: 22, type: 'text' },
      { key: 'assignedTo', header: 'Assigned To', width: 16, type: 'text' },
    ];

    const conditionalStyles: ConditionalStyle[] = [
      {
        condition: (row: any) => row.status === 'Overdue',
        style: 'danger'
      },
      {
        condition: (row: any) => row.status === 'Due' || row.status === 'Due (Grace P)',
        style: 'warning'
      }
    ];

    const vesselName = vesselId !== 'all' ? (allVessels.find(v => v.id === vesselId)?.name || vesselId) : 'All Vessels';
    const lastCol = getLastColumnLetter(columns.length);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Critical Equipment Schedule');

    applyStandardHeader(ws, 'Critical Equipment Maintenance Schedule', `${scheduleItems.length} work orders`, vesselName, scheduleItems.length, lastCol);
    applyStandardTableHeader(ws, columns);
    applyStandardDataRows(ws, scheduleItems, columns, 8, conditionalStyles);

    const lastDataRow = 7 + scheduleItems.length;
    applyStandardPageSetup(ws, 7, columns.length, lastDataRow, vesselName);

    const buffer = await wb.xlsx.writeBuffer();
    const filename = generateFilename('Critical_Equipment_Schedule', vesselName);

    return {
      type: 'excel' as const,
      buffer: Buffer.from(buffer as ArrayBuffer),
      filename
    };
  }

  return {
    type: 'json' as const,
    scheduleItems,
    summary: {
      total: scheduleItems.length,
      overdue: overdueCount,
      due: dueCount,
      active: activeCount,
      completed: completedCount,
      avgDaysUntilDue
    }
  };
}


// ═══════════════════════════════════════════════════════════════
// CLASS ITEMS — Helpers
// ═══════════════════════════════════════════════════════════════

const _ciMonthIdx: Record<string, number> = { Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11 };
function _ciParseDate(s: string | null | undefined): number {
  if (!s || s === '-') return Number.POSITIVE_INFINITY;
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s.trim());
  if (m) {
    const mo = _ciMonthIdx[m[2].slice(0,1).toUpperCase() + m[2].slice(1).toLowerCase()];
    if (mo !== undefined) return new Date(parseInt(m[3]), mo, parseInt(m[1])).getTime();
  }
  const t = Date.parse(s);
  return isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

// ═══════════════════════════════════════════════════════════════
// CLASS ITEMS MASTER LIST  (component-level, class_item = true)
// ═══════════════════════════════════════════════════════════════

export async function getClassItemsMasterList(
  vesselId: string,
  componentSearch: string | undefined,
  departmentFilter: string | undefined,
  format: string,
  vesselIds?: string[],
) {
  const { getDb } = await import('../../../db');
  const { componentClassRegulatory } = await import('@shared/schema');
  const { inArray } = await import('drizzle-orm');

  const allVessels = await repo.getVessels();
  const scopedVessels = vesselId === 'all' && vesselIds?.length
    ? allVessels.filter(v => vesselIds.includes(v.id))
    : (vesselId === 'all' ? allVessels : allVessels.filter(v => v.id === vesselId));
  const vesselNameMap = new Map(allVessels.map(v => [v.id, v.name || v.id]));

  let allComponents: any[] = [];
  for (const v of scopedVessels) {
    allComponents = allComponents.concat(await repo.getComponents(v.id));
  }

  const compSearchQ = (componentSearch || '').toLowerCase().trim();
  const deptQ = (departmentFilter || '').toLowerCase().trim();

  const classComps = allComponents.filter(c => {
    if (c.isDeleted === true) return false;
    if (!(c.classItem === true || c.classItem === 'true')) return false;
    if (compSearchQ) {
      const cn = (c.name || '').toLowerCase();
      const cc = (c.componentCode || '').toLowerCase();
      if (!cn.includes(compSearchQ) && !cc.includes(compSearchQ)) return false;
    }
    if (deptQ && deptQ !== 'all') {
      const d = ((c.eqptSystemDept || c.deptCategory || c.department || '') as string).toLowerCase();
      if (d !== deptQ) return false;
    }
    return true;
  });

  let classRegRows: any[] = [];
  if (classComps.length > 0) {
    const db = await getDb();
    classRegRows = await db.select().from(componentClassRegulatory)
      .where(inArray(componentClassRegulatory.componentId, classComps.map(c => c.cuuid)));
  }
  const regByComponent = new Map<string, any[]>();
  for (const cr of classRegRows) {
    if (cr.isDeleted === true) continue;
    const arr = regByComponent.get(cr.componentId) || [];
    arr.push(cr);
    regByComponent.set(cr.componentId, arr);
  }

  const rows: any[] = [];
  for (const comp of classComps) {
    const regs = regByComponent.get(comp.cuuid) || [];
    if (regs.length === 0) {
      rows.push(_ciMasterRow(comp, null, vesselNameMap));
    } else {
      for (const cr of regs) rows.push(_ciMasterRow(comp, cr, vesselNameMap));
    }
  }

  rows.sort((a, b) => _ciParseDate(a.nextSurveyDue) - _ciParseDate(b.nextSurveyDue));
  rows.forEach((r, i) => { r.sno = i + 1; });

  const isMultiVessel = scopedVessels.length > 1 || vesselId === 'all';

  if (format === 'excel') {
    const columns: ColumnDef[] = [
      { key: 'sno', header: 'Sr. No.', width: 6, type: 'number', align: 'center' },
      { key: 'componentCode', header: 'Component Code', width: 16, type: 'text' },
      { key: 'componentName', header: 'Component Name', width: 30, type: 'text' },
      { key: 'department', header: 'Department', width: 14, type: 'text' },
      { key: 'maker', header: 'Maker', width: 18, type: 'text' },
      { key: 'model', header: 'Model', width: 18, type: 'text' },
      { key: 'criticality', header: 'Criticality', width: 12, type: 'text', align: 'center' },
      { key: 'classificationSociety', header: 'Classification Society', width: 18, type: 'text' },
      { key: 'certificateNumber', header: 'Certificate No.', width: 18, type: 'text' },
      { key: 'surveyType', header: 'Survey Type', width: 16, type: 'text' },
      { key: 'lastClassSurvey', header: 'Last Class Survey', width: 16, type: 'text' },
      { key: 'nextSurveyDue', header: 'Next Class Survey Due', width: 18, type: 'text' },
      { key: 'classRequirements', header: 'Class Requirements', width: 24, type: 'text' },
      ...(isMultiVessel ? [{ key: 'vesselName', header: 'Vessel', width: 22, type: 'text' as const }] : []),
    ];

    const vesselName = vesselId !== 'all' ? (allVessels.find(v => v.id === vesselId)?.name || vesselId) : 'All Vessels';
    const lastCol = getLastColumnLetter(columns.length);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Class Items Master');
    applyStandardHeader(ws, 'Class Items Master List', `${rows.length} class items`, vesselName, rows.length, lastCol);
    applyStandardTableHeader(ws, columns);
    applyStandardDataRows(ws, rows, columns);
    const lastDataRow = 7 + rows.length;
    applyStandardPageSetup(ws, 7, columns.length, lastDataRow, vesselName);
    const buffer = await wb.xlsx.writeBuffer();
    return {
      type: 'excel' as const,
      buffer: Buffer.from(buffer as ArrayBuffer),
      filename: generateFilename('Class_Items_Master_List', vesselName),
    };
  }

  return {
    type: 'json' as const,
    rows,
    summary: {
      total: rows.length,
      components: classComps.length,
      withClassReg: rows.filter(r => r.classificationSociety !== '-').length,
      withoutClassReg: rows.filter(r => r.classificationSociety === '-').length,
    },
  };
}

function _ciMasterRow(comp: any, cr: any | null, vesselNameMap: Map<string, string>) {
  return {
    componentId: comp.cuuid || comp.id,
    componentCode: comp.componentCode || '-',
    componentName: comp.name || '-',
    department: comp.eqptSystemDept || comp.deptCategory || comp.department || '-',
    maker: comp.maker || '-',
    model: comp.model || '-',
    criticality: comp.critical === true ? 'Yes' : (comp.critical === false ? 'No' : (comp.criticality || '-')),
    classificationSociety: cr?.classificationSociety || '-',
    certificateNumber: cr?.certificateNumber || '-',
    surveyType: cr?.surveyType || '-',
    lastClassSurvey: cr?.lastClassSurvey || '-',
    nextSurveyDue: cr?.nextSurveyDue || '-',
    classRequirements: cr?.classRequirements || '-',
    vesselName: vesselNameMap.get(comp.vesselId || '') || '-',
    vesselId: comp.vesselId || '',
  };
}

// ═══════════════════════════════════════════════════════════════
// CLASS ITEMS JOBS STATUS  (job-level, class_related = Yes)
// ═══════════════════════════════════════════════════════════════

export async function getClassItemsJobsStatus(
  vesselId: string,
  jobSearch: string | undefined,
  departmentFilter: string | undefined,
  dateFrom: string | undefined,
  dateTo: string | undefined,
  format: string,
  vesselIds?: string[],
) {
  const allVessels = await repo.getVessels();
  const scopedVessels = vesselId === 'all' && vesselIds?.length
    ? allVessels.filter(v => vesselIds.includes(v.id))
    : (vesselId === 'all' ? allVessels : allVessels.filter(v => v.id === vesselId));
  const vesselNameMap = new Map(allVessels.map(v => [v.id, v.name || v.id]));

  let allComponents: any[] = [];
  let allJobs: any[] = [];
  let allWorkOrders: any[] = [];
  for (const v of scopedVessels) {
    allComponents = allComponents.concat(await repo.getComponents(v.id));
    allJobs = allJobs.concat(await repo.getJobs(v.id));
    allWorkOrders = allWorkOrders.concat(await getWorkOrdersComputed(v.id));
  }

  const isClassRelated = (val: any) => val === true || val === 'Yes' || val === 'true';

  // Job lookup map — for job code (jobNo) display only
  const jobMap = new Map<string, any>();
  for (const j of allJobs) {
    jobMap.set(j.juuid, j);
  }

  // Build component lookup by componentCode and a Set of class-item component codes
  const componentByCode = new Map<string, any>();
  const classCompCodes = new Set<string>();
  for (const c of allComponents) {
    if (c.isDeleted !== true && c.componentCode) {
      if (!componentByCode.has(c.componentCode)) {
        componentByCode.set(c.componentCode, c);
      }
      if (c.classItem === true) {
        classCompCodes.add(c.componentCode);
      }
    }
  }

  const jobSearchQ = (jobSearch || '').toLowerCase().trim();
  const deptQ = (departmentFilter || '').toLowerCase().trim();
  const dateFromTs = dateFrom ? Date.parse(dateFrom) : NaN;
  const dateToTs = dateTo ? Date.parse(dateTo) : NaN;

  const rows: any[] = [];

  const seenWoIds = new Set<string>();

  for (const wo of allWorkOrders) {
    // Inclusion: OR logic — WO-level flag (class_related = 'Yes') OR component flag (class_item = true)
    const woIsClass = isClassRelated(wo.classRelated);
    const compIsClass = wo.componentCode ? classCompCodes.has(wo.componentCode) : false;
    if (!woIsClass && !compIsClass) continue;

    // Deduplicate — WOs satisfying both conditions appear only once.
    // Use wouuid as primary key; fall back to workOrderNo if wouuid is absent.
    const dedupKey = wo.wouuid || wo.workOrderNo;
    if (dedupKey) {
      if (seenWoIds.has(dedupKey)) continue;
      seenWoIds.add(dedupKey);
    }

    const job = jobMap.get(wo.jobId);
    const comp = wo.componentCode ? componentByCode.get(wo.componentCode) : null;

    if (jobSearchQ) {
      const jc = (wo.workOrderNo || job?.jobNo || '').toLowerCase();
      const jt = (wo.jobTitle || job?.jobTitle || '').toLowerCase();
      if (!jc.includes(jobSearchQ) && !jt.includes(jobSearchQ)) continue;
    }
    if (deptQ && deptQ !== 'all') {
      const d = ((wo.department || comp?.eqptSystemDept || comp?.deptCategory || comp?.department || '') as string).toLowerCase();
      if (d !== deptQ) continue;
    }
    if (!isNaN(dateFromTs) || !isNaN(dateToTs)) {
      const dueTs = _ciParseDate(wo.dueDate);
      if (!isFinite(dueTs)) continue;
      if (!isNaN(dateFromTs) && dueTs < dateFromTs) continue;
      if (!isNaN(dateToTs) && dueTs > dateToTs) continue;
    }

    const freq = [wo.frequencyValue || job?.frequencyValue, wo.frequencyUnit || job?.frequencyUnit].filter(Boolean).join(' ');

    rows.push({
      wouuid: wo.wouuid,
      workOrderId: wo.wouuid,
      jobCode: job?.jobNo || '-',
      jobTitle: wo.jobTitle || job?.jobTitle || '-',
      componentCode: wo.componentCode || comp?.componentCode || '-',
      componentName: wo.component || comp?.name || '-',
      department: wo.department || comp?.eqptSystemDept || comp?.deptCategory || comp?.department || '-',
      taskType: wo.taskType || wo.maintenanceType || job?.maintenanceType || '-',
      maintenanceBasis: wo.maintenanceBasis || job?.maintenanceBasis || '-',
      frequency: freq || '-',
      assignedTo: wo.assignedTo || job?.assignedTo || '-',
      approver: wo.approver || job?.approver || '-',
      jobPriority: wo.jobPriority || job?.jobPriority || '-',
      criticality: comp?.critical === true ? 'Yes' : (comp?.critical === false ? 'No' : '-'),
      lastDoneDate: wo.dateCompleted || '-',
      lastDoneRH: wo.completedRunningHours || '-',
      nextDueDate: wo.dueDate || '-',
      nextDueRH: wo.dueRunningHours || '-',
      workOrderNo: wo.workOrderNo || '-',
      status: wo.status || 'Active',
      vesselName: vesselNameMap.get(wo.vesselId || comp?.vesselId || '') || '-',
      vesselId: wo.vesselId || comp?.vesselId || '',
    });
  }

  rows.sort((a, b) => _ciParseDate(a.nextDueDate) - _ciParseDate(b.nextDueDate));
  rows.forEach((r, i) => { r.sno = i + 1; });

  const isMultiVessel = scopedVessels.length > 1 || vesselId === 'all';

  const overdueCount = rows.filter(r => r.status === 'Overdue').length;
  const dueCount = rows.filter(r => r.status === 'Due' || r.status === 'Due (Grace P)').length;
  const activeCount = rows.filter(r => r.status === 'Active').length;
  const completedCount = rows.filter(r => r.status === 'Completed').length;

  if (format === 'excel') {
    const columns: ColumnDef[] = [
      { key: 'sno', header: 'Sr. No.', width: 6, type: 'number', align: 'center' },
      { key: 'workOrderNo', header: 'WO Number', width: 24, type: 'text' },
      { key: 'jobCode', header: 'Job Code', width: 16, type: 'text' },
      { key: 'jobTitle', header: 'Job Title', width: 32, type: 'text' },
      { key: 'componentCode', header: 'Component Code', width: 16, type: 'text' },
      { key: 'componentName', header: 'Component Name', width: 28, type: 'text' },
      { key: 'department', header: 'Department', width: 12, type: 'text' },
      { key: 'taskType', header: 'Task Type', width: 14, type: 'text' },
      { key: 'maintenanceBasis', header: 'Maintenance Basis', width: 14, type: 'text' },
      { key: 'frequency', header: 'Frequency', width: 12, type: 'text' },
      { key: 'assignedTo', header: 'Assigned To', width: 14, type: 'text' },
      { key: 'approver', header: 'Approver', width: 14, type: 'text' },
      { key: 'jobPriority', header: 'Job Priority', width: 12, type: 'text', align: 'center' },
      { key: 'criticality', header: 'Criticality', width: 12, type: 'text', align: 'center' },
      { key: 'lastDoneDate', header: 'Completed Date', width: 16, type: 'text' },
      { key: 'lastDoneRH', header: 'Completed RH', width: 14, type: 'text', align: 'right' },
      { key: 'nextDueDate', header: 'Due Date', width: 14, type: 'text' },
      { key: 'nextDueRH', header: 'Due RH', width: 12, type: 'text', align: 'right' },
      { key: 'status', header: 'Status', width: 16, type: 'text', align: 'center' },
      ...(isMultiVessel ? [{ key: 'vesselName', header: 'Vessel', width: 22, type: 'text' as const }] : []),
    ];

    const conditionalStyles: ConditionalStyle[] = [
      { condition: (row: any) => row.status === 'Overdue', style: 'danger' },
      { condition: (row: any) => row.status === 'Due' || row.status === 'Due (Grace P)', style: 'warning' },
    ];

    const vesselName = vesselId !== 'all' ? (allVessels.find(v => v.id === vesselId)?.name || vesselId) : 'All Vessels';
    const lastCol = getLastColumnLetter(columns.length);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Class Items Jobs');
    applyStandardHeader(ws, 'Class Items Jobs Status', `${rows.length} work orders`, vesselName, rows.length, lastCol);
    applyStandardTableHeader(ws, columns);
    applyStandardDataRows(ws, rows, columns, 8, conditionalStyles);
    const lastDataRow = 7 + rows.length;
    applyStandardPageSetup(ws, 7, columns.length, lastDataRow, vesselName);
    const buffer = await wb.xlsx.writeBuffer();
    return {
      type: 'excel' as const,
      buffer: Buffer.from(buffer as ArrayBuffer),
      filename: generateFilename('Class_Items_Jobs_Status', vesselName),
    };
  }

  return {
    type: 'json' as const,
    rows,
    summary: {
      total: rows.length,
      overdue: overdueCount,
      due: dueCount,
      active: activeCount,
      completed: completedCount,
    },
  };
}

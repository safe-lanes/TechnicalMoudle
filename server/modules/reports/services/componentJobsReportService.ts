import ExcelJS from 'exceljs';
import * as repo from '../repositories/reportRepository';
import { officeReviewerRuleLabel } from '@shared/officeReviewer';

export type ComponentJobsBasisFilter = 'all' | 'calendar' | 'rh' | 'dual' | 'critical';

export const COMPONENT_JOBS_BASIS_FILTERS: readonly ComponentJobsBasisFilter[] = [
  'all',
  'calendar',
  'rh',
  'dual',
  'critical',
] as const;

export type ComponentJobsEquipmentScope =
  | 'critical-equipment'
  | 'lsa-ffa'
  | 'environmental'
  | 'class-equipment';

export const COMPONENT_JOBS_EQUIPMENT_SCOPES: readonly ComponentJobsEquipmentScope[] = [
  'critical-equipment',
  'lsa-ffa',
  'environmental',
  'class-equipment',
] as const;

/**
 * Exact 30-column header specification from the Job Import Template
 * (server/modules/bulk-upload/services/templateService.ts -> generateJobsTemplate).
 */
export const JOB_IMPORT_TEMPLATE_COLUMNS = [
  { header: 'Job Code', key: 'jobCode', width: 18 },
  { header: 'Fleet Equipment Code', key: 'fleetEquipmentCode', width: 22 },
  { header: 'Fleet Equipment Name', key: 'fleetEquipmentName', width: 30 },
  { header: 'WO Title', key: 'woTitle', width: 35 },
  { header: 'Component Code', key: 'componentCode', width: 20 },
  { header: 'Component Name', key: 'componentName', width: 30 },
  { header: 'Maintenance Basis', key: 'maintenanceBasis', width: 18 },
  { header: 'Interval Value', key: 'intervalValue', width: 15 },
  { header: 'Unit', key: 'unit', width: 12 },
  { header: 'Interval Running Hours', key: 'intervalRunningHours', width: 22 },
  { header: 'Task Type', key: 'taskType', width: 20 },
  { header: 'Assigned To', key: 'assignedTo', width: 20 },
  { header: 'Approver', key: 'approver', width: 20 },
  { header: 'Job Priority', key: 'jobPriority', width: 15 },
  { header: 'Class Related', key: 'classRelated', width: 15 },
  { header: 'Last Done Date', key: 'lastDoneDate', width: 15 },
  { header: 'Last Done Hour', key: 'lastDoneHour', width: 18 },
  { header: 'Brief Work Description', key: 'briefWorkDescription', width: 50 },
  { header: 'Department', key: 'department', width: 20 },
  { header: 'Criticality', key: 'criticality', width: 15 },
  { header: 'Is Active', key: 'isActive', width: 12 },
  { header: 'Vessel Code', key: 'vesselCode', width: 15 },
  { header: 'Required Spare Parts', key: 'requiredSpareParts', width: 40 },
  { header: 'Required Tools', key: 'requiredTools', width: 40 },
  { header: 'PPE Requirements', key: 'ppeRequirements', width: 35 },
  { header: 'Permit Requirements', key: 'permitRequirements', width: 35 },
  { header: 'Other Safety Requirements', key: 'otherSafetyRequirements', width: 35 },
  { header: 'Job attachments', key: 'jobAttachments', width: 30 },
  { header: 'Office Reviewer', key: 'officeReviewer', width: 35 },
  { header: 'Office Reviewer Rule', key: 'officeReviewerRule', width: 22 },
  { header: 'Deactivation Permit Required', key: 'deactivationPermitRequired', width: 28 },
] as const;

export const JOB_IMPORT_TEMPLATE_HEADERS = JOB_IMPORT_TEMPLATE_COLUMNS.map((c) => c.header);

export interface ComponentJobReportRow {
  sno: number;
  jobId: string;
  vesselId: string;
  vesselName: string;
  componentCode: string;
  componentName: string;
  jobCode: string;
  jobTitle: string;
  department: string;
  taskType: string;
  maintenanceBasis: string;
  frequency: string;
  calendarFrequency: string;
  rhInterval: string;
  assignedTo: string;
  approver: string;
  jobPriority: string;
  criticality: string;
  classRelated: string;
  lastDoneDate: string;
  lastDoneRH: string;
  nextDueDate: string;
  nextDueRH: string;
  status: string;
}

export interface ComponentJobsReportSummary {
  total: number;
  active: number;
  inactive: number;
  calendar: number;
  runningHours: number;
  dualFrequency: number;
}

interface ExportRowRecord {
  jobCode: string;
  fleetEquipmentCode: string;
  fleetEquipmentName: string;
  woTitle: string;
  componentCode: string;
  componentName: string;
  maintenanceBasis: string;
  intervalValue: string | number;
  unit: string;
  intervalRunningHours: string | number;
  taskType: string;
  assignedTo: string;
  approver: string;
  jobPriority: string;
  classRelated: string;
  lastDoneDate: string;
  lastDoneHour: string;
  briefWorkDescription: string;
  department: string;
  criticality: string;
  isActive: string;
  vesselCode: string;
  requiredSpareParts: string;
  requiredTools: string;
  ppeRequirements: string;
  permitRequirements: string;
  otherSafetyRequirements: string;
  jobAttachments: string;
  officeReviewer: string;
  officeReviewerRule: string;
  deactivationPermitRequired: string;
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || String(value).trim() === '';
}

function firstNonBlank(...values: unknown[]): string {
  for (const val of values) {
    if (!isBlank(val)) return String(val).trim();
  }
  return '';
}

function formatYesNo(value: unknown, emptyFallback = ''): string {
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (isBlank(value)) return emptyFallback;
  const s = String(value).trim().toLowerCase();
  if (s === 'yes' || s === 'true' || s === 'y' || s === '1') return 'Yes';
  if (s === 'no' || s === 'false' || s === 'n' || s === '0') return 'No';
  return String(value).trim();
}

export function classifyMaintenanceBasis(rawBasis: unknown): 'calendar' | 'rh' | 'dual' | 'other' {
  const s = String(rawBasis ?? '').trim().toLowerCase();
  if (!s) return 'other';
  if (s === 'calendar' || s === 'calendar based') return 'calendar';
  if (s === 'running hours' || s === 'rh' || s === 'running hour') return 'rh';
  if (s === 'dual frequency' || s === 'dual freq' || s === 'dual') return 'dual';
  return 'other';
}

function matchesBasisFilter(
  basisKind: 'calendar' | 'rh' | 'dual' | 'other',
  filter: ComponentJobsBasisFilter,
): boolean {
  if (filter === 'all') return true;
  return basisKind === filter;
}

function matchesEquipmentScope(
  component: any | null,
  scope?: ComponentJobsEquipmentScope,
): boolean {
  if (!scope) return true;
  if (!component) return false;
  const effectiveDept = String(
    component.eqptSystemDept || component.deptCategory || component.department || '',
  ).trim();
  switch (scope) {
    case 'critical-equipment':
      return component.critical === true || component.critical === 'true';
    case 'lsa-ffa': {
      const upper = effectiveDept.toUpperCase();
      return upper === 'LSA' || upper === 'FFA';
    }
    case 'environmental':
      return effectiveDept.toLowerCase() === 'environmental';
    case 'class-equipment':
      return component.classItem === true || component.classItem === 'true';
    default:
      return true;
  }
}

function parseReportDate(raw: unknown): number {
  if (isBlank(raw)) return NaN;
  const s = String(raw).trim();
  // Support DD-MM-YYYY
  const dmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmy) {
    return Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : NaN;
}

function serializeList(value: unknown): string {
  if (isBlank(value)) return '';
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return String(value);
  const items = value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : JSON.stringify(entry)))
    .filter((entry) => entry.length > 0);
  return items.join('; ');
}

function serializeSpares(value: unknown): string {
  if (isBlank(value)) return '';
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  return value
    .map((spare: any) => {
      if (typeof spare === 'string') return spare.trim();
      const code = firstNonBlank(spare?.partCode, spare?.spareCode, spare?.code, spare?.partNo);
      const qty = spare?.quantityRequired ?? spare?.quantity ?? spare?.qty ?? '';
      if (!code) {
        const desc = firstNonBlank(spare?.description, spare?.partName);
        return desc ? `${desc}:${qty}` : '';
      }
      return `${code}:${qty}`;
    })
    .filter(Boolean)
    .join('; ');
}

function serializeTools(value: unknown): string {
  if (isBlank(value)) return '';
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  const items = value
    .map((tool: any) => {
      if (typeof tool === 'string') return tool.trim();
      const name = firstNonBlank(tool?.toolName, tool?.name);
      const qty = tool?.quantity ?? tool?.quantityRequired ?? tool?.qty;
      if (!name) return '';
      return !isBlank(qty) ? `${name}:${qty}` : name;
    })
    .filter(Boolean);
  return items.join('; ');
}

function formatRhDisplay(value: unknown): string {
  if (isBlank(value)) return '-';
  const num = Number(value);
  if (Number.isFinite(num)) {
    return `${num.toLocaleString('en-US')} Hrs`;
  }
  return String(value).trim();
}

function buildFilename(
  basis: ComponentJobsBasisFilter,
  vesselLabel: string,
  equipmentScope?: ComponentJobsEquipmentScope,
): string {
  const scopeSlugMap: Record<ComponentJobsEquipmentScope, string> = {
    'critical-equipment': 'critical-equipment-jobs',
    'lsa-ffa': 'lsa-ffa-equipment-jobs',
    environmental: 'environmental-equipment-jobs',
    'class-equipment': 'class-equipment-jobs',
  };
  const slugMap: Record<ComponentJobsBasisFilter, string> = {
    all: 'all-component-jobs',
    calendar: 'calendar-based-jobs',
    rh: 'running-hour-based-jobs',
    dual: 'dual-frequency-jobs',
    critical: 'critical-jobs',
  };
  const slug = equipmentScope ? scopeSlugMap[equipmentScope] : slugMap[basis];
  const safeVessel = vesselLabel.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'vessels';
  const today = new Date().toISOString().slice(0, 10);
  return `${safeVessel}_${slug}_${today}.xlsx`;
}

export async function getComponentJobsReport(params: {
  vesselId: string;
  basis?: ComponentJobsBasisFilter;
  equipmentScope?: ComponentJobsEquipmentScope;
  search?: string;
  department?: string;
  dateFrom?: string;
  dateTo?: string;
  format?: string;
  vesselIds?: string[];
}): Promise<
  | { type: 'json'; rows: ComponentJobReportRow[]; summary: ComponentJobsReportSummary }
  | { type: 'excel'; buffer: Buffer; filename: string }
> {
  const {
    vesselId,
    basis = 'all',
    equipmentScope,
    search,
    department,
    dateFrom,
    dateTo,
    format = 'json',
    vesselIds,
  } = params;

  const allVessels = await repo.getVessels();
  const scopedVessels =
    vesselId === 'all' && vesselIds?.length
      ? allVessels.filter((v) => vesselIds.includes(v.id) || vesselIds.includes(v.vuuid))
      : vesselId === 'all'
        ? allVessels
        : allVessels.filter((v) => v.id === vesselId || v.vuuid === vesselId);

  const vesselById = new Map<string, any>();
  for (const v of allVessels) {
    if (v.id) vesselById.set(v.id, v);
    if (v.vuuid) vesselById.set(v.vuuid, v);
  }

  const scopedVesselIds = scopedVessels.flatMap((v) => [v.id, v.vuuid]).filter(Boolean);

  let allComponents: any[] = [];
  let allJobs: any[] = [];
  let allLinks: any[] = [];

  for (const v of scopedVessels) {
    const [comps, jobs, links] = await Promise.all([
      repo.getComponents(v.id),
      repo.getJobs(v.id),
      repo.getJobComponentLinks(v.id),
    ]);
    allComponents = allComponents.concat(comps);
    allJobs = allJobs.concat(jobs);
    allLinks = allLinks.concat(links);
  }

  // Only fetch role names & attachment filenames when generating Excel export
  const [roleNamesByRuid, attachmentNamesByJobId] =
    format === 'excel'
      ? await Promise.all([
          repo.getActiveRoleNamesByRuid(),
          repo.getJobAttachmentNamesByJobId(scopedVesselIds),
        ])
      : [new Map<string, string>(), new Map<string, string[]>()];

  // Index active components by cuuid/id and by (vesselId|componentCode)
  const componentById = new Map<string, any>();
  const componentByVesselAndCode = new Map<string, any>();
  for (const c of allComponents) {
    if (c.isDeleted === true) continue;
    if (c.cuuid) componentById.set(String(c.cuuid), c);
    if (c.id) componentById.set(String(c.id), c);
    if (c.componentCode) {
      const key = `${c.vesselId || ''}|${c.componentCode}`;
      if (!componentByVesselAndCode.has(key)) {
        componentByVesselAndCode.set(key, c);
      }
    }
  }

  // Group active jobComponentLinks by jobId
  const linksByJobId = new Map<string, any[]>();
  for (const link of allLinks) {
    if (link.isDeleted === true) continue;
    const jobKey = String(link.jobId || '');
    if (!jobKey) continue;
    const existing = linksByJobId.get(jobKey);
    if (existing) {
      existing.push(link);
    } else {
      linksByJobId.set(jobKey, [link]);
    }
  }

  const searchQ = (search || '').trim().toLowerCase();
  const deptQ = (department || '').trim().toLowerCase();
  const dateFromTs = dateFrom ? Date.parse(dateFrom) : NaN;
  const dateToTs = dateTo ? Date.parse(dateTo) : NaN;

  const combinedEntries: Array<{
    preview: ComponentJobReportRow;
    exportRow: ExportRowRecord;
    basisKind: 'calendar' | 'rh' | 'dual' | 'other';
  }> = [];

  for (const job of allJobs) {
    if (job.isDeleted === true) continue;
    if (job.dataScope && job.dataScope !== 'vessel') continue;

    const rawBasis = firstNonBlank(job.maintenanceBasis, job.frequencyType);
    const basisKind = classifyMaintenanceBasis(rawBasis);
    if (basis === 'critical') {
      if (formatYesNo(job.criticality) !== 'Yes') continue;
    } else if (!matchesBasisFilter(basisKind, basis)) {
      continue;
    }

    const jobUuid = String(job.juuid || job.id || '');
    const jobLinks = linksByJobId.get(jobUuid) || (job.id ? linksByJobId.get(String(job.id)) : undefined) || [];

    // Resolve each linked component via jobComponentLinks (primary), falling back to legacy job fields if no link exists
    const targets: Array<{ component: any | null; link: any | null }> = [];
    if (jobLinks.length > 0) {
      for (const link of jobLinks) {
        const comp =
          componentById.get(String(link.componentId || '')) ||
          (link.componentCode
            ? componentByVesselAndCode.get(`${link.vesselId || job.vesselId || ''}|${link.componentCode}`)
            : null) ||
          null;
        targets.push({ component: comp, link });
      }
    } else {
      const compFromId = job.componentId ? componentById.get(String(job.componentId)) : null;
      const comp =
        (compFromId && (!job.vesselId || compFromId.vesselId === job.vesselId) ? compFromId : null) ||
        (job.componentCode
          ? componentByVesselAndCode.get(`${job.vesselId || ''}|${job.componentCode}`)
          : null) ||
        null;
      // Only include jobs that have a resolved component or component code
      if (comp || !isBlank(job.componentCode)) {
        targets.push({ component: comp, link: null });
      }
    }

    for (const { component, link } of targets) {
      if (!matchesEquipmentScope(component, equipmentScope)) continue;

      const rowVesselId = String(link?.vesselId || job.vesselId || component?.vesselId || '');
      const vessel = vesselById.get(rowVesselId);
      const vesselName = vessel?.name || rowVesselId || '-';
      const vesselCode = firstNonBlank(vessel?.code, vessel?.id, rowVesselId);

      const componentCode = firstNonBlank(component?.componentCode, link?.componentCode, job.componentCode);
      const componentName = firstNonBlank(component?.name, job.componentName);
      const jobCode = firstNonBlank(job.jobNo);
      const jobTitle = firstNonBlank(job.jobTitle);
      const resolvedDepartment = firstNonBlank(
        job.department,
        component?.eqptSystemDept,
        component?.deptCategory,
        component?.department,
      );
      const taskType = firstNonBlank(job.maintenanceType, (job as any).taskType);

      // Apply shared filters
      if (searchQ) {
        const matchesSearch =
          componentCode.toLowerCase().includes(searchQ) ||
          componentName.toLowerCase().includes(searchQ) ||
          jobCode.toLowerCase().includes(searchQ) ||
          jobTitle.toLowerCase().includes(searchQ);
        if (!matchesSearch) continue;
      }

      if (deptQ && deptQ !== 'all') {
        if (resolvedDepartment.toLowerCase() !== deptQ) continue;
      }

      const lastDoneDate = firstNonBlank(link?.lastDoneDate, job.lastDoneDate);
      const nextDueDate = firstNonBlank(link?.nextDueDate, job.nextDueDate);
      const lastDoneRH = firstNonBlank(link?.lastDoneRH, job.lastDoneRH);
      const nextDueRH = firstNonBlank(link?.nextDueRH, job.nextDueRH);

      if (!Number.isNaN(dateFromTs) || !Number.isNaN(dateToTs)) {
        const dueTs = parseReportDate(nextDueDate);
        if (!Number.isFinite(dueTs)) continue;
        if (!Number.isNaN(dateFromTs) && dueTs < dateFromTs) continue;
        if (!Number.isNaN(dateToTs) && dueTs > dateToTs) continue;
      }

      // Build Calendar Frequency & RH Interval displays
      let calendarFrequency = '-';
      if (basisKind === 'calendar' || basisKind === 'dual') {
        const calStr = [job.frequencyValue, job.frequencyUnit].filter((v) => !isBlank(v)).join(' ').trim();
        if (calStr) calendarFrequency = calStr;
      }

      let rhInterval = '-';
      if (basisKind === 'rh') {
        const rhVal = !isBlank(job.intervalRunningHour) && Number(job.intervalRunningHour) > 0
          ? job.intervalRunningHour
          : job.frequencyValue;
        rhInterval = formatRhDisplay(rhVal);
      } else if (basisKind === 'dual') {
        rhInterval = formatRhDisplay(job.intervalRunningHour);
      }

      let frequency = '-';
      if (basisKind === 'calendar') {
        frequency = calendarFrequency;
      } else if (basisKind === 'rh') {
        frequency = rhInterval;
      } else if (basisKind === 'dual') {
        const parts = [calendarFrequency, rhInterval].filter((p) => p !== '-');
        frequency = parts.length > 0 ? parts.join(' / ') : '-';
      } else {
        const fallback = [job.frequencyValue, job.frequencyUnit].filter((v) => !isBlank(v)).join(' ').trim();
        if (fallback) frequency = fallback;
      }

      const isActiveBool = job.isActive !== false;
      const statusLabel = isActiveBool ? 'Active' : 'Inactive';

      const preview: ComponentJobReportRow = {
        sno: 0,
        jobId: jobUuid,
        vesselId: rowVesselId,
        vesselName,
        componentCode: componentCode || '-',
        componentName: componentName || '-',
        jobCode: jobCode || '-',
        jobTitle: jobTitle || '-',
        department: resolvedDepartment || '-',
        taskType: taskType || '-',
        maintenanceBasis: rawBasis || '-',
        frequency,
        calendarFrequency,
        rhInterval,
        assignedTo: firstNonBlank(job.assignedTo) || '-',
        approver: firstNonBlank(job.approver) || '-',
        jobPriority: firstNonBlank(job.jobPriority) || '-',
        criticality: formatYesNo(job.criticality, '-'),
        classRelated: formatYesNo(job.classRelated, '-'),
        lastDoneDate: lastDoneDate || '-',
        lastDoneRH: lastDoneRH ? formatRhDisplay(lastDoneRH) : '-',
        nextDueDate: nextDueDate || '-',
        nextDueRH: nextDueRH ? formatRhDisplay(nextDueRH) : '-',
        status: statusLabel,
      };

      const safety = (job.safetyRequirements && typeof job.safetyRequirements === 'object'
        ? job.safetyRequirements
        : {}) as Record<string, unknown>;
      const reviewerRuids: string[] = Array.isArray(job.officeReviewerRoleRuids)
        ? job.officeReviewerRoleRuids.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
      const officeReviewerNames = reviewerRuids
        .map((ruid) => roleNamesByRuid.get(ruid) || ruid)
        .join('; ');
      const attachmentNames = (attachmentNamesByJobId.get(jobUuid) || []).join('; ');

      const exportRow: ExportRowRecord = {
        jobCode,
        fleetEquipmentCode: firstNonBlank(job.fleetEquipmentCode, component?.fleetEquipmentCode),
        fleetEquipmentName: firstNonBlank((job as any).fleetEquipmentName, component?.fleetEquipmentName),
        woTitle: jobTitle,
        componentCode,
        componentName,
        maintenanceBasis: rawBasis,
        intervalValue: !isBlank(job.frequencyValue) ? job.frequencyValue : '',
        unit: firstNonBlank(job.frequencyUnit),
        intervalRunningHours: !isBlank(job.intervalRunningHour) ? job.intervalRunningHour : '',
        taskType,
        assignedTo: firstNonBlank(job.assignedTo),
        approver: firstNonBlank(job.approver),
        jobPriority: firstNonBlank(job.jobPriority),
        classRelated: formatYesNo(job.classRelated, ''),
        lastDoneDate,
        lastDoneHour: lastDoneRH,
        briefWorkDescription: firstNonBlank(job.briefWorkDescription, job.jobDescription),
        department: resolvedDepartment,
        criticality: formatYesNo(job.criticality, ''),
        isActive: isActiveBool ? 'Yes' : 'No',
        vesselCode,
        requiredSpareParts: serializeSpares(job.requiredSpareParts),
        requiredTools: serializeTools(job.requiredTools),
        ppeRequirements: serializeList(safety.ppeRequirements),
        permitRequirements: serializeList(safety.permitRequirements),
        otherSafetyRequirements: serializeList(safety.otherRequirements),
        jobAttachments: attachmentNames,
        officeReviewer: officeReviewerNames,
        officeReviewerRule: officeReviewerNames ? officeReviewerRuleLabel(job.officeReviewerRule) : '',
        deactivationPermitRequired: job.deactivationPermitRequired === 'yes' ? 'Yes' : job.deactivationPermitRequired === 'no' ? 'No' : '',
      };

      combinedEntries.push({ preview, exportRow, basisKind });
    }
  }

  // Deterministic sort by Component Code (numeric) then Job Code
  combinedEntries.sort((a, b) => {
    const compCmp = a.preview.componentCode.localeCompare(b.preview.componentCode, undefined, { numeric: true });
    if (compCmp !== 0) return compCmp;
    return a.preview.jobCode.localeCompare(b.preview.jobCode, undefined, { numeric: true });
  });

  combinedEntries.forEach((entry, idx) => {
    entry.preview.sno = idx + 1;
  });

  if (format === 'excel') {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Vessel_Job');
    sheet.columns = JOB_IMPORT_TEMPLATE_COLUMNS.map((col) => ({
      header: col.header,
      key: col.key,
      width: col.width,
    }));

    // Style header row cleanly while keeping exact Job Import Template headers in row 1
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };

    for (const entry of combinedEntries) {
      sheet.addRow(entry.exportRow);
    }

    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const vesselLabel =
      scopedVessels.length === 1 ? scopedVessels[0].name || scopedVessels[0].code || vesselId : 'All_Vessels';
    const filename = buildFilename(basis, vesselLabel, equipmentScope);
    return { type: 'excel', buffer, filename };
  }

  const rows = combinedEntries.map((e) => e.preview);
  const summary: ComponentJobsReportSummary = {
    total: rows.length,
    active: rows.filter((r) => r.status === 'Active').length,
    inactive: rows.filter((r) => r.status === 'Inactive').length,
    calendar: combinedEntries.filter((e) => e.basisKind === 'calendar').length,
    runningHours: combinedEntries.filter((e) => e.basisKind === 'rh').length,
    dualFrequency: combinedEntries.filter((e) => e.basisKind === 'dual').length,
  };

  return { type: 'json', rows, summary };
}

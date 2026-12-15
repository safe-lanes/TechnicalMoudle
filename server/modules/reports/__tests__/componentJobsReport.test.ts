import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';

const repoMocks = vi.hoisted(() => ({
  getVessels: vi.fn(),
  getComponents: vi.fn(),
  getJobs: vi.fn(),
  getJobComponentLinks: vi.fn(),
  getActiveRoleNamesByRuid: vi.fn(),
  getJobAttachmentNamesByJobId: vi.fn(),
}));

const storageMocks = vi.hoisted(() => ({
  getComponents: vi.fn(),
}));

vi.mock('../repositories/reportRepository', () => repoMocks);
vi.mock('../../../storage', () => ({ storage: storageMocks }));

import {
  getComponentJobsReport,
  JOB_IMPORT_TEMPLATE_HEADERS,
} from '../services/componentJobsReportService';
import { generateJobsTemplate } from '../../bulk-upload/services/templateService';

const VESSEL = { id: 'V001', vuuid: 'V001', code: 'V001', name: 'MV Test Vessel' };

const COMPONENTS = [
  {
    id: 'comp-1',
    cuuid: 'comp-1',
    vesselId: 'V001',
    componentCode: '601.001',
    name: 'Main Engine',
    fleetEquipmentCode: 'FE-601',
    fleetEquipmentName: 'Fleet Main Engine',
    eqptSystemDept: 'Engine',
    isDeleted: false,
  },
  {
    id: 'comp-2',
    cuuid: 'comp-2',
    vesselId: 'V001',
    componentCode: '601.002',
    name: 'Auxiliary Generator No.1',
    fleetEquipmentCode: 'FE-602',
    fleetEquipmentName: 'Fleet Aux Gen',
    eqptSystemDept: 'Electrical',
    isDeleted: false,
  },
];

const JOBS = [
  {
    id: 'job-cal',
    juuid: 'job-cal',
    vesselId: 'V001',
    jobNo: 'JOB-001',
    jobTitle: 'Main Engine Monthly Inspection',
    maintenanceBasis: 'Calendar',
    frequencyValue: '1',
    frequencyUnit: 'Months',
    intervalRunningHour: null,
    maintenanceType: 'Inspection',
    assignedTo: 'Second Engineer',
    approver: 'Chief Engineer',
    jobPriority: 'High',
    classRelated: 'Yes',
    criticality: 'Yes',
    department: 'Engine',
    briefWorkDescription: 'Inspect main engine bearings',
    isActive: true,
    isDeleted: false,
    dataScope: 'vessel',
    requiredSpareParts: [{ partCode: 'SP-01', quantityRequired: 2 }],
    requiredTools: [{ toolName: 'Torque Wrench' }],
    safetyRequirements: {
      ppeRequirements: ['Helmet', 'Gloves'],
      permitRequirements: ['Work Permit'],
      otherRequirements: ['Lockout/Tagout'],
    },
    officeReviewerRoleRuids: ['role-supt'],
    officeReviewerRule: 'all',
  },
  {
    id: 'job-rh',
    juuid: 'job-rh',
    vesselId: 'V001',
    jobNo: 'JOB-002',
    jobTitle: 'Aux Gen 500H Overhaul',
    maintenanceBasis: 'Running Hours',
    frequencyValue: '500',
    frequencyUnit: 'Hours',
    intervalRunningHour: 500,
    maintenanceType: 'Overhaul',
    assignedTo: 'Third Engineer',
    approver: 'Chief Engineer',
    jobPriority: 'Medium',
    classRelated: 'No',
    criticality: 'No',
    department: 'Electrical',
    briefWorkDescription: 'Overhaul fuel injectors',
    isActive: true,
    isDeleted: false,
    dataScope: 'vessel',
    requiredSpareParts: [],
    requiredTools: [],
    safetyRequirements: {},
    officeReviewerRoleRuids: [],
    officeReviewerRule: 'any',
  },
  {
    id: 'job-dual',
    juuid: 'job-dual',
    vesselId: 'V001',
    jobNo: 'JOB-003',
    jobTitle: 'Main Engine Dual Freq Service',
    maintenanceBasis: 'Dual Frequency',
    frequencyValue: '6',
    frequencyUnit: 'Months',
    intervalRunningHour: 2000,
    maintenanceType: 'Service',
    assignedTo: 'Second Engineer',
    approver: 'Chief Engineer',
    jobPriority: 'High',
    classRelated: 'Yes',
    criticality: 'Yes',
    department: 'Engine',
    briefWorkDescription: 'Service turbocharger',
    isActive: false,
    isDeleted: false,
    dataScope: 'vessel',
    requiredSpareParts: [],
    requiredTools: [],
    safetyRequirements: {},
    officeReviewerRoleRuids: [],
    officeReviewerRule: 'any',
  },
  {
    id: 'job-fleet',
    juuid: 'job-fleet',
    vesselId: 'V001',
    jobNo: 'JOB-FLEET',
    jobTitle: 'Fleet Template Job',
    maintenanceBasis: 'Calendar',
    dataScope: 'fleet',
    isDeleted: false,
  },
];

const LINKS = [
  {
    vesselId: 'V001',
    jobId: 'job-cal',
    componentId: 'comp-1',
    componentCode: '601.001',
    lastDoneDate: '10-Jan-2026',
    nextDueDate: '10-Feb-2026',
    lastDoneRH: null,
    nextDueRH: null,
    isDeleted: false,
  },
  {
    vesselId: 'V001',
    jobId: 'job-rh',
    componentId: 'comp-2',
    componentCode: '601.002',
    lastDoneDate: null,
    nextDueDate: null,
    lastDoneRH: '1000',
    nextDueRH: '1500',
    isDeleted: false,
  },
  {
    vesselId: 'V001',
    jobId: 'job-dual',
    componentId: 'comp-1',
    componentCode: '601.001',
    lastDoneDate: '01-Jan-2026',
    nextDueDate: '01-Jul-2026',
    lastDoneRH: '4000',
    nextDueRH: '6000',
    isDeleted: false,
  },
];

describe('Component Jobs Report Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoMocks.getVessels.mockResolvedValue([VESSEL]);
    repoMocks.getComponents.mockResolvedValue(COMPONENTS);
    repoMocks.getJobs.mockResolvedValue(JOBS);
    repoMocks.getJobComponentLinks.mockResolvedValue(LINKS);
    repoMocks.getActiveRoleNamesByRuid.mockResolvedValue(new Map([['role-supt', 'Tech Superintendent']]));
    repoMocks.getJobAttachmentNamesByJobId.mockResolvedValue(
      new Map([['job-cal', ['ME-Checklist.pdf', 'Safety-Note.pdf']]]),
    );
    storageMocks.getComponents.mockResolvedValue(COMPONENTS);
  });

  it('returns all component-linked vessel jobs for basis=all and excludes fleet jobs', async () => {
    const res = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', format: 'json' });
    expect(res.type).toBe('json');
    if (res.type !== 'json') return;

    expect(res.rows.map((r) => r.jobCode)).toEqual(['JOB-001', 'JOB-003', 'JOB-002']);
    expect(res.summary).toEqual({
      total: 3,
      active: 2,
      inactive: 1,
      calendar: 1,
      runningHours: 1,
      dualFrequency: 1,
    });
    expect(res.rows[0]).toMatchObject({
      componentCode: '601.001',
      componentName: 'Main Engine',
      frequency: '1 Months',
      calendarFrequency: '1 Months',
      rhInterval: '-',
      status: 'Active',
    });
    expect(res.rows[1]).toMatchObject({
      jobCode: 'JOB-003',
      frequency: '6 Months / 2,000 Hrs',
      calendarFrequency: '6 Months',
      rhInterval: '2,000 Hrs',
      status: 'Inactive',
    });
    expect(res.rows[2]).toMatchObject({
      jobCode: 'JOB-002',
      frequency: '500 Hrs',
      calendarFrequency: '-',
      rhInterval: '500 Hrs',
      lastDoneRH: '1,000 Hrs',
      nextDueRH: '1,500 Hrs',
    });
  });

  it('filters accurately by calendar, rh, dual, and critical modes', async () => {
    const cal = await getComponentJobsReport({ vesselId: 'V001', basis: 'calendar' });
    const rh = await getComponentJobsReport({ vesselId: 'V001', basis: 'rh' });
    const dual = await getComponentJobsReport({ vesselId: 'V001', basis: 'dual' });
    const critical = await getComponentJobsReport({ vesselId: 'V001', basis: 'critical' });

    expect(cal.type === 'json' && cal.rows.map((r) => r.jobCode)).toEqual(['JOB-001']);
    expect(rh.type === 'json' && rh.rows.map((r) => r.jobCode)).toEqual(['JOB-002']);
    expect(dual.type === 'json' && dual.rows.map((r) => r.jobCode)).toEqual(['JOB-003']);
    expect(critical.type === 'json' && critical.rows.map((r) => r.jobCode)).toEqual(['JOB-001', 'JOB-003']);
    if (critical.type === 'json') {
      expect(critical.summary).toEqual({
        total: 2,
        active: 1,
        inactive: 1,
        calendar: 1,
        runningHours: 0,
        dualFrequency: 1,
      });
    }
  });

  it('exports Critical Jobs Excel with exact Job Import Template headers and critical-jobs filename', async () => {
    const res = await getComponentJobsReport({ vesselId: 'V001', basis: 'critical', format: 'excel' });
    expect(res.type).toBe('excel');
    if (res.type !== 'excel') return;

    expect(res.filename).toContain('_critical-jobs_');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer);
    const sheet = wb.getWorksheet('Vessel_Job')!;
    const headers: string[] = [];
    sheet.getRow(1).eachCell((cell, colNumber) => {
      headers[colNumber - 1] = String(cell.value ?? '');
    });
    expect(headers).toEqual(JOB_IMPORT_TEMPLATE_HEADERS);
    // Header row + 2 critical jobs (JOB-001, JOB-003)
    expect(sheet.rowCount).toBe(3);
  });

  it('applies search and department filters', async () => {
    const byDept = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', department: 'Electrical' });
    expect(byDept.type === 'json' && byDept.rows.map((r) => r.jobCode)).toEqual(['JOB-002']);

    const bySearch = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', search: 'turbocharger' });
    // Search matches componentCode, componentName, jobCode, jobTitle
    expect(bySearch.type === 'json' && bySearch.rows.length).toBe(0);

    const byTitle = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', search: 'Dual Freq' });
    expect(byTitle.type === 'json' && byTitle.rows.map((r) => r.jobCode)).toEqual(['JOB-003']);
  });

  it('exports Excel with exact Job Import Template headers in the exact same order', async () => {
    const templateBuf = await generateJobsTemplate('V001');
    const templateWb = new ExcelJS.Workbook();
    await templateWb.xlsx.load(templateBuf);
    const templateSheet = templateWb.getWorksheet('Vessel_Job')!;
    const templateHeaders: string[] = [];
    for (let col = 1; col <= JOB_IMPORT_TEMPLATE_HEADERS.length; col++) {
      templateHeaders.push(String(templateSheet.getRow(1).getCell(col).value ?? ''));
    }

    const res = await getComponentJobsReport({ vesselId: 'V001', basis: 'calendar', format: 'excel' });
    expect(res.type).toBe('excel');
    if (res.type !== 'excel') return;

    const exportWb = new ExcelJS.Workbook();
    await exportWb.xlsx.load(res.buffer);
    const exportSheet = exportWb.getWorksheet('Vessel_Job')!;
    const exportHeaders: string[] = [];
    exportSheet.getRow(1).eachCell((cell, colNumber) => {
      exportHeaders[colNumber - 1] = String(cell.value ?? '');
    });

    expect(exportHeaders).toEqual(templateHeaders);
    expect(exportHeaders).toEqual(JOB_IMPORT_TEMPLATE_HEADERS);

    // Verify row 2 values for JOB-001
    const row2 = exportSheet.getRow(2);
    const valueByHeader = (header: string) => {
      const idx = exportHeaders.indexOf(header) + 1;
      return row2.getCell(idx).value ?? '';
    };
    expect(valueByHeader('Job Code')).toBe('JOB-001');
    expect(valueByHeader('Fleet Equipment Code')).toBe('FE-601');
    expect(valueByHeader('Fleet Equipment Name')).toBe('Fleet Main Engine');
    expect(valueByHeader('WO Title')).toBe('Main Engine Monthly Inspection');
    expect(valueByHeader('Component Code')).toBe('601.001');
    expect(valueByHeader('Component Name')).toBe('Main Engine');
    expect(valueByHeader('Maintenance Basis')).toBe('Calendar');
    expect(valueByHeader('Interval Value')).toBe('1');
    expect(valueByHeader('Unit')).toBe('Months');
    expect(valueByHeader('Vessel Code')).toBe('V001');
    expect(valueByHeader('Required Spare Parts')).toBe('SP-01:2');
    expect(valueByHeader('Required Tools')).toBe('Torque Wrench');
    expect(valueByHeader('PPE Requirements')).toBe('Helmet; Gloves');
    expect(valueByHeader('Permit Requirements')).toBe('Work Permit');
    expect(valueByHeader('Other Safety Requirements')).toBe('Lockout/Tagout');
    expect(valueByHeader('Job attachments')).toBe('ME-Checklist.pdf; Safety-Note.pdf');
    expect(valueByHeader('Office Reviewer')).toBe('Tech Superintendent');
    expect(valueByHeader('Office Reviewer Rule')).toBe('All');
  });

  it('filters accurately by equipmentScope (critical-equipment, lsa-ffa, environmental, class-equipment) and exports Excel with scope filenames', async () => {
    const scopedComponents = [
      {
        id: 'comp-crit',
        cuuid: 'comp-crit',
        vesselId: 'V001',
        componentCode: '101.001',
        name: 'Main Engine',
        eqptSystemDept: 'Engine',
        critical: true,
        classItem: false,
        isDeleted: false,
      },
      {
        id: 'comp-lsa',
        cuuid: 'comp-lsa',
        vesselId: 'V001',
        componentCode: '201.001',
        name: 'Lifeboat No.1',
        eqptSystemDept: 'LSA',
        critical: false,
        classItem: false,
        isDeleted: false,
      },
      {
        id: 'comp-ffa',
        cuuid: 'comp-ffa',
        vesselId: 'V001',
        componentCode: '202.001',
        name: 'CO2 System',
        eqptSystemDept: 'FFA',
        critical: false,
        classItem: false,
        isDeleted: false,
      },
      {
        id: 'comp-env',
        cuuid: 'comp-env',
        vesselId: 'V001',
        componentCode: '301.001',
        name: 'Oily Water Separator',
        eqptSystemDept: 'Environmental',
        critical: false,
        classItem: false,
        isDeleted: false,
      },
      {
        id: 'comp-class',
        cuuid: 'comp-class',
        vesselId: 'V001',
        componentCode: '401.001',
        name: 'Hull Rudder',
        eqptSystemDept: 'Deck',
        critical: false,
        classItem: true,
        isDeleted: false,
      },
    ];

    const scopedJobs = [
      { id: 'j-crit', juuid: 'j-crit', vesselId: 'V001', jobNo: 'J-CRIT', jobTitle: 'Critical Job', maintenanceBasis: 'Calendar', isActive: true, isDeleted: false, dataScope: 'vessel' },
      { id: 'j-lsa', juuid: 'j-lsa', vesselId: 'V001', jobNo: 'J-LSA', jobTitle: 'LSA Job', maintenanceBasis: 'Calendar', isActive: true, isDeleted: false, dataScope: 'vessel' },
      { id: 'j-ffa', juuid: 'j-ffa', vesselId: 'V001', jobNo: 'J-FFA', jobTitle: 'FFA Job', maintenanceBasis: 'Calendar', isActive: true, isDeleted: false, dataScope: 'vessel' },
      { id: 'j-env', juuid: 'j-env', vesselId: 'V001', jobNo: 'J-ENV', jobTitle: 'Env Job', maintenanceBasis: 'Calendar', isActive: true, isDeleted: false, dataScope: 'vessel' },
      { id: 'j-class', juuid: 'j-class', vesselId: 'V001', jobNo: 'J-CLASS', jobTitle: 'Class Job', maintenanceBasis: 'Calendar', isActive: true, isDeleted: false, dataScope: 'vessel' },
    ];

    const scopedLinks = [
      { vesselId: 'V001', jobId: 'j-crit', componentId: 'comp-crit', componentCode: '101.001', isDeleted: false },
      { vesselId: 'V001', jobId: 'j-lsa', componentId: 'comp-lsa', componentCode: '201.001', isDeleted: false },
      { vesselId: 'V001', jobId: 'j-ffa', componentId: 'comp-ffa', componentCode: '202.001', isDeleted: false },
      { vesselId: 'V001', jobId: 'j-env', componentId: 'comp-env', componentCode: '301.001', isDeleted: false },
      { vesselId: 'V001', jobId: 'j-class', componentId: 'comp-class', componentCode: '401.001', isDeleted: false },
    ];

    repoMocks.getComponents.mockResolvedValue(scopedComponents);
    repoMocks.getJobs.mockResolvedValue(scopedJobs);
    repoMocks.getJobComponentLinks.mockResolvedValue(scopedLinks);

    const crit = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', equipmentScope: 'critical-equipment' });
    const lsaFfa = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', equipmentScope: 'lsa-ffa' });
    const env = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', equipmentScope: 'environmental' });
    const cls = await getComponentJobsReport({ vesselId: 'V001', basis: 'all', equipmentScope: 'class-equipment' });

    expect(crit.type === 'json' && crit.rows.map((r) => r.jobCode)).toEqual(['J-CRIT']);
    expect(lsaFfa.type === 'json' && lsaFfa.rows.map((r) => r.jobCode)).toEqual(['J-LSA', 'J-FFA']);
    expect(env.type === 'json' && env.rows.map((r) => r.jobCode)).toEqual(['J-ENV']);
    expect(cls.type === 'json' && cls.rows.map((r) => r.jobCode)).toEqual(['J-CLASS']);

    const excelRes = await getComponentJobsReport({
      vesselId: 'V001',
      basis: 'all',
      equipmentScope: 'lsa-ffa',
      format: 'excel',
    });
    expect(excelRes.type).toBe('excel');
    if (excelRes.type !== 'excel') return;
    expect(excelRes.filename).toContain('_lsa-ffa-equipment-jobs_');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(excelRes.buffer);
    const sheet = wb.getWorksheet('Vessel_Job')!;
    expect(sheet.rowCount).toBe(3); // header + 2 LSA/FFA jobs
  });
});

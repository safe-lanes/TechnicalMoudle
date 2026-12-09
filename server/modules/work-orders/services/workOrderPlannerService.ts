import * as jobRepo from '../../jobs/repositories/jobRepository';
import { WORK_ORDER_THRESHOLDS } from '@shared/workOrders/constants';
import { parseWorkOrderDate } from '@shared/workOrders/dateParse';
import { calculateCompanyStandardGraceEnd, buildCompanyGraceConfig, type CompanyStandardGraceConfig } from '@shared/workOrders/status';
import { ValidationError } from '../../shared/errors';
import { getDb } from '../../../db';
import { plannerDates, type Job, type Component, type WorkOrder, type PmsVesselSettings } from '@shared/schema';
import { eq, and } from 'drizzle-orm';
import { storage } from '../../../storage';
import { randomUUID } from 'crypto';
import { logFieldChanges } from '../../sync';

export interface WorkOrderPlannerFilters {
  vesselId: string;
  days?: number;
  rank?: string;
  search?: string;
}

export interface PlannerItem {
  jobId: string;
  jobCode: string;
  jobTitle: string;
  jobType: 'CALENDAR' | 'RH';
  componentId: string;
  componentCode: string;
  componentName: string;
  assignedTo: string;
  maintenanceBasis: string;
  frequency: string;
  dueInfo: string;
  status: string;
  woNo: string | null;
  woStatus: string | null;
  plannedDate: string | null;
  /** The open work order of this row (null when none is generated yet). Work Order Batching links by these. */
  woId: string | null;
  wouuid: string | null;
  woDepartment: string | null;
  /** Work Order Batching: 'master' / 'inherited' when the work order is in a batch. */
  batchRole: 'master' | 'inherited' | null;
  batchMasterId: string | null;
  batchMasterNo: string | null;
  batchSize: number | null;
}

interface VesselGraceSettings {
  calendarGraceMode: 'COMPANY_STANDARD' | 'CUSTOM_DAYS';
  calendarGraceDays: number;
  rhGraceHours: number;
}

const RH_PER_DAY = 24;

function buildVesselGraceSettings(vesselSettings: PmsVesselSettings | undefined): VesselGraceSettings {
  if (!vesselSettings) {
    return {
      calendarGraceMode: 'COMPANY_STANDARD',
      calendarGraceDays: WORK_ORDER_THRESHOLDS.CALENDAR_GRACE_PERIOD_DAYS,
      rhGraceHours: WORK_ORDER_THRESHOLDS.RH_GRACE_PERIOD_HOURS,
    };
  }
  return {
    calendarGraceMode: (vesselSettings.calendarGraceMode || 'COMPANY_STANDARD') as 'COMPANY_STANDARD' | 'CUSTOM_DAYS',
    calendarGraceDays: vesselSettings.calendarGraceDays ?? WORK_ORDER_THRESHOLDS.CALENDAR_GRACE_PERIOD_DAYS,
    rhGraceHours: vesselSettings.rhGraceHours ?? WORK_ORDER_THRESHOLDS.RH_GRACE_PERIOD_HOURS,
  };
}

export async function getWorkOrderPlannerData(filters: WorkOrderPlannerFilters) {
  const { vesselId, days: rawDays = 30, rank, search } = filters;
  const days = Math.max(1, Math.min(rawDays, 365));

  if (!vesselId) {
    throw new ValidationError('vesselId is required');
  }

  const vesselSettings = await jobRepo.findPmsVesselSettings(vesselId);
  const graceSettings = buildVesselGraceSettings(vesselSettings);
  const companyGraceRow = await storage.getCompanyStandardGraceSettings();
  const companyGraceConfig = buildCompanyGraceConfig(companyGraceRow);

  const allJobs: Job[] = await jobRepo.findJobs(vesselId);
  const activeJobs = allJobs.filter(j => j.isActive !== false && j.dataScope === 'vessel');

  const allComponents: Component[] = await jobRepo.findComponents(vesselId);
  const componentMap = new Map(allComponents.map(c => [c.cuuid, c]));
  const componentCodeMap = new Map<string, Component>();
  for (const c of allComponents) {
    if (c.componentCode) {
      componentCodeMap.set(c.componentCode, c);
    }
  }

  const jobComponentLinks = await jobRepo.findJobComponentLinks(vesselId);
  const jobToComponentsMap = new Map<string, Set<string>>();
  for (const link of jobComponentLinks) {
    if (!jobToComponentsMap.has(link.jobId)) {
      jobToComponentsMap.set(link.jobId, new Set());
    }
    jobToComponentsMap.get(link.jobId)!.add(link.componentId);
  }

  const allWorkOrders: WorkOrder[] = await jobRepo.findWorkOrders(vesselId);

  const woByJobAndComponent = new Map<string, WorkOrder>();
  for (const wo of allWorkOrders) {
    if (wo.status === 'Completed' || wo.status === 'Rejected') continue;
    const key = `${wo.jobId}::${wo.componentCode || ''}`;
    if (!woByJobAndComponent.has(key)) {
      woByJobAndComponent.set(key, wo);
    }
  }

  const database = await getDb();
  const savedPlannerDates = await database.select().from(plannerDates).where(eq(plannerDates.vesselId, vesselId));

  // Work Order Batching: Master / Inherited marks of this vessel's work orders.
  const { batchMarks } = await import('./workOrderBatchService');
  const marks = await batchMarks(vesselId);
  const woNoByUuid = new Map<string, string | null>();
  for (const wo of allWorkOrders) woNoByUuid.set(wo.wouuid, wo.workOrderNo ?? null);
  // The work order a batch can link for a row: the live one only (an archived copy is never linked).
  const liveWoByJobAndComponent = new Map<string, WorkOrder>();
  for (const wo of allWorkOrders) {
    if (wo.status === 'Completed' || wo.status === 'Rejected' || (wo as { isDeleted?: boolean | null }).isDeleted) continue;
    const key = `${wo.jobId}::${wo.componentCode || ''}`;
    if (!liveWoByJobAndComponent.has(key)) liveWoByJobAndComponent.set(key, wo);
  }
  const plannerDateMap = new Map<string, string>();
  for (const pd of savedPlannerDates) {
    plannerDateMap.set(`${pd.jobId}::${pd.componentId}`, pd.plannedDate || '');
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const horizonDate = new Date(today);
  horizonDate.setDate(horizonDate.getDate() + days);

  const projectedRHIncrease = RH_PER_DAY * days;

  interface JobComponentPair {
    job: Job;
    componentId: string;
    component: Component | undefined;
  }

  const jobComponentPairs: JobComponentPair[] = [];

  for (const job of activeJobs) {
    const linkedComponentIds = jobToComponentsMap.get(job.juuid);
    if (linkedComponentIds && linkedComponentIds.size > 0) {
      for (const cid of Array.from(linkedComponentIds)) {
        const component = componentMap.get(cid);
        jobComponentPairs.push({ job, componentId: cid, component });
      }
    } else {
      const component = (job.componentId ? componentMap.get(job.componentId) : undefined)
        || (job.componentCode ? componentCodeMap.get(job.componentCode) : undefined);
      if (component) {
        jobComponentPairs.push({ job, componentId: component.cuuid, component });
      } else if (job.componentId || job.componentCode) {
        jobComponentPairs.push({ job, componentId: job.componentId || '', component: undefined });
      }
    }
  }

  const plannerItems: PlannerItem[] = [];

  for (const { job, componentId, component } of jobComponentPairs) {
    const isCalendarJob = job.maintenanceBasis === 'Calendar' || job.frequencyType === 'Calendar';
    const isRHJob = job.maintenanceBasis === 'Running Hours' || job.frequencyType === 'Running Hours';

    if (!isCalendarJob && !isRHJob) continue;

    if (rank && rank !== 'all') {
      const assignedRank = (job.assignedTo || '').trim();
      if (assignedRank !== rank) continue;
    }

    let status = 'Upcoming';
    let dueInfo = '-';
    let shouldInclude = false;

    if (isCalendarJob) {
      let nextDueDate: Date | null = null;

      // SHARED parser (dateParse.ts contract): raw new Date() invalidated or
      // month/day-swapped DD-MM-YYYY job dates → wrong/missing planner rows.
      if (job.nextDueDate) {
        nextDueDate = parseWorkOrderDate(job.nextDueDate);
      } else if (job.lastDoneDate && job.frequencyValue && job.frequencyUnit) {
        const lastDone = parseWorkOrderDate(job.lastDoneDate);
        const freqVal = parseInt(job.frequencyValue) || 0;
        nextDueDate = lastDone ? new Date(lastDone) : null;
        if (nextDueDate) {
          switch (job.frequencyUnit) {
            case 'Days': nextDueDate.setDate(nextDueDate.getDate() + freqVal); break;
            case 'Weeks': nextDueDate.setDate(nextDueDate.getDate() + freqVal * 7); break;
            case 'Months': nextDueDate.setMonth(nextDueDate.getMonth() + freqVal); break;
            case 'Years': nextDueDate.setFullYear(nextDueDate.getFullYear() + freqVal); break;
          }
        }
      }

      if (nextDueDate) {
        const dueDateTime = new Date(nextDueDate);
        dueDateTime.setHours(0, 0, 0, 0);
        const daysUntilDue = Math.floor((dueDateTime.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

        let graceEndDate: Date;
        if (graceSettings.calendarGraceMode === 'CUSTOM_DAYS') {
          graceEndDate = new Date(dueDateTime);
          graceEndDate.setDate(graceEndDate.getDate() + graceSettings.calendarGraceDays);
        } else {
          graceEndDate = calculateCompanyStandardGraceEnd(dueDateTime, companyGraceConfig);
        }

        if (daysUntilDue < 0) {
          if (today > graceEndDate) {
            status = 'Overdue';
          } else {
            status = 'Due (Grace P)';
          }
          shouldInclude = true;
        } else if (dueDateTime <= horizonDate) {
          status = daysUntilDue === 0 ? 'Due' : 'Upcoming';
          shouldInclude = true;
        }

        dueInfo = nextDueDate.toISOString().split('T')[0];
      }
    } else if (isRHJob) {
      let rhSourceComponent: Component | undefined = component;
      if (component?.parentId) {
        rhSourceComponent = componentMap.get(component.parentId) || component;
      }

      const currentRH = parseFloat(String(rhSourceComponent?.currentCumulativeRH || '0')) || 0;
      const lastDoneRH = parseFloat(job.lastDoneRH || '0') || 0;
      const frequencyRH = parseInt(job.frequencyValue || '0') || job.intervalRunningHour || 0;

      const rhDue = lastDoneRH + frequencyRH;
      const rhRemaining = rhDue - currentRH;
      const projectedRH = currentRH + projectedRHIncrease;

      const graceHours = graceSettings.rhGraceHours;

      if (rhRemaining < -graceHours) {
        status = 'Overdue';
        shouldInclude = true;
      } else if (rhRemaining < 0) {
        status = 'Due (Grace P)';
        shouldInclude = true;
      } else if (rhDue <= projectedRH) {
        status = rhRemaining <= 0 ? 'Due' : 'Upcoming';
        shouldInclude = true;
      }

      dueInfo = `${rhDue.toLocaleString()} RH`;
    }

    if (!shouldInclude) continue;

    if (search) {
      const searchLower = search.toLowerCase();
      const jobTitle = (job.jobTitle || '').toLowerCase();
      const jobCode = (job.jobNo || '').toLowerCase();
      const compName = (component?.name || '').toLowerCase();
      const compCode = (component?.componentCode || '').toLowerCase();
      if (!jobTitle.includes(searchLower) && !jobCode.includes(searchLower) &&
          !compName.includes(searchLower) && !compCode.includes(searchLower)) {
        continue;
      }
    }

    const compCodeForLookup = component?.componentCode || job.componentCode || '';
    const woKey = `${job.juuid}::${compCodeForLookup}`;
    const relevantWO = woByJobAndComponent.get(woKey) || null;

    const savedDate = plannerDateMap.get(`${job.juuid}::${componentId}`) || null;
    const liveWO = liveWoByJobAndComponent.get(woKey) || null;
    const liveMark = liveWO ? marks.get(liveWO.wouuid) ?? null : null;

    const freq = job.frequencyValue
      ? `${job.frequencyValue} ${job.frequencyUnit || (isRHJob ? 'RH' : '')}`.trim()
      : '-';

    plannerItems.push({
      jobId: job.juuid,
      jobCode: job.jobNo || '-',
      jobTitle: job.jobTitle || '-',
      jobType: isCalendarJob ? 'CALENDAR' : 'RH',
      componentId,
      componentCode: component?.componentCode || job.componentCode || '-',
      componentName: component?.name || job.componentName || '-',
      assignedTo: job.assignedTo || 'Unassigned',
      maintenanceBasis: isCalendarJob ? 'Calendar' : 'Running Hours',
      frequency: freq,
      dueInfo,
      status,
      woNo: relevantWO?.workOrderNo || null,
      woStatus: relevantWO?.status || null,
      plannedDate: savedDate,
      woId: liveWO?.id || null,
      wouuid: liveWO?.wouuid || null,
      woDepartment: (liveWO as { department?: string | null } | null)?.department ?? null,
      batchRole: liveMark?.role || null,
      batchMasterId: liveMark?.masterWoId || null,
      batchMasterNo: liveMark ? woNoByUuid.get(liveMark.masterWoId) ?? null : null,
      batchSize: liveMark?.size || null,
    });
  }

  const statusPriority: Record<string, number> = {
    'Overdue': 0,
    'Due (Grace P)': 1,
    'Due': 2,
    'Upcoming': 3,
  };

  plannerItems.sort((a, b) => {
    const sPri = (statusPriority[a.status] ?? 99) - (statusPriority[b.status] ?? 99);
    if (sPri !== 0) return sPri;
    return 0;
  });

  return { items: plannerItems, total: plannerItems.length };
}

export async function savePlannedDate(vesselId: string, jobId: string, componentId: string, plannedDate: string | null) {
  if (!vesselId || !jobId || !componentId) {
    throw new ValidationError('vesselId, jobId, and componentId are required');
  }

  if (plannedDate !== null) {
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    if (!datePattern.test(plannedDate)) {
      throw new ValidationError('plannedDate must be in YYYY-MM-DD format or null');
    }
    const [year, month, day] = plannedDate.split('-').map(Number);
    const parsed = new Date(year, month - 1, day);
    if (isNaN(parsed.getTime()) || parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
      throw new ValidationError('plannedDate is not a valid calendar date');
    }
  }

  const database = await getDb();
  const existing = await database.select().from(plannerDates).where(
    and(
      eq(plannerDates.vesselId, vesselId),
      eq(plannerDates.jobId, jobId),
      eq(plannerDates.componentId, componentId)
    )
  );

  if (existing.length > 0) {
    const oldRow = existing[0] as any;
    await database.update(plannerDates)
      .set({ plannedDate: plannedDate || null })
      .where(
        and(
          eq(plannerDates.vesselId, vesselId),
          eq(plannerDates.jobId, jobId),
          eq(plannerDates.componentId, componentId)
        )
      );
    // Log field changes for sync
    await logFieldChanges('planner_dates', oldRow.pduuid, vesselId, oldRow, { ...oldRow, plannedDate: plannedDate || null }, null);
  } else {
    const newPduuid = randomUUID();
    const newRow = {
      pduuid: newPduuid,
      vesselId,
      jobId,
      componentId,
      plannedDate: plannedDate || null,
    };
    await database.insert(plannerDates).values(newRow);
    // Log INSERT for sync
    await logFieldChanges('planner_dates', newPduuid, vesselId, null, newRow, null);
  }

  return { success: true };
}

export async function bulkSavePlannedDate(
  vesselId: string,
  items: Array<{ jobId: string; componentId: string }>,
  plannedDate: string
) {
  if (!vesselId) {
    throw new ValidationError('vesselId is required');
  }
  if (!items || items.length === 0) {
    throw new ValidationError('At least one item is required');
  }
  if (items.length > 500) {
    throw new ValidationError('Maximum 500 items per bulk operation');
  }

  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(plannedDate)) {
    throw new ValidationError('plannedDate must be in YYYY-MM-DD format');
  }
  const [year, month, day] = plannedDate.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  if (isNaN(parsed.getTime()) || parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    throw new ValidationError('plannedDate is not a valid calendar date');
  }

  const database = await getDb();

  const result = await database.transaction(async (tx) => {
    let updated = 0;
    let inserted = 0;

    for (const item of items) {
      if (!item.jobId || !item.componentId) continue;

      const existing = await tx.select().from(plannerDates).where(
        and(
          eq(plannerDates.vesselId, vesselId),
          eq(plannerDates.jobId, item.jobId),
          eq(plannerDates.componentId, item.componentId)
        )
      );

      if (existing.length > 0) {
        const oldRow = existing[0] as any;
        await tx.update(plannerDates)
          .set({ plannedDate })
          .where(
            and(
              eq(plannerDates.vesselId, vesselId),
              eq(plannerDates.jobId, item.jobId),
              eq(plannerDates.componentId, item.componentId)
            )
          );
        // Log field changes for sync (pass tx as connection for transaction safety)
        await logFieldChanges('planner_dates', oldRow.pduuid, vesselId, oldRow, { ...oldRow, plannedDate }, null, tx);
        updated++;
      } else {
        const newPduuid = randomUUID();
        const newRow = {
          pduuid: newPduuid,
          vesselId,
          jobId: item.jobId,
          componentId: item.componentId,
          plannedDate,
        };
        await tx.insert(plannerDates).values(newRow);
        // Log INSERT for sync
        await logFieldChanges('planner_dates', newPduuid, vesselId, null, newRow, null, tx);
        inserted++;
      }
    }

    return { success: true, updated, inserted, total: updated + inserted };
  });

  return result;
}

/** Planner export: MASTER, or the Master's number for an Inherited work order (empty when not in a batch). */
const plannerBatchText = (item: { batchRole?: string | null; batchMasterNo?: string | null; batchSize?: number | null }): string =>
  item.batchRole === 'master' ? `MASTER (${item.batchSize ?? ''} work orders)` : item.batchRole === 'inherited' ? `INHERITED of ${item.batchMasterNo ?? ''}` : '';

export async function exportPlannerExcel(filters: WorkOrderPlannerFilters) {
  const XLSX = await import('xlsx');
  const data = await getWorkOrderPlannerData(filters);

  const rows = data.items.map((item, idx) => ({
    'S.No': idx + 1,
    'Component': item.componentName,
    'Job Code': item.jobCode,
    'Job Title': item.jobTitle,
    'Maintenance Basis': item.maintenanceBasis,
    'Frequency': item.frequency,
    'Due Date / RH': item.dueInfo,
    'Status': item.status,
    'Assigned To': item.assignedTo,
    'Work Order': item.woNo || '-',
    'WO Status': item.woStatus || '-',
    'Planned Date': item.plannedDate || '',
    'Batch / Master WO': plannerBatchText(item),
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 6 }, { wch: 30 }, { wch: 20 }, { wch: 40 },
    { wch: 16 }, { wch: 14 }, { wch: 16 }, { wch: 14 },
    { wch: 16 }, { wch: 25 }, { wch: 14 }, { wch: 14 }, { wch: 34 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Work Order Planner');

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return buffer;
}

export async function exportPlannerExcelFromItems(items: Array<{
  componentName: string;
  jobCode: string;
  jobTitle: string;
  maintenanceBasis: string;
  frequency: string;
  dueInfo: string;
  status: string;
  assignedTo: string;
  woNo: string | null;
  woStatus: string | null;
  plannedDate: string | null;
  batchRole?: string | null;
  batchMasterNo?: string | null;
  batchSize?: number | null;
}>) {
  const XLSX = await import('xlsx');

  const rows = items.map((item, idx) => ({
    'S.No': idx + 1,
    'Component': item.componentName,
    'Job Code': item.jobCode,
    'Job Title': item.jobTitle,
    'Maintenance Basis': item.maintenanceBasis,
    'Frequency': item.frequency,
    'Due Date / RH': item.dueInfo,
    'Status': item.status,
    'Assigned To': item.assignedTo,
    'Work Order': item.woNo || '-',
    'WO Status': item.woStatus || '-',
    'Planned Date': item.plannedDate || '',
    'Batch / Master WO': plannerBatchText(item),
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 6 }, { wch: 30 }, { wch: 20 }, { wch: 40 },
    { wch: 16 }, { wch: 14 }, { wch: 16 }, { wch: 14 },
    { wch: 16 }, { wch: 25 }, { wch: 14 }, { wch: 14 }, { wch: 34 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Work Order Planner');

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return buffer;
}

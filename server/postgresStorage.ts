import { withoutWorkOrderObservation } from '@shared/workOrders/observationWriteGuard';
import { randomUUID } from 'crypto';
import type { RhCascadeExecution, RhCascadeResult } from './modules/running-hours/utils/rhCascadeOperation';
import { findRhCascadeRequest, saveRhCascadeRequest } from './modules/running-hours/repositories/rhCascadeRequestRepository';
import { defectFileCommitContext } from './modules/defects/services/defectFileContext';
import { persistMaintenanceHistory, visibleMaintenanceHistory } from './modules/work-orders/utils/maintenanceHistoryPersistence';
import {
  type ApprovalFieldOverride,
  approvalValuesEqual,
  normalizeApprovalOverride,
  normalizeOfficeReviewerRoles,
  validateOfficeReviewerRoles,
  isOfficeReviewerField,
  sameOfficeReviewerRoles,
} from '../shared/officeReviewer';
import { eq, and, desc, sql, inArray, or, ilike, asc, gte, lte, lt, gt, isNull, not, getTableColumns } from 'drizzle-orm';
import { officeReviewConfigFromJob } from '@shared/officeReviewer';
import { normalizeJobDeactivationPermitRequired, type DeactivationPermitConfig } from '@shared/deactivationPermit';
import { planRoleMenuPermissionSave } from '@shared/accessControlPolicy';
import { masterUsers } from '@shared/schema'; // 28-Oct-2026: Work Instructions "who" names (getMasterUserNamesByIds)
import { levelsMatch } from '@shared/approvals/level';
import { getDb } from './db';
import type { FormsMasterDatabase, FormsMasterTransaction } from "./storage";
import { extractJobNoFromWorkOrderNo } from './utils/workOrderStatus';
import { defectSeriesPrefix, formatDefectNumber, highestInSeries, vcodeDefectSeriesPrefix, type DefectSide } from './utils/defectNumberSeries';
import {
  users,
  fleets,
  fleetClasses,
  vessels,
  pmsVesselSettings,
  companyStandardGraceSettings,
  type CompanyStandardGraceSettings,
  type InsertCompanyStandardGraceSettings,
  companyApprovalSettings,
  type CompanyApprovalSettings,
  defectApprovalSettings,
  type DefectApprovalSettings,
  masterUserVessels,
  makers,
  masterLists,
  masterListTypes,
  makerList,
  fleetComponents,
  fleetJobs,
  sfiDetails,
  masterData,
  components,
  rotationalItems,
  componentDocuments,
  jobWorkInstructionFiles,
  jobWorkInstructionLinks,
  type JobWorkInstructionFile,
  type JobWorkInstructionLink,
  type InsertJobWorkInstructionFile,
  type InsertJobWorkInstructionLink,
  pmsFormLibraryGroups,
  pmsFormLibrary,
  pmsFormLibraryRevisions,
  type PmsFormLibraryGroup,
  type InsertPmsFormLibraryGroup,
  type PmsFormLibraryForm,
  type InsertPmsFormLibraryForm,
  type PmsFormLibraryRevision,
  type InsertPmsFormLibraryRevision,
  jobFormRequirements,
  type JobFormRequirement,
  type InsertJobFormRequirement,
  workOrderForms,
  workOrderFormVersions,
  workOrderFormEvents,
  workOrderFormSaves,
  workOrderFormSessions,
  type WorkOrderFormRow,
  type InsertWorkOrderFormRow,
  type WorkOrderFormVersion,
  type InsertWorkOrderFormVersion,
  type WorkOrderFormEvent,
  type InsertWorkOrderFormEvent,
  type WorkOrderFormSave,
  type InsertWorkOrderFormSave,
  type WorkOrderFormSession,
  type InsertWorkOrderFormSession,
  componentClassRegulatory,
  componentMaintenanceHistory,
  componentRequisitions,
  runningHoursAudit,
  jobs,
  workOrders,
  spares,
  sparesHistory,
  storesItems,
  storesLedger,
  defects,
  defectClosureHistory,
  defectActions,
  defectAttachments,
  defectSequences,
  recurringDefects,
  recurringDefectLinks,
  alertPolicies,
  alertEvents,
  alertDeliveries,
  alertConfig,
  alertAcknowledgements,
  formDefinitions,
  formVersions,
  formVersionUsage,
  changeRequest,
  changeRequestApproval,
  changeRequestAttachment,
  changeRequestComment,
  ihmItems,
  ihmMaintenanceLog,
  fleetVesselMapping,
  fleetComponentMapping,
  fleetJobVesselMapping,
  fleetSpareVesselMapping,
  certificates,
  surveys,
  workOrderExecutionDetails,
  workOrderExecutions,
  type User,
  type InsertUser,
  type Fleet,
  type InsertFleet,
  type FleetClass,
  type InsertFleetClass,
  type Vessel,
  type InsertVessel,
  type PmsVesselSettings,
  type InsertPmsVesselSettings,
  type Maker,
  type InsertMaker,
  type MasterList,
  type InsertMasterList,
  type MasterListType,
  type InsertMasterListType,
  type MakerList,
  type InsertMakerList,
  type FleetComponents,
  type InsertFleetComponents,
  type SfiDetails,
  type InsertSfiDetails,
  type MasterData,
  type InsertMasterData,
  type Component,
  type InsertComponent,
  type ComponentDocument,
  type InsertComponentDocument,
  type ComponentClassRegulatory,
  type InsertComponentClassRegulatory,
  type ComponentMaintenanceHistory,
  type InsertComponentMaintenanceHistory,
  type ComponentRequisition,
  type InsertComponentRequisition,
  type RunningHoursAudit,
  type InsertRunningHoursAudit,
  type Job,
  type InsertJob,
  type WorkOrder,
  type InsertWorkOrder,
  type Spare,
  type InsertSpare,
  type SpareHistory,
  type InsertSpareHistory,
  type StoresItem,
  type InsertStoresItem,
  type StoresLedger,
  type InsertStoresLedger,
  type Defect,
  type InsertDefect,
  type DefectAction,
  type InsertDefectAction,
  type DefectAttachment,
  type InsertDefectAttachment,
  type RecurringDefect,
  type InsertRecurringDefect,
  type RecurringDefectLink,
  type InsertRecurringDefectLink,
  type AlertPolicy,
  type InsertAlertPolicy,
  type AlertEvent,
  type InsertAlertEvent,
  type AlertDelivery,
  type InsertAlertDelivery,
  type AlertConfig,
  type InsertAlertConfig,
  type AlertAcknowledgement,
  type InsertAlertAcknowledgement,
  type FormDefinition,
  type InsertFormDefinition,
  type FormVersion,
  type InsertFormVersion,
  type FormVersionUsage,
  type InsertFormVersionUsage,
  type ChangeRequest,
  type InsertChangeRequest,
  type ChangeRequestApproval,
  type InsertChangeRequestApproval,
  type ChangeRequestAttachment,
  type InsertChangeRequestAttachment,
  type ChangeRequestComment,
  type InsertChangeRequestComment,
  type IhmItem,
  type InsertIhmItem,
  type IhmMaintenanceLog,
  type InsertIhmMaintenanceLog,
  type FleetVesselMapping,
  type InsertFleetVesselMapping,
  type FleetComponentMapping,
  type Certificate,
  type InsertCertificate,
  type Survey,
  type InsertSurvey,
  type WorkOrderExecutionDetails,
  type InsertWorkOrderExecutionDetails,
  type WorkOrderExecution,
  type InsertWorkOrderExecution,
  type InsertFleetComponentMapping,
  type FleetJobVesselMapping,
  type InsertFleetJobVesselMapping,
  type FleetSpareVesselMapping,
  type InsertFleetSpareVesselMapping,
  importHistory,
  importChangeLog,
  auditLog,
  bulkImportHistory,
  bulkImportErrors,
  type ImportHistory,
  type InsertImportHistory,
  type ImportChangeLog,
  type InsertImportChangeLog,
  type AuditLog,
  type InsertAuditLog,
  type DefectClosureHistory,
  type BulkImportHistory,
  type InsertBulkImportHistory,
  type BulkImportError,
  type InsertBulkImportError,
  locations,
  spareComponentLinks,
  spareLocationStock,
  inventoryTransactions,
  jobComponentLinks,
  type Location,
  type InsertLocation,
  type SpareComponentLink,
  type InsertSpareComponentLink,
  type SpareLocationStock,
  type InsertSpareLocationStock,
  type InventoryTransaction,
  type InsertInventoryTransaction,
  type InventoryEventType,
  type InventoryReferenceType,
  type SpareWithInventory,
  type JobComponentLink,
  type InsertJobComponentLink,
  workOrderPostponements,
  type WorkOrderPostponement,
  type InsertWorkOrderPostponement,
  fleetSpares,
  type FleetSpares,
  type InsertFleetSpares,
  superintendentNotifications,
  type SuperintendentNotification,
  type InsertSuperintendentNotification,
  workOrderAnomalies,
  type WorkOrderAnomaly,
  type InsertWorkOrderAnomaly,
  admnRoleMaster,
  admMenumasterAc,
  admRoleMenuAccess,
  type AdmnRoleMaster,
  type AdmMenumasterAc,
  type AdmRoleMenuAccess,
  approvalWorkflowConfig,
  type ApprovalWorkflowConfig,
  mocApprovers,
  woPostponementApprovals,
  type WoPostponementApproval,
  type InsertWoPostponementApproval,
} from '@shared/schema';
import { logFieldChanges, logSoftDelete, FileSyncProcessor } from './modules/sync';
import { readingDayLocalExpr, targetReadingDay } from './modules/running-hours/repositories/dateUpdatedLocalSql';
import { canonicalizeReadingDateInput, requireReadingDayInput, parseReadingDayStrict, formatReadingDay } from './modules/running-hours/utils/readingDate';
import { validateRHMonotonicity } from './modules/running-hours/utils/rhValidation';
import { ValidationError } from './modules/shared/errors';
import { getAuditActor, getRequestContext } from './middleware/requestContext';
import { estimateRhDueDate, resolveAuthoritativeRhComponent } from './services/rhDueDateService';

function enforceFreshRHMonotonicity(input: {
  currentRH: number;
  submittedRH: number;
  currentRHDate?: string | null;
  submittedRHDate?: string | null;
  approvedReset?: boolean;
}) {
  const result = validateRHMonotonicity(input);
  if (!result.allowed) {
    throw new ValidationError(result.message, {
      code: 'LOWER_THAN_CURRENT_RH',
      currentRH: result.currentRH,
      submittedRH: result.submittedRH,
      delta: result.delta,
      currentRHDate: result.currentRHDate,
      submittedRHDate: result.submittedRHDate,
      monotonicity: result,
    });
  }
  return result;
}

// Task #394: which side observed/entered an RH reading — feeds running_hours_audit.origin_side
// for the canonical latest-reading-wins comparator (ship wins exact-date ties). Cached after
// first resolution; falls back to null (legacy rank) if the role cannot be resolved.
let cachedRhOriginSide: string | null | undefined;
async function getRhOriginSide(): Promise<string | null> {
  if (cachedRhOriginSide !== undefined) return cachedRhOriginSide;
  try {
    const { getInstanceRole } = await import('./modules/sync/syncRole');
    cachedRhOriginSide = await getInstanceRole(); // 'ship' | 'shore'
  } catch {
    cachedRhOriginSide = null;
  }
  return cachedRhOriginSide;
}

/**
 * PostgreSQL Storage Implementation
 * Module 1: Core Reference Data (users, fleets, vessels, pms_vessel_settings)
 * 
 * This file implements IStorage methods using PostgreSQL via Drizzle ORM.
 * Additional modules will be added incrementally.
 */
/**
 * Property names on `work_orders` whose column is integer- or numeric-backed.
 *
 * Schema-derived on purpose. The previous hand-written list silently failed to cover
 * migration 139's `wo_completion_rh`, so every calendar-based work-order completion 500'd.
 * Keying off `columnType` (PgInteger / PgNumeric / …) rather than `dataType` is deliberate:
 * Drizzle represents PgNumeric as a JS *string* to preserve precision, so a `dataType`
 * filter would miss exactly the decimal columns that break.
 *
 * Computed lazily once — getTableColumns is cheap but this runs on every WO update.
 */
let _woNumericFields: string[] | null = null;
export function getWorkOrderNumericFields(): string[] {
  if (_woNumericFields) return _woNumericFields;
  try {
    const cols = getTableColumns(workOrders as any) as Record<string, any>;
    _woNumericFields = Object.entries(cols)
      .filter(([, c]) => /numeric|decimal|integer|bigint|real|double|serial/i.test(String(c?.columnType ?? '')))
      .map(([prop]) => prop);
  } catch {
    // Never let introspection failure break a save — fall back to the known offenders.
    _woNumericFields = ['maintenanceIntervalValue', 'intervalRunningHour', 'woCompletionRh', 'missedCycles', 'daysLate'];
  }
  return _woNumericFields;
}

export type VerificationReturnReopenInput = {
  defectDuuid: string;
  approvalRequestUuid: string;
  rejectedByUserUuid: string;
  rejectedByName: string;
  rejectedByPosition: string;
  rejectionReason: string;
};

export async function reopenDefectAfterVerificationReturnTx(
  tx: any,
  input: VerificationReturnReopenInput,
): Promise<{ history: DefectClosureHistory; defect: Defect; alreadyApplied: boolean }> {
  const existingHistory = (await tx.select().from(defectClosureHistory)
    .where(eq(defectClosureHistory.approvalRequestUuid, input.approvalRequestUuid))
    .limit(1))[0];
  if (existingHistory) {
    const current = (await tx.select().from(defects)
      .where(eq(defects.duuid, input.defectDuuid)).limit(1))[0];
    if (!current) throw new Error(`Defect ${input.defectDuuid} not found`);
    return { history: existingHistory, defect: current, alreadyApplied: true };
  }

  // The defect row serializes attempt numbering and prevents a replay from
  // clearing a later closeout cycle.
  const current = (await tx.select().from(defects)
    .where(eq(defects.duuid, input.defectDuuid)).limit(1).for('update'))[0];
  if (!current) throw new Error(`Defect ${input.defectDuuid} not found`);

  const afterLockHistory = (await tx.select().from(defectClosureHistory)
    .where(eq(defectClosureHistory.approvalRequestUuid, input.approvalRequestUuid))
    .limit(1))[0];
  if (afterLockHistory) {
    return { history: afterLockHistory, defect: current, alreadyApplied: true };
  }

  const [{ nextAttempt }] = await tx.select({
    nextAttempt: sql<number>`coalesce(max(${defectClosureHistory.attemptNumber}), 0) + 1`,
  }).from(defectClosureHistory)
    .where(eq(defectClosureHistory.defectDuuid, input.defectDuuid));

  const history = (await tx.insert(defectClosureHistory).values({
    defectDuuid: current.duuid,
    vesselId: current.vesselId,
    attemptNumber: Number(nextAttempt),
    priorStatus: current.status,
    closedOutByName: current.closedOutByName,
    closedOutByRank: current.closedOutByRank,
    confirmCompleted: current.confirmCompleted === true,
    dateCompleted: current.dateCompleted,
    closedByName: current.closedByName,
    closedByRank: current.closedByRank,
    closureComment: current.closureComment,
    closedBy: current.closedBy,
    closedOn: current.closedOn,
    // Preserve explicit IDs. Retain the old shared-list fallback for pre-separation
    // closures; new C1 documents never migrate/copy the legacy list.
    closureFiles: (Array.isArray(current.closureFiles) && current.closureFiles.length > 0)
      ? current.closureFiles
      : (Array.isArray(current.partCAttachments) && current.partCAttachments.length > 0
        ? current.partCAttachments
        : Array.isArray(current.attachments) ? current.attachments : [])
          .map((a: any) => a?.id).filter((id: any) => typeof id === 'string' && id.length > 0),
    rejectedByUserUuid: input.rejectedByUserUuid,
    rejectedByName: input.rejectedByName,
    rejectedByPosition: input.rejectedByPosition,
    rejectionReason: input.rejectionReason,
    approvalRequestUuid: input.approvalRequestUuid,
    createdByUuid: input.rejectedByUserUuid,
    updatedByUuid: input.rejectedByUserUuid,
  }).returning())[0];

  const reopened = (await tx.update(defects).set({
    status: 'Open',
    confirmCompleted: false,
    dateCompleted: null,
    closedOutByName: null,
    closedOutByRank: null,
    closedByName: null,
    closedByRank: null,
    closureComment: null,
    closedBy: null,
    closedOn: null,
    closureFiles: null,
    verified: false,
    dateVerified: null,
    verifiedDate: null,
    verifiedByName: null,
    verifiedByOfficePosition: null,
    updatedByUuid: input.rejectedByUserUuid,
    updatedAt: new Date(),
    // isDeferred and targetCloseDate intentionally remain unchanged.
  }).where(eq(defects.duuid, current.duuid)).returning())[0];
  if (!reopened) throw new Error(`Defect ${input.defectDuuid} could not be reopened`);

  const actor = getAuditActor();
  await tx.insert(auditLog).values({
    userId: input.rejectedByUserUuid,
    vesselCode: current.vesselId,
    entityType: 'defect_closure_history',
    entityId: current.duuid,
    actionType: 'reject',
    fieldName: 'verification',
    oldValue: current.status,
    newValue: 'Open',
    source: 'system',
    payload: {
      actorLabel: input.rejectedByName || actor.actorLabel,
      actorType: actor.actorType,
      actorEmail: actor.actorEmail,
      actorRole: input.rejectedByPosition || actor.actorRole,
      approvalRequestUuid: input.approvalRequestUuid,
      closureHistoryUuid: history.dchuuid,
      attemptNumber: history.attemptNumber,
      reason: input.rejectionReason,
    },
  });

  try {
    await logFieldChanges(
      'defects', current.duuid, current.vesselId || null,
      current, reopened, input.rejectedByUserUuid, tx,
    );
  } catch (e) {
    console.error('[FieldLogger] defect verification return reopen:', e);
  }

  return { history, defect: reopened, alreadyApplied: false };
}

export class PostgresStorage {
  async getFormsMasterDatabase(): Promise<FormsMasterDatabase> { return getDb(); }
  async withFormsMasterTransaction<T>(callback: (tx: FormsMasterTransaction) => Promise<T>): Promise<T> {
    return (await getDb()).transaction(callback);
  }

  private async insertWithSequenceRepair<T>(
    tableName: string,
    insertFn: () => Promise<T>
  ): Promise<T> {
    try {
      return await insertFn();
    } catch (error: any) {
      const isPkeyViolation =
        error?.code === '23505' &&
        error?.constraint?.endsWith('_pkey');
      if (!isPkeyViolation) throw error;

      console.warn(
        `[SequenceRepair] Primary key collision on "${tableName}" — resetting sequence`
      );
      const db = await getDb();
      await db.execute(
        sql.raw(
          `SELECT setval('${tableName}_id_seq', (SELECT COALESCE(MAX(id), 0) FROM "${tableName}"))`
        )
      );
      return await insertFn();
    }
  }

  private async insertStoresLedgerEntry(values: InsertStoresLedger, txConn?: any): Promise<void> {
    const conn = txConn || await getDb();
    const result = await conn.insert(storesLedger).values(values).returning();
    // Sync field logging — INSERT (best-effort)
    if (result[0]) {
      try { await logFieldChanges('stores_ledger', result[0].sluuid, result[0].vesselId || null, null, result[0], values.userId || 'system'); } catch (e) { console.error('[FieldLogger] stores_ledger create:', e); }
    }
  }

  async createStoresLedgerEntryForImport(values: InsertStoresLedger): Promise<void> {
    return this.insertStoresLedgerEntry(values);
  }

  // ============= USERS (Module 1) =============
  
  async getUser(id: number): Promise<User | undefined> {
    const db = await getDb();
    const result = await db.select().from(users).where(eq(users.id, id));
    return result[0];
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const db = await getDb();
    const result = await db.select().from(users).where(eq(users.username, username));
    return result[0];
  }

  async createUser(user: InsertUser): Promise<User> {
    const db = await getDb();
    const result = await db.insert(users).values(user).returning();
    return result[0];
  }

  async getUsers(): Promise<User[]> {
    const db = await getDb();
    return await db.select().from(users);
  }

  async updateUser(id: number, data: Partial<User>): Promise<User> {
    const db = await getDb();
    const result = await db.update(users)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`User ${id} not found`);
    }
    return result[0];
  }

  async deleteUser(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(users).where(eq(users.id, id));
  }

  // ============= FLEETS (Module 1) =============

  async getFleets(): Promise<Fleet[]> {
    const db = await getDb();
    return await db.select().from(fleets);
  }

  async getFleet(id: string): Promise<Fleet | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleets).where(eq(fleets.id, id));
    return result[0];
  }

  async getFleetByCode(code: string): Promise<Fleet | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleets).where(eq(fleets.code, code));
    return result[0];
  }

  async createFleet(fleet: InsertFleet): Promise<Fleet> {
    const db = await getDb();
    const result = await db.insert(fleets).values(fleet).returning();
    return result[0];
  }

  async updateFleet(id: string, data: Partial<Fleet>): Promise<Fleet> {
    const db = await getDb();
    const result = await db.update(fleets)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(fleets.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Fleet ${id} not found`);
    }
    return result[0];
  }

  async deleteFleet(id: string): Promise<void> {
    const db = await getDb();
    await db.delete(fleets).where(eq(fleets.id, id));
  }

  // ============= FLEET CLASSES (Module 1) =============

  async getFleetClasses(fleetId: string): Promise<FleetClass[]> {
    const db = await getDb();
    return await db.select().from(fleetClasses)
      .where(and(eq(fleetClasses.fleetId, fleetId), eq(fleetClasses.isDeleted, false)));
  }

  async createFleetClass(data: InsertFleetClass): Promise<FleetClass> {
    const db = await getDb();
    const result = await db.insert(fleetClasses).values(data).returning();
    return result[0];
  }

  async updateFleetClass(fcuuid: string, data: Partial<FleetClass>): Promise<FleetClass> {
    const db = await getDb();
    const result = await db.update(fleetClasses)
      .set({ ...data, updatedAt: new Date() })
      .where(and(eq(fleetClasses.fcuuid, fcuuid), eq(fleetClasses.isDeleted, false)))
      .returning();
    if (!result[0]) {
      throw new Error(`Fleet class ${fcuuid} not found`);
    }
    return result[0];
  }

  async deleteFleetClass(fcuuid: string): Promise<void> {
    const db = await getDb();
    const existing = await db.select().from(fleetClasses)
      .where(and(eq(fleetClasses.fcuuid, fcuuid), eq(fleetClasses.isDeleted, false)));
    if (!existing[0]) {
      throw new Error(`Fleet class ${fcuuid} not found`);
    }
    await db.update(fleetClasses)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(eq(fleetClasses.fcuuid, fcuuid));
    await db.update(vessels)
      .set({ classId: null, updatedAt: new Date() })
      .where(eq(vessels.classId, fcuuid));
  }

  async assignVesselToClass(vesselId: string, classId: string | null): Promise<Vessel> {
    const db = await getDb();
    const vesselResult = await db.select().from(vessels).where(eq(vessels.vuuid, vesselId));
    if (!vesselResult[0]) {
      throw new Error(`Vessel ${vesselId} not found`);
    }
    const vessel = vesselResult[0];

    if (classId) {
      const classResult = await db.select().from(fleetClasses)
        .where(and(eq(fleetClasses.fcuuid, classId), eq(fleetClasses.isDeleted, false)));
      if (!classResult[0]) {
        throw new Error(`Fleet class ${classId} not found`);
      }
      const fc = classResult[0];
      const fleetResult = await db.select().from(fleets).where(eq(fleets.fuuid, fc.fleetId));
      if (!fleetResult[0] || fleetResult[0].id !== vessel.fleetId) {
        throw new Error(`Class does not belong to the vessel's fleet`);
      }
    }

    const result = await db.update(vessels)
      .set({ classId, updatedAt: new Date() })
      .where(eq(vessels.vuuid, vesselId))
      .returning();
    return result[0];
  }

  // ============= VESSELS (Module 1) =============

  async getVessels(options: { includeDeleted?: boolean } = {}): Promise<Array<{id: string, vuuid: string, name: string, code: string, vCode: string | null, imoNumber: string | null, vesselType: string | null}>> {
    const db = await getDb();
    const result = options.includeDeleted
      ? await db.select().from(vessels)
      : await db.select().from(vessels).where(or(eq(vessels.isDeleted, false), isNull(vessels.isDeleted)));
    return result.map(v => ({
      id: v.id,
      vuuid: v.vuuid,
      name: v.name,
      code: v.code,
      vCode: v.vCode ?? null,
      imoNumber: v.imoNumber ?? null,
      vesselType: v.vesselType ?? null,
    }));
  }

  async getVessel(id: string, options: { includeDeleted?: boolean } = {}): Promise<Vessel | undefined> {
    const db = await getDb();
    const result = await db.select().from(vessels).where(options.includeDeleted
      ? eq(vessels.vuuid, id)
      : and(eq(vessels.vuuid, id), or(eq(vessels.isDeleted, false), isNull(vessels.isDeleted))));
    return result[0];
  }

  async getVesselByCode(code: string, options: { includeDeleted?: boolean } = {}): Promise<Vessel | undefined> {
    const db = await getDb();
    const result = await db.select().from(vessels).where(options.includeDeleted
      ? eq(vessels.code, code)
      : and(eq(vessels.code, code), or(eq(vessels.isDeleted, false), isNull(vessels.isDeleted))));
    return result[0];
  }

  async getVesselIdByName(vesselName: string, options: { includeDeleted?: boolean } = {}): Promise<string | undefined> {
    const db = await getDb();
    const result = await db.select().from(vessels).where(options.includeDeleted
      ? eq(vessels.name, vesselName)
      : and(eq(vessels.name, vesselName), or(eq(vessels.isDeleted, false), isNull(vessels.isDeleted))));
    return result[0]?.vuuid;
  }

  async createVessel(vessel: InsertVessel): Promise<Vessel> {
    const db = await getDb();
    const result = await db.insert(vessels).values(vessel).returning();
    return result[0];
  }

  async updateVessel(id: string, data: Partial<Vessel>): Promise<Vessel> {
    const db = await getDb();
    const result = await db.update(vessels)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(vessels.vuuid, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Vessel ${id} not found`);
    }
    return result[0];
  }

  async deleteVessel(id: string): Promise<void> {
    const db = await getDb();
    await db.delete(vessels).where(eq(vessels.vuuid, id));
  }

  // ============= PMS VESSEL SETTINGS (Module 1) =============

  async getPmsVesselSettings(vesselId: string): Promise<PmsVesselSettings | undefined> {
    const db = await getDb();
    const result = await db.select().from(pmsVesselSettings)
      .where(eq(pmsVesselSettings.vesselId, vesselId));
    return result[0];
  }

  async getAllPmsVesselSettings(): Promise<PmsVesselSettings[]> {
    const db = await getDb();
    return await db.select().from(pmsVesselSettings);
  }

  async createPmsVesselSettings(settings: InsertPmsVesselSettings): Promise<PmsVesselSettings> {
    const db = await getDb();
    const result = await db.insert(pmsVesselSettings).values(settings).returning();
    return result[0];
  }

  async updatePmsVesselSettings(id: number, data: Partial<PmsVesselSettings>): Promise<PmsVesselSettings> {
    const db = await getDb();
    const result = await db.update(pmsVesselSettings)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(pmsVesselSettings.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`PMS Vessel Settings ${id} not found`);
    }
    return result[0];
  }

  async upsertPmsVesselSettings(settings: InsertPmsVesselSettings): Promise<PmsVesselSettings> {
    const existing = await this.getPmsVesselSettings(settings.vesselId);
    
    if (existing) {
      return await this.updatePmsVesselSettings(existing.id, settings);
    } else {
      return await this.createPmsVesselSettings(settings);
    }
  }

  async deletePmsVesselSettings(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(pmsVesselSettings).where(eq(pmsVesselSettings.id, id));
  }

  // ============= MODULE 2: MAKERS (using maker_list table) =============

  async getMakers(search?: string): Promise<MakerList[]> {
    const db = await getDb();
    if (search) {
      const searchPattern = `%${search}%`;
      const result = await db.select().from(makerList)
        .where(or(
          ilike(makerList.makerName, searchPattern),
          ilike(makerList.makerCode, searchPattern)
        ))
        .orderBy(asc(makerList.makerName));
      return result;
    }
    return await db.select().from(makerList).orderBy(asc(makerList.makerName));
  }

  async getMakerById(id: number): Promise<MakerList | undefined> {
    const db = await getDb();
    const result = await db.select().from(makerList).where(eq(makerList.id, id));
    return result[0];
  }

  async createMaker(maker: InsertMakerList): Promise<MakerList> {
    const db = await getDb();
    // Generate makerCode if not provided
    let makerCode = maker.makerCode;
    if (!makerCode) {
      const allMakers = await db.select({ id: makerList.id }).from(makerList);
      const nextId = allMakers.length > 0 ? Math.max(...allMakers.map(m => m.id)) + 1 : 1;
      makerCode = `MKR-${String(nextId).padStart(6, '0')}`;
    }
    const result = await db.insert(makerList).values({
      ...maker,
      makerCode,
    }).returning();
    return result[0];
  }

  async updateMaker(id: number, data: Partial<InsertMakerList>): Promise<MakerList> {
    const db = await getDb();
    const result = await db.update(makerList)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(makerList.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Maker with id ${id} not found`);
    }
    return result[0];
  }

  async deleteMaker(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(makerList).where(eq(makerList.id, id));
  }

  // ============= MODULE 2: MASTER LISTS =============

  async getMasterLists(listType?: string): Promise<MasterList[]> {
    const db = await getDb();
    if (listType) {
      return await db.select().from(masterLists)
        .where(and(eq(masterLists.listType, listType), eq(masterLists.isActive, true)))
        .orderBy(asc(masterLists.listType), asc(masterLists.displayOrder));
    }
    return await db.select().from(masterLists)
      .where(eq(masterLists.isActive, true))
      .orderBy(asc(masterLists.listType), asc(masterLists.displayOrder));
  }

  async getMasterListById(id: number): Promise<MasterList | undefined> {
    const db = await getDb();
    const result = await db.select().from(masterLists).where(eq(masterLists.id, id));
    return result[0];
  }

  async getMasterListsByType(listType: string): Promise<MasterList[]> {
    return this.getMasterLists(listType);
  }

  async createMasterList(list: InsertMasterList): Promise<MasterList> {
    const db = await getDb();
    const result = await db.insert(masterLists).values(list).returning();
    return result[0];
  }

  async updateMasterList(id: number, data: Partial<InsertMasterList>): Promise<MasterList> {
    const db = await getDb();
    const [saved] = await db.select().from(masterLists).where(eq(masterLists.id, id));
    if (saved && ['classificationSociety', 'surveyType'].includes(saved.listType) &&
        ((data.listKey !== undefined && data.listKey !== saved.listKey) ||
         (data.listType !== undefined && data.listType !== saved.listType))) {
      throw Object.assign(new Error('Regulatory master codes are permanent. Edit the display label or retire the value instead.'), { statusCode: 400 });
    }
    if (saved?.listType === 'spareCategory' &&
      ((data.listKey !== undefined && data.listKey !== saved.listKey) ||
       (data.listType !== undefined && data.listType !== saved.listType))) {
      throw Object.assign(new Error('Spare Category keys are permanent. Edit the display label instead.'), { statusCode: 400 });
    }
    const result = await db.update(masterLists)
      .set(data)
      .where(eq(masterLists.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Master list with id ${id} not found`);
    }
    return result[0];
  }

  async deleteMasterList(id: number): Promise<void> {
    const db = await getDb();
    const [saved] = await db.select().from(masterLists).where(eq(masterLists.id, id));
    if (saved && ['classificationSociety', 'surveyType'].includes(saved.listType)) {
      // Retire only these types; referenced historical entries remain readable and restorable.
      await db.update(masterLists).set({ isActive: false, updatedAt: new Date(),
        updatedByUuid: getRequestContext()?.userId ?? null }).where(eq(masterLists.id, id));
      return;
    }
    if (saved?.listType === 'spareCategory') {
      const used = await db.select({ id: spares.id }).from(spares).where(eq(spares.spareCategory, saved.listKey)).limit(1);
      const fleetUsed = await db.select({ id: fleetSpares.id }).from(fleetSpares).where(eq(fleetSpares.spareCategory, saved.listKey)).limit(1);
      if (used.length || fleetUsed.length || ['essential', 'optimum', 'general'].includes(saved.listKey)) {
        throw Object.assign(new Error('This Spare Category is a policy category or is in use. Deactivate it instead of deleting it.'), { statusCode: 400 });
      }
    }
    await db.delete(masterLists).where(eq(masterLists.id, id));
  }

  // ============= MODULE 2: MASTER LIST TYPES =============
  // DB-backed registry of list types (replaces hardcoded LIST_TYPES constant).
  // All queries filter out soft-deleted rows unless explicitly asked.

  async getMasterListTypes(section?: string): Promise<MasterListType[]> {
    const db = await getDb();
    const conds = [eq(masterListTypes.isDeleted, false), eq(masterListTypes.isActive, true)];
    if (section) conds.push(eq(masterListTypes.section, section));
    return await db.select().from(masterListTypes)
      .where(and(...conds))
      .orderBy(asc(masterListTypes.section), asc(masterListTypes.displayOrder), asc(masterListTypes.label));
  }

  async getAllMasterListTypesIncludingInactive(section?: string): Promise<MasterListType[]> {
    const db = await getDb();
    const conds = [eq(masterListTypes.isDeleted, false)];
    if (section) conds.push(eq(masterListTypes.section, section));
    return await db.select().from(masterListTypes)
      .where(and(...conds))
      .orderBy(asc(masterListTypes.section), asc(masterListTypes.displayOrder), asc(masterListTypes.label));
  }

  async getMasterListTypeById(id: number): Promise<MasterListType | undefined> {
    const db = await getDb();
    const result = await db.select().from(masterListTypes)
      .where(and(eq(masterListTypes.id, id), eq(masterListTypes.isDeleted, false)));
    return result[0];
  }

  async getMasterListTypeByKey(key: string): Promise<MasterListType | undefined> {
    const db = await getDb();
    const result = await db.select().from(masterListTypes)
      .where(and(eq(masterListTypes.listTypeKey, key), eq(masterListTypes.isDeleted, false)));
    return result[0];
  }

  async createMasterListType(data: InsertMasterListType & { createdByUuid?: string | null }): Promise<MasterListType> {
    const db = await getDb();
    const result = await db.insert(masterListTypes).values(data).returning();
    return result[0];
  }

  async updateMasterListType(
    id: number,
    data: Partial<InsertMasterListType> & { updatedByUuid?: string | null }
  ): Promise<MasterListType> {
    const db = await getDb();
    const result = await db.update(masterListTypes)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(masterListTypes.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Master list type with id ${id} not found`);
    }
    return result[0];
  }

  async softDeleteMasterListType(id: number, userUuid?: string | null): Promise<void> {
    const db = await getDb();
    await db.update(masterListTypes)
      .set({ isDeleted: true, isActive: false, updatedAt: new Date(), updatedByUuid: userUuid ?? null })
      .where(eq(masterListTypes.id, id));
  }

  async countMasterListItemsByType(listTypeKey: string): Promise<number> {
    const db = await getDb();
    const result = await db.select({ count: sql<number>`count(*)::int` })
      .from(masterLists)
      .where(eq(masterLists.listType, listTypeKey));
    return Number(result[0]?.count || 0);
  }

  // ============= MODULE 2: MAKER LIST =============

  async getMakerList(): Promise<MakerList[]> {
    const db = await getDb();
    return await db.select().from(makerList).where(eq(makerList.isActive, true));
  }

  async getMakerListItem(id: number): Promise<MakerList | undefined> {
    const db = await getDb();
    const result = await db.select().from(makerList).where(eq(makerList.id, id));
    return result[0];
  }

  async getMakerListByCode(makerCode: string): Promise<MakerList | undefined> {
    const db = await getDb();
    const result = await db.select().from(makerList).where(eq(makerList.makerCode, makerCode));
    return result[0];
  }

  async createMakerListItem(maker: InsertMakerList): Promise<MakerList> {
    const db = await getDb();
    const result = await db.insert(makerList).values({
      makerCode: maker.makerCode,
      makerName: maker.makerName,
      address: maker.address || null,
      addressId: maker.addressId || null,
      isActive: maker.isActive ?? true,
    }).returning();
    return result[0];
  }

  async updateMakerListItem(id: number, data: Partial<MakerList>): Promise<MakerList> {
    const db = await getDb();
    const result = await db.update(makerList)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(makerList.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Maker list item with id ${id} not found`);
    }
    return result[0];
  }

  async deleteMakerListItem(id: number): Promise<void> {
    const db = await getDb();
    // Soft delete by setting isActive to false
    await db.update(makerList)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(makerList.id, id));
  }

  // ============= MODULE 2A: FLEET COMPONENTS =============

  async getFleetComponents(): Promise<FleetComponents[]> {
    const db = await getDb();
    return await db.select().from(fleetComponents)
      .where(and(eq(fleetComponents.isActive, true), eq(fleetComponents.isDeleted, false)));
  }

  async getFleetComponent(id: number): Promise<FleetComponents | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleetComponents).where(eq(fleetComponents.id, id));
    return result[0];
  }

  async getFleetComponentByCode(fleetEquipmentCode: string): Promise<FleetComponents | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleetComponents)
      .where(eq(fleetComponents.fleetEquipmentCode, fleetEquipmentCode));
    return result[0];
  }

  async createFleetComponent(data: InsertFleetComponents): Promise<FleetComponents> {
    const db = await getDb();
    const result = await db.insert(fleetComponents).values({
      parentFleetEquipmentCode: data.parentFleetEquipmentCode || null,
      fleetEquipmentCode: data.fleetEquipmentCode,
      fleetEquipmentName: data.fleetEquipmentName,
      componentCategory: data.componentCategory || null,
      makerName: data.makerName || null,
      makerCode: data.makerCode || null,
      model: data.model || null,
      modelCode: data.modelCode || null,
      location: data.location || null,
      rating: data.rating || null,
      eqptSystemDept: data.eqptSystemDept || null,
      notes: data.notes || null,
      isActive: data.isActive ?? true,
      sortOrder: data.sortOrder || 0,
      createdByUuid: data.createdByUuid || null,
      updatedByUuid: data.updatedByUuid || null,
      isDeleted: data.isDeleted || false,
      isSync: data.isSync || false,
    }).returning();
    return result[0];
  }

  async updateFleetComponent(id: number, data: Partial<FleetComponents>): Promise<FleetComponents> {
    const db = await getDb();
    const result = await db.update(fleetComponents)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(fleetComponents.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Fleet component with id ${id} not found`);
    }
    return result[0];
  }

  async deleteFleetComponent(id: number): Promise<void> {
    const db = await getDb();
    await db.update(fleetComponents)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(eq(fleetComponents.id, id));
  }

  // ============= FLEET JOBS =============

  async getFleetJobs(): Promise<any[]> {
    const db = await getDb();
    return await db.select().from(fleetJobs)
      .where(and(eq(fleetJobs.isActive, true), eq(fleetJobs.isDeleted, false)));
  }

  async getFleetJob(id: number): Promise<any | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleetJobs).where(eq(fleetJobs.id, id));
    return result[0];
  }

  async getFleetJobByCode(jobCode: string): Promise<any | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleetJobs)
      .where(eq(fleetJobs.jobCode, jobCode));
    return result[0];
  }

  async createFleetJob(data: any): Promise<any> {
    const db = await getDb();
    const result = await db.insert(fleetJobs).values({
      jobCode: data.jobCode,
      fleetComponentsUuid: data.fleetComponentsUuid || null,
      fleetEquipmentCode: data.fleetEquipmentCode,
      fleetEquipmentName: data.fleetEquipmentName,
      woTitle: data.woTitle,
      maintenanceBasis: data.maintenanceBasis || null,
      intervalValue: data.intervalValue || null,
      unit: data.unit || null,
      taskType: data.taskType,
      assignedTo: data.assignedTo,
      approver: data.approver,
      jobPriority: data.jobPriority,
      classRelated: data.classRelated,
      briefWorkDescription: data.briefWorkDescription,
      department: data.department,
      criticality: data.criticality,
      isActive: data.isActive ?? true,
      requiredSpareParts: data.requiredSpareParts || [],
      requiredTools: data.requiredTools || [],
      ppeRequirements: data.ppeRequirements || null,
      permitRequirements: data.permitRequirements || null,
      otherSafetyRequirements: data.otherSafetyRequirements || null,
      sortOrder: data.sortOrder || 0,
      createdByUuid: data.createdByUuid || null,
      updatedByUuid: data.updatedByUuid || null,
      isDeleted: data.isDeleted || false,
      isSync: data.isSync || false,
    }).returning();
    return result[0];
  }

  async updateFleetJob(id: number, data: Partial<any>): Promise<{ updatedJob: any; affectedCount: number }> {
    const db = await getDb();

    const GLOBAL_FIELDS = [
      'woTitle', 'maintenanceBasis', 'intervalValue', 'unit',
      'taskType', 'assignedTo', 'approver', 'jobPriority',
      'classRelated', 'briefWorkDescription', 'department',
      'criticality', 'isActive',
      'ppeRequirements', 'permitRequirements', 'otherSafetyRequirements',
      'requiredSpareParts', 'requiredTools',
    ];

    return await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(fleetJobs).where(eq(fleetJobs.id, id));
      if (!existing) {
        throw new Error(`Fleet job with id ${id} not found`);
      }

      const jobCode = existing.jobCode;

      const globalUpdate: Record<string, any> = { updatedAt: new Date() };
      for (const field of GLOBAL_FIELDS) {
        if (field in data) {
          globalUpdate[field] = (data as any)[field];
        }
      }

      const results = await tx.update(fleetJobs)
        .set(globalUpdate)
        .where(eq(fleetJobs.jobCode, jobCode))
        .returning();

      const updatedJob = results.find(r => r.id === id) || results[0];

      return { updatedJob, affectedCount: results.length };
    });
  }

  async deleteFleetJob(id: number): Promise<void> {
    const db = await getDb();
    await db.update(fleetJobs)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(eq(fleetJobs.id, id));
  }

  // ============= MODULE 2: SFI DETAILS =============

  async getSfiDetails(): Promise<SfiDetails[]> {
    const db = await getDb();
    return await db.select().from(sfiDetails).where(eq(sfiDetails.isActive, true));
  }

  async getSfiDetail(id: number): Promise<SfiDetails | undefined> {
    const db = await getDb();
    const result = await db.select().from(sfiDetails).where(eq(sfiDetails.id, id));
    return result[0];
  }

  async getSfiByCode(componentCode: string): Promise<SfiDetails | undefined> {
    const db = await getDb();
    const result = await db.select().from(sfiDetails)
      .where(eq(sfiDetails.componentCode, componentCode));
    return result[0];
  }

  async createSfiDetail(sfi: InsertSfiDetails): Promise<SfiDetails> {
    const db = await getDb();
    const result = await db.insert(sfiDetails).values({
      componentCode: sfi.componentCode,
      componentName: sfi.componentName,
      description: sfi.description || null,
      isActive: sfi.isActive ?? true,
    }).returning();
    return result[0];
  }

  async updateSfiDetail(id: number, data: Partial<SfiDetails>): Promise<SfiDetails> {
    const db = await getDb();
    const result = await db.update(sfiDetails)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(sfiDetails.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`SFI Detail with id ${id} not found`);
    }
    return result[0];
  }

  async deleteSfiDetail(id: number): Promise<void> {
    const db = await getDb();
    // Soft delete by setting isActive to false
    await db.update(sfiDetails)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(sfiDetails.id, id));
  }

  // ============= MODULE 2: MASTER DATA =============

  async getMasterDataList(): Promise<MasterData[]> {
    const db = await getDb();
    return await db.select().from(masterData).where(eq(masterData.isActive, true));
  }

  async getMasterDataItem(id: number): Promise<MasterData | undefined> {
    const db = await getDb();
    const result = await db.select().from(masterData).where(eq(masterData.id, id));
    return result[0];
  }

  async getMasterDataByFleetCode(fleetEquipmentCode: string): Promise<MasterData | undefined> {
    const db = await getDb();
    const result = await db.select().from(masterData)
      .where(eq(masterData.fleetEquipmentCode, fleetEquipmentCode));
    return result[0];
  }

  async getMasterDataByMakerModel(makerCode: string, model: string): Promise<MasterData | undefined> {
    const db = await getDb();
    const result = await db.select().from(masterData)
      .where(and(eq(masterData.makerCode, makerCode), eq(masterData.model, model)));
    return result[0];
  }

  async createMasterData(data: InsertMasterData): Promise<MasterData> {
    const db = await getDb();
    const result = await db.insert(masterData).values({
      slNo: data.slNo ?? null,
      makerName: data.makerName,
      makerCode: data.makerCode,
      countMaker: data.countMaker ?? null,
      model: data.model,
      modelCode: data.modelCode,
      countSfiCode: data.countSfiCode ?? null,
      fleetEquipmentCode: data.fleetEquipmentCode,
      sfiCode: data.sfiCode,
      assignedSubCode: data.assignedSubCode ?? null,
      vesselName: data.vesselName ?? null,
      vesselCode: data.vesselCode ?? null,
      equipmentName: data.equipmentName,
      isActive: data.isActive ?? true,
    }).returning();
    return result[0];
  }

  async updateMasterData(id: number, data: Partial<MasterData>): Promise<MasterData> {
    const db = await getDb();
    const result = await db.update(masterData)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(masterData.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Master Data with id ${id} not found`);
    }
    return result[0];
  }

  async deleteMasterData(id: number): Promise<void> {
    const db = await getDb();
    // Soft delete by setting isActive to false
    await db.update(masterData)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(masterData.id, id));
  }

  async generateFleetEquipmentCode(sfiCode: string): Promise<string> {
    const db = await getDb();
    const existingCodes = await db.select({ fleetEquipmentCode: masterData.fleetEquipmentCode })
      .from(masterData)
      .where(eq(masterData.sfiCode, sfiCode));
    
    const codes = existingCodes.map(r => r.fleetEquipmentCode);
    const seqNumbers = codes.map(code => {
      const parts = code.split('.');
      if (parts.length >= 2) {
        const seqPart = parts[1];
        return parseInt(seqPart, 10) || 0;
      }
      return 0;
    });
    
    const nextSeq = Math.max(0, ...seqNumbers) + 1;
    const seqStr = nextSeq.toString().padStart(3, '0');
    
    const subCodeIndex = codes.filter(c => c.startsWith(`${sfiCode}.${seqStr}`)).length;
    const subCode = String.fromCharCode(65 + Math.floor(subCodeIndex / 26)) + 
                    String.fromCharCode(65 + (subCodeIndex % 26));
    
    return `${sfiCode}.${seqStr}.${subCode}`;
  }

  // ============= MODULE 3: COMPONENTS =============

  async getComponents(vesselId: string, vesselIds?: string[]): Promise<Component[]> {
    const db = await getDb();
    if (vesselIds && vesselIds.length > 0) {
      return await db.select().from(components)
        .where(and(
          inArray(components.vesselId, vesselIds),
          eq(components.dataScope, 'vessel'),
          or(eq(components.isDeleted, false), isNull(components.isDeleted))
        ));
    }
    if (!vesselId || vesselId === 'all') {
      return await db.select().from(components)
        .where(and(
          eq(components.dataScope, 'vessel'),
          or(eq(components.isDeleted, false), isNull(components.isDeleted))
        ));
    }
    return await db.select().from(components)
      .where(and(
        eq(components.vesselId, vesselId),
        eq(components.dataScope, 'vessel'),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
  }

  async getComponent(id: string): Promise<Component | undefined> {
    const db = await getDb();
    const result = await db.select().from(components).where(
      and(
        or(eq(components.cuuid, id), eq(components.id, id)),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      )
    );
    return result[0];
  }

  async getComponentByCode(componentCode: string, vesselId: string): Promise<Component | undefined> {
    const db = await getDb();
    const result = await db.select().from(components)
      .where(and(
        eq(components.componentCode, componentCode),
        eq(components.vesselId, vesselId),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
    return result[0];
  }

  async createComponent(component: Omit<InsertComponent, "cuuid"> & { cuuid?: string; id?: Component["id"] }): Promise<Component> {
    const db = await getDb();
    const id = component.id || `COMP-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const result = await db.insert(components).values({
      ...component,
      id,
      cuuid: randomUUID(),
      dataScope: component.dataScope || 'vessel',
    }).returning();
    return result[0];
  }

  async updateComponent(id: string, data: Partial<Component>): Promise<Component> {
    const db = await getDb();
    const result = await db.update(components)
      .set({ ...data, updatedAt: new Date() })
      .where(and(
        or(eq(components.cuuid, id), eq(components.id, id)),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ))
      .returning();
    if (!result[0]) {
      throw new Error(`Component ${id} not found`);
    }
    return result[0];
  }

  async deleteComponent(id: string, userId?: string): Promise<void> {
    const db = await getDb();
    await db.transaction(async (tx) => {
      const existing = await tx.select().from(components)
        .where(and(
          or(eq(components.cuuid, id), eq(components.id, id)),
          or(eq(components.isDeleted, false), isNull(components.isDeleted))
        ))
        .limit(1);
      const component = existing[0];
      if (!component) {
        throw new Error(`Component ${id} not found`);
      }

      // The installed link is derived from the Component's current stamp. Release
      // the matching registry row in the same transaction as the retained delete
      // so the position cannot be deleted while its physical item stays installed.
      const currentStamp = (component as any).currentStamp;
      if (component.vesselId && currentStamp) {
        const installed = await tx.select().from(rotationalItems)
          .where(and(
            eq(rotationalItems.vesselId, component.vesselId),
            eq(rotationalItems.stamp, currentStamp),
            eq(rotationalItems.status, 'Installed'),
            eq(rotationalItems.isDeleted, false)
          ))
          .limit(1);
        if (installed[0]) {
          const released = await tx.update(rotationalItems)
            .set({ status: 'Spare', updatedAt: new Date(), updatedByUuid: userId })
            .where(eq(rotationalItems.riuuid, installed[0].riuuid))
            .returning();
          if (!released[0]) {
            throw new Error(`Unable to release rotational item for component ${id}`);
          }
          await logFieldChanges(
            'rotational_items',
            installed[0].riuuid,
            component.vesselId,
            installed[0],
            released[0],
            userId || 'system',
            tx
          );
        }
      }

      const result = await tx.update(components)
        .set({ isDeleted: true, isActive: false, updatedAt: new Date() })
        .where(eq(components.cuuid, component.cuuid))
        .returning();
      if (!result[0]) {
        throw new Error(`Component ${id} not found`);
      }
    });

    // Components are shore-to-ship full-row synchronized records. The updated
    // lifecycle flags are picked up by the regular one-way snapshot; no field
    // log is needed because components are not BOTH_EDITABLE.
  }

  async inactivateComponent(id: string, vesselId: string, userId?: string, apply = true): Promise<{
    success: boolean;
    message: string;
    code?: string;
    componentsInactivated: number;
    activeChildrenCount?: number;
    activeJobsCount?: number;
    linkedSparesCount?: number;
    activeWorkOrdersCount?: number;
  }> {
    const db = await getDb();
    
    const componentResult = await db.select().from(components)
      .where(and(
        or(eq(components.cuuid, id), eq(components.id, id)),
        eq(components.vesselId, vesselId),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ))
      .limit(1);
    
    if (componentResult.length === 0) {
      return {
        success: false,
        message: `Component not found: ${id}`,
        componentsInactivated: 0,
      };
    }
    
    const component = componentResult[0];
    
    const activeChildren = await db.select().from(components)
      .where(and(
        or(eq(components.parentId, component.cuuid), eq(components.parentId, component.id)),
        eq(components.isActive, true),
        eq(components.vesselId, vesselId),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
    
    if (activeChildren.length > 0) {
      return {
        success: false,
        message: `Component has ${activeChildren.length} active child component(s). Please deactivate the child components first.`,
        code: 'ACTIVE_CHILDREN',
        componentsInactivated: 0,
        activeChildrenCount: activeChildren.length,
      };
    }
    
    const activeJobIds = new Set<string>();
    const componentCode = component.componentCode;
    const directJobs = await db.select().from(jobs)
      .where(and(
        or(
          eq(jobs.componentId, component.cuuid),
          eq(jobs.componentId, component.id),
          ...(componentCode ? [eq(jobs.componentCode, componentCode)] : [])
        ),
        eq(jobs.isActive, true),
        eq(jobs.vesselId, vesselId),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
      ));
    for (const job of directJobs) {
      activeJobIds.add(job.juuid);
    }
    const linkedJobsByCuuid = await this.getJobComponentLinksByComponent(component.cuuid);
    const linkedJobsById = component.id !== component.cuuid ? await this.getJobComponentLinksByComponent(component.id) : [];
    const linkedJobsMap = new Map<string, typeof linkedJobsByCuuid[0]>();
    for (const link of [...linkedJobsByCuuid, ...linkedJobsById]) {
      linkedJobsMap.set(link.jobId, link);
    }
    const linkedJobs = Array.from(linkedJobsMap.values());
    for (const link of linkedJobs) {
      const jobResult = await db.select().from(jobs)
        .where(and(
          eq(jobs.juuid, link.jobId),
          eq(jobs.isActive, true),
          eq(jobs.vesselId, vesselId),
          or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
        ))
        .limit(1);
      if (jobResult.length > 0) {
        activeJobIds.add(link.jobId);
      }
    }
    
    if (activeJobIds.size > 0) {
      return {
        success: false,
        message: `Component cannot be deleted because ${activeJobIds.size} active Job(s) are linked. Please deactivate or delete the linked Jobs before deleting the component.`,
        code: 'ACTIVE_JOBS',
        componentsInactivated: 0,
        activeJobsCount: activeJobIds.size,
      };
    }
    
    const activeSpareIds = new Set<number>();
    
    const directSpares = await db.select({ id: spares.id }).from(spares)
      .where(and(
        or(
          eq(spares.componentId, component.cuuid),
          ...(componentCode ? [eq(spares.componentCode, componentCode)] : [])
        ),
        eq(spares.isActive, true),
        eq(spares.vesselId, vesselId),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
      ));
    for (const s of directSpares) {
      activeSpareIds.add(s.id);
    }
    
    const linkedActiveSpares = await db.select({ id: spares.id }).from(spareComponentLinks)
      .innerJoin(spares, and(
        or(
          eq(spares.suuid, spareComponentLinks.spareUuid),
          eq(spares.id, spareComponentLinks.spareId)
        ),
        eq(spares.isActive, true),
        eq(spares.vesselId, vesselId),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
      ))
      .where(or(
        eq(spareComponentLinks.componentId, component.cuuid),
        ...(component.id !== component.cuuid ? [eq(spareComponentLinks.componentId, component.id)] : [])
      ));
    for (const row of linkedActiveSpares) {
      activeSpareIds.add(row.id);
    }
    
    if (activeSpareIds.size > 0) {
      return {
        success: false,
        message: `Component cannot be deleted because ${activeSpareIds.size} active Spare(s) are linked. Please deactivate or delete the linked Spares before deleting the component.`,
        code: 'ACTIVE_SPARES',
        componentsInactivated: 0,
        linkedSparesCount: activeSpareIds.size,
      };
    }
    
    let activeWorkOrdersCount = 0;
    if (componentCode) {
      const woResults = await db.select().from(workOrders)
        .where(and(
          eq(workOrders.componentCode, componentCode),
          eq(workOrders.vesselId, vesselId)
        ));
      const { isBlockingStatus } = await import('./utils/workOrderStatus');
      activeWorkOrdersCount = woResults.filter(wo => isBlockingStatus(wo.status)).length;
    }

    // Delete Component uses this preflight to apply the same dependency policy
    // without changing the record before its rotational-item release succeeds.
    if (!apply) {
      return {
        success: true,
        message: 'Component passed lifecycle dependency checks.',
        componentsInactivated: 0,
        activeWorkOrdersCount,
      };
    }
    
    await db.update(components)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(
        eq(components.cuuid, component.cuuid),
        eq(components.vesselId, vesselId)
      ));
    
    return {
      success: true,
      message: activeWorkOrdersCount > 0
        ? `Component deactivated. ${activeWorkOrdersCount} active Work Order(s) will continue to completion but no new ones will be generated.`
        : `Component deactivated successfully.`,
      componentsInactivated: 1,
      activeWorkOrdersCount,
    };
  }

  // Fleet-Scoped Components (legacy - queries components table with dataScope='fleet')
  async getFleetScopedComponents(): Promise<Component[]> {
    const db = await getDb();
    return await db.select().from(components)
      .where(and(
        eq(components.dataScope, 'fleet'),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
  }

  async getFleetScopedComponent(id: string): Promise<Component | undefined> {
    const db = await getDb();
    const result = await db.select().from(components)
      .where(and(
        or(eq(components.cuuid, id), eq(components.id, id)),
        eq(components.dataScope, 'fleet'),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
    return result[0];
  }

  async createFleetScopedComponent(component: InsertComponent & { id?: Component["id"] }): Promise<Component> {
    const db = await getDb();
    const id = component.id || `FC-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const result = await db.insert(components).values({
      ...component,
      id,
      dataScope: 'fleet',
    }).returning();
    return result[0];
  }

  async updateFleetScopedComponent(id: string, data: Partial<Component>): Promise<Component> {
    return this.updateComponent(id, data);
  }

  async deleteFleetScopedComponent(id: string): Promise<void> {
    return this.deleteComponent(id);
  }

  // ============= RH COUNTER TYPE METHODS (B7.B) =============
  
  // Get all MASTER components for a vessel (for RH source selection dropdown)
  async getMasterComponents(vesselId: string): Promise<Component[]> {
    const db = await getDb();
    return await db.select().from(components)
      .where(and(
        eq(components.vesselId, vesselId),
        eq(components.rhCounterType, 'MASTER'),
        eq(components.dataScope, 'vessel'),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
  }

  // Get all INHERITED components linked to a specific MASTER
  // IMPORTANT: vesselId parameter enforces vessel isolation to prevent cross-vessel aggregation
  // If vesselId cannot be determined, returns empty array to prevent cross-vessel data leaks
  async getInheritedComponents(masterComponentId: string, vesselId?: string): Promise<Component[]> {
    const db = await getDb();
    
    // First try to get the master component to find its component code and vesselId
    let masterComponent = await this.getComponent(masterComponentId);
    
    // If not found by ID, try finding by component code
    if (!masterComponent) {
      const byCode = await db.select().from(components)
        .where(and(
          eq(components.componentCode, masterComponentId),
          or(eq(components.isDeleted, false), isNull(components.isDeleted))
        ))
        .limit(1);
      masterComponent = byCode[0] || null;
    }
    
    const masterComponentCode = masterComponent?.componentCode || masterComponentId;
    const masterComponentFullId = masterComponent?.id || masterComponentId;
    // Use provided vesselId, or derive from master component for vessel isolation
    const effectiveVesselId = vesselId || masterComponent?.vesselId;
    
    // CRITICAL SAFEGUARD: If we cannot determine the vesselId, return empty array
    // This prevents cross-vessel data leakage when master lookup fails (e.g., legacy/deleted records)
    if (!effectiveVesselId) {
      console.warn(`⚠️ [getInheritedComponents] Cannot determine vesselId for master "${masterComponentId}" - returning empty to prevent cross-vessel leak`);
      return [];
    }
    
    // Match inherited components that reference:
    // 1. The exact master component ID (e.g., "V015-601.001")
    // 2. The master's component code (e.g., "601.001") - for legacy data compatibility
    // 3. The original masterComponentId parameter (in case it's a code, not ID)
    // 4. rhCounterSource field (legacy data may use this instead of rhMasterComponentId)
    // 5. MUST be in the same vessel as the master component (ALWAYS enforced)
    return await db.select().from(components)
      .where(and(
        eq(components.rhCounterType, 'INHERITED'),
        eq(components.vesselId, effectiveVesselId),
        or(
          eq(components.rhMasterComponentId, masterComponentFullId),
          eq(components.rhMasterComponentId, masterComponentCode),
          eq(components.rhMasterComponentId, masterComponentId),
          eq(components.rhCounterSource, masterComponentCode)
        ),
        or(eq(components.isDeleted, false), isNull(components.isDeleted))
      ));
  }

  // Update RH counter type configuration for a component
  async updateRHConfig(params: {
    componentId: string;
    rhCounterType: 'MASTER' | 'INHERITED' | 'NOT_RH_DRIVEN';
    rhMasterComponentId?: string | null;
    userId?: string;
  }): Promise<Component> {
    const db = await getDb();
    const now = new Date();
    
    // Build update data based on RH counter type
    const updateData: Partial<Component> = {
      rhCounterType: params.rhCounterType,
      updatedAt: now,
    };

    if (params.rhCounterType === 'MASTER') {
      // For MASTER: clear inherited fields, initialize master fields if not set
      updateData.rhMasterComponentId = null;
      updateData.rhCurrentInheritedCached = null;
      updateData.rhInheritedUpdatedAt = null;
      // Initialize rhCurrentMaster to 0 if not already set
      const existing = await this.getComponent(params.componentId);
      if (!existing?.rhCurrentMaster) {
        updateData.rhCurrentMaster = '0';
        updateData.rhMasterUpdatedAt = now;
        updateData.rhMasterUpdatedBy = params.userId || 'system';
        updateData.rhMasterUpdateSource = 'MANUAL';
      }
    } else if (params.rhCounterType === 'INHERITED') {
      // For INHERITED: set master reference, clear master fields
      if (!params.rhMasterComponentId) {
        throw new Error('rhMasterComponentId is required for INHERITED counter type');
      }
      updateData.rhMasterComponentId = params.rhMasterComponentId;
      updateData.rhCurrentMaster = null;
      updateData.rhMasterUpdatedAt = null;
      updateData.rhMasterUpdatedBy = null;
      updateData.rhMasterUpdateSource = null;
      
      // Initialize cached value from master
      const masterComponent = await this.getComponent(params.rhMasterComponentId);
      if (masterComponent) {
        updateData.rhCurrentInheritedCached = masterComponent.rhCurrentMaster || '0';
        updateData.rhInheritedUpdatedAt = now;
      }
    } else {
      // For NOT_RH_DRIVEN: clear all RH fields
      updateData.rhMasterComponentId = null;
      updateData.rhCurrentMaster = null;
      updateData.rhMasterUpdatedAt = null;
      updateData.rhMasterUpdatedBy = null;
      updateData.rhMasterUpdateSource = null;
      updateData.rhCurrentInheritedCached = null;
      updateData.rhInheritedUpdatedAt = null;
    }

    const result = await db.update(components)
      .set(updateData)
      .where(eq(components.cuuid, params.componentId))
      .returning();
    
    if (!result[0]) {
      throw new Error(`Component ${params.componentId} not found`);
    }
    return result[0];
  }

  // Update MASTER running hours with automatic cascade to INHERITED components
  // DELTA-BASED: Inherited components receive the change amount, not the absolute value
  // RH follows the Stamp (Task #369): accrue the update's DELTA onto the component's
  // currently Installed rotational item — never overwrite with the component's absolute
  // total, because a stamp fitted mid-life carries its own service history (e.g. a stamp
  // at 150 hrs + a 50-hr update must read 200, not the engine's 400). Field-logged
  // (rotational_items is BOTH_EDITABLE — unlogged writes never sync ship↔shore).
  private async accrueStampRhDelta(
    tx: any,
    vesselId: string | null,
    currentStamp: string | null,
    delta: number,
    readingDateIso: string,
    userId: string | null,
  ): Promise<void> {
    if (!vesselId || !currentStamp || !Number.isFinite(delta) || delta === 0) return;
    const rows = await tx.select().from(rotationalItems).where(and(
      eq(rotationalItems.vesselId, vesselId),
      eq(rotationalItems.stamp, currentStamp),
      eq(rotationalItems.status, 'Installed'),
      eq(rotationalItems.isDeleted, false),
    ));
    const before = rows[0];
    if (!before) return;
    const newRh = Math.max(0, parseFloat(before.currentRh || '0') + delta);
    const after = await tx.update(rotationalItems)
      .set({ currentRh: newRh.toFixed(2), rhLastUpdated: readingDateIso, updatedAt: new Date() })
      .where(eq(rotationalItems.riuuid, before.riuuid))
      .returning();
    if (after[0]) {
      await logFieldChanges('rotational_items', before.riuuid, vesselId, before, after[0], userId, tx);
    }
  }

  // Public wrapper for RH paths that live outside this class (e.g. the child-RH
  // endpoints in the running-hours module).
  async accrueInstalledStampRh(params: {
    vesselId: string | null;
    currentStamp: string | null;
    delta: number;
    readingDateIso: string;
    userId: string | null;
  }): Promise<void> {
    const db = await getDb();
    await this.accrueStampRhDelta(db, params.vesselId, params.currentStamp, params.delta, params.readingDateIso, params.userId);
  }

  // Atomic child (INHERITED) RH update: component write + stamp delta accrual in ONE
  // transaction, with a per-component lock and a fresh in-tx read (Task #374). Prevents
  // overlapping duplicate submissions from double-accruing stamp hours: the second
  // submission waits, sees the committed value, and applies delta 0.
  async updateChildRhWithStampAccrual(params: {
    componentId: string;
    newRHValue: number;
    lastUpdated: string;
    readingDateIso: string;
    userId: string | null;
  }): Promise<{ previousRH: number; changed: boolean }> {
    const db = await getDb();
    const component = await this.getComponent(params.componentId);
    if (!component) {
      throw new Error(`Component ${params.componentId} not found`);
    }
    const rhStr = params.newRHValue.toFixed(2);
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${component.cuuid}))`);
      const freshRows = await tx.select().from(components)
        .where(eq(components.cuuid, component.cuuid))
        .limit(1);
      const fresh = freshRows[0] || component;
      const previousRH = parseFloat(fresh.currentCumulativeRH || '0');
      const monotonicity = enforceFreshRHMonotonicity({
        currentRH: previousRH,
        submittedRH: params.newRHValue,
        currentRHDate: fresh.lastUpdated || null,
        submittedRHDate: params.readingDateIso,
      });
      if (monotonicity.reason === 'EQUAL_CURRENT_RH') {
        return { previousRH, changed: false };
      }
      await tx.update(components)
        .set({
          currentCumulativeRH: rhStr,
          runningHours: rhStr,
          lastUpdated: params.lastUpdated,
          updatedAt: new Date(),
        })
        .where(eq(components.cuuid, component.cuuid));
      await this.accrueStampRhDelta(tx, fresh.vesselId, fresh.currentStamp, params.newRHValue - previousRH, params.readingDateIso, params.userId);
      return { previousRH, changed: true };
    });
  }

  async updateMasterRunningHours(params: {
    componentId: string;
    newRHValue: number;
    updateSource: 'MANUAL' | 'IMPORT' | 'AUTOMATION' | 'WORKORDER';
    userId: string;
    userUuid?: string;
    comments?: string;
    dateUpdated?: string;
    allowLowerWorkOrderApprovalSkip?: boolean;
  }): Promise<{
    masterUpdated: Component;
    inheritedUpdated: number;
    noChange?: boolean;
    rhSkipped?: {
      reason: 'LOWER_THAN_LIVE_RH';
      submittedRH: number;
      currentRH: number;
      currentRHDate: string | null;
      submittedRHDate: string;
    };
  }> {
    const db = await getDb();
    const now = new Date();
    // Reading date: the date the running hours were actually observed (WO completion date or the
    // RH Section "Date Updated"). It governs the stored reading date and the component's
    // last-updated stamps so the RH timeline reflects when hours were read — NOT when the row was
    // written. Falls back to "now" when omitted or unparseable. enteredAtUTC stays "now" (it is
    // the audit trail of when the row was entered, not the reading date).
    // Task #427: canonical calendar-day contract — the persisted reading date is
    // ALWAYS YYYY-MM-DD (shared parser; no naive new Date(text) day shifts).
    const readingDateLocal = requireReadingDayInput(params.dateUpdated ?? null) ?? formatReadingDay(now);
    const readingDate = parseReadingDayStrict(readingDateLocal)!;
    
    // Verify component exists and is a MASTER
    const component = await this.getComponent(params.componentId);
    if (!component) {
      throw new Error(`Component ${params.componentId} not found`);
    }
    if (component.rhCounterType !== 'MASTER') {
      throw new Error(`Component ${params.componentId} is not a MASTER counter type. Cannot update RH directly.`);
    }

    // CRITICAL: Filter by vesselId to prevent cross-vessel RH aggregation
    const masterComponentCode = component.componentCode || '';
    const masterVesselId = component.vesselId;

    // CRITICAL SAFEGUARD: Skip cascade if vesselId cannot be determined
    // Fetch inherited components list before tx (read-only)
    let inheritedComponents: Component[] = [];
    if (masterVesselId) {
      inheritedComponents = await this.getInheritedComponents(component.cuuid, masterVesselId);
    }

    // All writes in one transaction: master UPDATE + audit INSERT + inherited UPDATEs
    const txResult = await db.transaction(async (tx) => {
      // Duplicate-submission guard (Task #374): serialize concurrent updates of the same
      // component and compute the delta from a fresh in-tx read. Without this, two
      // overlapping identical submissions both see the stale previous value and each
      // apply the same positive delta to installed stamps and inherited children.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${component.cuuid}))`);
      const freshMaster = await tx.select().from(components)
        .where(eq(components.cuuid, component.cuuid))
        .limit(1);
      const freshComponent = freshMaster[0] || component;
      const previousMasterRH = parseFloat(freshComponent.rhCurrentMaster || freshComponent.currentCumulativeRH || '0');
      const delta = params.newRHValue - previousMasterRH;
      const monotonicity = validateRHMonotonicity({
        currentRH: previousMasterRH,
        submittedRH: params.newRHValue,
        currentRHDate: freshComponent.lastUpdated || null,
        submittedRHDate: readingDateLocal,
      });
      if (!monotonicity.allowed) {
        if (params.allowLowerWorkOrderApprovalSkip && params.updateSource === 'WORKORDER') {
          return {
            masterUpdated: freshComponent,
            inheritedUpdated: 0,
            rhSkipped: {
              reason: 'LOWER_THAN_LIVE_RH' as const,
              submittedRH: params.newRHValue,
              currentRH: previousMasterRH,
              currentRHDate: freshComponent.lastUpdated || null,
              submittedRHDate: readingDateLocal,
            },
          };
        }
        enforceFreshRHMonotonicity({
          currentRH: previousMasterRH,
          submittedRH: params.newRHValue,
          currentRHDate: freshComponent.lastUpdated || null,
          submittedRHDate: readingDateLocal,
        });
      }
      if (monotonicity.reason === 'EQUAL_CURRENT_RH') {
        return { masterUpdated: freshComponent, inheritedUpdated: 0, noChange: true };
      }

      // Re-read inherited children's values inside the locked tx (Task #374): stale
      // pre-lock reads must not drive the per-child delta math.
      if (inheritedComponents.length > 0) {
        inheritedComponents = await tx.select().from(components)
          .where(inArray(components.cuuid, inheritedComponents.map((i) => i.cuuid)));
      }

      // Update the MASTER component - update both rhCurrentMaster and currentCumulativeRH for compatibility
      const masterResult = await tx.update(components)
        .set({
          rhCurrentMaster: params.newRHValue.toString(),
          currentCumulativeRH: params.newRHValue.toString(),
          rhMasterUpdatedAt: readingDate,
          rhMasterUpdatedBy: params.userId,
          rhMasterUpdateSource: params.updateSource,
          lastUpdated: readingDateLocal,
          updatedAt: now,
        })
        .where(eq(components.cuuid, component.cuuid))
        .returning();

      if (!masterResult[0]) {
        throw new Error(`Failed to update MASTER component ${params.componentId}`);
      }

      if (!masterVesselId) {
        console.warn(`⚠️ [updateMasterRunningHours] Cannot determine vesselId for master "${params.componentId}" - skipping cascade to prevent cross-vessel leak`);
        return { masterUpdated: masterResult[0], inheritedUpdated: 0 };
      }

      const rhaResult = await tx.insert(runningHoursAudit).values({
        vesselId: masterVesselId,
        componentId: component.cuuid,
        previousRH: previousMasterRH.toFixed(2),
        newRH: params.newRHValue.toFixed(2),
        cumulativeRH: params.newRHValue.toFixed(2),
        dateUpdatedLocal: readingDateLocal,
        dateUpdatedTZ: 'UTC',
        enteredAtUTC: now,
        userId: params.userId,
        actorLabel: getAuditActor().actorLabel, // Audit Phase 0: frozen human actor at write time
        updatedByUuid: params.userUuid || null,
        source: params.updateSource.toLowerCase(),
        notes: params.comments || null,
        meterReplaced: false,
        version: 1,
        componentCode: masterComponentCode,
        componentName: component.name || null,
        // Task #394: comparator metadata — origin side + rotational epoch (stamp holder)
        originSide: await getRhOriginSide(),
        stampHolder: freshComponent.currentStamp || null,
      }).returning();
      // Sync field logging — INSERT (best-effort)
      try { await logFieldChanges('running_hours_audit', rhaResult[0].rhauuid, masterVesselId, null, rhaResult[0], params.userId); } catch (e) { console.error('[FieldLogger] rha tx create:', e); }

      // RH follows the Stamp: accrue the DELTA onto the master's Installed rotational item
      // (delta-based — Task #369). Inside the tx: stamp RH and component RH stay atomic.
      await this.accrueStampRhDelta(tx, masterVesselId, freshComponent.currentStamp, delta, readingDateLocal, params.userId);

      // Apply DELTA to each inherited component's currentCumulativeRH (actual running hours)
      // rhCurrentInheritedCached stores the master's absolute value (for display/config)
      // currentCumulativeRH tracks the child's individual running hours (delta-based)
      let inheritedUpdated = 0;
      for (const inherited of inheritedComponents) {
        // Get child's current actual running hours (use currentCumulativeRH as the source of truth)
        const currentChildRH = parseFloat(inherited.currentCumulativeRH || inherited.rhCurrentInheritedCached || '0');
        const newChildRH = Math.max(0, currentChildRH + delta); // Apply delta, ensure non-negative

        await tx.update(components)
          .set({
            // Cache the master's TOTAL (meterReplacedLastRh + new reading) so the inherited
            // display stays correct for masters that have undergone a meter replacement; the
            // one-time propagate-all fixer reuses this path and must not collapse the cache.
            rhCurrentInheritedCached: (parseFloat(component.meterReplacedLastRh || '0') + params.newRHValue).toString(),
            currentCumulativeRH: newChildRH.toString(), // Child's actual RH with delta applied
            // Stamp the reading date (WO completion date / RH section date), not the server
            // clock, so the family's Last Updated reflects when the hours were observed.
            rhInheritedUpdatedAt: readingDate,
            lastUpdated: readingDateLocal,
            updatedAt: now,
          })
          .where(eq(components.cuuid, inherited.cuuid));

        // Insert one audit row per inherited component so the per-component RH timeline is
        // complete (WO number in notes, source='workorder' for WO-driven updates).
        const childNotes = params.comments
          ? `${params.comments} (cascade from master ${masterComponentCode})`
          : `Cascade from master ${masterComponentCode}`;
        const childRhaResult = await tx.insert(runningHoursAudit).values({
          vesselId: inherited.vesselId || masterVesselId,
          componentId: inherited.cuuid,
          previousRH: currentChildRH.toFixed(2),
          newRH: newChildRH.toFixed(2),
          cumulativeRH: newChildRH.toFixed(2),
          dateUpdatedLocal: readingDateLocal,
          dateUpdatedTZ: 'UTC',
          enteredAtUTC: now,
          userId: params.userId,
          actorLabel: getAuditActor().actorLabel,
          updatedByUuid: params.userUuid || null,
          source: params.updateSource.toLowerCase(),
          notes: childNotes,
          meterReplaced: false,
          version: 1,
          componentCode: inherited.componentCode || null,
          componentName: inherited.name || null,
          // Task #394: comparator metadata — origin side + rotational epoch (stamp holder)
          originSide: await getRhOriginSide(),
          stampHolder: inherited.currentStamp || null,
        }).returning();
        try { await logFieldChanges('running_hours_audit', childRhaResult[0].rhauuid, inherited.vesselId || masterVesselId, null, childRhaResult[0], params.userId); } catch (e) { console.error('[FieldLogger] rha cascade create:', e); }

        // RH follows the Stamp: accrue the DELTA onto the child's Installed rotational item
        // too (delta-based — Task #369; the child's cumulative is NOT the stamp's hours).
        await this.accrueStampRhDelta(tx, inherited.vesselId || masterVesselId, inherited.currentStamp, delta, readingDateLocal, params.userId);

        inheritedUpdated++;
      }

      return { masterUpdated: masterResult[0], inheritedUpdated };
    });

    return txResult;
  }

  // CENTRALIZED RH UPDATE: Set running hours for any component with automatic field sync
  // This is the SINGLE SOURCE OF TRUTH for all running hours updates
  // DELTA-BASED: Inherited components receive the change amount, not the absolute value
  async setComponentRunningHours(params: {
    componentId: string;
    newRHValue: number;
    updateSource: 'MANUAL' | 'IMPORT' | 'AUTOMATION' | 'BULK_IMPORT' | 'WO_COMPLETION';
    userId: string;
    lastUpdatedDate?: string; // Optional: use this date instead of now for lastUpdated field (e.g., WO completion date)
  }): Promise<{ component: Component; inheritedUpdated: number }> {
    const db = await getDb();
    const now = new Date();
    // Task #427: canonical calendar-day contract for component stamps.
    const lastUpdatedValue = requireReadingDayInput(params.lastUpdatedDate ?? null, 'last updated date') ?? formatReadingDay(now);
    
    // Get the component to determine its counter type
    const component = await this.getComponent(params.componentId);
    if (!component) {
      throw new Error(`Component ${params.componentId} not found`);
    }

    const rhValueStr = params.newRHValue.toString();
    let inheritedUpdated = 0;
    // Reading date for the stamp accrual: canonical calendar day (Task #427 —
    // rotational-item rh_last_updated holds YYYY-MM-DD, never an instant).
    const readingIso = lastUpdatedValue;

    // Fetch inherited components list before the tx (read-only)
    let inheritedComponentsPre = component.rhCounterType === 'MASTER' && component.vesselId
      ? await this.getInheritedComponents(component.cuuid, component.vesselId)
      : [];

    // All writes in ONE transaction (Task #369): component RH, inherited cascade and
    // stamp accruals are all-or-nothing — a mid-sequence failure must not leave the
    // component, its children and the rotational registry out of sync.
    return db.transaction(async (tx) => {
    // Duplicate-submission guard (Task #374): serialize concurrent updates of the same
    // component and compute deltas from a fresh in-tx read so overlapping identical
    // submissions cannot double-accrue stamp hours.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${component.cuuid}))`);
    const freshRows = await tx.select().from(components)
      .where(eq(components.cuuid, component.cuuid))
      .limit(1);
    const freshComponent = freshRows[0] || component;
    // Re-read inherited children's values inside the locked tx (Task #374)
    if (inheritedComponentsPre.length > 0) {
      inheritedComponentsPre = await tx.select().from(components)
        .where(inArray(components.cuuid, inheritedComponentsPre.map((i) => i.cuuid)));
    }
    if (component.rhCounterType === 'MASTER') {
      // Calculate delta: difference between new and old master RH value
      const previousMasterRH = parseFloat(freshComponent.rhCurrentMaster || freshComponent.currentCumulativeRH || '0');
      const delta = params.newRHValue - previousMasterRH;
      const monotonicity = enforceFreshRHMonotonicity({
        currentRH: previousMasterRH,
        submittedRH: params.newRHValue,
        currentRHDate: freshComponent.lastUpdated || null,
        submittedRHDate: lastUpdatedValue,
      });
      if (monotonicity.reason === 'EQUAL_CURRENT_RH') {
        return { component: freshComponent, inheritedUpdated: 0 };
      }

      // For MASTER components: update rhCurrentMaster AND currentCumulativeRH, then cascade
      const result = await tx.update(components)
        .set({
          rhCurrentMaster: rhValueStr,
          currentCumulativeRH: rhValueStr,
          rhMasterUpdatedAt: now,
          rhMasterUpdatedBy: params.userId,
          rhMasterUpdateSource: params.updateSource,
          lastUpdated: lastUpdatedValue,
          updatedAt: now,
        })
        .where(eq(components.cuuid, component.cuuid))
        .returning();

      if (!result[0]) {
        throw new Error(`Failed to update MASTER component ${params.componentId}`);
      }

      // RH follows the Stamp: accrue the DELTA onto the master's Installed rotational item (Task #369)
      await this.accrueStampRhDelta(tx, freshComponent.vesselId, freshComponent.currentStamp, delta, readingIso, params.userId);

      // CRITICAL: Filter by vesselId to prevent cross-vessel RH aggregation
      const masterVesselId = component.vesselId;

      // CRITICAL SAFEGUARD: Skip cascade if vesselId cannot be determined
      if (!masterVesselId) {
        console.warn(`⚠️ [setComponentRunningHours] Cannot determine vesselId for master "${params.componentId}" - skipping cascade to prevent cross-vessel leak`);
        return { component: result[0], inheritedUpdated: 0 };
      }

      // Apply DELTA to each inherited component's currentCumulativeRH (actual running hours)
      // rhCurrentInheritedCached stores the master's absolute value (for display/config)
      // currentCumulativeRH tracks the child's individual running hours (delta-based)
      for (const inherited of inheritedComponentsPre) {
        const currentChildRH = parseFloat(inherited.currentCumulativeRH || inherited.rhCurrentInheritedCached || '0');
        const newChildRH = Math.max(0, currentChildRH + delta); // Apply delta, ensure non-negative
        
        await tx.update(components)
          .set({
            rhCurrentInheritedCached: params.newRHValue.toString(), // Cache master's absolute value
            currentCumulativeRH: newChildRH.toString(), // Child's actual RH with delta applied
            rhInheritedUpdatedAt: now,
            lastUpdated: lastUpdatedValue,
            updatedAt: now,
          })
          .where(eq(components.cuuid, inherited.cuuid));

        // RH follows the Stamp: accrue the DELTA onto the child's Installed item too (Task #369)
        await this.accrueStampRhDelta(tx, inherited.vesselId || component.vesselId, inherited.currentStamp, delta, readingIso, params.userId);

        inheritedUpdated++;
      }

      return { component: result[0], inheritedUpdated };

    } else if (component.rhCounterType === 'INHERITED') {
      // For INHERITED components: only update currentCumulativeRH (child's actual hours)
      // Do NOT update rhCurrentInheritedCached as it stores the master's value
      // This is typically used for component replacement scenarios (reset to 0) or manual adjustments
      const previousInheritedRH = parseFloat(freshComponent.currentCumulativeRH || '0');
      const monotonicity = enforceFreshRHMonotonicity({
        currentRH: previousInheritedRH,
        submittedRH: params.newRHValue,
        currentRHDate: freshComponent.lastUpdated || null,
        submittedRHDate: lastUpdatedValue,
      });
      if (monotonicity.reason === 'EQUAL_CURRENT_RH') {
        return { component: freshComponent, inheritedUpdated: 0 };
      }
      const result = await tx.update(components)
        .set({
          currentCumulativeRH: rhValueStr,
          rhInheritedUpdatedAt: now,
          lastUpdated: lastUpdatedValue,
          updatedAt: now,
        })
        .where(eq(components.cuuid, component.cuuid))
        .returning();

      if (!result[0]) {
        throw new Error(`Failed to update INHERITED component ${params.componentId}`);
      }
      // RH follows the Stamp: accrue the DELTA of the child's own cumulative hours (Task #369)
      // Delta computed from the fresh locked in-tx read (Task #374 duplicate guard).
      const inheritedDelta = params.newRHValue - previousInheritedRH;
      await this.accrueStampRhDelta(tx, freshComponent.vesselId, freshComponent.currentStamp, inheritedDelta, readingIso, params.userId);
      return { component: result[0], inheritedUpdated: 0 };

    } else {
      // For NOT_RH_DRIVEN or unknown: just update currentCumulativeRH for backward compatibility
      const previousFallbackRH = parseFloat(freshComponent.currentCumulativeRH || '0');
      const monotonicity = enforceFreshRHMonotonicity({
        currentRH: previousFallbackRH,
        submittedRH: params.newRHValue,
        currentRHDate: freshComponent.lastUpdated || null,
        submittedRHDate: lastUpdatedValue,
      });
      if (monotonicity.reason === 'EQUAL_CURRENT_RH') {
        return { component: freshComponent, inheritedUpdated: 0 };
      }
      const result = await tx.update(components)
        .set({
          currentCumulativeRH: rhValueStr,
          lastUpdated: lastUpdatedValue,
          updatedAt: now,
        })
        .where(eq(components.cuuid, component.cuuid))
        .returning();

      if (!result[0]) {
        throw new Error(`Failed to update component ${params.componentId}`);
      }
      // RH follows the Stamp: accrue the DELTA onto the Installed item (Task #369)
      const fallbackDelta = params.newRHValue - previousFallbackRH;
      await this.accrueStampRhDelta(tx, component.vesselId, component.currentStamp, fallbackDelta, readingIso, params.userId);
      return { component: result[0], inheritedUpdated: 0 };
    }
    });
  }

  // ============= MODULE 3: COMPONENT DOCUMENTS =============

  async getComponentDocuments(componentId: string): Promise<ComponentDocument[]> {
    const db = await getDb();
    return await db.select().from(componentDocuments)
      .where(eq(componentDocuments.componentId, componentId));
  }

  async getComponentDocument(id: number): Promise<ComponentDocument | undefined> {
    const db = await getDb();
    const result = await db.select().from(componentDocuments)
      .where(eq(componentDocuments.id, id));
    return result[0];
  }

  async createComponentDocument(doc: InsertComponentDocument): Promise<ComponentDocument> {
    const db = await getDb();
    const result = await db.insert(componentDocuments).values(doc).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('component_documents', String(result[0].cduuid ?? result[0].id), (result[0] as any).vesselCode || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] compDoc create:', e); }
    return result[0];
  }

  async updateComponentDocument(id: number, data: Partial<ComponentDocument>): Promise<ComponentDocument> {
    const db = await getDb();
    // Fetch existing for sync field logging
    const existingDoc = await db.select().from(componentDocuments).where(eq(componentDocuments.id, id)).limit(1);
    const result = await db.update(componentDocuments)
      .set(data)
      .where(eq(componentDocuments.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Component document ${id} not found`);
    }
    // Sync field logging — UPDATE
    if (existingDoc[0]) {
      try { await logFieldChanges('component_documents', String(existingDoc[0].cduuid ?? id), (existingDoc[0] as any).vesselCode || null, existingDoc[0], result[0], 'system'); } catch (e) { console.error('[FieldLogger] compDoc update:', e); }
    }
    return result[0];
  }

  async deleteComponentDocument(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(componentDocuments).where(eq(componentDocuments.id, id));
  }

  // ── Job Work Instructions (mig 183) ─────────────────────────────────────────────────────────────
  // Every write is field-logged so it reaches the ships (ONE_WAY_SHORE_TO_SHIP, identity = the uuid).

  async getJobWorkInstructionFiles(vesselId: string): Promise<JobWorkInstructionFile[]> {
    const db = await getDb();
    return db.select().from(jobWorkInstructionFiles)
      .where(and(eq(jobWorkInstructionFiles.vesselId, vesselId), eq(jobWorkInstructionFiles.isDeleted, false)))
      .orderBy(asc(jobWorkInstructionFiles.fileName));
  }

  async getJobWorkInstructionFile(jwfuuid: string): Promise<JobWorkInstructionFile | undefined> {
    const db = await getDb();
    return (await db.select().from(jobWorkInstructionFiles).where(eq(jobWorkInstructionFiles.jwfuuid, jwfuuid)).limit(1))[0];
  }

  async findJobWorkInstructionFileByName(vesselId: string, fileName: string): Promise<JobWorkInstructionFile | undefined> {
    const db = await getDb();
    return (await db.select().from(jobWorkInstructionFiles)
      .where(and(eq(jobWorkInstructionFiles.vesselId, vesselId), eq(jobWorkInstructionFiles.isDeleted, false),
        sql`lower(${jobWorkInstructionFiles.fileName}) = lower(${fileName})`))
      .limit(1))[0];
  }

  async createJobWorkInstructionFile(data: InsertJobWorkInstructionFile): Promise<JobWorkInstructionFile> {
    const db = await getDb();
    const [row] = await db.insert(jobWorkInstructionFiles).values(data).returning();
    try { await logFieldChanges('job_work_instruction_files', row.jwfuuid, row.vesselId, null, row, data.createdByUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] jwi file create:', e); }
    return row;
  }

  async getJobWorkInstructionLinks(jobId: string, includeRemoved = false) {
    const db = await getDb();
    const rows = await db.select({ link: jobWorkInstructionLinks, file: jobWorkInstructionFiles })
      .from(jobWorkInstructionLinks)
      .leftJoin(jobWorkInstructionFiles, eq(jobWorkInstructionFiles.jwfuuid, jobWorkInstructionLinks.fileUuid))
      .where(includeRemoved ? eq(jobWorkInstructionLinks.jobId, jobId)
        : and(eq(jobWorkInstructionLinks.jobId, jobId), eq(jobWorkInstructionLinks.isDeleted, false)))
      .orderBy(asc(jobWorkInstructionLinks.attachedAt));
    return rows.map((r) => ({ ...r.link, file: r.file }));
  }

  /** Display names for user ids (master_users.id = the SAILERP user id carried in x-user-id). Unknown ids are absent. */
  async getMasterUserNamesByIds(ids: string[]): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0)));
    const out = new Map<string, string>();
    if (unique.length === 0) return out;
    const db = await getDb();
    const rows = await db.select({ id: masterUsers.id, name: masterUsers.fullName }).from(masterUsers).where(inArray(masterUsers.id, unique));
    for (const r of rows) if (r.name?.trim()) out.set(r.id, r.name.trim());
    return out;
  }

  async getJobWorkInstructionLink(jwluuid: string): Promise<JobWorkInstructionLink | undefined> {
    const db = await getDb();
    return (await db.select().from(jobWorkInstructionLinks).where(eq(jobWorkInstructionLinks.jwluuid, jwluuid)).limit(1))[0];
  }

  async findActiveJobWorkInstructionLink(jobId: string, fileUuid: string): Promise<JobWorkInstructionLink | undefined> {
    const db = await getDb();
    return (await db.select().from(jobWorkInstructionLinks)
      .where(and(eq(jobWorkInstructionLinks.jobId, jobId), eq(jobWorkInstructionLinks.fileUuid, fileUuid), eq(jobWorkInstructionLinks.isDeleted, false)))
      .limit(1))[0];
  }

  async createJobWorkInstructionLink(data: InsertJobWorkInstructionLink): Promise<JobWorkInstructionLink> {
    const db = await getDb();
    const [row] = await db.insert(jobWorkInstructionLinks).values(data).returning();
    try { await logFieldChanges('job_work_instruction_links', row.jwluuid, row.vesselId, null, row, data.createdByUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] jwi link create:', e); }
    return row;
  }

  async setJobWorkInstructionLinkDeleted(jwluuid: string, isDeleted: boolean, actorUuid: string | null): Promise<JobWorkInstructionLink> {
    const db = await getDb();
    const before = await this.getJobWorkInstructionLink(jwluuid);
    if (!before) throw new Error(`Work Instruction link ${jwluuid} not found`);
    const [row] = await db.update(jobWorkInstructionLinks)
      .set({ isDeleted, updatedAt: new Date(), updatedByUuid: actorUuid })
      .where(eq(jobWorkInstructionLinks.jwluuid, jwluuid)).returning();
    try { await logFieldChanges('job_work_instruction_links', row.jwluuid, row.vesselId, before, row, actorUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] jwi link delete/restore:', e); }
    return row;
  }

  // ── Forms Master, reworked (mig 198): the form library. Office only, not synced, so no field logs. ──────────

  async listFormLibraryGroups(includeDeleted = false): Promise<PmsFormLibraryGroup[]> {
    const db = await getDb();
    return db.select().from(pmsFormLibraryGroups)
      .where(includeDeleted ? sql`true` : eq(pmsFormLibraryGroups.isDeleted, false))
      .orderBy(asc(pmsFormLibraryGroups.displayOrder), asc(pmsFormLibraryGroups.groupKey));
  }

  async getFormLibraryGroup(flguuid: string): Promise<PmsFormLibraryGroup | undefined> {
    const db = await getDb();
    return (await db.select().from(pmsFormLibraryGroups).where(eq(pmsFormLibraryGroups.flguuid, flguuid)).limit(1))[0];
  }

  /** The key (A, B, C ...) is taken inside the transaction, so two simultaneous creates cannot get the same key. */
  async createFormLibraryGroup(groupName: string, nextKey: (usedKeys: string[]) => string, actorUuid: string | null): Promise<PmsFormLibraryGroup> {
    const db = await getDb();
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('pms_form_library_groups', 0))`);
      const existing = await tx.select({ key: pmsFormLibraryGroups.groupKey, order: pmsFormLibraryGroups.displayOrder }).from(pmsFormLibraryGroups);
      const [row] = await tx.insert(pmsFormLibraryGroups).values({
        groupKey: nextKey(existing.map((e) => e.key)), groupName,
        displayOrder: existing.reduce((max, e) => Math.max(max, e.order), 0) + 1,
        createdByUuid: actorUuid, updatedByUuid: actorUuid,
      }).returning();
      return row;
    });
  }

  async updateFormLibraryGroup(flguuid: string, patch: Partial<Pick<InsertPmsFormLibraryGroup, 'groupName' | 'isDeleted'>>, actorUuid: string | null): Promise<PmsFormLibraryGroup | undefined> {
    const db = await getDb();
    const [row] = await db.update(pmsFormLibraryGroups).set({ ...patch, updatedAt: new Date(), updatedByUuid: actorUuid })
      .where(eq(pmsFormLibraryGroups.flguuid, flguuid)).returning();
    return row;
  }

  async countFormLibraryFormsInGroup(flguuid: string): Promise<number> {
    const db = await getDb();
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(pmsFormLibrary)
      .where(and(eq(pmsFormLibrary.groupUuid, flguuid), eq(pmsFormLibrary.isDeleted, false)));
    return r?.n ?? 0;
  }

  async listFormLibraryForms(filter: { search?: string; group?: string; category?: string; page: number; pageSize: number }) {
    const db = await getDb();
    const conditions = [eq(pmsFormLibrary.isDeleted, false)];
    if (filter.category) conditions.push(eq(pmsFormLibrary.category, filter.category));
    if (filter.group === 'none') conditions.push(isNull(pmsFormLibrary.groupUuid));
    else if (filter.group) conditions.push(eq(pmsFormLibrary.groupUuid, filter.group));
    const term = filter.search?.trim();
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      conditions.push(or(ilike(pmsFormLibrary.formId, like), ilike(pmsFormLibrary.formName, like))!);
    }
    const where = and(...conditions);
    const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(pmsFormLibrary).where(where);
    const rows = await db.select({ form: pmsFormLibrary, group: pmsFormLibraryGroups, revision: pmsFormLibraryRevisions })
      .from(pmsFormLibrary)
      .leftJoin(pmsFormLibraryGroups, eq(pmsFormLibraryGroups.flguuid, pmsFormLibrary.groupUuid))
      .leftJoin(pmsFormLibraryRevisions, and(eq(pmsFormLibraryRevisions.formUuid, pmsFormLibrary.fluuid), eq(pmsFormLibraryRevisions.isCurrent, true)))
      .where(where)
      .orderBy(sql`lower(${pmsFormLibrary.formId})`)
      .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
    return { rows, total: count?.n ?? 0 };
  }

  async getFormLibraryForm(fluuid: string) {
    const db = await getDb();
    return (await db.select({ form: pmsFormLibrary, group: pmsFormLibraryGroups })
      .from(pmsFormLibrary)
      .leftJoin(pmsFormLibraryGroups, eq(pmsFormLibraryGroups.flguuid, pmsFormLibrary.groupUuid))
      .where(eq(pmsFormLibrary.fluuid, fluuid)).limit(1))[0];
  }

  async findActiveFormLibraryFormByFormId(formId: string): Promise<PmsFormLibraryForm | undefined> {
    const db = await getDb();
    return (await db.select().from(pmsFormLibrary)
      .where(and(eq(pmsFormLibrary.isDeleted, false), sql`lower(btrim(${pmsFormLibrary.formId})) = lower(btrim(${formId}))`))
      .limit(1))[0];
  }

  async createFormLibraryForm(data: InsertPmsFormLibraryForm): Promise<PmsFormLibraryForm> {
    const db = await getDb();
    const [row] = await db.insert(pmsFormLibrary).values(data).returning();
    return row;
  }

  async updateFormLibraryForm(fluuid: string, patch: Partial<Pick<InsertPmsFormLibraryForm, 'formId' | 'formName' | 'groupUuid' | 'category' | 'isDeleted'>>, actorUuid: string | null): Promise<PmsFormLibraryForm | undefined> {
    const db = await getDb();
    const [row] = await db.update(pmsFormLibrary).set({ ...patch, updatedAt: new Date(), updatedByUuid: actorUuid })
      .where(eq(pmsFormLibrary.fluuid, fluuid)).returning();
    return row;
  }

  async listFormLibraryRevisions(formUuid: string): Promise<PmsFormLibraryRevision[]> {
    const db = await getDb();
    return db.select().from(pmsFormLibraryRevisions).where(eq(pmsFormLibraryRevisions.formUuid, formUuid))
      .orderBy(desc(pmsFormLibraryRevisions.revisionNo));
  }

  async getFormLibraryRevision(flruuid: string): Promise<PmsFormLibraryRevision | undefined> {
    const db = await getDb();
    return (await db.select().from(pmsFormLibraryRevisions).where(eq(pmsFormLibraryRevisions.flruuid, flruuid)).limit(1))[0];
  }

  /**
   * Adds the next revision of a form and makes it the current one. The number is taken inside the transaction
   * (Rev 0 for the first file, then 1, 2 ...), so two simultaneous uploads cannot get the same number.
   * `buildRow` receives the number, so the caller can put it in the storage key before the row is written.
   */
  async addFormLibraryRevision(formUuid: string,
    buildRow: (revisionNo: number) => Promise<Omit<InsertPmsFormLibraryRevision, 'formUuid' | 'revisionNo' | 'isCurrent'>>): Promise<PmsFormLibraryRevision> {
    const db = await getDb();
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'pms_form_library:' + formUuid}, 0))`);
      const [last] = await tx.select({ n: sql<number | null>`max(${pmsFormLibraryRevisions.revisionNo})` })
        .from(pmsFormLibraryRevisions).where(eq(pmsFormLibraryRevisions.formUuid, formUuid));
      const revisionNo = last?.n == null ? 0 : Number(last.n) + 1;
      const data = await buildRow(revisionNo);
      await tx.update(pmsFormLibraryRevisions).set({ isCurrent: false })
        .where(and(eq(pmsFormLibraryRevisions.formUuid, formUuid), eq(pmsFormLibraryRevisions.isCurrent, true)));
      const [row] = await tx.insert(pmsFormLibraryRevisions).values({ ...data, formUuid, revisionNo, isCurrent: true }).returning();
      return row;
    });
  }

  // ── Forms on the Job (mig 199). Every write is field-logged so it reaches the vessel (ONE_WAY_SHORE_TO_SHIP). ──

  async listJobFormRequirements(jobId: string): Promise<JobFormRequirement[]> {
    const db = await getDb();
    return db.select().from(jobFormRequirements)
      .where(and(eq(jobFormRequirements.jobId, jobId), eq(jobFormRequirements.isDeleted, false)))
      .orderBy(asc(jobFormRequirements.displayOrder), asc(jobFormRequirements.addedAt));
  }

  async getJobFormRequirement(jfruuid: string): Promise<JobFormRequirement | undefined> {
    const db = await getDb();
    return (await db.select().from(jobFormRequirements).where(eq(jobFormRequirements.jfruuid, jfruuid)).limit(1))[0];
  }

  async createJobFormRequirement(data: InsertJobFormRequirement): Promise<JobFormRequirement> {
    const db = await getDb();
    const [row] = await db.insert(jobFormRequirements).values(data).returning();
    try { await logFieldChanges('job_form_requirements', row.jfruuid, row.vesselId, null, row, data.createdByUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] job form requirement create:', e); }
    return row;
  }

  async updateJobFormRequirement(jfruuid: string, patch: Partial<InsertJobFormRequirement>, actorUuid: string | null): Promise<JobFormRequirement> {
    const db = await getDb();
    const before = await this.getJobFormRequirement(jfruuid);
    if (!before) throw new Error(`Job form requirement ${jfruuid} not found`);
    const [row] = await db.update(jobFormRequirements).set({ ...patch, updatedAt: new Date(), updatedByUuid: actorUuid })
      .where(eq(jobFormRequirements.jfruuid, jfruuid)).returning();
    try { await logFieldChanges('job_form_requirements', row.jfruuid, row.vesselId, before, row, actorUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] job form requirement update:', e); }
    return row;
  }

  /** Active requirements of a Forms Master form on Jobs that still exist, with the Job (for "Job link" and "in use"). */
  async listJobFormRequirementsOfForm(formUuid: string, vesselId?: string) {
    const db = await getDb();
    const conditions = [eq(jobFormRequirements.formUuid, formUuid), eq(jobFormRequirements.isDeleted, false),
      or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))];
    if (vesselId) conditions.push(eq(jobFormRequirements.vesselId, vesselId));
    return db.select({ requirement: jobFormRequirements, job: jobs })
      .from(jobFormRequirements)
      .innerJoin(jobs, eq(jobs.juuid, jobFormRequirements.jobId))
      .where(and(...conditions))
      .orderBy(asc(jobs.jobNo));
  }

  /** How many Jobs that still exist use each of the given Forms Master forms. Forms not in use are absent. */
  async countJobsUsingForms(formUuids: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (formUuids.length === 0) return out;
    const db = await getDb();
    const rows = await db.select({ formUuid: jobFormRequirements.formUuid, n: sql<number>`count(*)::int` })
      .from(jobFormRequirements)
      .innerJoin(jobs, eq(jobs.juuid, jobFormRequirements.jobId))
      .where(and(inArray(jobFormRequirements.formUuid, formUuids), eq(jobFormRequirements.isDeleted, false),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))))
      .groupBy(jobFormRequirements.formUuid);
    for (const r of rows) out.set(r.formUuid, r.n);
    return out;
  }

  // ── Forms on the Work Order (mig 200). The three synced tables are field-logged on every write (BOTH_EDITABLE);
  //    saves and sessions are local to this installation and never logged. ──────────────────────────────────────

  async listWorkOrderForms(workOrderId: string): Promise<WorkOrderFormRow[]> {
    const db = await getDb();
    return db.select().from(workOrderForms)
      .where(and(eq(workOrderForms.workOrderId, workOrderId), eq(workOrderForms.isDeleted, false)))
      .orderBy(asc(workOrderForms.displayOrder), asc(workOrderForms.copyNo), asc(workOrderForms.createdAt));
  }

  async listWorkOrderFormsByApproval(statuses: string[]): Promise<WorkOrderFormRow[]> {
    if (statuses.length === 0) return [];
    const db = await getDb();
    return db.select().from(workOrderForms)
      .where(and(inArray(workOrderForms.approvalStatus, statuses), eq(workOrderForms.isDeleted, false)))
      .orderBy(asc(workOrderForms.completedAt));
  }

  async getWorkOrderForm(wofuuid: string): Promise<WorkOrderFormRow | undefined> {
    const db = await getDb();
    return (await db.select().from(workOrderForms).where(eq(workOrderForms.wofuuid, wofuuid)).limit(1))[0];
  }

  async createWorkOrderForm(data: InsertWorkOrderFormRow): Promise<WorkOrderFormRow> {
    const db = await getDb();
    const [row] = await db.insert(workOrderForms).values(data).returning();
    try { await logFieldChanges('work_order_forms', row.wofuuid, row.vesselId, null, row, data.createdByUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] work order form create:', e); }
    return row;
  }

  /**
   * Updates a form only when it is still in one of the `expectStates` (when given): the check and the write are one
   * statement, so two requests at the same moment cannot both pass. Returns undefined when the state had changed.
   */
  async updateWorkOrderForm(wofuuid: string, patch: Partial<InsertWorkOrderFormRow>, actorUuid: string | null,
    expectStates?: string[]): Promise<WorkOrderFormRow | undefined> {
    const db = await getDb();
    const before = await this.getWorkOrderForm(wofuuid);
    if (!before) return undefined;
    const where = expectStates && expectStates.length
      ? and(eq(workOrderForms.wofuuid, wofuuid), inArray(workOrderForms.state, expectStates))
      : eq(workOrderForms.wofuuid, wofuuid);
    const [row] = await db.update(workOrderForms).set({ ...patch, updatedAt: new Date(), updatedByUuid: actorUuid }).where(where).returning();
    if (!row) return undefined;
    try { await logFieldChanges('work_order_forms', row.wofuuid, row.vesselId, before, row, actorUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] work order form update:', e); }
    return row;
  }

  async listWorkOrderFormVersions(workOrderFormUuid: string): Promise<WorkOrderFormVersion[]> {
    const db = await getDb();
    return db.select().from(workOrderFormVersions)
      .where(and(eq(workOrderFormVersions.workOrderFormUuid, workOrderFormUuid), eq(workOrderFormVersions.isDeleted, false)))
      .orderBy(desc(workOrderFormVersions.versionNo));
  }

  async createWorkOrderFormVersion(data: InsertWorkOrderFormVersion): Promise<WorkOrderFormVersion> {
    const db = await getDb();
    const [row] = await db.insert(workOrderFormVersions).values(data).returning();
    try { await logFieldChanges('work_order_form_versions', row.wfvuuid, row.vesselId, null, row, data.completedByUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] work order form version create:', e); }
    return row;
  }

  async listWorkOrderFormEvents(workOrderId: string): Promise<WorkOrderFormEvent[]> {
    const db = await getDb();
    return db.select().from(workOrderFormEvents)
      .where(and(eq(workOrderFormEvents.workOrderId, workOrderId), eq(workOrderFormEvents.isDeleted, false)))
      .orderBy(asc(workOrderFormEvents.occurredAt), asc(workOrderFormEvents.createdAt));
  }

  async createWorkOrderFormEvent(data: InsertWorkOrderFormEvent): Promise<WorkOrderFormEvent> {
    const db = await getDb();
    const [row] = await db.insert(workOrderFormEvents).values(data).returning();
    try { await logFieldChanges('work_order_form_events', row.wfeuuid, row.vesselId, null, row, data.actorUuid || 'system'); }
    catch (e) { console.error('[FieldLogger] work order form event create:', e); }
    return row;
  }

  async listWorkOrderFormSaves(workOrderFormUuid: string): Promise<WorkOrderFormSave[]> {
    const db = await getDb();
    return db.select().from(workOrderFormSaves).where(eq(workOrderFormSaves.workOrderFormUuid, workOrderFormUuid))
      .orderBy(desc(workOrderFormSaves.saveNo));
  }

  async createWorkOrderFormSave(data: InsertWorkOrderFormSave): Promise<WorkOrderFormSave> {
    const db = await getDb();
    const [row] = await db.insert(workOrderFormSaves).values(data).returning();
    return row;
  }

  async discardWorkOrderFormSaves(workOrderFormUuid: string, reason: string): Promise<void> {
    const db = await getDb();
    await db.update(workOrderFormSaves).set({ discardedAt: new Date(), discardReason: reason })
      .where(and(eq(workOrderFormSaves.workOrderFormUuid, workOrderFormUuid), isNull(workOrderFormSaves.discardedAt)));
  }

  async getOpenWorkOrderFormSession(workOrderFormUuid: string): Promise<WorkOrderFormSession | undefined> {
    const db = await getDb();
    return (await db.select().from(workOrderFormSessions)
      .where(and(eq(workOrderFormSessions.workOrderFormUuid, workOrderFormUuid), isNull(workOrderFormSessions.closedAt))).limit(1))[0];
  }

  async getWorkOrderFormSessionByTokenHash(tokenHash: string): Promise<WorkOrderFormSession | undefined> {
    const db = await getDb();
    return (await db.select().from(workOrderFormSessions).where(eq(workOrderFormSessions.tokenHash, tokenHash)).limit(1))[0];
  }

  async createWorkOrderFormSession(data: InsertWorkOrderFormSession): Promise<WorkOrderFormSession> {
    const db = await getDb();
    const [row] = await db.insert(workOrderFormSessions).values(data).returning();
    return row;
  }

  async touchWorkOrderFormSession(sessionUuid: string): Promise<void> {
    const db = await getDb();
    await db.update(workOrderFormSessions).set({ lastSeenAt: new Date() })
      .where(and(eq(workOrderFormSessions.sessionUuid, sessionUuid), isNull(workOrderFormSessions.closedAt)));
  }

  /** Closes the open session(s) of a form; returns how many were closed. */
  async closeWorkOrderFormSessions(workOrderFormUuid: string, reason: string, onlySessionUuid?: string): Promise<number> {
    const db = await getDb();
    const conditions = [eq(workOrderFormSessions.workOrderFormUuid, workOrderFormUuid), isNull(workOrderFormSessions.closedAt)];
    if (onlySessionUuid) conditions.push(eq(workOrderFormSessions.sessionUuid, onlySessionUuid));
    const rows = await db.update(workOrderFormSessions).set({ closedAt: new Date(), closeReason: reason }).where(and(...conditions)).returning();
    return rows.length;
  }

  // ============= MODULE 3: COMPONENT CLASS REGULATORY =============

  async getComponentClassRegulatory(componentId: string): Promise<ComponentClassRegulatory[]> {
    const db = await getDb();
    return await db.select().from(componentClassRegulatory)
      .where(and(eq(componentClassRegulatory.componentId, componentId),
        or(isNull(componentClassRegulatory.isDeleted), eq(componentClassRegulatory.isDeleted, false))));
  }

  async getComponentClassRegulatoryItem(id: number): Promise<ComponentClassRegulatory | undefined> {
    const db = await getDb();
    const result = await db.select().from(componentClassRegulatory)
      .where(eq(componentClassRegulatory.id, id));
    return result[0];
  }

  async createComponentClassRegulatory(item: InsertComponentClassRegulatory): Promise<ComponentClassRegulatory> {
    const db = await getDb();
    const result = await db.insert(componentClassRegulatory).values(item).returning();
    return result[0];
  }

  async updateComponentClassRegulatory(id: number, data: Partial<ComponentClassRegulatory>): Promise<ComponentClassRegulatory> {
    const db = await getDb();
    const result = await db.update(componentClassRegulatory)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(componentClassRegulatory.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Component class regulatory ${id} not found`);
    }
    return result[0];
  }

  async deleteComponentClassRegulatory(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(componentClassRegulatory).where(eq(componentClassRegulatory.id, id));
  }

  // ============= MODULE 3: COMPONENT MAINTENANCE HISTORY (IMMUTABLE) =============

  async getAllComponentMaintenanceHistory(vesselCode?: string): Promise<ComponentMaintenanceHistory[]> {
    const db = await getDb();
    if (vesselCode) {
      return await db.select().from(componentMaintenanceHistory)
        .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.vesselCode, vesselCode)))
        .orderBy(desc(componentMaintenanceHistory.createdAt));
    }
    return await db.select().from(componentMaintenanceHistory)
      .where(visibleMaintenanceHistory)
      .orderBy(desc(componentMaintenanceHistory.createdAt));
  }

  async getComponentMaintenanceHistory(componentId: string): Promise<ComponentMaintenanceHistory[]> {
    const db = await getDb();
    return await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.componentId, componentId)))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
  }

  async getComponentMaintenanceHistoryByCode(componentCode: string, vesselCode: string): Promise<ComponentMaintenanceHistory[]> {
    const db = await getDb();
    return await db.select().from(componentMaintenanceHistory)
      .where(and(
        visibleMaintenanceHistory,
        eq(componentMaintenanceHistory.componentCode, componentCode),
        eq(componentMaintenanceHistory.vesselCode, vesselCode)
      ))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
  }

  async getMaintenanceHistoryByJobId(jobId: string): Promise<ComponentMaintenanceHistory[]> {
    const db = await getDb();
    return await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.jobId, jobId)))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
  }

  async getMaintenanceHistoryByJobCode(jobCode: string): Promise<ComponentMaintenanceHistory[]> {
    const db = await getDb();
    return await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.jobCode, jobCode)))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
  }

  async getComponentMaintenanceHistoryItem(id: number): Promise<ComponentMaintenanceHistory | undefined> {
    const db = await getDb();
    const result = await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.id, id)));
    return result[0];
  }

  async getMaintenanceHistoryByWorkOrderId(workOrderId: string): Promise<ComponentMaintenanceHistory | undefined> {
    const db = await getDb();
    const result = await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.workOrderId, workOrderId)));
    return result[0];
  }

  async getMaintenanceHistoryByVessel(vesselId: string): Promise<any[]> {
    const db = await getDb();
    const history = await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.vesselCode, vesselId)))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
    if (history.length === 0) return [];

    const workOrderIds = Array.from(new Set(history.map(h => h.workOrderId)));
    const anomalies = await db.select({
      workOrderId: workOrderAnomalies.workOrderId,
      daysLate: workOrderAnomalies.daysLate,
    }).from(workOrderAnomalies)
      .where(
        and(
          eq(workOrderAnomalies.anomalyType, 'BACKDATING'),
          sql`${workOrderAnomalies.workOrderId} = ANY(ARRAY[${sql.join(workOrderIds.map(id => sql`${id}`), sql`, `)}]::text[])`
        )
      );

    const backdatingMap = new Map<string, number>();
    for (const a of anomalies) {
      const existing = backdatingMap.get(a.workOrderId) ?? 0;
      backdatingMap.set(a.workOrderId, Math.max(existing, a.daysLate ?? 0));
    }

    return history.map(h => ({
      ...h,
      backdatingDays: backdatingMap.get(h.workOrderId) ?? 0,
    }));
  }

  // INSERT ONLY - No update or delete methods per immutability requirement
  async createComponentMaintenanceHistory(history: InsertComponentMaintenanceHistory): Promise<ComponentMaintenanceHistory> {
    return persistMaintenanceHistory(history);
  }

  // ============= MODULE 3: COMPONENT REQUISITIONS =============

  async getComponentRequisitions(componentId: string): Promise<ComponentRequisition[]> {
    const db = await getDb();
    return await db.select().from(componentRequisitions)
      .where(eq(componentRequisitions.componentId, componentId))
      .orderBy(desc(componentRequisitions.createdAt));
  }

  async getAllComponentRequisitions(vesselCode?: string): Promise<ComponentRequisition[]> {
    const db = await getDb();
    if (vesselCode) {
      return await db.select().from(componentRequisitions)
        .where(eq(componentRequisitions.vesselCode, vesselCode))
        .orderBy(desc(componentRequisitions.createdAt));
    }
    return await db.select().from(componentRequisitions)
      .orderBy(desc(componentRequisitions.createdAt));
  }

  async getComponentRequisitionItem(id: number): Promise<ComponentRequisition | undefined> {
    const db = await getDb();
    const result = await db.select().from(componentRequisitions)
      .where(eq(componentRequisitions.id, id));
    return result[0];
  }

  async createComponentRequisition(item: InsertComponentRequisition): Promise<ComponentRequisition> {
    const db = await getDb();
    const result = await db.insert(componentRequisitions).values(item).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('component_requisitions', String(result[0].id), (result[0] as any).vesselCode || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] compReq create:', e); }
    return result[0];
  }

  async updateComponentRequisition(id: number, data: Partial<ComponentRequisition>): Promise<ComponentRequisition> {
    const db = await getDb();
    // Fetch existing for sync field logging
    const existingReq = await this.getComponentRequisitionItem(id);
    const result = await db.update(componentRequisitions)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(componentRequisitions.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Component requisition ${id} not found`);
    }
    // Sync field logging — UPDATE
    if (existingReq) {
      try { await logFieldChanges('component_requisitions', String(id), (existingReq as any).vesselCode || null, existingReq, result[0], 'system'); } catch (e) { console.error('[FieldLogger] compReq update:', e); }
    }
    return result[0];
  }

  async deleteComponentRequisition(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(componentRequisitions).where(eq(componentRequisitions.id, id));
  }

  // ============= MODULE 3: RUNNING HOURS AUDIT =============

  async createRunningHoursAudit(audit: InsertRunningHoursAudit): Promise<RunningHoursAudit> {
    const db = await getDb();
    // Audit Phase 0: freeze the human actor label unless the caller already supplied one.
    // Task #394: stamp origin_side (ship/shore) so the canonical latest-reading-wins
    // comparator can break exact-date ties (ship wins).
    // Task #427: the storage insert is the LAST boundary — no writer may
    // persist non-canonical date_updated_local text. Absent → today (UTC day);
    // PRESENT-but-unparseable → reject (never silently default). Sync appliers
    // bypass this method (raw apply paths), so verbatim legacy rows arriving
    // via sync are unaffected.
    const canonicalDateUpdatedLocal =
      requireReadingDayInput((audit as any).dateUpdatedLocal ?? null, 'reading date (dateUpdatedLocal)')
      ?? formatReadingDay(new Date());
    const auditWithActor = {
      ...audit,
      dateUpdatedLocal: canonicalDateUpdatedLocal,
      actorLabel: audit.actorLabel ?? getAuditActor().actorLabel,
      originSide: (audit as any).originSide ?? await getRhOriginSide(),
    };
    const result = await db.insert(runningHoursAudit).values(auditWithActor).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('running_hours_audit', result[0].rhauuid, (result[0] as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] rha create:', e); }
    // Local ship readings (including those created by a WO) may make a previously
    // unavailable Job estimate calculable. Sync applies rows directly and already
    // has its own guarded Office refresh; do not run a second sync-side writer.
    if (auditWithActor.originSide === 'ship') {
      try {
        await this.refreshRhJobEstimatesForMaster(result[0].componentId);
      } catch (err) {
        // A planning estimate must not undo a successfully saved RH reading.
        console.error('[RH estimate] Local audit refresh failed:', err);
      }
    }
    return result[0];
  }

  private async refreshRhJobEstimatesForMaster(componentId: string): Promise<void> {
    const db = await getDb();
    const [master] = await db.select().from(components)
      .where(or(eq(components.cuuid, componentId), eq(components.id, componentId))).limit(1);
    if (!master || master.rhCounterType !== 'MASTER' || !master.vesselId) return;

    const candidateColumns = {
      juuid: jobs.juuid,
      componentId: components.id,
      componentUuid: components.cuuid,
      vesselId: components.vesselId,
      counterType: components.rhCounterType,
      masterId: components.rhMasterComponentId,
      counterSource: components.rhCounterSource,
    };
    const masterMatches = or(eq(components.cuuid, master.cuuid),
      eq(components.rhMasterComponentId, master.cuuid),
      eq(components.rhMasterComponentId, master.id),
      master.componentCode ? eq(components.rhCounterSource, master.componentCode) : sql`false`);
    const candidates = await db.select(candidateColumns).from(jobs)
      .innerJoin(components, and(
        eq(components.vesselId, jobs.vesselId),
        or(eq(components.cuuid, jobs.componentId),
          eq(components.id, jobs.componentId)),
      ))
      .where(and(
        eq(jobs.vesselId, master.vesselId),
        inArray(jobs.maintenanceBasis, ['Running Hours', 'Dual Frequency']),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted)),
        masterMatches,
      ));
    const linkedCandidates = await db.select(candidateColumns).from(jobComponentLinks)
      .innerJoin(jobs, eq(jobComponentLinks.jobId, jobs.juuid))
      .innerJoin(components, and(
        eq(jobComponentLinks.componentId, components.cuuid),
        eq(components.vesselId, jobs.vesselId),
      ))
      .where(and(
        eq(jobs.vesselId, master.vesselId),
        eq(jobComponentLinks.vesselId, master.vesselId),
        inArray(jobs.maintenanceBasis, ['Running Hours', 'Dual Frequency']),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted)),
        or(eq(jobComponentLinks.isDeleted, false), isNull(jobComponentLinks.isDeleted)),
        masterMatches,
      ));
    // Legacy code-only Jobs are still supported by completion lookup. Use the
    // code only when there is no explicit ID or active link, and only when it
    // identifies a single live component on this vessel.
    const codeOnlyCandidates = await db.select(candidateColumns).from(jobs)
      .innerJoin(components, and(
        eq(components.vesselId, jobs.vesselId),
        eq(components.componentCode, jobs.componentCode),
        or(eq(components.isDeleted, false), isNull(components.isDeleted)),
      ))
      .where(and(
        eq(jobs.vesselId, master.vesselId),
        isNull(jobs.componentId),
        inArray(jobs.maintenanceBasis, ['Running Hours', 'Dual Frequency']),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted)),
        masterMatches,
        sql`NOT EXISTS (
          SELECT 1 FROM job_component_links jcl
          WHERE jcl.job_id = ${jobs.juuid} AND COALESCE(jcl.is_deleted, false) = false
        )`,
        sql`(
          SELECT count(*) FROM components c2
          WHERE c2.vessel_id = ${jobs.vesselId}
            AND c2.component_code = ${jobs.componentCode}
            AND COALESCE(c2.is_deleted, false) = false
        ) = 1`,
      ));
    const eligibleJobIds = new Set<string>();
    const asRhRef = (component: Component | undefined) => component ? ({
      id: component.id,
      cuuid: component.cuuid,
      vesselId: component.vesselId,
      rhCounterType: component.rhCounterType,
      rhMasterComponentId: component.rhMasterComponentId,
      rhCounterSource: component.rhCounterSource,
    }) : null;
    for (const candidate of [...candidates, ...linkedCandidates, ...codeOnlyCandidates]) {
      // A stale counter-source code can coexist with a valid link to another
      // MASTER. Use the same resolver as completion before selecting audits.
      const source = await resolveAuthoritativeRhComponent(
        {
          id: candidate.componentId,
          cuuid: candidate.componentUuid,
          vesselId: candidate.vesselId,
          rhCounterType: candidate.counterType,
          rhMasterComponentId: candidate.masterId,
          rhCounterSource: candidate.counterSource,
        },
        async id => asRhRef(await this.getComponent(id)),
        async (code, vesselId) => asRhRef(await this.getComponentByCode(code, vesselId)),
        master.vesselId,
      );
      if (source?.cuuid === master.cuuid) eligibleJobIds.add(candidate.juuid);
    }
    for (const juuid of Array.from(eligibleJobIds)) {
      try {
        await db.transaction(async tx => {
          const [job] = await tx.select().from(jobs).where(eq(jobs.juuid, juuid)).for('update');
          if (!job?.lastDoneDate || job.lastDoneRH == null || job.nextDueRH == null) return;
          // Read after obtaining the Job lock so concurrent audit refreshers
          // cannot finish with an older snapshot than the preceding refresher.
          const audits = await tx.select().from(runningHoursAudit)
            .where(and(eq(runningHoursAudit.componentId, master.cuuid),
              or(eq(runningHoursAudit.isDeleted, false), isNull(runningHoursAudit.isDeleted))));
          const estimate = estimateRhDueDate(job.lastDoneDate, job.intervalRunningHour, audits);
          const rate = estimate.averagePerDay == null ? null : String(estimate.averagePerDay);
          if (job.rhEstimatedDueDate === estimate.dueDate
            && job.rhEstimateBasis === estimate.basis
            && (job.rhAveragePerDay == null ? null : Number(job.rhAveragePerDay))
              === (rate == null ? null : Number(Number(rate).toFixed(6)))) return;
          await tx.update(jobs).set({
            rhEstimatedDueDate: estimate.dueDate,
            rhAveragePerDay: rate,
            rhEstimateBasis: estimate.basis,
            updatedAt: new Date(),
          }).where(eq(jobs.juuid, juuid));
        });
      } catch (err) {
        console.error(`[RH estimate] Could not refresh Job ${juuid}:`, err);
      }
    }
  }

  async getEarliestAuditTimestamp(vesselId: string): Promise<Date | null> {
    const db = await getDb();
    const result = await db.select({ earliest: sql<Date>`MIN(${runningHoursAudit.enteredAtUTC})` })
      .from(runningHoursAudit)
      .where(eq(runningHoursAudit.vesselId, vesselId));
    return result[0]?.earliest || null;
  }

  async getRunningHoursAudits(componentId: string, limit?: number): Promise<RunningHoursAudit[]> {
    const db = await getDb();
    // Resolve componentId to cuuid (dual-lookup support)
    const comp = await this.getComponent(componentId);
    const resolvedId = comp ? comp.cuuid : componentId;
    let query = db.select().from(runningHoursAudit)
      .where(and(
        or(eq(runningHoursAudit.componentId, resolvedId), eq(runningHoursAudit.componentId, componentId)),
        or(eq(runningHoursAudit.isDeleted, false), isNull(runningHoursAudit.isDeleted))
      ))
      .orderBy(desc(runningHoursAudit.enteredAtUTC));

    if (limit) {
      return await query.limit(limit);
    }
    return await query;
  }

  async getRunningHoursAuditsInDateRange(
    componentId: string,
    startDate: Date,
    endDate: Date
  ): Promise<RunningHoursAudit[]> {
    const db = await getDb();
    const comp = await this.getComponent(componentId);
    const resolvedId = comp ? comp.cuuid : componentId;
    return await db.select().from(runningHoursAudit)
      .where(and(
        or(eq(runningHoursAudit.componentId, resolvedId), eq(runningHoursAudit.componentId, componentId)),
        gte(runningHoursAudit.enteredAtUTC, startDate),
        lte(runningHoursAudit.enteredAtUTC, endDate)
      ))
      .orderBy(desc(runningHoursAudit.enteredAtUTC));
  }

  async sumPositiveDeltasInPeriod(
    componentId: string,
    startDate: Date,
    endDate: Date
  ): Promise<number> {
    const db = await getDb();
    const comp = await this.getComponent(componentId);
    const resolvedId = comp ? comp.cuuid : componentId;
    const result = await db.select({
      total: sql<string>`COALESCE(SUM(CASE WHEN (CAST(${runningHoursAudit.newRH} AS numeric) - CAST(${runningHoursAudit.previousRH} AS numeric)) > 0 THEN (CAST(${runningHoursAudit.newRH} AS numeric) - CAST(${runningHoursAudit.previousRH} AS numeric)) ELSE 0 END), 0)`
    })
      .from(runningHoursAudit)
      .where(and(
        or(eq(runningHoursAudit.componentId, resolvedId), eq(runningHoursAudit.componentId, componentId)),
        gte(runningHoursAudit.enteredAtUTC, startDate),
        lte(runningHoursAudit.enteredAtUTC, endDate)
      ));
    return parseFloat(result[0]?.total || '0');
  }

  async getRunningHoursAtDate(
    componentId: string,
    targetDate: Date
  ): Promise<{ runningHours: number; enteredAtUTC: Date; isFallback?: boolean } | null> {
    const db = await getDb();
    const comp = await this.getComponent(componentId);
    const resolvedId = comp ? comp.cuuid : componentId;

    // Crash-proof CALENDAR-DAY parse of the free-text date_updated_local
    // column (Task #427): NULL for unparseable strings (no 22007), and DATE
    // vs target calendar day so a non-UTC DB session can't shift the day.
    const parsedDateExpr = readingDayLocalExpr();
    const targetDay = targetReadingDay(targetDate);

    const idCondition = or(eq(runningHoursAudit.componentId, resolvedId), eq(runningHoursAudit.componentId, componentId));

    const result = await db.select({
      runningHours: runningHoursAudit.cumulativeRH,
      enteredAtUTC: runningHoursAudit.enteredAtUTC
    })
      .from(runningHoursAudit)
      .where(and(
        idCondition,
        sql`${parsedDateExpr} <= ${targetDay}::date`
      ))
      .orderBy(sql`${parsedDateExpr} DESC`)
      .limit(1);

    if (result.length > 0) {
      return {
        runningHours: parseFloat(result[0].runningHours || '0'),
        enteredAtUTC: result[0].enteredAtUTC,
        isFallback: false
      };
    }

    const fallback = await db.select({
      runningHours: runningHoursAudit.cumulativeRH,
      enteredAtUTC: runningHoursAudit.enteredAtUTC
    })
      .from(runningHoursAudit)
      .where(and(
        idCondition,
        sql`${parsedDateExpr} > ${targetDay}::date`
      ))
      .orderBy(sql`${parsedDateExpr} ASC`)
      .limit(1);

    if (fallback.length > 0) {
      return {
        runningHours: parseFloat(fallback[0].runningHours || '0'),
        enteredAtUTC: fallback[0].enteredAtUTC,
        isFallback: true
      };
    }

    return null;
  }

  // ============= MODULE 4: JOBS =============

  async getJobs(vesselId?: string, componentId?: string, vesselIds?: string[]): Promise<Job[]> {
    const db = await getDb();
    const notDeleted = or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted));

    if (vesselIds && vesselIds.length > 0) {
      return await db.select().from(jobs)
        .where(and(
          inArray(jobs.vesselId, vesselIds),
          eq(jobs.dataScope, 'vessel'),
          notDeleted
        ))
        .orderBy(asc(jobs.jobNo));
    }

    if (vesselId && vesselId !== 'all' && componentId) {
      // MANY-TO-MANY SUPPORT: Get jobs directly assigned to component
      // AND jobs linked via job_component_links table
      const directJobs = await db.select().from(jobs)
        .where(and(
          eq(jobs.vesselId, vesselId),
          eq(jobs.componentId, componentId),
          eq(jobs.dataScope, 'vessel'),
          notDeleted
        ))
        .orderBy(asc(jobs.jobNo));
      
      // Get jobs linked via job_component_links
      const linkedJobIds = await this.getJobComponentLinksByComponent(componentId);
      const linkedJobs: Job[] = [];
      
      for (const link of linkedJobIds) {
        const job = await this.getJob(link.jobId);
        if (job && job.vesselId === vesselId && job.dataScope === 'vessel') {
          linkedJobs.push(job);
        }
      }
      
      // Combine and deduplicate by job ID
      const jobMap = new Map<string, Job>();
      for (const job of directJobs) {
        jobMap.set(job.juuid, job);
      }
      for (const job of linkedJobs) {
        if (!jobMap.has(job.juuid)) {
          jobMap.set(job.juuid, job);
        }
      }
      
      // Sort by jobNo and return
      return Array.from(jobMap.values()).sort((a, b) => 
        (a.jobNo || '').localeCompare(b.jobNo || '')
      );
    }
    
    if (vesselId && vesselId !== 'all') {
      return await db.select().from(jobs)
        .where(and(
          eq(jobs.vesselId, vesselId),
          eq(jobs.dataScope, 'vessel'),
          notDeleted
        ))
        .orderBy(asc(jobs.jobNo));
    }
    
    return await db.select().from(jobs)
      .where(and(eq(jobs.dataScope, 'vessel'), notDeleted))
      .orderBy(asc(jobs.jobNo));
  }

  async getJob(id: string): Promise<Job | undefined> {
    const db = await getDb();
    const result = await db.select().from(jobs).where(
      and(
        or(eq(jobs.juuid, id), eq(jobs.id, id)),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
      )
    );
    return result[0];
  }

  async getJobByJobNo(jobNo: string): Promise<Job | undefined> {
    const db = await getDb();
    const result = await db.select().from(jobs).where(and(
      eq(jobs.jobNo, jobNo),
      or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
    ));
    return result[0];
  }

  async createJob(job: InsertJob): Promise<Job> {
    const db = await getDb();
    // The legacy "Reviewer Rank" may be set on create (Excel import) — it keeps office review on while the Office
    // Reviewer roles are empty (shared/officeReviewer.ts jobRequiresOfficeReview).
    const jobData = { ...job };
    jobData.officeReviewerRoleRuids = await this.validateJobReviewerSelection(
      db, Object.prototype.hasOwnProperty.call(jobData, 'officeReviewerRoleRuids') ? jobData.officeReviewerRoleRuids : [], [],
    );
    const id = `JOB-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const result = await db.insert(jobs).values({
      ...jobData,
      id,
      juuid: randomUUID(),
      dataScope: job.dataScope || 'vessel',
    }).returning();
    return result[0];
  }

  async updateJob(id: string, data: Partial<InsertJob>): Promise<Job> {
    const db = await getDb();
    // The legacy "Reviewer Rank" reaches here only from the Excel import (jobService drops it for the screens);
    // it is cleared below whenever the Office Reviewer roles change in the same save.
    const safeData = { ...data };
    if (Object.prototype.hasOwnProperty.call(safeData, 'officeReviewerRoleRuids')) {
      const existing = (await db.select().from(jobs).where(and(
        or(eq(jobs.juuid, id), eq(jobs.id, id)),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted)),
      )).limit(1))[0];
      if (!existing) throw new Error(`Job ${id} not found`);
      safeData.officeReviewerRoleRuids = await this.validateJobReviewerSelection(
        db, safeData.officeReviewerRoleRuids, existing.officeReviewerRoleRuids,
      );
      // Changing the Office Reviewer roles retires the legacy "Reviewer Rank" (so it can never keep review on
      // after the roles were cleared). Re-saving the same roles leaves it alone.
      if (!sameOfficeReviewerRoles(existing.officeReviewerRoleRuids, safeData.officeReviewerRoleRuids)) {
        safeData.level2ReviewerRankId = null;
      }
    }
    const result = await db.update(jobs)
      .set({ ...safeData, updatedAt: new Date() })
      .where(and(
        or(eq(jobs.juuid, id), eq(jobs.id, id)),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
      ))
      .returning();
    if (!result[0]) {
      throw new Error(`Job ${id} not found`);
    }
    return result[0];
  }

  /** Shared by ordinary Job writes and final CR application (using the same tx). */
  private async validateJobReviewerSelection(db: any, value: unknown, existing: unknown): Promise<string[]> {
    try {
      // An empty selection needs no catalog lookup. 19-Nov-2026: any non-empty selection reads the
      // role list — shore roles only, also for roles already on the Job (Jeevan C4).
      const active = Array.isArray(value) && value.length ? await db.select({
        ruid: admnRoleMaster.ruid, isActive: admnRoleMaster.isActive, isDeleted: admnRoleMaster.isDeleted,
        roletype: admnRoleMaster.roletype, assignedRole: admnRoleMaster.assignedRole,
      })
        .from(admnRoleMaster).where(and(
          eq(admnRoleMaster.isActive, true),
          or(eq(admnRoleMaster.isDeleted, false), isNull(admnRoleMaster.isDeleted)),
        )) : [];
      // The query returns active roles only.
      return validateOfficeReviewerRoles(value, existing,
        active.map((role: { ruid: string; roletype?: string | null; assignedRole?: string | null }) => ({ ...role, isActive: true, isDeleted: false })));
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Invalid Office Reviewer selection');
    }
  }

  /** Atomic cycle-and-estimate write; retry against a fresh Job on a failed CAS. */
  async updateJobIfRhCycleUnchanged(
    id: string,
    previous: Pick<Job, 'lastDoneDate' | 'lastDoneRH' | 'nextDueRH' | 'rhEstimatedDueDate' | 'rhAveragePerDay' | 'rhEstimateBasis'>,
    data: Partial<InsertJob>,
  ): Promise<Job | null> {
    const db = await getDb();
    const result = await db.update(jobs)
      .set({ ...data, updatedAt: new Date() })
      .where(and(
        eq(jobs.juuid, id),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted)),
        sql`${jobs.lastDoneDate} IS NOT DISTINCT FROM ${previous.lastDoneDate ?? null}`,
        sql`${jobs.lastDoneRH} IS NOT DISTINCT FROM ${previous.lastDoneRH ?? null}`,
        sql`${jobs.nextDueRH} IS NOT DISTINCT FROM ${previous.nextDueRH ?? null}`,
        sql`${jobs.rhEstimatedDueDate} IS NOT DISTINCT FROM ${previous.rhEstimatedDueDate ?? null}`,
        sql`${jobs.rhAveragePerDay} IS NOT DISTINCT FROM ${previous.rhAveragePerDay ?? null}`,
        sql`${jobs.rhEstimateBasis} IS NOT DISTINCT FROM ${previous.rhEstimateBasis ?? null}`,
      )).returning();
    return result[0] ?? null;
  }

  async deleteJob(id: string): Promise<void> {
    const db = await getDb();
    const existing = await db.select().from(jobs).where(
      and(
        or(eq(jobs.juuid, id), eq(jobs.id, id)),
        or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
      )
    );
    if (!existing[0]) {
      throw new Error(`Job ${id} not found`);
    }

    const result = await db.update(jobs)
      .set({ isDeleted: true, isActive: false, updatedAt: new Date() })
      .where(eq(jobs.juuid, existing[0].juuid))
      .returning();
    if (!result[0]) {
      throw new Error(`Job ${id} not found`);
    }

    // Jobs are shore-to-ship full-row synchronized records. Updating updatedAt
    // makes this lifecycle marker eligible for the next one-way sync snapshot;
    // field logs intentionally apply only to BOTH_EDITABLE tables.
  }

  async bulkCreateJobs(jobList: InsertJob[]): Promise<Job[]> {
    if (jobList.length === 0) return [];
    const db = await getDb();
    const results: Job[] = [];
    
    for (const job of jobList) {
      const id = `JOB-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const result = await db.insert(jobs).values({
        ...job,
        id,
        juuid: randomUUID(),
        dataScope: job.dataScope || 'vessel',
      }).returning();
      results.push(result[0]);
    }

    return results;
  }

  async bulkUpdateJobs(updates: Array<{ jobNo: string; data: Partial<Job> }>): Promise<Job[]> {
    const db = await getDb();
    const results: Job[] = [];
    
    for (const { jobNo, data } of updates) {
      const result = await db.update(jobs)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(jobs.jobNo, jobNo))
        .returning();
      if (result[0]) {
        results.push(result[0]);
      }
    }
    
    return results;
  }

  async bulkUpsertJobs(jobList: InsertJob[]): Promise<{ created: number; updated: number }> {
    const db = await getDb();
    let created = 0;
    let updated = 0;
    
    for (const job of jobList) {
      const existing = job.jobNo ? await this.getJobByJobNo(job.jobNo) : null;
      
      if (existing) {
        await db.update(jobs)
          .set({ ...job, updatedAt: new Date() })
          .where(eq(jobs.juuid, existing.juuid));
        updated++;
      } else {
        const id = `JOB-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        await db.insert(jobs).values({
          ...job,
          id,
          juuid: randomUUID(),
          dataScope: job.dataScope || 'vessel',
        });
        created++;
      }
    }
    
    return { created, updated };
  }

  async getJobsByJobNos(jobNos: string[], vesselId?: string): Promise<Map<string, Job>> {
    if (jobNos.length === 0) return new Map();
    const db = await getDb();
    
    let result: Job[];
    if (vesselId) {
      result = await db.select().from(jobs)
        .where(and(
          inArray(jobs.jobNo, jobNos),
          eq(jobs.vesselId, vesselId),
          or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
        ));
    } else {
      result = await db.select().from(jobs)
        .where(and(
          inArray(jobs.jobNo, jobNos),
          or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted))
        ));
    }
    
    const map = new Map<string, Job>();
    for (const job of result) {
      map.set(job.jobNo, job);
    }
    return map;
  }


  // ============= MODULE 5: WORK ORDERS =============

  // Light projection for WO numbering — one indexed column instead of full rows.
  // Full-row getWorkOrders here cost ~930 rows read per WO generated (perf probe 02-Sep-2026).
  async getWorkOrderNumbers(vesselId?: string): Promise<string[]> {
    const db = await getDb();
    const rows = vesselId
      ? await db.select({ workOrderNo: workOrders.workOrderNo }).from(workOrders).where(eq(workOrders.vesselId, vesselId))
      : await db.select({ workOrderNo: workOrders.workOrderNo }).from(workOrders);
    return rows.map(r => r.workOrderNo).filter((n): n is string => !!n);
  }

  async getWorkOrders(vesselId?: string, vesselIds?: string[]): Promise<WorkOrder[]> {
    const db = await getDb();

    if (vesselIds && vesselIds.length > 0) {
      return await db.select().from(workOrders)
        .where(and(
          inArray(workOrders.vesselId, vesselIds),
          eq(workOrders.dataScope, 'vessel')
        ))
        .orderBy(desc(workOrders.createdAt));
    }

    if (vesselId && vesselId !== 'all') {
      return await db.select().from(workOrders)
        .where(and(
          eq(workOrders.vesselId, vesselId),
          eq(workOrders.dataScope, 'vessel')
        ))
        .orderBy(desc(workOrders.createdAt));
    }

    return await db.select().from(workOrders)
      .where(eq(workOrders.dataScope, 'vessel'))
      .orderBy(desc(workOrders.createdAt));
  }

  async getWorkOrder(id: string): Promise<WorkOrder | undefined> {
    const db = await getDb();
    const result = await db.select().from(workOrders).where(
      or(eq(workOrders.wouuid, id), eq(workOrders.id, id))
    );
    return result[0];
  }

  async getWorkOrderByWorkOrderNo(workOrderNo: string): Promise<WorkOrder | undefined> {
    const db = await getDb();
    const result = await db.select().from(workOrders).where(eq(workOrders.workOrderNo, workOrderNo));
    return result[0];
  }

  async getWorkOrderByCode(code: string): Promise<WorkOrder | undefined> {
    const db = await getDb();
    const result = await db.select().from(workOrders).where(eq(workOrders.workOrderNo, code));
    return result[0];
  }

  async getWorkOrdersByJobId(jobId: string): Promise<WorkOrder[]> {
    const db = await getDb();
    return await db.select().from(workOrders)
      .where(eq(workOrders.jobId, jobId))
      .orderBy(desc(workOrders.createdAt));
  }

  /**
   * 19-Nov-2026 (migration 197): a new work order takes its OWN copy of the Job's Office Reviewer
   * roles + rule. ALWAYS read from the Job here: a value sent on the payload is ignored, so the
   * reviewers can never be chosen by whoever creates the work order. Fleet work orders and work
   * orders without a Job get none. Never blocks WO creation: a failed lookup leaves it empty.
   */
  private async officeReviewConfigForNewWorkOrder(db: any, wo: InsertWorkOrder) {
    if (!wo.jobId || wo.dataScope === 'fleet') return null;
    try {
      const job = (await db.select({ officeReviewerRoleRuids: jobs.officeReviewerRoleRuids, officeReviewerRule: jobs.officeReviewerRule })
        .from(jobs).where(or(eq(jobs.juuid, wo.jobId), eq(jobs.id, wo.jobId))).limit(1))[0];
      return officeReviewConfigFromJob(job);
    } catch (e) {
      console.error(`[work-orders] could not copy the Job's Office Reviewer roles to the new work order (job ${wo.jobId}):`, e);
      return null;
    }
  }

  /**
   * Migration 204: the WO's own copy of its component's Critical flag + Job's deactivation permit setting.
   * Always worked out on the server; any value in the request is ignored. Switch off or fleet WO → null.
   * Never blocks WO creation: a failed lookup is logged and returns null.
   */
  private async deactivationPermitConfigForNewWorkOrder(db: any, wo: InsertWorkOrder): Promise<DeactivationPermitConfig | null> {
    if (wo.dataScope === 'fleet' || !wo.vesselId || !wo.componentCode) return null;
    try {
      const settings = (await db.select({ enabled: companyApprovalSettings.deactivationPermitEnabled })
        .from(companyApprovalSettings).limit(1))[0];
      if (!settings?.enabled) return null;

      const comp = (await db.select({ critical: components.critical })
        .from(components)
        .where(and(eq(components.vesselId, wo.vesselId), eq(components.componentCode, wo.componentCode)))
        .limit(1))[0];
      if (!comp) return null;

      const isUnplanned = (wo.workOrderType ?? '').trim().toLowerCase() === 'unplanned';
      let jobSetting: 'yes' | 'no' | 'blank' = 'blank';
      if (!isUnplanned && wo.jobId) {
        const job = (await db.select({ deactivationPermitRequired: jobs.deactivationPermitRequired })
          .from(jobs).where(or(eq(jobs.juuid, wo.jobId), eq(jobs.id, wo.jobId))).limit(1))[0];
        jobSetting = normalizeJobDeactivationPermitRequired(job?.deactivationPermitRequired) ?? 'blank';
      }

      return { critical: Boolean(comp.critical), jobSetting };
    } catch (e) {
      console.error(`[work-orders] could not copy deactivation permit config to new work order (vessel ${wo.vesselId}, component ${wo.componentCode}):`, e);
      return null;
    }
  }

  /**
   * Migration 200: a new work order takes its OWN list of forms from the Job's forms (job_form_requirements) at the
   * moment it is generated, whoever generates it (vessel daily scan, office Generate Now, manual, bulk). A later
   * change on the Job affects only work orders generated afterwards. Each form starts Blank (no file of its own:
   * a Blank form shows the Job's current copy). Fleet work orders and work orders without a Job get none.
   * Never blocks WO creation: a failure is logged and the work order is created without forms.
   */
  private async copyJobFormsToNewWorkOrder(db: any, wo: WorkOrder | undefined): Promise<void> {
    if (!wo || !wo.jobId || !wo.vesselId || !wo.wouuid || wo.dataScope === 'fleet') return;
    try {
      const job = (await db.select({ juuid: jobs.juuid }).from(jobs).where(or(eq(jobs.juuid, wo.jobId), eq(jobs.id, wo.jobId))).limit(1))[0];
      if (!job) return;
      const required: JobFormRequirement[] = await db.select().from(jobFormRequirements)
        .where(and(eq(jobFormRequirements.jobId, job.juuid), eq(jobFormRequirements.isDeleted, false)))
        .orderBy(asc(jobFormRequirements.displayOrder), asc(jobFormRequirements.addedAt));
      for (const r of required) {
        const [row] = await db.insert(workOrderForms).values({
          workOrderId: wo.wouuid, vesselId: wo.vesselId, jobId: job.juuid, jobFormUuid: r.jfruuid, formUuid: r.formUuid,
          formId: r.formId, formName: r.formName, section: r.section, whenNeeded: r.whenNeeded, displayOrder: r.displayOrder,
          createdByUuid: 'system', updatedByUuid: 'system',
        }).returning();
        try { await logFieldChanges('work_order_forms', row.wofuuid, row.vesselId, null, row, 'system'); }
        catch (e) { console.error('[FieldLogger] work order form create:', e); }
      }
    } catch (e) {
      console.error(`[work-orders] could not copy the Job's forms to the new work order ${wo.wouuid} (job ${wo.jobId}):`, e);
    }
  }

  async createWorkOrder(wo: InsertWorkOrder & { id?: string }): Promise<WorkOrder> {
    wo = withoutWorkOrderObservation(wo);
    const db = await getDb();
    const id = wo.id || `WO-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const result = await db.insert(workOrders).values({
      workOrderNo: sql`default`,
      ...wo,
      id,
      wouuid: randomUUID(),
      dataScope: wo.dataScope || 'vessel',
      officeReviewConfig: await this.officeReviewConfigForNewWorkOrder(db, wo),
      deactivationPermitConfig: await this.deactivationPermitConfigForNewWorkOrder(db, wo),
    }).returning();
    await this.copyJobFormsToNewWorkOrder(db, result[0]);
    return result[0];
  }

  async updateWorkOrder(id: string, data: Partial<InsertWorkOrder>): Promise<WorkOrder> {
    const db = await getDb();
    
    // Sanitize data: empty string -> NULL for every numeric-ish column.
    // Postgres cannot cast '' to integer/numeric; the form submits '' for any blank field.
    //
    // This was a HAND-MAINTAINED LIST of two names ('maintenanceIntervalValue',
    // 'intervalRunningHour'), which is why migration 139's new `wo_completion_rh` fell straight
    // through it: the WO form sends woCompletionRh:'' on EVERY completion where the RH box is
    // blank (i.e. every calendar-based job), and the PATCH 500'd with
    //   invalid input syntax for type numeric: ""
    // `missedCycles` and `daysLate` had the same latent defect and are covered by the same pass.
    //
    // Derived from the Drizzle schema so a column added tomorrow cannot repeat this. NOTE the
    // filter keys off columnType, NOT dataType: Drizzle types PgNumeric as a *string* in JS to
    // preserve precision, so a `dataType === 'number'` test would have missed woCompletionRh —
    // the very field that broke. Computed once, then cached.
    const sanitizedData = withoutWorkOrderObservation(data);
    // Migration 197: the WO's copy of the Office Reviewer roles is set once, when the WO is
    // generated. It is never changed by an update (not from the form, not from a service).
    delete (sanitizedData as { officeReviewConfig?: unknown }).officeReviewConfig;
    // Migration 204: the WO's deactivation permit config snapshot is set once on creation.
    delete (sanitizedData as { deactivationPermitConfig?: unknown }).deactivationPermitConfig;
    for (const field of getWorkOrderNumericFields()) {
      if (field in sanitizedData && (sanitizedData as any)[field] === '') {
        (sanitizedData as any)[field] = null;
      }
    }
    
    const result = await db.update(workOrders)
      .set({ ...sanitizedData, updatedAt: new Date() })
      .where(or(eq(workOrders.wouuid, id), eq(workOrders.id, id)))
      .returning();
    if (!result[0]) {
      throw new Error(`Work order ${id} not found`);
    }
    return result[0];
  }

  async deleteWorkOrder(id: string): Promise<void> {
    const db = await getDb();
    await db.delete(workOrders).where(or(eq(workOrders.wouuid, id), eq(workOrders.id, id)));
  }

  async bulkCreateWorkOrders(woList: Array<InsertWorkOrder & { id?: string }>): Promise<WorkOrder[]> {
    if (woList.length === 0) return [];
    const db = await getDb();
    const results: WorkOrder[] = [];
    
    for (const wo of woList) {
      const id = wo.id || `WO-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const result = await db.insert(workOrders).values({
        workOrderNo: sql`default`,
        ...withoutWorkOrderObservation(wo),
        id,
        wouuid: randomUUID(),
        dataScope: wo.dataScope || 'vessel',
        officeReviewConfig: await this.officeReviewConfigForNewWorkOrder(db, wo),
        deactivationPermitConfig: await this.deactivationPermitConfigForNewWorkOrder(db, wo),
      }).returning();
      await this.copyJobFormsToNewWorkOrder(db, result[0]);
      results.push(result[0]);
    }
    
    return results;
  }

  async getWorkOrdersByTemplateIds(templateIds: string[], vesselId?: string): Promise<Map<string, WorkOrder>> {
    if (templateIds.length === 0) return new Map();
    const db = await getDb();
    
    let results: WorkOrder[];
    if (vesselId) {
      results = await db.select().from(workOrders)
        .where(and(
          inArray(workOrders.templateId, templateIds),
          eq(workOrders.vesselId, vesselId)
        ));
    } else {
      results = await db.select().from(workOrders)
        .where(inArray(workOrders.templateId, templateIds));
    }
    
    const resultMap = new Map<string, WorkOrder>();
    for (const wo of results) {
      if (wo.templateId) {
        resultMap.set(wo.templateId, wo);
      }
    }
    return resultMap;
  }

  // Fleet Work Orders
  async getFleetWorkOrders(): Promise<WorkOrder[]> {
    const db = await getDb();
    return await db.select().from(workOrders)
      .where(eq(workOrders.dataScope, 'fleet'))
      .orderBy(desc(workOrders.createdAt));
  }

  async getFleetWorkOrder(id: string): Promise<WorkOrder | undefined> {
    const db = await getDb();
    const result = await db.select().from(workOrders)
      .where(and(
        or(eq(workOrders.wouuid, id), eq(workOrders.id, id)),
        eq(workOrders.dataScope, 'fleet')
      ));
    return result[0];
  }

  async createFleetWorkOrder(wo: InsertWorkOrder & { id?: string }): Promise<WorkOrder> {
    wo = withoutWorkOrderObservation(wo);
    const db = await getDb();
    const id = wo.id || `FWO-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const result = await db.insert(workOrders).values({
      workOrderNo: sql`default`,
      ...wo,
      id,
      wouuid: randomUUID(),
      dataScope: 'fleet',
    }).returning();
    return result[0];
  }

  async updateFleetWorkOrder(id: string, data: Partial<InsertWorkOrder>): Promise<WorkOrder> {
    return this.updateWorkOrder(id, data);
  }

  async deleteFleetWorkOrder(id: string): Promise<void> {
    return this.deleteWorkOrder(id);
  }

  // ============= MODULE 7: SPARES =============

  async getAllSpares(): Promise<Spare[]> {
    const db = await getDb();
    return await db.select().from(spares)
      .where(and(
        eq(spares.deleted, false),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
      ));
  }

  async getSpares(vesselId: string, vesselIds?: string[]): Promise<Spare[]> {
    const db = await getDb();
    if (vesselIds && vesselIds.length > 0) {
      return await db.select().from(spares)
        .where(and(
          inArray(spares.vesselId, vesselIds),
          eq(spares.dataScope, 'vessel'),
          eq(spares.deleted, false),
          or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
        ));
    }
    if (!vesselId || vesselId === 'all') {
      return await db.select().from(spares)
        .where(and(
          eq(spares.dataScope, 'vessel'),
          eq(spares.deleted, false),
          or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
        ));
    }
    return await db.select().from(spares)
      .where(and(
        eq(spares.vesselId, vesselId),
        eq(spares.dataScope, 'vessel'),
        eq(spares.deleted, false),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
      ));
  }

  async getSpare(id: string): Promise<Spare | undefined> {
    const db = await getDb();
    const numId = Number(id);
    const result = await db.select().from(spares).where(
      or(eq(spares.suuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(spares.id, numId)] : []))
    );
    return result[0];
  }

  private async getOperationalSpare(id: string): Promise<Spare> {
    const spare = await this.getSpare(id);
    if (!spare || spare.deleted || spare.isDeleted) {
      throw Object.assign(new Error(`Spare ${id} not found`), { statusCode: 404 });
    }
    return spare;
  }

  async createSpare(spare: InsertSpare, skipSiblingSync: boolean = false): Promise<Spare> {
    const db = await getDb();
    const { classificationForWrite } = await import('./modules/spares/classification');
    const classification = await classificationForWrite(spare);
    const robA = spare.robLocationA ?? 0;
    const robB = spare.robLocationB ?? 0;
    const ihmSynced = spare.ihm === 'Yes' ? 'YES' : spare.ihm === 'No' ? 'NO' : spare.ihmPresence;
    const result = await db.transaction(async tx => {
      const rows = await tx.insert(spares).values({
      ...spare,
      ...classification,
      suuid: randomUUID(),
      dataScope: spare.dataScope || 'vessel',
      rob: spare.rob ?? 0,
      robLocationA: robA,
      robLocationB: robB,
      min: spare.min ?? 0,
      ihmPresence: ihmSynced || 'UNKNOWN',
      }).returning();
      await logFieldChanges('spares', rows[0].suuid, rows[0].vesselId || null, null, rows[0], 'system', tx);
      return rows;
    });

    const createdSpare = result[0];


    // SYNC: Create spare_component_links entry when componentId is present
    // When skipSiblingSync=true (bulk import), skip entirely — processSpareInventory() handles link creation
    if (!skipSiblingSync && createdSpare.componentId && createdSpare.vesselId) {
      try {
        const existingLinks = await this.getSpareComponentLinksBySpare(createdSpare.id);
        const alreadyLinked = existingLinks.some((link: any) => link.componentId === createdSpare.componentId);
        if (!alreadyLinked) {
          await this.createSpareComponentLink({
            spareId: createdSpare.id,
            spareUuid: createdSpare.suuid,
            componentId: createdSpare.componentId,
            vesselId: createdSpare.vesselId,
            linkedBy: spare.createdBy || 'System',
          });
        }
      } catch (linkError: any) {
        console.warn(`[createSpare] Failed to create spare_component_link for spare ${createdSpare.id} → component ${createdSpare.componentId}: ${linkError.message}`);
      }
    }

    // SYNC: Create spare_location_stock entries independently for each assigned location
    if (createdSpare.vesselId) {
      const vesselId = createdSpare.vesselId;

      if (createdSpare.location) {
        try {
          const locationAObj = await this.findLocationStrict(vesselId, createdSpare.location);
          await this.upsertSpareLocationStock({ vesselId, spareId: createdSpare.id, spareUuid: createdSpare.suuid, locationId: locationAObj.id, qty: robA });
        } catch (syncError: any) {
          console.warn(`[createSpare] Failed to sync Location A spare_location_stock for spare ${createdSpare.id}: ${syncError.message}`);
        }
      }
      if (createdSpare.location2) {
        try {
          const locationBObj = await this.findLocationStrict(vesselId, createdSpare.location2);
          await this.upsertSpareLocationStock({ vesselId, spareId: createdSpare.id, spareUuid: createdSpare.suuid, locationId: locationBObj.id, qty: robB });
        } catch (syncError: any) {
          console.warn(`[createSpare] Failed to sync Location B spare_location_stock for spare ${createdSpare.id}: ${syncError.message}`);
        }
      }
    }
    
    return createdSpare;
  }

  async updateSpare(id: string, data: Partial<Spare>, skipSiblingSync: boolean = false): Promise<Spare> {
    const db = await getDb();

    // Fetch-before-update for sync field logging
    const existingSpare = await this.getSpare(id);
    const { classificationForWrite } = await import('./modules/spares/classification');
    const classificationPatch = data;
    const touchesClassification = data.spareCategory !== undefined || data.optimumQty !== undefined;
    if (touchesClassification) await classificationForWrite(data, existingSpare);

    // Filter out undefined/null partCode to prevent NOT NULL constraint violation
    const { partCode, ...restData } = data;
    const updateData = partCode != null ? { ...restData, partCode, updatedAt: new Date() } : { ...restData, updatedAt: new Date() };
    if (updateData.ihm === 'Yes') updateData.ihmPresence = 'YES';
    else if (updateData.ihm === 'No') updateData.ihmPresence = 'NO';
    if (updateData.ihmPresence === 'YES' && !updateData.ihm) updateData.ihm = 'Yes';
    else if (updateData.ihmPresence === 'NO' && !updateData.ihm) updateData.ihm = 'No';

    const numId = Number(id);

    // Determine whether this update touches ROB values or location labels — if so,
    // spare_location_stock must change in the SAME transaction as the spares row.
    const robChanged = data.rob !== undefined || data.robLocationA !== undefined || data.robLocationB !== undefined;
    const locationChanged = data.location !== undefined || data.location2 !== undefined;
    const needsStockSync = (robChanged || locationChanged) && !!(existingSpare?.vesselId || (data as any).vesselId);

    // Normalize ROB fields so the invariant rob == robLocationA + robLocationB
    // (== sum of spare_location_stock) always holds after this update:
    // - a direct `rob` edit without A/B is applied to Location A (same convention
    //   as adjustSpareQuantity), keeping B unchanged;
    // - whenever any ROB field changes, the rollup is re-derived from A + B.
    if (robChanged && existingSpare) {
      const effB = data.robLocationB !== undefined ? (data.robLocationB ?? 0) : (existingSpare.robLocationB ?? 0);
      let effA: number;
      if (data.robLocationA !== undefined) {
        effA = data.robLocationA ?? 0;
      } else if (data.rob !== undefined) {
        effA = Math.max(0, (data.rob ?? 0) - effB);
      } else {
        effA = existingSpare.robLocationA ?? 0;
      }
      (updateData as any).robLocationA = effA;
      (updateData as any).robLocationB = effB;
      (updateData as any).rob = effA + effB;
    }

    // Pre-resolve stock targets from the post-update effective spare (read-only, safe pre-tx)
    let stockTargets: Array<{ locationId: number; which: 'A' | 'B' }> = [];
    let effectiveSpare: Spare | null = null;
    if (needsStockSync && existingSpare) {
      effectiveSpare = { ...existingSpare, ...data } as Spare;
      stockTargets = await this.resolveLegacyStockTargets(effectiveSpare);
    }

    const updatedSpare = await db.transaction(async (tx) => {
      let auditSpare = existingSpare;
      if (touchesClassification) {
        const [locked] = await tx.select().from(spares)
          .where(or(eq(spares.suuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(spares.id, numId)] : []))).for('update');
        if (!locked) throw new Error(`Spare ${id} not found`);
        Object.assign(updateData, await classificationForWrite(classificationPatch, locked, false, tx));
        auditSpare = locked;
      }
      const result = await tx.update(spares)
        .set(updateData)
        .where(or(eq(spares.suuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(spares.id, numId)] : [])))
        .returning();
      if (!result[0]) {
        throw new Error(`Spare ${id} not found`);
      }
      const updated = result[0];

      if (needsStockSync && effectiveSpare) {
        // Upsert stock rows for the (possibly new) configured locations
        await this.syncLegacyRobToLocationStockTx(
          tx,
          { ...effectiveSpare, id: updated.id, suuid: updated.suuid } as Spare,
          stockTargets,
          updated.robLocationA ?? 0,
          updated.robLocationB ?? 0
        );

        // Remove stock rows orphaned by an explicit location-label change (same tx).
        // Guards: never on ROB-only edits; never when no label resolved (would wipe
        // everything); never for rows with inventory-transaction evidence at that
        // location (they represent real per-location stock, not stale seeds).
        if (locationChanged && stockTargets.length > 0) {
          const activeLocationIds = stockTargets.map(t => t.locationId);
          const allStockRows = await tx.select().from(spareLocationStock)
            .where(eq(spareLocationStock.spareId, updated.id));
          for (const row of allStockRows) {
            if (activeLocationIds.includes(row.locationId)) continue;
            const evidence = await tx.select({ id: inventoryTransactions.id })
              .from(inventoryTransactions)
              .where(and(
                eq(inventoryTransactions.spareId, updated.id),
                eq(inventoryTransactions.locationId, row.locationId)
              ))
              .limit(1);
            if (evidence.length > 0) continue;
            await tx.delete(spareLocationStock).where(
              and(
                eq(spareLocationStock.spareId, updated.id),
                eq(spareLocationStock.locationId, row.locationId)
              )
            );
          }
        }
      }

      if (auditSpare) {
        await logFieldChanges('spares', auditSpare.suuid, auditSpare.vesselId || null,
          auditSpare, updated, (data as any).updatedBy || 'system', tx);
      }
      return updated;
    });

    // SYNC: Create spare_component_links entry when componentId is updated
    // When skipSiblingSync=true (bulk import), skip entirely — processSpareInventory() handles link creation
    if (!skipSiblingSync && data.componentId && updatedSpare.vesselId) {
      try {
        const existingLinks = await this.getSpareComponentLinksBySpare(updatedSpare.id);
        const alreadyLinked = existingLinks.some((link: any) => link.componentId === data.componentId);
        if (!alreadyLinked) {
          await this.createSpareComponentLink({
            spareId: updatedSpare.id,
            spareUuid: updatedSpare.suuid,
            componentId: data.componentId,
            vesselId: updatedSpare.vesselId,
            linkedBy: data.updatedBy || 'System',
          });
        }
      } catch (linkError: any) {
        console.warn(`[updateSpare] Failed to create spare_component_link for spare ${id} → component ${data.componentId}: ${linkError.message}`);
      }
    }

    return updatedSpare;
  }

  async deleteSpare(id: string, userId = 'system'): Promise<void> {
    const db = await getDb();
    // Fetch-before-delete for sync field logging
    const existingSpare = await this.getSpare(id);
    if (!existingSpare || existingSpare.deleted || existingSpare.isDeleted) {
      throw new Error(`Spare ${id} not found`);
    }

    const numId = Number(id);
    await db.update(spares)
      .set({ deleted: true, isDeleted: true, isActive: false, updatedAt: new Date() })
      .where(or(eq(spares.suuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(spares.id, numId)] : [])));

    // Sync field logging — spare soft-delete
    if (existingSpare) {
      try {
        await logSoftDelete('spares', existingSpare.suuid, existingSpare.vesselId || null, userId);
      } catch (err) { console.error('[FieldLogger] Spare delete:', err); }
    }
  }

  /**
   * Resolve the location rows that a spare's legacy location/location2 text labels map to.
   * Read-only; safe to call before opening a transaction.
   */
  private async resolveLegacyStockTargets(
    spare: Spare
  ): Promise<Array<{ locationId: number; which: 'A' | 'B' }>> {
    const vesselId = spare.vesselId || 'V001';
    const targets: Array<{ locationId: number; which: 'A' | 'B' }> = [];
    // FAIL-CLOSED: if a location label is configured but cannot be resolved to a
    // locations row, abort the mutation instead of silently updating only the
    // legacy columns — a partial update here is exactly the drift this system
    // is designed to prevent. Surface the data problem so it can be fixed.
    if (spare.location && spare.location.trim() !== '') {
      try {
        const locA = await this.findLocationStrict(vesselId, spare.location);
        targets.push({ locationId: locA.id, which: 'A' });
      } catch (e: any) {
        throw new Error(
          `Data integrity error: spare ${spare.id} (${spare.partName}) has Location A "${spare.location}" ` +
          `which does not match any location for vessel ${vesselId}. Fix the spare's location before changing stock. (${e.message})`
        );
      }
    }
    if (spare.location2 && spare.location2.trim() !== '') {
      try {
        const locB = await this.findLocationStrict(vesselId, spare.location2);
        targets.push({ locationId: locB.id, which: 'B' });
      } catch (e: any) {
        throw new Error(
          `Data integrity error: spare ${spare.id} (${spare.partName}) has Location B "${spare.location2}" ` +
          `which does not match any location for vessel ${vesselId}. Fix the spare's location before changing stock. (${e.message})`
        );
      }
    }
    return targets;
  }

  /**
   * Single transactional core for keeping spare_location_stock in lockstep with the
   * legacy spares.rob_location_a/b columns. MUST be called INSIDE the same DB
   * transaction that updates the legacy columns, with pre-resolved targets, so the
   * two representations can never diverge on a partial failure.
   */
  private async syncLegacyRobToLocationStockTx(
    tx: any,
    spare: Spare,
    targets: Array<{ locationId: number; which: 'A' | 'B' }>,
    newRobA: number,
    newRobB: number
  ): Promise<void> {
    const vesselId = spare.vesselId || 'V001';
    for (const t of targets) {
      await this.upsertSpareLocationStock({
        vesselId,
        spareId: spare.id,
        spareUuid: spare.suuid,
        locationId: t.locationId,
        qty: Math.max(0, t.which === 'A' ? newRobA : newRobB),
      }, tx);
    }
  }

  async consumeSpare(
    id: string,
    quantity: number,
    userId: string,
    remarks?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<Spare> {
    const spare = await this.getOperationalSpare(id);
    const db = await getDb();
    
    const newRob = (spare.rob ?? 0) - quantity;
    const newRobA = (spare.robLocationA ?? 0) - quantity;
    const stockTargets = await this.resolveLegacyStockTargets(spare);
    
    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newRob,
          robLocationA: newRobA < 0 ? 0 : newRobA,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: spare.vesselId || 'V001',
        spareId: spare.id,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType: 'CONSUME',
        qtyChange: -quantity,
        robAfter: newRob,
        userId,
        remarks: remarks ?? null,
        reference: null,
        dateLocal: dateLocal ?? null,
        tz: tz ?? null,
        place: place ?? null,
      }, tx);

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(
        tx, spare, stockTargets,
        newRobA < 0 ? 0 : newRobA,
        spare.robLocationB ?? 0
      );

      return result[0];
    });

    // Sync field logging — spare CONSUME (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, updated, userId);
    } catch (err) { console.error('[FieldLogger] Spare consume:', err); }

    return updated;
  }

  async consumeSpareFromLocation(
    id: string,
    quantity: number,
    location: 'A' | 'B',
    userId: string,
    remarks?: string,
    workOrderRef?: string,
    dateLocal?: string
  ): Promise<{ spare: Spare; deducted: number; requested: number; shortageQty: number }> {
    const spare = await this.getOperationalSpare(id);
    const db = await getDb();
    
    const currentRobA = spare.robLocationA ?? 0;
    const currentRobB = spare.robLocationB ?? 0;
    const currentRob = spare.rob ?? 0;
    
    // Calculate available quantity in the specified location
    const availableInLocation = location === 'A' ? currentRobA : currentRobB;
    const deducted = Math.min(quantity, availableInLocation);
    const shortageQty = Math.max(0, quantity - availableInLocation);
    
    let newRobA = currentRobA;
    let newRobB = currentRobB;
    
    if (location === 'A') {
      newRobA = Math.max(0, currentRobA - deducted);
    } else {
      newRobB = Math.max(0, currentRobB - deducted);
    }
    
    const newRob = Math.max(0, currentRob - deducted);
    const stockTargets = await this.resolveLegacyStockTargets(spare);
    
    const txResult = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newRob,
          robLocationA: newRobA,
          robLocationB: newRobB,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: spare.vesselId || 'V001',
        spareId: spare.id,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType: 'CONSUME',
        qtyChange: -deducted,
        robAfter: newRob,
        userId,
        remarks: remarks ? `${remarks} (Location ${location})${workOrderRef ? ` WO: ${workOrderRef}` : ''}` : `Location ${location}`,
        reference: workOrderRef ?? null,
        dateLocal: dateLocal ?? null,
        tz: null,
        place: null,
      }, tx);

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(tx, spare, stockTargets, newRobA, newRobB);

      return result[0];
    });

    // Sync field logging — spare CONSUME from location (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, txResult, userId);
    } catch (err) { console.error('[FieldLogger] Spare consumeFromLocation:', err); }

    return {
      spare: txResult,
      deducted,
      requested: quantity,
      shortageQty,
    };
  }

  async receiveSpareToLocation(
    id: string,
    quantity: number,
    location: 'A' | 'B',
    userId: string,
    remarks?: string,
    supplierPO?: string,
    dateLocal?: string
  ): Promise<{ spare: Spare; received: number }> {
    const spare = await this.getOperationalSpare(id);
    const db = await getDb();
    
    const currentRobA = spare.robLocationA ?? 0;
    const currentRobB = spare.robLocationB ?? 0;
    const currentRob = spare.rob ?? 0;
    
    let newRobA = currentRobA;
    let newRobB = currentRobB;
    
    if (location === 'A') {
      newRobA = currentRobA + quantity;
    } else {
      newRobB = currentRobB + quantity;
    }
    
    const newRob = currentRob + quantity;
    const stockTargets = await this.resolveLegacyStockTargets(spare);
    
    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newRob,
          robLocationA: newRobA,
          robLocationB: newRobB,
          lastOrderDate: dateLocal ?? null,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: spare.vesselId || 'V001',
        spareId: spare.id,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType: 'RECEIVE',
        qtyChange: quantity,
        robAfter: newRob,
        userId,
        remarks: remarks ? `${remarks} (Location ${location})${supplierPO ? ` PO: ${supplierPO}` : ''}` : `Location ${location}`,
        reference: supplierPO ?? null,
        dateLocal: dateLocal ?? null,
        tz: null,
        place: null,
      }, tx);

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(tx, spare, stockTargets, newRobA, newRobB);

      return result[0];
    });

    // Sync field logging — spare RECEIVE to location (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, updated, userId);
    } catch (err) { console.error('[FieldLogger] Spare receiveToLocation:', err); }

    return {
      spare: updated,
      received: quantity,
    };
  }

  async adjustSpareAtLocation(
    id: string,
    newRob: number,
    location: 'A' | 'B',
    userId: string,
    remarks?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<Spare> {
    const spare = await this.getOperationalSpare(id);
    const db = await getDb();
    
    if (isNaN(newRob) || newRob < 0) {
      throw new Error('newRob must be a valid non-negative number');
    }
    
    const oldLocA = spare.robLocationA ?? 0;
    const oldLocB = spare.robLocationB ?? 0;
    const oldTotal = oldLocA + oldLocB;
    
    let newLocA = oldLocA;
    let newLocB = oldLocB;
    
    if (location === 'A') {
      newLocA = newRob;
    } else {
      newLocB = newRob;
    }
    
    const newTotal = newLocA + newLocB;
    const netChange = newTotal - oldTotal;
    
    if (netChange === 0) {
      return spare;
    }
    
    const adjustmentRemarks = remarks || `Adjustment at Location ${location}: ${location === 'A' ? oldLocA : oldLocB}→${newRob}`;
    const stockTargets = await this.resolveLegacyStockTargets(spare);

    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newTotal,
          robLocationA: newLocA,
          robLocationB: newLocB,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: spare.vesselId || 'V001',
        spareId: spare.id,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType: 'ADJUST',
        qtyChange: netChange,
        robAfter: newTotal,
        userId,
        remarks: adjustmentRemarks,
        reference: null,
        dateLocal: dateLocal ?? null,
        tz: tz ?? null,
        place: place ?? null,
      }, tx);

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(tx, spare, stockTargets, newLocA, newLocB);

      return result[0];
    });

    // Sync field logging — spare ADJUST at location (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, updated, userId);
    } catch (err) { console.error('[FieldLogger] Spare adjustAtLocation:', err); }

    return updated;
  }

  async transferSpareLocation(
    id: string,
    newRobLocationA: number,
    newRobLocationB: number,
    userId: string,
    remarks?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<{ spare: Spare; isTransfer: boolean }> {
    const spare = await this.getOperationalSpare(id);
    const db = await getDb();
    
    const oldLocA = spare.robLocationA ?? 0;
    const oldLocB = spare.robLocationB ?? 0;
    const newLocA = Number(newRobLocationA) || 0;
    const newLocB = Number(newRobLocationB) || 0;
    
    // Validate numeric inputs
    if (isNaN(newLocA) || newLocA < 0) {
      throw new Error('robLocationA must be a valid non-negative number');
    }
    if (isNaN(newLocB) || newLocB < 0) {
      throw new Error('robLocationB must be a valid non-negative number');
    }
    
    const deltaA = newLocA - oldLocA;
    const deltaB = newLocB - oldLocB;
    
    if (deltaA === 0 && deltaB === 0) {
      return { spare, isTransfer: false };
    }
    
    const newTotalRob = newLocA + newLocB;

    // Only create transfer history entries if this is a true transfer
    // (total ROB unchanged AND stock moved between locations)
    const oldTotalRob = oldLocA + oldLocB;
    const isTrueTransfer = deltaA !== 0 && deltaB !== 0 && newTotalRob === oldTotalRob;
    const stockTargets = await this.resolveLegacyStockTargets(spare);

    const txResult = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newTotalRob,
          robLocationA: newLocA,
          robLocationB: newLocB,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      if (isTrueTransfer) {
        const transferQty = Math.abs(deltaA);
        const fromLocation = deltaA < 0 ? 'A' : 'B';
        const toLocation = deltaA < 0 ? 'B' : 'A';
        const transferRemarks = remarks || `Transfer ${transferQty} from Location ${fromLocation} to Location ${toLocation}`;

        await this.createSpareHistory({
          timestampUTC: new Date(),
          vesselId: spare.vesselId || 'V001',
          spareId: spare.id,
          spareUuid: spare.suuid,
          partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
          partName: spare.partName,
          componentId: spare.componentId || '',
          componentCode: spare.componentCode ?? null,
          componentName: spare.componentName,
          componentSpareCode: spare.componentSpareCode ?? null,
          eventType: 'TRANSFER',
          qtyChange: 0,
          robAfter: newTotalRob,
          userId,
          remarks: transferRemarks,
          reference: null,
          dateLocal: dateLocal ?? null,
          tz: tz ?? null,
          place: place ?? null,
        }, tx);
      } else {
        // Not a true transfer - classify based on net ROB change direction
        const netChange = (newLocA + newLocB) - (oldLocA + oldLocB);
        let eventType: string;
        let eventRemarks: string;

        if (netChange < 0) {
          eventType = 'CONSUME';
          eventRemarks = remarks || `Consumed ${Math.abs(netChange)} units (Location A: ${oldLocA}→${newLocA}, Location B: ${oldLocB}→${newLocB})`;
        } else if (netChange > 0) {
          eventType = 'RECEIVE';
          eventRemarks = remarks || `Received ${netChange} units (Location A: ${oldLocA}→${newLocA}, Location B: ${oldLocB}→${newLocB})`;
        } else {
          eventType = 'ADJUSTMENT';
          eventRemarks = remarks || `Adjustment (Location A: ${oldLocA}→${newLocA}, Location B: ${oldLocB}→${newLocB})`;
        }

        await this.createSpareHistory({
          timestampUTC: new Date(),
          vesselId: spare.vesselId || 'V001',
          spareId: spare.id,
          spareUuid: spare.suuid,
          partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
          partName: spare.partName,
          componentId: spare.componentId || '',
          componentCode: spare.componentCode ?? null,
          componentName: spare.componentName,
          componentSpareCode: spare.componentSpareCode ?? null,
          eventType,
          qtyChange: netChange,
          robAfter: newTotalRob,
          userId,
          remarks: eventRemarks,
          reference: null,
          dateLocal: dateLocal ?? null,
          tz: tz ?? null,
          place: place ?? null,
        }, tx);
      }

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(tx, spare, stockTargets, newLocA, newLocB);

      return result[0];
    });

    // Sync field logging — spare TRANSFER (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, txResult, userId);
    } catch (err) { console.error('[FieldLogger] Spare transfer:', err); }

    return { spare: txResult, isTransfer: isTrueTransfer };
  }

  async receiveSpare(
    id: string,
    quantity: number,
    userId: string,
    remarks?: string,
    supplierPO?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<Spare> {
    const spare = await this.getOperationalSpare(id);
    const db = await getDb();
    
    const newRob = (spare.rob ?? 0) + quantity;
    const newRobA = (spare.robLocationA ?? 0) + quantity;
    const stockTargets = await this.resolveLegacyStockTargets(spare);
    
    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newRob,
          robLocationA: newRobA,
          lastOrderDate: dateLocal ?? null,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: spare.vesselId || 'V001',
        spareId: spare.id,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType: 'RECEIVE',
        qtyChange: quantity,
        robAfter: newRob,
        userId,
        remarks: remarks ?? null,
        reference: supplierPO ?? null,
        dateLocal: dateLocal ?? null,
        tz: tz ?? null,
        place: place ?? null,
      }, tx);

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(tx, spare, stockTargets, newRobA, spare.robLocationB ?? 0);

      return result[0];
    });

    // Sync field logging — spare RECEIVE (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, updated, userId);
    } catch (err) { console.error('[FieldLogger] Spare receive:', err); }

    return updated;
  }

  async adjustSpareQuantity(
    spareId: string,
    qtyChange: number,
    eventType: 'CONSUME' | 'RECEIVE' | 'ADJUST',
    reference?: string,
    notes?: string
  ): Promise<Spare> {
    const spare = await this.getOperationalSpare(spareId);
    const db = await getDb();
    
    const currentRob = spare.rob ?? 0;
    const currentRobA = spare.robLocationA ?? 0;
    
    // Calculate new values based on quantity change
    const newRob = Math.max(0, currentRob + qtyChange);
    const newRobA = Math.max(0, currentRobA + qtyChange); // Apply to location A by default
    const stockTargets = await this.resolveLegacyStockTargets(spare);
    
    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(spares)
        .set({
          rob: newRob,
          robLocationA: newRobA,
          updatedAt: new Date()
        })
        .where(eq(spares.suuid, spare.suuid))
        .returning();

      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: spare.vesselId || 'V001',
        spareId: spare.id,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType,
        qtyChange,
        robAfter: newRob,
        userId: 'system',
        remarks: notes ?? null,
        reference: reference ?? null,
        dateLocal: null,
        tz: null,
        place: null,
      }, tx);

      // Keep spare_location_stock in lockstep inside the same transaction
      await this.syncLegacyRobToLocationStockTx(tx, spare, stockTargets, newRobA, spare.robLocationB ?? 0);

      return result[0];
    });

    // Sync field logging — spare ADJUST quantity (outside tx, best-effort)
    try {
      await logFieldChanges('spares', spare.suuid, spare.vesselId || null, spare, updated, 'system');
    } catch (err) { console.error('[FieldLogger] Spare adjustQuantity:', err); }

    return updated;
  }

  async bulkUpdateSpares(
    updates: Array<{id: string, consumed?: number, received?: number, receivedDate?: string, receivedPlace?: string}>,
    userId: string,
    remarks?: string
  ): Promise<Spare[]> {
    const results: Spare[] = [];
    
    for (const update of updates) {
      const spare = await this.getSpare(update.id);
      if (!spare) continue;
      
      if (update.consumed && update.consumed > 0) {
        const result = await this.consumeSpare(
          update.id, 
          update.consumed, 
          userId, 
          remarks
        );
        results.push(result);
      } else if (update.received && update.received > 0) {
        const result = await this.receiveSpare(
          update.id, 
          update.received, 
          userId, 
          remarks, 
          undefined,
          update.receivedPlace,
          update.receivedDate
        );
        results.push(result);
      }
    }
    
    return results;
  }

  // Fleet Spares - New fleet_spares table methods
  async getFleetSparesFromTable(): Promise<FleetSpares[]> {
    const db = await getDb();
    return await db.select().from(fleetSpares)
      .where(eq(fleetSpares.isDeleted, false));
  }

  async getFleetSpareFromTable(id: number): Promise<FleetSpares | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleetSpares)
      .where(and(
        eq(fleetSpares.id, id),
        eq(fleetSpares.isDeleted, false)
      ));
    return result[0];
  }

  async createFleetSpareInTable(spare: InsertFleetSpares): Promise<FleetSpares> {
    const db = await getDb();
    const { classificationForWrite } = await import('./modules/spares/classification');
    const classification = await classificationForWrite(spare);
    const result = await db.insert(fleetSpares).values({
      ...spare,
      ...classification,
    }).returning();
    return result[0];
  }

  async updateFleetSpareInTable(id: number, data: Partial<FleetSpares>): Promise<FleetSpares> {
    const db = await getDb();
    const { classificationForWrite } = await import('./modules/spares/classification');
    const [saved] = await db.select().from(fleetSpares).where(eq(fleetSpares.id, id));
    const classification = await classificationForWrite(data, saved);
    const result = await db.update(fleetSpares)
      .set({ ...data, ...classification, updatedAt: new Date() })
      .where(eq(fleetSpares.id, id))
      .returning();
    return result[0];
  }

  async deleteFleetSpareFromTable(id: number): Promise<void> {
    const db = await getDb();
    await db.update(fleetSpares)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(eq(fleetSpares.id, id));
  }

  async getFleetSpareByPartCode(partCode: string): Promise<FleetSpares | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleetSpares)
      .where(and(
        eq(fleetSpares.partCode, partCode),
        eq(fleetSpares.isDeleted, false)
      ));
    return result[0];
  }

  // Legacy Fleet Spares (spares table with dataScope='fleet')
  async getFleetSpares(): Promise<Spare[]> {
    const db = await getDb();
    return await db.select().from(spares)
      .where(and(
        eq(spares.dataScope, 'fleet'),
        eq(spares.deleted, false)
      ));
  }

  async getFleetSpare(id: number): Promise<Spare | undefined> {
    const db = await getDb();
    const result = await db.select().from(spares)
      .where(and(
        or(eq(spares.id, id), eq(spares.suuid, String(id))),
        eq(spares.dataScope, 'fleet')
      ));
    return result[0];
  }

  async createFleetSpare(spare: InsertSpare): Promise<Spare> {
    return this.createSpare({ ...spare, dataScope: 'fleet' }, true);
  }

  async updateFleetSpare(id: string, data: Partial<Spare>): Promise<Spare> {
    return this.updateSpare(id, data);
  }

  async deleteFleetSpare(id: string): Promise<void> {
    return this.deleteSpare(id);
  }

  async bulkCreateSpares(sparesList: InsertSpare[]): Promise<Spare[]> {
    if (sparesList.length === 0) return [];
    const db = await getDb();
    const results: Spare[] = [];
    
    for (const spare of sparesList) {
      const { classificationForWrite } = await import('./modules/spares/classification');
      const classification = await classificationForWrite(spare);
      const robA = spare.robLocationA ?? 0;
      const robB = spare.robLocationB ?? 0;
      const result = await db.transaction(async tx => {
        const rows = await tx.insert(spares).values({
        ...spare,
        ...classification,
        suuid: randomUUID(),
        dataScope: spare.dataScope || 'vessel',
        rob: spare.rob ?? 0,
        robLocationA: robA,
        robLocationB: robB,
        min: spare.min ?? 0,
        }).returning();
        await logFieldChanges('spares', rows[0].suuid, rows[0].vesselId || null, null, rows[0], 'system', tx);
        return rows;
      });
      const createdSpare = result[0];
      results.push(createdSpare);


      // SYNC: Create spare_location_stock entries independently for each assigned location
      if (createdSpare.vesselId) {
        const vesselId = createdSpare.vesselId;

        if (createdSpare.location) {
          try {
            const locationAObj = await this.findLocationStrict(vesselId, createdSpare.location);
            await this.upsertSpareLocationStock({ vesselId, spareId: createdSpare.id, locationId: locationAObj.id, qty: robA });
          } catch (syncError: any) {
            console.warn(`[bulkCreateSpares] Failed to sync Location A spare_location_stock for spare ${createdSpare.id}: ${syncError.message}`);
          }
        }
        if (createdSpare.location2) {
          try {
            const locationBObj = await this.findLocationStrict(vesselId, createdSpare.location2);
            await this.upsertSpareLocationStock({ vesselId, spareId: createdSpare.id, locationId: locationBObj.id, qty: robB });
          } catch (syncError: any) {
            console.warn(`[bulkCreateSpares] Failed to sync Location B spare_location_stock for spare ${createdSpare.id}: ${syncError.message}`);
          }
        }
      }
    }

    return results;
  }

  async bulkUpsertSpares(sparesList: InsertSpare[]): Promise<{ created: number; updated: number }> {
    const db = await getDb();
    let created = 0;
    let updated = 0;
    
    for (const spare of sparesList) {
      const existing = spare.partCode && spare.vesselId
        ? await db.select().from(spares)
            .where(and(
              eq(spares.partCode, spare.partCode),
              eq(spares.vesselId, spare.vesselId),
              eq(spares.deleted, false)
            ))
            .then(r => r[0])
        : null;
      
      if (existing) {
        // Filter out undefined/null partCode to preserve existing value and prevent NOT NULL constraint violation
        const { partCode, ...restSpare } = spare;
        const { classificationForWrite } = await import('./modules/spares/classification');
        const pair = await classificationForWrite(spare, existing);
        const updateData = partCode != null ? { ...restSpare, ...pair, partCode, updatedAt: new Date() } : { ...restSpare, ...pair, updatedAt: new Date() };

        const oldSpare = { ...existing };
        await db.transaction(async tx => {
          const [updatedSpare] = await tx.update(spares)
          .set(updateData)
          .where(eq(spares.suuid, existing.suuid)).returning();
          await logFieldChanges('spares', existing.suuid, existing.vesselId || null, oldSpare, updatedSpare, 'system', tx);
        });
        updated++;


        // SYNC: Update spare_location_stock independently per location if ROB values changed
        const newRobA = spare.robLocationA ?? existing.robLocationA ?? 0;
        const newRobB = spare.robLocationB ?? existing.robLocationB ?? 0;
        if (spare.vesselId && (spare.robLocationA !== undefined || spare.robLocationB !== undefined)) {
          const locationAName = spare.location || existing.location;
          const locationBName = spare.location2 || existing.location2;

          if (locationAName) {
            try {
              const locationAObj = await this.findLocationStrict(spare.vesselId, locationAName);
              await this.upsertSpareLocationStock({ vesselId: spare.vesselId, spareId: existing.id, spareUuid: existing.suuid, locationId: locationAObj.id, qty: newRobA });
            } catch (syncError: any) {
              console.warn(`[bulkUpsertSpares] Failed to sync Location A spare_location_stock for spare ${existing.id}: ${syncError.message}`);
            }
          }
          if (locationBName) {
            try {
              const locationBObj = await this.findLocationStrict(spare.vesselId, locationBName);
              await this.upsertSpareLocationStock({ vesselId: spare.vesselId, spareId: existing.id, spareUuid: existing.suuid, locationId: locationBObj.id, qty: newRobB });
            } catch (syncError: any) {
              console.warn(`[bulkUpsertSpares] Failed to sync Location B spare_location_stock for spare ${existing.id}: ${syncError.message}`);
            }
          }
        }
      } else {
        // For inserts, partCode is required - fail early if not provided
        if (!spare.partCode) {
          throw new Error('partCode is required when creating a new spare');
        }
        const robA = spare.robLocationA ?? 0;
        const robB = spare.robLocationB ?? 0;
        const { classificationForWrite } = await import('./modules/spares/classification');
        const pair = await classificationForWrite(spare);
        const result = await db.transaction(async tx => {
          const rows = await tx.insert(spares).values({
          ...spare,
          ...pair,
          suuid: randomUUID(),
          dataScope: spare.dataScope || 'vessel',
          rob: spare.rob ?? 0,
          robLocationA: robA,
          robLocationB: robB,
          min: spare.min ?? 0,
          }).returning();
          await logFieldChanges('spares', rows[0].suuid, rows[0].vesselId || null, null, rows[0], 'system', tx);
          return rows;
        });
        created++;

        // SYNC: Create spare_location_stock entries independently for each assigned location
        const createdSpare = result[0];

        if (createdSpare?.vesselId) {
          const vesselId = createdSpare.vesselId;

          if (createdSpare.location) {
            try {
              const locationAObj = await this.findLocationStrict(vesselId, createdSpare.location);
              await this.upsertSpareLocationStock({ vesselId, spareId: createdSpare.id, locationId: locationAObj.id, qty: robA });
            } catch (syncError: any) {
              console.warn(`[bulkUpsertSpares] Failed to sync Location A spare_location_stock for new spare ${createdSpare.id}: ${syncError.message}`);
            }
          }
          if (createdSpare.location2) {
            try {
              const locationBObj = await this.findLocationStrict(vesselId, createdSpare.location2);
              await this.upsertSpareLocationStock({ vesselId, spareId: createdSpare.id, locationId: locationBObj.id, qty: robB });
            } catch (syncError: any) {
              console.warn(`[bulkUpsertSpares] Failed to sync Location B spare_location_stock for new spare ${createdSpare.id}: ${syncError.message}`);
            }
          }
        }
      }
    }
    
    return { created, updated };
  }

  // ============= MODULE 7: SPARES HISTORY =============

  async getSpareHistory(vesselId: string, vesselIds?: string[]): Promise<SpareHistory[]> {
    const db = await getDb();
    let condition: any;
    if (vesselIds && vesselIds.length > 0) {
      condition = inArray(sparesHistory.vesselId, vesselIds);
    } else if (vesselId && vesselId !== 'all') {
      condition = eq(sparesHistory.vesselId, vesselId);
    }
    const query = db.select({
      history: sparesHistory,
      partNumber: spares.partNumber,
    }).from(sparesHistory)
      .leftJoin(spares, eq(sparesHistory.spareUuid, spares.suuid))
      .orderBy(desc(sparesHistory.timestampUTC));
    const rows = condition ? await query.where(condition) : await query;
    return rows.map(r => ({
      ...r.history,
      partNumber: r.partNumber ?? null,
    })) as SpareHistory[];
  }

  async getSpareHistoryBySpareId(spareId: number): Promise<SpareHistory[]> {
    const db = await getDb();
    const rows = await db.select({
      history: sparesHistory,
      partNumber: spares.partNumber,
    }).from(sparesHistory)
      .leftJoin(spares, eq(sparesHistory.spareUuid, spares.suuid))
      .where(eq(sparesHistory.spareId, spareId))
      .orderBy(desc(sparesHistory.timestampUTC));
    return rows.map(r => ({
      ...r.history,
      partNumber: r.partNumber ?? null,
    })) as SpareHistory[];
  }

  async createSpareHistory(history: InsertSpareHistory, txConn?: any): Promise<SpareHistory> {
    let created: SpareHistory;
    if (txConn) {
      const result = await txConn.insert(sparesHistory).values(history).returning();
      created = result[0];
    } else {
      created = await this.insertWithSequenceRepair('spares_history', async () => {
        const db = await getDb();
        const result = await db.insert(sparesHistory).values(history).returning();
        return result[0];
      });
    }
    // Sync field logging — INSERT (best-effort, outside tx)
    try { await logFieldChanges('spares_history', created.shuuid, (created as any).vesselId || null, null, created, 'system'); } catch (e) { console.error('[FieldLogger] spares_history create:', e); }
    return created;
  }

  // ============= MODULE 8: STORES ITEMS =============

  async getStoresItems(vesselId: string, itemType?: string, vesselIds?: string[]): Promise<StoresItem[]> {
    const db = await getDb();
    const vesselCondition = (vesselIds && vesselIds.length > 0)
      ? inArray(storesItems.vesselId, vesselIds)
      : (vesselId && vesselId !== 'all' ? eq(storesItems.vesselId, vesselId) : undefined);
    if (itemType) {
      const conditions: any[] = [eq(storesItems.itemType, itemType), eq(storesItems.deleted, false)];
      if (vesselCondition) conditions.push(vesselCondition);
      return await db.select().from(storesItems).where(and(...conditions));
    }
    const conditions: any[] = [eq(storesItems.deleted, false)];
    if (vesselCondition) conditions.push(vesselCondition);
    return await db.select().from(storesItems).where(and(...conditions));
  }

  async inactivateStoresItem(id: string, vesselId?: string): Promise<void> {
    const db = await getDb();
    const existingItem = await this.getStoresItem(id);
    const numId = Number(id);
    const idCondition = or(eq(storesItems.stuuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(storesItems.id, numId)] : []));
    const condition = vesselId ? and(idCondition, eq(storesItems.vesselId, vesselId)) : idCondition;
    const [result] = await db.update(storesItems)
      .set({ isActive: false, updatedAt: new Date() })
      .where(condition)
      .returning();
    // Sync field logging — inactivateStoresItem
    if (existingItem && result) {
      try { await logFieldChanges('stores_items', existingItem.stuuid, existingItem.vesselId || null, existingItem, result, 'system'); } catch (e) { console.error('[FieldLogger] stores inactivate:', e); }
    }
  }

  async getStoresItem(id: string): Promise<StoresItem | undefined> {
    const db = await getDb();
    const numId = Number(id);
    const result = await db.select().from(storesItems).where(
      or(eq(storesItems.stuuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(storesItems.id, numId)] : []))
    );
    return result[0];
  }

  async createStoresItem(item: InsertStoresItem, userId?: string): Promise<StoresItem> {
    const db = await getDb();
    const robLocationA = Number(item.robLocationA || 0);
    const robLocationB = Number(item.robLocationB || 0);
    
    // Validate numeric inputs - reject NaN
    if (isNaN(robLocationA) || robLocationA < 0) {
      throw new Error('robLocationA must be a valid non-negative number');
    }
    if (isNaN(robLocationB) || robLocationB < 0) {
      throw new Error('robLocationB must be a valid non-negative number');
    }
    
    const totalRob = robLocationA + robLocationB;
    
    const result = await db.insert(storesItems).values({
      ...item,
      stuuid: randomUUID(),
      rob: String(totalRob),
      robLocationA: String(robLocationA),
      robLocationB: String(robLocationB),
      min: item.min || '0',
    }).returning();
    
    const created = result[0];

    // Sync field logging — INSERT
    try { await logFieldChanges('stores_items', created.stuuid, created.vesselId || null, null, created, userId || 'system'); } catch (e) { console.error('[FieldLogger] stores_items create:', e); }

    // Create initial ledger entry if starting with non-zero ROB
    if (totalRob > 0) {
      await this.insertStoresLedgerEntry({
        vesselId: created.vesselId,
        section: created.itemType,
        itemId: created.id,
        storeUuid: created.stuuid,
        partCode: created.itemCode,
        itemName: created.itemName,
        uom: created.uom,
        eventType: 'INITIAL',
        qtyChangeBase: String(totalRob),
        qtyDisplay: String(totalRob),
        robAfterBase: String(totalRob),
        dateLocal: new Date().toISOString().split('T')[0],
        tz: 'UTC',
        timestampUTC: new Date(),
        place: `Location A: ${robLocationA}, Location B: ${robLocationB}`,
        userId: userId || 'System',
        remarks: 'Initial stock on item creation',
      });
    }

    return created;
  }

  async updateStoresItem(id: string, data: Partial<StoresItem>): Promise<StoresItem> {
    const db = await getDb();

    // Block direct ROB updates - these must go through dedicated methods
    // (consumeStoresItem, receiveStoresItem, transferStoresItemLocation, adjustStoresItem)
    const blockedFields = ['rob', 'robLocationA', 'robLocationB'];
    const attemptedRobUpdate = blockedFields.some(field => field in data && data[field as keyof StoresItem] !== undefined);
    if (attemptedRobUpdate) {
      throw new Error('Direct ROB updates are not allowed. Use consume, receive, transfer, or adjust methods to modify stock quantities.');
    }

    // Fetch-before-update for sync field logging
    const existingItem = await this.getStoresItem(id);

    const numId = Number(id);
    const idCondition = or(eq(storesItems.stuuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(storesItems.id, numId)] : []));
    const result = await db.update(storesItems)
      .set({ ...data, updatedAt: new Date() })
      .where(idCondition)
      .returning();
    if (!result[0]) {
      throw new Error(`Stores item with id ${id} not found`);
    }

    // Sync field logging — stores_items UPDATE
    if (existingItem) {
      try {
        await logFieldChanges('stores_items', existingItem.stuuid, existingItem.vesselId || null, existingItem, result[0], 'system');
      } catch (err) { console.error('[FieldLogger] StoresItem update:', err); }
    }

    return result[0];
  }

  async deleteStoresItem(id: string): Promise<void> {
    const db = await getDb();
    // Fetch-before-delete for sync field logging
    const existingItem = await this.getStoresItem(id);

    const numId = Number(id);
    await db.update(storesItems)
      .set({ deleted: true, updatedAt: new Date() })
      .where(or(eq(storesItems.stuuid, id), ...(Number.isInteger(numId) && numId > 0 ? [eq(storesItems.id, numId)] : [])));

    // Sync field logging — stores_items soft-delete
    if (existingItem) {
      try {
        await logSoftDelete('stores_items', existingItem.stuuid, existingItem.vesselId || null, 'system');
      } catch (err) { console.error('[FieldLogger] StoresItem delete:', err); }
    }
  }

  async consumeStoresItem(
    id: string,
    quantity: number,
    location: 'A' | 'B',
    userId: string,
    remarks?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<StoresItem> {
    const db = await getDb();
    const item = await this.getStoresItem(id);
    if (!item) {
      throw new Error(`Stores item with id ${id} not found`);
    }
    
    const qtyNum = Number(quantity);
    const locationRob = location === 'A' ? Number(item.robLocationA || 0) : Number(item.robLocationB || 0);
    const actualConsumed = Math.min(qtyNum, locationRob);
    const newLocationRob = Math.max(0, locationRob - qtyNum);
    const newTotalRob = Math.max(0, Number(item.rob || 0) - actualConsumed);

    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(storesItems)
        .set({
          rob: String(newTotalRob),
          ...(location === 'A' ? { robLocationA: String(newLocationRob) } : { robLocationB: String(newLocationRob) }),
          updatedAt: new Date()
        })
        .where(eq(storesItems.stuuid, item.stuuid))
        .returning();

      await this.insertStoresLedgerEntry({
        vesselId: item.vesselId,
        section: item.itemType,
        itemId: item.id,
        storeUuid: item.stuuid,
        partCode: item.itemCode,
        itemName: item.itemName,
        uom: item.uom,
        eventType: 'CONSUME',
        qtyChangeBase: String(-actualConsumed),
        qtyDisplay: String(-actualConsumed),
        robAfterBase: String(newTotalRob),
        dateLocal: dateLocal || new Date().toISOString().split('T')[0],
        tz: tz || 'UTC',
        timestampUTC: new Date(),
        place: place,
        userId: userId,
        remarks: remarks,
      }, tx);

      return result[0];
    });

    // Sync field logging — stores CONSUME (outside tx, best-effort)
    try {
      await logFieldChanges('stores_items', item.stuuid, item.vesselId || null, item, updated, userId);
    } catch (err) { console.error('[FieldLogger] Stores consume:', err); }

    return updated;
  }

  async receiveStoresItem(
    id: string,
    quantity: number,
    location: 'A' | 'B',
    userId: string,
    remarks?: string,
    ref?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<StoresItem> {
    const db = await getDb();
    const item = await this.getStoresItem(id);
    if (!item) {
      throw new Error(`Stores item with id ${id} not found`);
    }
    
    const qtyNum = Number(quantity);
    const locationRob = location === 'A' ? Number(item.robLocationA || 0) : Number(item.robLocationB || 0);
    const newLocationRob = locationRob + qtyNum;
    const newTotalRob = Number(item.rob || 0) + qtyNum;

    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(storesItems)
        .set({
          rob: String(newTotalRob),
          ...(location === 'A' ? { robLocationA: String(newLocationRob) } : { robLocationB: String(newLocationRob) }),
          updatedAt: new Date()
        })
        .where(eq(storesItems.stuuid, item.stuuid))
        .returning();

      await this.insertStoresLedgerEntry({
        vesselId: item.vesselId,
        section: item.itemType,
        itemId: item.id,
        storeUuid: item.stuuid,
        partCode: item.itemCode,
        itemName: item.itemName,
        uom: item.uom,
        eventType: 'RECEIVE',
        qtyChangeBase: String(qtyNum),
        qtyDisplay: String(qtyNum),
        robAfterBase: String(newTotalRob),
        dateLocal: dateLocal || new Date().toISOString().split('T')[0],
        tz: tz || 'UTC',
        timestampUTC: new Date(),
        place: place,
        ref: ref,
        userId: userId,
        remarks: remarks,
      }, tx);

      return result[0];
    });

    // Sync field logging — stores RECEIVE (outside tx, best-effort)
    try {
      await logFieldChanges('stores_items', item.stuuid, item.vesselId || null, item, updated, userId);
    } catch (err) { console.error('[FieldLogger] Stores receive:', err); }

    return updated;
  }

  async transferStoresItemLocation(
    id: string,
    newRobLocationA: string,
    newRobLocationB: string,
    userId: string,
    remarks?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<{ item: StoresItem; isTransfer: boolean }> {
    const db = await getDb();
    const item = await this.getStoresItem(id);
    if (!item) {
      throw new Error(`Stores item with id ${id} not found`);
    }
    
    const oldLocA = Number(item.robLocationA || 0);
    const oldLocB = Number(item.robLocationB || 0);
    const newLocA = Number(newRobLocationA || 0);
    const newLocB = Number(newRobLocationB || 0);
    
    // Validate numeric inputs - reject NaN
    if (isNaN(newLocA) || newLocA < 0) {
      throw new Error('robLocationA must be a valid non-negative number');
    }
    if (isNaN(newLocB) || newLocB < 0) {
      throw new Error('robLocationB must be a valid non-negative number');
    }
    
    const deltaA = newLocA - oldLocA;
    const deltaB = newLocB - oldLocB;
    
    if (deltaA === 0 && deltaB === 0) {
      return { item, isTransfer: false };
    }
    
    const newTotalRob = newLocA + newLocB;

    // Only create transfer ledger entries if this is a true transfer
    // (deltaA == -deltaB means total ROB unchanged, stock moved between locations)
    const isTrueTransfer = deltaA !== 0 && deltaB !== 0 && deltaA === -deltaB;

    const txResult = await db.transaction(async (tx) => {
      const result = await tx.update(storesItems)
        .set({
          rob: String(newTotalRob),
          robLocationA: String(newLocA),
          robLocationB: String(newLocB),
          updatedAt: new Date()
        })
        .where(eq(storesItems.stuuid, item.stuuid))
        .returning();

      if (isTrueTransfer) {
        const transferQty = Math.abs(deltaA);
        const fromLocation = deltaA < 0 ? 'A' : 'B';
        const toLocation = deltaA < 0 ? 'B' : 'A';
        const transferRemarks = remarks || `Transfer ${transferQty} from Location ${fromLocation} to Location ${toLocation}`;

        await this.insertStoresLedgerEntry({
          vesselId: item.vesselId,
          section: item.itemType,
          itemId: item.id,
          storeUuid: item.stuuid,
          partCode: item.itemCode,
          itemName: item.itemName,
          uom: item.uom,
          eventType: 'TRANSFER_OUT',
          qtyChangeBase: String(-transferQty),
          qtyDisplay: String(-transferQty),
          robAfterBase: String(newTotalRob),
          dateLocal: dateLocal || new Date().toISOString().split('T')[0],
          tz: tz || 'UTC',
          timestampUTC: new Date(),
          place: place || `Location ${fromLocation}`,
          userId: userId,
          remarks: transferRemarks,
        }, tx);

        await this.insertStoresLedgerEntry({
          vesselId: item.vesselId,
          section: item.itemType,
          itemId: item.id,
          storeUuid: item.stuuid,
          partCode: item.itemCode,
          itemName: item.itemName,
          uom: item.uom,
          eventType: 'TRANSFER_IN',
          qtyChangeBase: String(transferQty),
          qtyDisplay: String(transferQty),
          robAfterBase: String(newTotalRob),
          dateLocal: dateLocal || new Date().toISOString().split('T')[0],
          tz: tz || 'UTC',
          timestampUTC: new Date(),
          place: place || `Location ${toLocation}`,
          userId: userId,
          remarks: transferRemarks,
        }, tx);
      } else {
        // Not a true transfer - classify based on net ROB change direction
        const netChange = (newLocA + newLocB) - (oldLocA + oldLocB);
        let eventType: string;
        let eventRemarks: string;

        if (netChange < 0) {
          eventType = 'CONSUME';
          eventRemarks = remarks || `Consumed ${Math.abs(netChange)} units (Location A: ${oldLocA}→${newLocA}, Location B: ${oldLocB}→${newLocB})`;
        } else if (netChange > 0) {
          eventType = 'RECEIVE';
          eventRemarks = remarks || `Received ${netChange} units (Location A: ${oldLocA}→${newLocA}, Location B: ${oldLocB}→${newLocB})`;
        } else {
          eventType = 'ADJUSTMENT';
          eventRemarks = remarks || `Adjustment (Location A: ${oldLocA}→${newLocA}, Location B: ${oldLocB}→${newLocB})`;
        }

        await this.insertStoresLedgerEntry({
          vesselId: item.vesselId,
          section: item.itemType,
          itemId: item.id,
          storeUuid: item.stuuid,
          partCode: item.itemCode,
          itemName: item.itemName,
          uom: item.uom,
          eventType,
          qtyChangeBase: String(netChange),
          qtyDisplay: String(netChange),
          robAfterBase: String(newTotalRob),
          dateLocal: dateLocal || new Date().toISOString().split('T')[0],
          tz: tz || 'UTC',
          timestampUTC: new Date(),
          place: place,
          userId: userId,
          remarks: eventRemarks,
        }, tx);
      }

      return result[0];
    });

    // Sync field logging — stores TRANSFER (outside tx, best-effort)
    try {
      await logFieldChanges('stores_items', item.stuuid, item.vesselId || null, item, txResult, userId);
    } catch (err) { console.error('[FieldLogger] Stores transfer:', err); }

    return { item: txResult, isTransfer: isTrueTransfer };
  }

  async adjustStoresItem(
    id: string,
    newRob: number,
    location: 'A' | 'B',
    userId: string,
    remarks?: string,
    place?: string,
    dateLocal?: string,
    tz?: string
  ): Promise<StoresItem> {
    const db = await getDb();
    const item = await this.getStoresItem(id);
    if (!item) {
      throw new Error(`Stores item with id ${id} not found`);
    }
    
    // Validate numeric input - reject NaN
    if (isNaN(newRob) || newRob < 0) {
      throw new Error('newRob must be a valid non-negative number');
    }
    
    const oldLocA = Number(item.robLocationA || 0);
    const oldLocB = Number(item.robLocationB || 0);
    const oldTotal = oldLocA + oldLocB;
    
    let newLocA = oldLocA;
    let newLocB = oldLocB;
    
    if (location === 'A') {
      newLocA = newRob;
    } else {
      newLocB = newRob;
    }
    
    const newTotal = newLocA + newLocB;
    const netChange = newTotal - oldTotal;
    
    if (netChange === 0) {
      return item;
    }
    
    const adjustmentRemarks = remarks || `Adjustment at Location ${location}: ${location === 'A' ? oldLocA : oldLocB}→${newRob}`;

    const updated = await db.transaction(async (tx) => {
      const result = await tx.update(storesItems)
        .set({
          rob: String(newTotal),
          robLocationA: String(newLocA),
          robLocationB: String(newLocB),
          updatedAt: new Date()
        })
        .where(eq(storesItems.stuuid, item.stuuid))
        .returning();

      await this.insertStoresLedgerEntry({
        vesselId: item.vesselId,
        section: item.itemType,
        itemId: item.id,
        storeUuid: item.stuuid,
        partCode: item.itemCode,
        itemName: item.itemName,
        uom: item.uom,
        eventType: 'ADJUSTMENT',
        qtyChangeBase: String(netChange),
        qtyDisplay: String(netChange),
        robAfterBase: String(newTotal),
        dateLocal: dateLocal || new Date().toISOString().split('T')[0],
        tz: tz || 'UTC',
        timestampUTC: new Date(),
        place: place || `Location ${location}`,
        userId: userId,
        remarks: adjustmentRemarks,
      }, tx);

      return result[0];
    });

    // Sync field logging — stores ADJUST (outside tx, best-effort)
    try {
      await logFieldChanges('stores_items', item.stuuid, item.vesselId || null, item, updated, userId);
    } catch (err) { console.error('[FieldLogger] Stores adjust:', err); }

    return updated;
  }

  // ============= MODULE 8: STORES LEDGER =============

  async getStoresTransactionHistory(vesselId: string, itemType?: string, vesselIds?: string[]): Promise<StoresLedger[]> {
    const db = await getDb();
    const vesselCondition = (vesselIds && vesselIds.length > 0)
      ? inArray(storesLedger.vesselId, vesselIds)
      : (vesselId && vesselId !== 'all' ? eq(storesLedger.vesselId, vesselId) : undefined);
    if (itemType) {
      const conditions: any[] = [eq(storesLedger.section, itemType)];
      if (vesselCondition) conditions.push(vesselCondition);
      return await db.select().from(storesLedger)
        .where(and(...conditions))
        .orderBy(desc(storesLedger.timestampUTC));
    }
    return vesselCondition
      ? await db.select().from(storesLedger).where(vesselCondition).orderBy(desc(storesLedger.timestampUTC))
      : await db.select().from(storesLedger).orderBy(desc(storesLedger.timestampUTC));
  }

  async getStoresItemHistory(itemId: string): Promise<StoresLedger[]> {
    const db = await getDb();
    return await db.select().from(storesLedger)
      .where(eq(storesLedger.storeUuid, itemId))
      .orderBy(desc(storesLedger.timestampUTC));
  }

  // ============= MODULE 9: DEFECTS =============

  async getDefects(filters?: { 
    statusView?: 'active' | 'resolved';
    vesselId?: string;
    componentId?: string;
    isCoC?: boolean;
    category?: string;
    priority?: string;
    page?: number;
    pageSize?: number;
    dueOverdue?: string;
  }): Promise<Defect[]> {
    const db = await getDb();
    const conditions: any[] = [];
    
    if (filters?.vesselId && filters.vesselId !== 'all') {
      conditions.push(eq(defects.vesselId, filters.vesselId));
    }

    if (filters?.componentId) {
      conditions.push(eq(defects.componentId, filters.componentId));
    }
    
    if (filters?.statusView === 'active') {
      conditions.push(or(
        eq(defects.status, 'Open'),
        eq(defects.status, 'Pending'),
        eq(defects.status, 'In-Progress'),
        eq(defects.status, 'Awaiting Parts'),
        eq(defects.status, 'Deferred')
      ));
    } else if (filters?.statusView === 'resolved') {
      conditions.push(or(
        eq(defects.status, 'Closed'),
        eq(defects.status, 'Cancelled')
      ));
    }
    
    if (filters?.isCoC !== undefined) {
      conditions.push(eq(defects.is_coc, filters.isCoC));
    }
    
    if (filters?.category) {
      conditions.push(eq(defects.category, filters.category));
    }
    
    if (filters?.priority) {
      conditions.push(eq(defects.priority, filters.priority));
    }
    
    if (filters?.dueOverdue === 'overdue') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const todayStr = today.toISOString().split('T')[0];
      conditions.push(lt(defects.targetCloseDate, todayStr));
      conditions.push(sql`(${defects.verified} IS NULL OR ${defects.verified} = false)`);
      // E1 (28-Sep-2026): a completed defect is Closed, not Overdue (shared defect status policy).
      conditions.push(sql`(${defects.dateCompleted} IS NULL OR ${defects.dateCompleted} = '')`);
    } else if (filters?.dueOverdue === 'due') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const todayStr = today.toISOString().split('T')[0];
      conditions.push(gte(defects.targetCloseDate, todayStr));
    }
    
    let query = db.select().from(defects);
    
    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as any;
    }
    
    query = query.orderBy(desc(defects.issueDate)) as any;
    
    if (filters?.page !== undefined && filters?.pageSize !== undefined) {
      const offset = (filters.page - 1) * filters.pageSize;
      query = query.limit(filters.pageSize).offset(offset) as any;
    }
    
    return await query;
  }

  async getDefectsCount(filters?: { statusView?: 'active' | 'resolved'; vesselId?: string; isCoC?: boolean }): Promise<number> {
    const db = await getDb();
    const conditions: any[] = [];
    
    if (filters?.vesselId && filters.vesselId !== 'all') {
      conditions.push(eq(defects.vesselId, filters.vesselId));
    }
    
    if (filters?.statusView === 'active') {
      conditions.push(or(
        eq(defects.status, 'Open'),
        eq(defects.status, 'Pending'),
        eq(defects.status, 'In-Progress'),
        eq(defects.status, 'Awaiting Parts'),
        eq(defects.status, 'Deferred')
      ));
    } else if (filters?.statusView === 'resolved') {
      conditions.push(or(
        eq(defects.status, 'Closed'),
        eq(defects.status, 'Cancelled')
      ));
    }
    
    if (filters?.isCoC !== undefined) {
      conditions.push(eq(defects.is_coc, filters.isCoC));
    }
    
    let query = db.select({ count: sql<number>`count(*)` }).from(defects);
    
    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as any;
    }
    
    const result = await query;
    return Number(result[0]?.count || 0);
  }

  async getDefect(id: string): Promise<Defect | undefined> {
    const db = await getDb();
    const result = await db.select().from(defects).where(
      or(eq(defects.duuid, id), eq(defects.id, id))
    );
    return result[0];
  }

  async getDefectBySeedId(seedId: string): Promise<Defect | undefined> {
    const db = await getDb();
    const result = await db.select().from(defects).where(eq(defects.seedId, seedId));
    return result[0];
  }

  async createDefect(defect: InsertDefect): Promise<Defect> {
    const fileCommit = defectFileCommitContext.getStore();
    const db = fileCommit?.tx ?? await getDb();
    
    // Generate semantic defect ID: D{VesselCode}-{YY}-{Seq}
    // Example: D019-26-0023 (19th vessel, 2026, 23rd defect)
    const vesselId = defect.vesselId;
    const currentYear = new Date().getFullYear();
    const yearShort = currentYear % 100; // 2026 -> 26
    
    // Get vessel sequence number (based on creation order)
    // First try from vessels table
    const vesselResult = await db.select({ vesselSequence: vessels.vesselSequence, vCode: vessels.vCode })
      .from(vessels)
      .where(eq(vessels.vuuid, vesselId));
    
    let vesselSeq = vesselResult[0]?.vesselSequence;
    
    // If vessel exists but doesn't have a sequence yet, assign one
    if (vesselResult.length > 0 && !vesselSeq) {
      const maxSeqResult = await db.select({ max: sql<number>`COALESCE(MAX(vessel_sequence), 0)` })
        .from(vessels);
      vesselSeq = (maxSeqResult[0]?.max || 0) + 1;
      await db.update(vessels)
        .set({ vesselSequence: vesselSeq })
        .where(eq(vessels.vuuid, vesselId));
    }
    
    // If vessel doesn't exist in vessels table, derive sequence from defect_sequences or defects
    // This handles legacy data where vessel records may not exist
    if (!vesselSeq) {
      // Check if this vessel already has any defect sequences
      const existingVesselSeqs = await db.execute(sql`
        SELECT DISTINCT vessel_id FROM defect_sequences ORDER BY vessel_id
      `);
      const vesselIds = (existingVesselSeqs.rows as any[]).map(r => r.vessel_id);
      const existingIndex = vesselIds.indexOf(vesselId);
      
      if (existingIndex >= 0) {
        vesselSeq = existingIndex + 1;
      } else {
        // New vessel - assign next available sequence
        vesselSeq = vesselIds.length + 1;
      }
    }
    
    // Defect numbers per side (server/utils/defectNumberSeries.ts, 13-Oct-2026): the ship numbers its own series
    // (D048-26-0004 — unchanged format) and the office its own (D048-26-O0001), so the two can never give out the
    // same number while offline from each other (the Testvessel / pilot defect loss). The next number is the highest
    // already used in THIS side's series + 1 — defects sync, so this stays right after a re-provision.
    const { getInstanceRole } = await import('./modules/sync/syncRole');
    const side: DefectSide = (await getInstanceRole()) === 'ship' ? 'ship' : 'shore';
    // Decision D1 (22-Oct-2026): vessels with a V-code number as {VCODE}-yy-[O]nnnn. The running number carries
    // on from this side's older D{vessel} series, so this year's count does not restart.
    const legacyPrefix = defectSeriesPrefix(vesselSeq, yearShort, side);
    const prefix = vcodeDefectSeriesPrefix(vesselResult[0]?.vCode, yearShort, side) ?? legacyPrefix;
    const usedIds = await db.execute(sql`SELECT id FROM defects WHERE vessel_id = ${vesselId} AND (id LIKE ${prefix + '%'} OR id LIKE ${legacyPrefix + '%'})`);
    const used = (usedIds.rows as any[]).map((r) => String(r.id));
    let nextSeq = Math.max(highestInSeries(used, prefix), highestInSeries(used, legacyPrefix)) + 1;

    // Ship only: the per-vessel/year counter stays as a floor (e.g. numbers already printed on board). It is local
    // bookkeeping now — no field log: the office never numbers in the ship series, and syncing this row by its
    // per-instance integer id was the "defect_sequences.<id> … missing NOT-NULL [year]" error.
    const existingSeq = side === 'ship'
      ? await db.select().from(defectSequences)
          .where(and(eq(defectSequences.vesselId, vesselId), eq(defectSequences.year, currentYear)))
      : [];
    if (existingSeq.length > 0) nextSeq = Math.max(nextSeq, existingSeq[0].lastSequence + 1);

    // Two people raising a defect at the same moment can pick the same number: on a duplicate number, take the next.
    let result: Defect[] = [];
    for (let attempt = 0; ; attempt++) {
      try {
        result = await db.insert(defects).values({
          ...defect,
          id: formatDefectNumber(prefix, nextSeq),
          duuid: fileCommit?.duuid ?? randomUUID(),
        }).returning();
        break;
      } catch (e: any) {
        const dupNumber = e?.code === '23505' && String(e?.constraint || '').startsWith('defects_pkey');
        if (!dupNumber || attempt >= 9) throw e;
        nextSeq++;
      }
    }

    if (side === 'ship') {
      if (existingSeq.length === 0) {
        await db.insert(defectSequences).values({ vesselId, year: currentYear, lastSequence: nextSeq });
      } else if (nextSeq > existingSeq[0].lastSequence) {
        await db.update(defectSequences).set({ lastSequence: nextSeq })
          .where(and(eq(defectSequences.vesselId, vesselId), eq(defectSequences.year, currentYear)));
      }
    }

    // Sync field logging — INSERT
    if (fileCommit) await logFieldChanges('defects', result[0].duuid, defect.vesselId || null, null, result[0], fileCommit.actorUuid, db);
    else try { await logFieldChanges('defects', result[0].duuid, defect.vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] defect create:', e); }

    return result[0];
  }

  async updateDefect(id: string, data: Partial<InsertDefect>): Promise<Defect> {
    const fileCommit = defectFileCommitContext.getStore();
    const db = fileCommit?.tx ?? await getDb();
    // Fetch existing row for old values (needed for future sync field logging)
    const existingDefect = await this.getDefect(id);
    if (!existingDefect) {
      throw new Error(`Defect ${id} not found`);
    }

    const result = await db.update(defects)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(defects.duuid, existingDefect.duuid))
      .returning();
    if (!result[0]) {
      throw new Error(`Defect ${id} not found`);
    }

    // Sync field logging — UPDATE
    if (fileCommit) await logFieldChanges('defects', existingDefect.duuid, existingDefect.vesselId || null, existingDefect, result[0], fileCommit.actorUuid, db);
    else try { await logFieldChanges('defects', existingDefect.duuid, existingDefect.vesselId || null, existingDefect, result[0], 'system'); } catch (e) { console.error('[FieldLogger] defect update:', e); }

    return result[0];
  }

  async getDefectClosureHistory(defectDuuid: string): Promise<DefectClosureHistory[]> {
    const db = await getDb();
    return db.select().from(defectClosureHistory).where(and(
      eq(defectClosureHistory.defectDuuid, defectDuuid),
      eq(defectClosureHistory.isDeleted, false),
    )).orderBy(asc(defectClosureHistory.attemptNumber));
  }

  async reopenDefectAfterVerificationReturn(
    input: VerificationReturnReopenInput,
  ): Promise<{ history: DefectClosureHistory; defect: Defect; alreadyApplied: boolean }> {
    const db = await getDb();
    return db.transaction((tx) => reopenDefectAfterVerificationReturnTx(tx, input));
  }

  async deleteDefect(id: string): Promise<void> {
    const db = await getDb();
    // Fetch existing row to verify it exists before deletion (needed for future sync field logging)
    const existingDefect = await this.getDefect(id);
    if (!existingDefect) {
      throw new Error(`Defect ${id} not found`);
    }
    await db.delete(defects).where(eq(defects.duuid, existingDefect.duuid));

    // Sync field logging — DELETE (log as soft-delete for sync)
    try { await logFieldChanges('defects', existingDefect.duuid, existingDefect.vesselId || null, { is_deleted: false }, { is_deleted: true }, 'system'); } catch (e) { console.error('[FieldLogger] defect delete:', e); }
  }

  async addDefectNote(defectId: string, note: { noteText: string; attachments: string[]; createdBy: string }): Promise<Defect> {
    const db = await getDb();
    const defect = await this.getDefect(defectId);
    if (!defect) {
      throw new Error(`Defect ${defectId} not found`);
    }
    
    const newNote = {
      noteId: `NOTE-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      noteText: note.noteText,
      attachments: note.attachments,
      createdBy: note.createdBy,
      createdOn: new Date().toISOString(),
    };
    
    const existingNotes = Array.isArray(defect.notes) ? defect.notes : [];
    const updatedNotes = [...existingNotes, newNote];
    
    const result = await db.update(defects)
      .set({ notes: updatedNotes, updatedAt: new Date() })
      .where(eq(defects.duuid, defect.duuid))
      .returning();

    // Sync field logging — addDefectNote
    try { await logFieldChanges('defects', defect.duuid, defect.vesselId || null, defect, result[0], note.createdBy || 'system'); } catch (e) { console.error('[FieldLogger] defect addNote:', e); }

    return result[0];
  }

  async linkDefects(defectId: string, linkedDefectIds: string[]): Promise<Defect> {
    const db = await getDb();
    const defect = await this.getDefect(defectId);
    if (!defect) {
      throw new Error(`Defect ${defectId} not found`);
    }

    const existingLinks = Array.isArray(defect.linkedDefects) ? defect.linkedDefects : [];
    const mergedLinks = Array.from(new Set([...existingLinks, ...linkedDefectIds]));

    const result = await db.update(defects)
      .set({ linkedDefects: mergedLinks, updatedAt: new Date() })
      .where(eq(defects.duuid, defect.duuid))
      .returning();

    // Sync field logging — linkDefects
    try { await logFieldChanges('defects', defect.duuid, defect.vesselId || null, defect, result[0], 'system'); } catch (e) { console.error('[FieldLogger] defect linkDefects:', e); }

    return result[0];
  }

  // ============= MODULE 9: DEFECT ACTIONS =============

  async getDefectActions(defectId: string): Promise<DefectAction[]> {
    const db = await getDb();
    return await db.select().from(defectActions)
      .where(eq(defectActions.defectId, defectId))
      .orderBy(desc(defectActions.createdAt));
  }

  async createDefectAction(action: InsertDefectAction): Promise<DefectAction> {
    const db = await getDb();
    const result = await db.insert(defectActions).values(action).returning();
    // Sync field logging — INSERT (parent-resolved vessel_id: the gather drops null-vessel rows)
    try {
      const vId = await this.defVesselId(result[0].defectId);
      await logFieldChanges('defect_actions', result[0].dauuid, vId, null, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] defectAction create:', e); }
    return result[0];
  }

  async updateDefectAction(id: number, updates: Partial<InsertDefectAction>): Promise<DefectAction> {
    const db = await getDb();
    // Fetch existing row for old values (needed for future sync field logging)
    const existing = await db.select().from(defectActions).where(eq(defectActions.id, id)).limit(1);
    if (!existing[0]) {
      throw new Error(`Defect action ${id} not found`);
    }
    const existingAction = existing[0];

    const result = await db.update(defectActions)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(defectActions.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Defect action ${id} not found`);
    }
    // Sync field logging — UPDATE (parent-resolved vessel_id)
    try {
      const vId = await this.defVesselId(existingAction.defectId);
      await logFieldChanges('defect_actions', existingAction.dauuid, vId, existingAction, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] defectAction update:', e); }
    return result[0];
  }

  async deleteDefectAction(id: number): Promise<void> {
    const db = await getDb();
    // Fetch existing row to verify it exists before deletion (needed for future sync field logging)
    const existing = await db.select().from(defectActions).where(eq(defectActions.id, id)).limit(1);
    if (!existing[0]) {
      throw new Error(`Defect action ${id} not found`);
    }
    // Resolve parent vessel BEFORE the hard delete (the row's defect link is gone after)
    const vIdDel = await this.defVesselId(existing[0].defectId);
    await db.delete(defectActions).where(eq(defectActions.id, id));
    // Sync field logging — DELETE (parent-resolved vessel_id; hard delete + soft-delete log is
    // the pre-existing semantics — receiver soft-deletes its copy)
    try { await logFieldChanges('defect_actions', existing[0].dauuid, vIdDel, { is_deleted: false }, { is_deleted: true }, 'system'); } catch (e) { console.error('[FieldLogger] defectAction delete:', e); }
  }

  // ============= MODULE 9: DEFECT ATTACHMENTS =============

  async getDefectAttachments(defectId: string): Promise<DefectAttachment[]> {
    const db = await getDb();
    return await db.select().from(defectAttachments)
      .where(eq(defectAttachments.defectId, defectId));
  }

  async createDefectAttachment(attachment: InsertDefectAttachment): Promise<DefectAttachment> {
    const db = await getDb();
    const result = await db.insert(defectAttachments).values(attachment).returning();
    const created = result[0];
    // Sync field logging — INSERT
    try { await logFieldChanges('defect_attachments', created.datuuid, null, null, created, 'system'); } catch (e) { console.error('[FieldLogger] defectAttachment create:', e); }
    // Queue binary file for sync if stored locally (not base64 data URIs or external URLs)
    if (created.url && (created.url.startsWith('local://') || created.url.startsWith('.private/'))) {
      try { await FileSyncProcessor.queueFileForSync('defect_attachments', created.datuuid, created.url, created.filename, null, null); } catch (e) { console.error('[FileSyncQueue] defectAttachment:', e); }
    }
    return created;
  }

  async getDefectAttachmentById(id: number): Promise<DefectAttachment | undefined> {
    const db = await getDb();
    return (await db.select().from(defectAttachments).where(eq(defectAttachments.id, id)).limit(1))[0];
  }

  async deleteDefectAttachment(id: number): Promise<void> {
    const db = await getDb();
    // Fetch existing row to verify it exists before deletion (needed for future sync field logging)
    const existing = await db.select().from(defectAttachments).where(eq(defectAttachments.id, id)).limit(1);
    if (!existing[0]) {
      throw new Error(`Defect attachment ${id} not found`);
    }
    await db.delete(defectAttachments).where(eq(defectAttachments.id, id));
    // Sync field logging — DELETE
    try { await logFieldChanges('defect_attachments', existing[0].datuuid, null, { is_deleted: false }, { is_deleted: true }, 'system'); } catch (e) { console.error('[FieldLogger] defectAttachment delete:', e); }
  }

  // ============= MODULE 9: RECURRING DEFECTS =============

  async getRecurringDefects(filters?: { 
    windowMonths?: number; 
    minOccurrences?: number; 
    hasCoc?: boolean; 
    equipmentKey?: string 
  }): Promise<RecurringDefect[]> {
    const db = await getDb();
    const conditions: any[] = [];
    
    if (filters?.windowMonths !== undefined) {
      conditions.push(eq(recurringDefects.windowMonths, filters.windowMonths));
    }
    
    if (filters?.minOccurrences !== undefined) {
      conditions.push(gte(recurringDefects.occurrenceCount, filters.minOccurrences));
    }
    
    if (filters?.hasCoc !== undefined) {
      conditions.push(eq(recurringDefects.hasCoc, filters.hasCoc));
    }
    
    if (filters?.equipmentKey) {
      conditions.push(eq(recurringDefects.equipmentKey, filters.equipmentKey));
    }
    
    if (conditions.length > 0) {
      return await db.select().from(recurringDefects)
        .where(and(...conditions))
        .orderBy(desc(recurringDefects.occurrenceCount));
    }
    
    return await db.select().from(recurringDefects)
      .orderBy(desc(recurringDefects.occurrenceCount));
  }

  async getRecurringDefect(id: number): Promise<RecurringDefect | undefined> {
    const db = await getDb();
    const result = await db.select().from(recurringDefects).where(eq(recurringDefects.id, id));
    return result[0];
  }

  async createRecurringDefect(recurring: InsertRecurringDefect): Promise<RecurringDefect> {
    const db = await getDb();
    const result = await db.insert(recurringDefects).values(recurring).returning();
    return result[0];
  }

  async updateRecurringDefect(id: number, data: Partial<InsertRecurringDefect>): Promise<RecurringDefect> {
    const db = await getDb();
    const result = await db.update(recurringDefects)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(recurringDefects.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Recurring defect ${id} not found`);
    }
    return result[0];
  }

  async deleteRecurringDefect(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(recurringDefects).where(eq(recurringDefects.id, id));
  }

  // ============= MODULE 9: RECURRING DEFECT LINKS =============

  async getRecurringDefectLinks(recurringId: number): Promise<RecurringDefectLink[]> {
    const db = await getDb();
    return await db.select().from(recurringDefectLinks)
      .where(eq(recurringDefectLinks.recurringId, recurringId));
  }

  async getDefectsForRecurring(recurringId: number): Promise<Defect[]> {
    const db = await getDb();
    const links = await this.getRecurringDefectLinks(recurringId);
    if (links.length === 0) {
      return [];
    }
    const defectIds = links.map(l => l.defectId);
    return await db.select().from(defects)
      .where(inArray(defects.duuid, defectIds))
      .orderBy(desc(defects.issueDate));
  }

  async createRecurringDefectLink(link: InsertRecurringDefectLink): Promise<RecurringDefectLink> {
    const db = await getDb();
    const result = await db.insert(recurringDefectLinks).values(link).returning();
    return result[0];
  }

  async deleteRecurringDefectLink(recurringId: number, defectId: string): Promise<void> {
    const db = await getDb();
    await db.delete(recurringDefectLinks)
      .where(and(
        eq(recurringDefectLinks.recurringId, recurringId),
        eq(recurringDefectLinks.defectId, defectId)
      ));
  }

  // ============= MODULE 10: ALERT POLICIES =============

  async getAlertPolicies(): Promise<AlertPolicy[]> {
    const db = await getDb();
    return await db.select().from(alertPolicies).orderBy(desc(alertPolicies.createdAt));
  }

  async getAlertPolicy(id: string): Promise<AlertPolicy | undefined> {
    const db = await getDb();
    const result = await db.select().from(alertPolicies).where(eq(alertPolicies.apuuid, id));
    return result[0];
  }

  async createAlertPolicy(policy: InsertAlertPolicy): Promise<AlertPolicy> {
    const db = await getDb();
    const result = await db.insert(alertPolicies).values({
      ...policy,
      apuuid: randomUUID(),
    }).returning();
    return result[0];
  }

  async updateAlertPolicy(id: string, data: Partial<AlertPolicy>): Promise<AlertPolicy> {
    const db = await getDb();
    const {
      id: _ignoredId,
      apuuid: _ignoredApuuid,
      createdAt: _ignoredCreatedAt,
      updatedAt: _ignoredUpdatedAt,
      ...mutableData
    } = data as Record<string, unknown>;
    const result = await db.update(alertPolicies)
      .set({ ...mutableData, updatedAt: new Date() })
      .where(eq(alertPolicies.apuuid, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Alert policy ${id} not found`);
    }
    return result[0];
  }

  async deleteAlertPolicy(id: string): Promise<void> {
    const db = await getDb();
    await db.delete(alertPolicies).where(eq(alertPolicies.apuuid, id));
  }

  // ============= MODULE 10: ALERT EVENTS =============

  async getAlertEvents(filters?: {
    policyId?: number;
    alertType?: string;
    vesselId?: string;
    acknowledged?: boolean;
  }): Promise<AlertEvent[]> {
    const db = await getDb();
    const conditions: any[] = [];
    
    if (filters?.policyId !== undefined) {
      conditions.push(eq(alertEvents.policyId, filters.policyId));
    }
    
    if (filters?.alertType) {
      conditions.push(eq(alertEvents.alertType, filters.alertType));
    }
    
    if (filters?.vesselId) {
      conditions.push(eq(alertEvents.vesselId, filters.vesselId));
    }
    
    if (filters?.acknowledged !== undefined) {
      if (filters.acknowledged) {
        conditions.push(sql`${alertEvents.ackBy} IS NOT NULL`);
      } else {
        conditions.push(sql`${alertEvents.ackBy} IS NULL`);
      }
    }
    
    if (conditions.length > 0) {
      return await db.select().from(alertEvents)
        .where(and(...conditions))
        .orderBy(desc(alertEvents.createdAt));
    }
    
    return await db.select().from(alertEvents).orderBy(desc(alertEvents.createdAt));
  }

  async getAlertEvent(id: string): Promise<AlertEvent | undefined> {
    const db = await getDb();
    const result = await db.select().from(alertEvents).where(eq(alertEvents.aeuuid, id));
    return result[0];
  }

  async createAlertEvent(event: InsertAlertEvent): Promise<AlertEvent> {
    const db = await getDb();
    const result = await db.insert(alertEvents).values({
      ...event,
      aeuuid: randomUUID(),
    }).returning();
    return result[0];
  }

  async acknowledgeAlertEvent(id: string, userId: string): Promise<AlertEvent> {
    const db = await getDb();
    const result = await db.update(alertEvents)
      .set({ ackBy: userId, ackAt: new Date() })
      .where(eq(alertEvents.aeuuid, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Alert event ${id} not found`);
    }
    return result[0];
  }

  // ============= MODULE 10: ALERT DELIVERIES =============

  async getAlertDeliveries(eventId: string): Promise<AlertDelivery[]> {
    const db = await getDb();
    return await db.select().from(alertDeliveries)
      .where(eq(alertDeliveries.eventUuid, eventId))
      .orderBy(desc(alertDeliveries.createdAt));
  }

  async createAlertDelivery(delivery: InsertAlertDelivery): Promise<AlertDelivery> {
    const db = await getDb();
    const result = await db.insert(alertDeliveries).values(delivery).returning();
    return result[0];
  }

  async updateAlertDeliveryStatus(id: number, status: string, errorMessage?: string): Promise<AlertDelivery> {
    const db = await getDb();
    const updateData: any = { status };
    
    if (status === 'sent') {
      updateData.sentAt = new Date();
    }
    
    if (status === 'acknowledged') {
      updateData.acknowledgedAt = new Date();
    }
    
    if (errorMessage !== undefined) {
      updateData.errorMessage = errorMessage;
    }
    
    const result = await db.update(alertDeliveries)
      .set(updateData)
      .where(eq(alertDeliveries.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Alert delivery ${id} not found`);
    }
    return result[0];
  }

  // ============= MODULE 10: ALERT CONFIG =============

  async getAlertConfig(vesselId: string): Promise<AlertConfig | undefined> {
    const db = await getDb();
    const result = await db.select().from(alertConfig)
      .where(eq(alertConfig.vesselId, vesselId));
    return result[0];
  }

  async createOrUpdateAlertConfig(config: InsertAlertConfig): Promise<AlertConfig> {
    const db = await getDb();
    const existing = await this.getAlertConfig(config.vesselId);
    const {
      id: _ignoredId,
      acuuid: _ignoredAcuuid,
      createdAt: _ignoredCreatedAt,
      updatedAt: _ignoredUpdatedAt,
      ...mutableConfig
    } = config as Record<string, unknown>;

    if (existing) {
      const result = await db.update(alertConfig)
        .set({ ...mutableConfig, updatedAt: new Date() })
        .where(eq(alertConfig.id, existing.id))
        .returning();
      return result[0];
    } else {
      const result = await db.insert(alertConfig).values(mutableConfig as InsertAlertConfig).returning();
      return result[0];
    }
  }

  // ============= MODULE 10: ALERT ACKNOWLEDGEMENTS =============

  async getAlertAcknowledgements(eventUuid: string): Promise<AlertAcknowledgement[]> {
    const db = await getDb();
    return await db.select().from(alertAcknowledgements)
      .where(eq(alertAcknowledgements.eventUuid, eventUuid))
      .orderBy(desc(alertAcknowledgements.createdAt));
  }

  async createAlertAcknowledgement(ack: InsertAlertAcknowledgement): Promise<AlertAcknowledgement> {
    const db = await getDb();
    const result = await db.insert(alertAcknowledgements).values({
      ...ack,
      aauuid: randomUUID(),
    }).returning();
    return result[0];
  }

  // ============= MODULE 10: ALERT ENGINE QUERIES =============

  async getExistingAlertDedupeKeys(): Promise<Set<string>> {
    const db = await getDb();
    const rows = await db.select({ dedupeKey: alertEvents.dedupeKey })
      .from(alertEvents);
    return new Set(rows.map(r => r.dedupeKey));
  }

  async getWorkOrdersWithMissedCycles(): Promise<any[]> {
    const db = await getDb();
    return await db.select().from(workOrders)
      .where(and(
        sql`${workOrders.missedCycles} > 0`,
        eq(workOrders.dataScope, 'vessel')
      ));
  }

  // Alert-scan candidate WOs: only rows whose authored status can still compute to a
  // derived band. Excludes exactly the statuses computeWorkOrderStatus passes through
  // unchanged (shared/workOrders/status.ts): the FINALIZED set (lowercased/trimmed
  // compare) and the exact-match workflow statuses. On a mature fleet this drops the
  // completed history — the bulk of the table — before the 5-minute alert scan
  // enriches anything. NULL status = candidate.
  async getAlertCandidateWorkOrders(): Promise<any[]> {
    const db = await getDb();
    return await db.select().from(workOrders)
      .where(and(
        eq(workOrders.dataScope, 'vessel'),
        sql`${workOrders.isDeleted} IS NOT TRUE`,
        sql`(${workOrders.status} IS NULL OR (
          lower(trim(${workOrders.status})) NOT IN ('completed','approved','closed','cancelled','canceled')
          AND ${workOrders.status} NOT IN ('Pending Approval','Pending Office Review','Postponed','Awaiting Office Approval','Postponement Approved','Postponement Rejected','Rejected')
        ))`,
      ));
  }

  // Alert-scan candidate spares: SQL mirror of evaluateLowSpares' preconditions
  // (lowSparesEvaluator.ts) with only the columns it reads — instead of loading
  // every spare of the fleet, full rows, every 5 minutes.
  async getLowCriticalSpareCandidates(): Promise<any[]> {
    const db = await getDb();
    return await db.select({
      suuid: spares.suuid,
      partCode: spares.partCode,
      partName: spares.partName,
      rob: spares.rob,
      min: spares.min,
      critical: spares.critical,
      spareCategory: spares.spareCategory,
      optimumQty: spares.optimumQty,
      componentCode: spares.componentCode,
      componentName: spares.componentName,
      vesselId: spares.vesselId,
    }).from(spares)
      .where(and(
        eq(spares.dataScope, 'vessel'),
        eq(spares.deleted, false),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted)),
        sql`${spares.vesselId} IS NOT NULL`,
        sql`lower(${spares.critical}) IN ('critical','yes')`,
        sql`${spares.min} > 0`,
        sql`${spares.rob} < ${spares.min}`,
      ));
  }

  async getAllVesselSpares(): Promise<any[]> {
    const db = await getDb();
    return await db.select().from(spares)
      .where(and(
        eq(spares.dataScope, 'vessel'),
        eq(spares.deleted, false),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
      ));
  }

  async getUnacknowledgedAlertEventsForRole(userRole: string, vesselId?: string | null): Promise<AlertEvent[]> {
    const db = await getDb();
    const conditions: any[] = [
      sql`${alertEvents.ackBy} IS NULL`,
    ];

    if (vesselId) {
      conditions.push(eq(alertEvents.vesselId, vesselId));
    }

    // Get all enabled policies
    const policies = await db.select().from(alertPolicies)
      .where(eq(alertPolicies.enabled, true));

    // Filter policies where user's role is in the recipients list
    const adminRoles = ['PMS Admin', 'Sail Admin', 'Super Admin'];
    const isAdmin = adminRoles.includes(userRole);

    const allowedPolicyUuids: string[] = [];
    for (const policy of policies) {
      if (isAdmin) {
        // Admin roles see all alerts
        allowedPolicyUuids.push(policy.apuuid);
        continue;
      }
      try {
        const recipients = JSON.parse(policy.recipients || '{}');
        const roles: string[] = recipients.roles || [];
        if (roles.includes(userRole)) {
          allowedPolicyUuids.push(policy.apuuid);
        }
      } catch {
        // Invalid JSON — skip this policy
      }
    }

    if (allowedPolicyUuids.length === 0) {
      return [];
    }

    conditions.push(
      sql`${alertEvents.policyUuid} IN (${sql.join(allowedPolicyUuids.map(u => sql`${u}`), sql`, `)})`
    );

    return await db.select().from(alertEvents)
      .where(and(...conditions))
      .orderBy(desc(alertEvents.createdAt));
  }

  // ============= MODULE 11: FORM DEFINITIONS =============

  async getFormDefinitions(): Promise<FormDefinition[]> {
    const db = await getDb();
    return await db.select().from(formDefinitions);
  }

  async getFormDefinition(id: string): Promise<FormDefinition | undefined> {
    const db = await getDb();
    const result = await db.select().from(formDefinitions)
      .where(eq(formDefinitions.fduuid, id));
    return result[0];
  }

  async getFormDefinitionByName(name: string): Promise<FormDefinition | undefined> {
    const db = await getDb();
    const result = await db.select().from(formDefinitions)
      .where(eq(formDefinitions.name, name));
    return result[0];
  }

  async createFormDefinition(form: InsertFormDefinition): Promise<FormDefinition> {
    const db = await getDb();
    const result = await db.insert(formDefinitions).values({
      ...form,
      fduuid: randomUUID(),
    }).returning();
    return result[0];
  }

  // ============= MODULE 11: FORM VERSIONS =============

  async getFormVersions(formId: string): Promise<FormVersion[]> {
    const db = await getDb();
    return await db.select().from(formVersions)
      .where(eq(formVersions.formDefinitionUuid, formId))
      .orderBy(desc(formVersions.versionNo));
  }

  async getFormVersion(id: string): Promise<FormVersion | undefined> {
    const db = await getDb();
    const result = await db.select().from(formVersions)
      .where(eq(formVersions.fvuuid, id));
    return result[0];
  }

  async getLatestPublishedVersion(formId: string): Promise<FormVersion | undefined> {
    const db = await getDb();
    const result = await db.select().from(formVersions)
      .where(and(
        eq(formVersions.formDefinitionUuid, formId),
        eq(formVersions.status, 'PUBLISHED')
      ))
      .orderBy(desc(formVersions.versionNo))
      .limit(1);
    return result[0];
  }

  async getLatestPublishedVersionByName(name: string): Promise<FormVersion | undefined> {
    const form = await this.getFormDefinitionByName(name);
    if (!form) return undefined;
    return this.getLatestPublishedVersion(form.fduuid);
  }

  async createFormVersion(version: InsertFormVersion): Promise<FormVersion> {
    const db = await getDb();
    const result = await db.insert(formVersions).values({
      ...version,
      fvuuid: randomUUID(),
    }).returning();
    return result[0];
  }

  async updateFormVersion(id: string, data: Partial<FormVersion>): Promise<FormVersion> {
    const db = await getDb();
    const result = await db.update(formVersions)
      .set(data)
      .where(eq(formVersions.fvuuid, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Form version ${id} not found`);
    }
    return result[0];
  }

  async publishFormVersion(id: string, userId: string, changelog: string): Promise<FormVersion> {
    const db = await getDb();
    const result = await db.update(formVersions)
      .set({
        status: 'PUBLISHED',
        authorUserId: userId,
        changelog,
        versionDate: new Date()
      })
      .where(eq(formVersions.fvuuid, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Form version ${id} not found`);
    }
    return result[0];
  }

  async discardFormVersion(id: string): Promise<void> {
    const db = await getDb();
    await db.delete(formVersions).where(eq(formVersions.fvuuid, id));
  }

  // ============= MODULE 11: FORM VERSION USAGE =============

  async createFormVersionUsage(usage: InsertFormVersionUsage): Promise<FormVersionUsage> {
    const db = await getDb();
    const result = await db.insert(formVersionUsage).values(usage).returning();
    return result[0];
  }

  async getFormVersionUsage(formVersionId: string): Promise<FormVersionUsage[]> {
    const db = await getDb();
    return await db.select().from(formVersionUsage)
      .where(eq(formVersionUsage.formVersionUuid, formVersionId));
  }

  async seedForms(): Promise<void> {
    // Check if forms already exist
    const existingForms = await this.getFormDefinitions();
    if (existingForms.length > 0) {
      return; // Already seeded
    }
    
    // Seed default form definitions
    const defaultForms = [
      { name: 'ADD_COMPONENT', subgroup: 'components' },
      { name: 'EDIT_COMPONENT', subgroup: 'components' },
      { name: 'WO_PLANNED', subgroup: 'work_orders' },
      { name: 'WO_UNPLANNED', subgroup: 'work_orders' },
      { name: 'ADD_JOB', subgroup: 'jobs' },
      { name: 'EDIT_JOB', subgroup: 'jobs' },
    ];
    
    for (const form of defaultForms) {
      await this.createFormDefinition(form);
    }
  }

  // ============= MODULE 12: CHANGE REQUESTS =============

  async getChangeRequests(filters?: { category?: string; status?: string; q?: string; vesselId?: string; pendingForApprover?: string }): Promise<ChangeRequest[]> {
    const db = await getDb();
    let conditions: any[] = [];
    
    if (filters?.category) {
      conditions.push(eq(changeRequest.category, filters.category));
    }
    if (filters?.status) {
      conditions.push(eq(changeRequest.status, filters.status));
    }
    if (filters?.vesselId) {
      conditions.push(eq(changeRequest.vesselId, filters.vesselId));
    }
    if (filters?.q) {
      conditions.push(ilike(changeRequest.title, `%${filters.q}%`));
    }

    let allRequests: ChangeRequest[];
    if (conditions.length > 0) {
      allRequests = await db.select().from(changeRequest)
        .where(and(...conditions))
        .orderBy(desc(changeRequest.createdAt));
    } else {
      allRequests = await db.select().from(changeRequest).orderBy(desc(changeRequest.createdAt));
    }

    // Filter to CRs where this user is the active approver at the pending level
    if (filters?.pendingForApprover) {
      // AE-21: standardise the identity key on user_uuid (was user_id) and compare the
      // level on its normalized form (see @shared/approvals/level) — consistent with the
      // client gate and verifyApproverForLevel.
      const approverUuid = filters.pendingForApprover;
      const submittedRequests = allRequests.filter(cr => cr.status === 'submitted');
      const filtered: ChangeRequest[] = [];
      for (const cr of submittedRequests) {
        const steps = await db.select().from(changeRequestApproval)
          .where(and(
            eq(changeRequestApproval.changeRequestId, cr.id),
            eq(changeRequestApproval.isDeleted, false)
          ));
        const activeStep = steps.find(s => s.status === 'Pending');
        if (!activeStep) continue;
        const rows = await db.select({ level: mocApprovers.approverLevel }).from(mocApprovers)
          .where(and(
            eq(mocApprovers.isActive, 1),
            eq(mocApprovers.isDeleted, false),
            eq(mocApprovers.modulename, 'Technical'),
            eq(mocApprovers.userUuid, approverUuid)
          ));
        if (rows.some(r => levelsMatch(r.level, activeStep.approvalLevel))) filtered.push(cr);
      }
      return filtered;
    }

    return allRequests;
  }

  async getChangeRequest(id: number): Promise<ChangeRequest | undefined> {
    const db = await getDb();
    const result = await db.select().from(changeRequest)
      .where(eq(changeRequest.id, id));
    return result[0];
  }

  async getChangeRequestByUuid(cruuid: string): Promise<ChangeRequest | undefined> {
    const db = await getDb();
    return (await db.select().from(changeRequest).where(eq(changeRequest.cruuid, cruuid)).limit(1))[0];
  }

  async createChangeRequest(request: InsertChangeRequest): Promise<ChangeRequest> {
    const db = await getDb();
    await this.validateReviewerChangeRequest(db, request);
    const result = await db.insert(changeRequest).values({
      ...request,
      targetType: request.targetType || null,
      targetId: request.targetId || null,
      snapshotBeforeJson: request.snapshotBeforeJson || null,
      proposedChangesJson: request.proposedChangesJson || null,
      movePreviewJson: request.movePreviewJson || null,
      submittedAt: request.submittedAt || null,
      reviewedByUserId: request.reviewedByUserId || null,
      reviewedAt: request.reviewedAt || null,
    }).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('change_request', result[0].cruuid, (result[0] as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] CR create:', e); }
    return result[0];
  }

  async updateChangeRequest(id: number, data: Partial<ChangeRequest>): Promise<ChangeRequest> {
    const db = await getDb();
    // Fetch existing for sync field logging
    const existingCR = await this.getChangeRequest(id);
    if (existingCR && (
      Object.prototype.hasOwnProperty.call(data, 'proposedChangesJson') ||
      Object.prototype.hasOwnProperty.call(data, 'targetType') ||
      Object.prototype.hasOwnProperty.call(data, 'targetId')
    )) {
      await this.validateReviewerChangeRequest(db, { ...existingCR, ...data });
    }
    const result = await db.update(changeRequest)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(changeRequest.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Change request ${id} not found`);
    }
    // Sync field logging — UPDATE
    if (existingCR) {
      try { await logFieldChanges('change_request', existingCR.cruuid, (existingCR as any).vesselId || null, existingCR, result[0], 'system'); } catch (e) { console.error('[FieldLogger] CR update:', e); }
    }
    return result[0];
  }

  private async validateReviewerChangeRequest(
    db: any,
    request: { targetType?: string | null; targetId?: string | null; proposedChangesJson?: unknown },
  ): Promise<void> {
    if (!Array.isArray(request.proposedChangesJson)) return;
    const changes = request.proposedChangesJson.filter(change =>
      typeof change?.field === 'string' && isOfficeReviewerField(change.field),
    );
    if (!changes.length) return;
    if (request.targetType !== 'job' || !request.targetId) {
      throw new ValidationError('Office Reviewer configuration must target a Job');
    }
    const job = (await db.select().from(jobs).where(and(
      or(eq(jobs.juuid, request.targetId), eq(jobs.id, request.targetId)),
      or(eq(jobs.isDeleted, false), isNull(jobs.isDeleted)),
    )).limit(1))[0];
    if (!job) throw new ValidationError('Office Reviewer target Job not found');
    for (const change of changes) {
      await this.validateJobReviewerSelection(db, change.newValue, job.officeReviewerRoleRuids);
    }
  }

  async updateChangeRequestTarget(id: number, targetType: string | null, targetId: string | null, snapshotBeforeJson: any): Promise<ChangeRequest> {
    return this.updateChangeRequest(id, { targetType, targetId, snapshotBeforeJson });
  }

  async updateChangeRequestProposed(id: number, proposedChangesJson: any, movePreviewJson?: any): Promise<ChangeRequest> {
    return this.updateChangeRequest(id, { proposedChangesJson, movePreviewJson });
  }

  async deleteChangeRequest(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(changeRequest).where(eq(changeRequest.id, id));
  }

  async submitChangeRequest(id: number, userId: string): Promise<ChangeRequest> {
    return this.updateChangeRequest(id, { 
      status: 'submitted', 
      submittedAt: new Date(), 
      requestedByUserId: userId 
    });
  }

  // ── Approval Step CRUD ───────────────────────────────────────────────────

  async getChangeRequestApprovalSteps(changeRequestId: number): Promise<ChangeRequestApproval[]> {
    const db = await getDb();
    return db.select().from(changeRequestApproval)
      .where(and(
        eq(changeRequestApproval.changeRequestId, changeRequestId),
        eq(changeRequestApproval.isDeleted, false)
      ))
      .orderBy(changeRequestApproval.approvalLevel);
  }

  // ── Approval-sync parent-vessel helpers ─────────────────────────────────
  // The BOTH_EDITABLE field-log gather is `WHERE vessel_id IN (...)` — a NULL
  // vessel_id log row is silently dropped and NEVER syncs (the historic
  // null-vessel trap). Every approval-step log below must stamp the PARENT's
  // vessel_id, resolved via these best-effort lookups.

  /** The change request's UUID for a local id — stamped on comments/attachments so sync can find the right parent. */
  private async crUuid(changeRequestId: number): Promise<string | null> {
    const db = await getDb();
    const r = await db.select({ u: changeRequest.cruuid }).from(changeRequest)
      .where(eq(changeRequest.id, changeRequestId)).limit(1);
    return r[0]?.u ?? null;
  }

  private async crVesselId(changeRequestId: number): Promise<string | null> {
    try {
      const db = await getDb();
      const r = await db.select({ v: changeRequest.vesselId }).from(changeRequest)
        .where(eq(changeRequest.id, changeRequestId)).limit(1);
      return r[0]?.v ?? null;
    } catch { return null; }
  }

  private async wopVesselId(postponementId: string): Promise<string | null> {
    try {
      const db = await getDb();
      const r = await db.select({ v: workOrderPostponements.vesselId }).from(workOrderPostponements)
        .where(eq(workOrderPostponements.id, postponementId)).limit(1);
      return r[0]?.v ?? null;
    } catch { return null; }
  }

  // resolve defects.vessel_id for a defect action (defect_actions.defect_id → defects.duuid)
  private async defVesselId(defectDuuid: string): Promise<string | null> {
    try {
      const db = await getDb();
      const r = await db.select({ v: defects.vesselId }).from(defects)
        .where(eq(defects.duuid, defectDuuid)).limit(1);
      return r[0]?.v ?? null;
    } catch { return null; }
  }

  async createChangeRequestApprovalStep(step: InsertChangeRequestApproval): Promise<ChangeRequestApproval> {
    const db = await getDb();
    const result = await db.insert(changeRequestApproval).values(step).returning();

    // Sync field logging — CR approval step INSERT (parent-resolved vessel_id)
    try {
      const vId = await this.crVesselId(result[0].changeRequestId);
      await logFieldChanges('change_request_approval', result[0].crauuid, vId, null, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] CRApproval create:', e); }

    return result[0];
  }

  async updateChangeRequestApprovalStep(id: number, data: Partial<ChangeRequestApproval>): Promise<ChangeRequestApproval> {
    const db = await getDb();

    // Fetch-before-update for sync field logging (diff old vs new)
    const existing = (await db.select().from(changeRequestApproval)
      .where(eq(changeRequestApproval.id, id)).limit(1))[0];

    const result = await db.update(changeRequestApproval)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(changeRequestApproval.id, id))
      .returning();
    if (!result[0]) throw new Error(`Approval step ${id} not found`);

    // Sync field logging — CR approval step UPDATE (parent-resolved vessel_id)
    try {
      const vId = await this.crVesselId(result[0].changeRequestId);
      await logFieldChanges('change_request_approval', result[0].crauuid, vId, existing ?? null, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] CRApproval update:', e); }

    return result[0];
  }

  // ── Internal: verify a user is an active approver for a given level ──────

  private async verifyApproverForLevel_internal(reviewerId: string, approvalLevel: string): Promise<boolean> {
    const db = await getDb();
    // AE-21: match on the normalized level (see @shared/approvals/level) so an imported
    // 'Level1' still authorises a 'Level 1' step; identity key = user_uuid (consistent with
    // the client gate and the pending-for-approver filter).
    const rows = await db.select({ level: mocApprovers.approverLevel }).from(mocApprovers)
      .where(and(
        eq(mocApprovers.isActive, 1),
        eq(mocApprovers.isDeleted, false),
        eq(mocApprovers.modulename, 'Technical'),
        eq(mocApprovers.userUuid, reviewerId)
      ));
    return rows.some(r => levelsMatch(r.level, approvalLevel));
  }

  // ── Internal: finalise a fully-approved CR (apply changes + mark approved) ──

  private async finaliseApprovedCR(id: number, existing: ChangeRequest, reviewerId: string, comment: string, overriddenChanges?: ApprovalFieldOverride[]): Promise<ChangeRequest> {
    return this.finaliseApprovedCRWithStep(id, existing, null, reviewerId, comment, new Date(), overriddenChanges);
  }

  // ── Internal: atomically mark the final approval step AND finalise the CR ──
  // stepId: if provided, marks that step as Approved inside the same transaction.

  private async finaliseApprovedCRWithStep(
    id: number,
    existing: ChangeRequest,
    stepId: number | null,
    reviewerId: string,
    comment: string,
    now: Date,
    overriddenChanges?: ApprovalFieldOverride[]
  ): Promise<ChangeRequest> {
    const db = await getDb();
    const newRevisionNumber = (existing.revisionNumber || 0) + 1;

    try {
      const result = await db.transaction(async (tx) => {
        // Mark the final approval step as Approved inside the same transaction
        if (stepId !== null) {
          // Fetch-before-update for sync field logging (diff old vs new, inside the tx)
          const oldStep = (await tx.select().from(changeRequestApproval)
            .where(eq(changeRequestApproval.id, stepId)).limit(1))[0];

          const updatedStep = (await tx.update(changeRequestApproval)
            .set({
              status: 'Approved',
              actionByUserId: reviewerId,
              actionAt: now,
              remarks: comment,
              updatedAt: now
            })
            .where(eq(changeRequestApproval.id, stepId))
            .returning())[0];

          // Sync field logging — final CR approval step (tx-scoped; parent CR is in scope
          // so its vesselId is used directly, no lookup). Best-effort: never blocks the tx.
          if (updatedStep) {
            try {
              await logFieldChanges('change_request_approval', updatedStep.crauuid,
                existing.vesselId ?? null, oldStep ?? null, updatedStep, reviewerId, tx);
            } catch (e) { console.error('[FieldLogger] CRApproval finalise:', e); }
          }
        }

        // Merge approver-edited values into a working copy of proposedChangesJson.
        // The original proposedChangesJson is NEVER written back to the DB — this
        // is purely an in-memory merge used only for this apply call and the audit entry.
        const originalProposedChanges: Array<any> = Array.isArray(existing.proposedChangesJson)
          ? [...(existing.proposedChangesJson as Array<any>)]
          : [];

        let effectiveProposedChanges = originalProposedChanges;

        // Accumulate overrides from all partial_approval entries already in revisionHistory
        // (recorded by non-final approvers who approved in earlier levels), then apply the
        // current (final) approver's overrides on top — later wins.
        const allPriorHistory: Array<any> = Array.isArray(existing.revisionHistory)
          ? (existing.revisionHistory as Array<any>)
          : [];
        const partialApprovals = allPriorHistory.filter((e: any) => e.type === 'partial_approval');

        // Map from field -> { approverNewValue, modifiedBy, modifiedAt }
        // Earlier levels go in first so that higher levels can override them.
        const accumulatedOverrideMap = new Map<string, { approverNewValue: string | string[]; modifiedBy: string; modifiedAt: string }>();
        for (const partial of partialApprovals) {
          for (const ov of (partial.overriddenFields || [])) {
            accumulatedOverrideMap.set(String(ov.field), {
              approverNewValue: normalizeApprovalOverride(String(ov.field), ov.approverNewValue),
              modifiedBy: String(ov.modifiedBy ?? partial.approvedBy ?? ''),
              modifiedAt: String(ov.modifiedAt ?? partial.approvedAt ?? now.toISOString())
            });
          }
        }
        // Final approver's overrides take precedence over all previous levels
        for (const ov of (overriddenChanges || [])) {
          accumulatedOverrideMap.set(ov.field, {
            approverNewValue: normalizeApprovalOverride(ov.field, ov.approverNewValue),
            modifiedBy: reviewerId,
            modifiedAt: now.toISOString()
          });
        }

        if (accumulatedOverrideMap.size > 0) {
          effectiveProposedChanges = originalProposedChanges.map((change: any) => {
            const fieldKey = change.field ?? change.columnName;
            if (fieldKey && accumulatedOverrideMap.has(String(fieldKey))) {
              return { ...change, newValue: accumulatedOverrideMap.get(String(fieldKey))!.approverNewValue };
            }
            return change;
          });
          console.log(`[CR_APPLY] Applied ${accumulatedOverrideMap.size} accumulated field override(s) before applying CR ${id} (${partialApprovals.length} prior level(s), ${overriddenChanges?.length ?? 0} final-level override(s))`);
        }

        // Apply the effective (possibly overridden) changes
        const existingWithOverrides: ChangeRequest = { ...existing, proposedChangesJson: effectiveProposedChanges };
        const appliedChangesResult = await this.applyApprovedChangesInTx(tx, existingWithOverrides);

        // Build overriddenFields for the audit trail — all accumulated overrides vs original values.
        // Records the last approver who touched each field and the timestamp of that edit.
        const overriddenFields: Array<{
          field: string;
          originalNewValue: any;
          approverNewValue: string | string[];
          modifiedBy: string;
          modifiedAt: string;
        }> = [];
        for (const [field, overrideData] of Array.from(accumulatedOverrideMap.entries())) {
          const original = originalProposedChanges.find(
            (c: any) => (c.field ?? c.columnName) === field
          );
          const originalNewValue = original?.newValue ?? null;
          if (!approvalValuesEqual(field, originalNewValue, overrideData.approverNewValue)) {
            overriddenFields.push({
              field,
              originalNewValue,
              approverNewValue: overrideData.approverNewValue,
              modifiedBy: overrideData.modifiedBy,
              modifiedAt: overrideData.modifiedAt
            });
          }
        }

        const revisionHistoryEntry: {
          revisionNumber: number;
          approvedBy: string;
          approvedAt: string;
          appliedChanges: any[];
          appliedStatus?: 'success' | 'failed' | 'pending';
          appliedAt?: string;
          appliedFieldCount?: number;
          appliedError?: string;
          comments?: string;
          overriddenFields?: Array<{ field: string; originalNewValue: any; approverNewValue: string | string[]; modifiedBy: string; modifiedAt: string }>;
        } = {
          revisionNumber: newRevisionNumber,
          approvedBy: reviewerId,
          approvedAt: now.toISOString(),
          appliedChanges: effectiveProposedChanges,
          appliedStatus: 'success' as const,
          appliedAt: now.toISOString(),
          appliedFieldCount: appliedChangesResult.appliedFieldCount,
          comments: comment,
          ...(overriddenFields.length > 0 ? { overriddenFields } : {})
        };
        const updatedHistory = [...(existing.revisionHistory || []), revisionHistoryEntry];

        const updateResult = await tx.update(changeRequest)
          .set({
            status: 'approved',
            reviewedByUserId: reviewerId,
            reviewedAt: now,
            revisionNumber: newRevisionNumber,
            revisionHistory: updatedHistory,
            updatedAt: now
          })
          .where(eq(changeRequest.id, id))
          .returning();

        if (!updateResult[0]) throw new Error('Failed to update change request status');
        return updateResult[0];
      });

      console.log(`[CR_APPLY] Successfully approved and applied CR ${id}`);
      try { await logFieldChanges('change_request', existing.cruuid, (existing as any).vesselId || null, existing, result, reviewerId || 'system'); } catch (e) { console.error('[FieldLogger] CR approve:', e); }
      return result;
    } catch (error: any) {
      console.error(`[CR_APPLY] Transaction failed for CR ${id}, all changes rolled back:`, error);
      // Preserve domain validation errors (e.g. rotational stamp rules) so the
      // API surfaces a 4xx with the real message instead of a generic 500.
      if (error?.statusCode) throw error;
      throw new Error(`Failed to approve change request: ${error.message}`);
    }
  }

  async approveChangeRequest(id: number, reviewerId: string, comment: string, role?: string, overriddenChanges?: ApprovalFieldOverride[]): Promise<ChangeRequest> {
    const existing = await this.getChangeRequest(id);
    if (!existing) throw new Error('Change request not found');
    if (overriddenChanges) {
      if (!Array.isArray(overriddenChanges)) throw new ValidationError('Invalid approval overrides');
      try {
        overriddenChanges = overriddenChanges.map(override => {
          if (!override || typeof override.field !== 'string') throw new Error('Invalid approval override field');
          return {
            field: override.field,
            approverNewValue: normalizeApprovalOverride(override.field, override.approverNewValue),
          };
        });
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : 'Invalid approval overrides');
      }
      const reviewerOverrides = overriddenChanges.filter(override => isOfficeReviewerField(override.field));
      if (reviewerOverrides.length) {
        const proposed = Array.isArray(existing.proposedChangesJson) ? existing.proposedChangesJson as any[] : [];
        for (const override of reviewerOverrides) {
          if (!proposed.some(change => change.field === override.field)) {
            throw new ValidationError('Office Reviewer override must match a proposed field');
          }
        }
        await this.validateReviewerChangeRequest(await getDb(), {
          ...existing,
          proposedChangesJson: reviewerOverrides.map(override => ({ field: override.field, newValue: override.approverNewValue })),
        });
      }
    }

    // Load approval steps for this CR. 25-Sep-2026: 'Superseded' rows (old Level 1/2 steps
    // replaced by the approval engine's final decision) are settled history, not gates.
    const steps = (await this.getChangeRequestApprovalSteps(id)).filter(s => s.status !== 'Superseded');
    const now = new Date();

    // No approval steps → legacy single-step approval (backward compat)
    if (steps.length === 0 || !steps.some(s => s.status === 'Pending')) {
      return this.finaliseApprovedCR(id, existing, reviewerId, comment, overriddenChanges);
    }

    // Find the current active step (lowest-level still Pending)
    const activeStep = steps.find(s => s.status === 'Pending');
    if (!activeStep) {
      throw new Error('No pending approval step found — this request may have already been fully approved');
    }

    // Sail Admin is always authorised to approve any level.
    // Other roles are checked against moc_approvers configuration.
    const isSailAdmin = role === 'Sail Admin';
    if (!isSailAdmin) {
      const isAuthorised = await this.verifyApproverForLevel(reviewerId, activeStep.approvalLevel);
      if (!isAuthorised) {
        throw new Error(`Not authorised to approve at ${activeStep.approvalLevel}`);
      }
    }

    // Check if any further steps are still Pending (excluding the active step)
    const remainingSteps = steps.filter(s => s.id !== activeStep.id && s.status === 'Pending');

    if (remainingSteps.length > 0) {
      // More steps remain — mark the active step approved non-atomically is fine here;
      // CR stays in 'submitted' state awaiting the next level.

      // Persist any field-level overrides from this non-final approver into revisionHistory
      // so they can be accumulated when the final approver triggers finalization.
      if (overriddenChanges && overriddenChanges.length > 0) {
        const originalProposed = Array.isArray(existing.proposedChangesJson)
          ? (existing.proposedChangesJson as Array<any>)
          : [];
        const partialEntry: Record<string, any> = {
          type: 'partial_approval',
          approvedBy: reviewerId,
          approvedAt: now.toISOString(),
          approvalLevel: activeStep.approvalLevel,
          comments: comment,
          overriddenFields: overriddenChanges.map(o => {
            const orig = originalProposed.find((c: any) => (c.field ?? c.columnName) === o.field);
            return {
              field: o.field,
              originalNewValue: orig?.newValue ?? null,
              approverNewValue: o.approverNewValue,
              modifiedBy: reviewerId,
              modifiedAt: now.toISOString()
            };
          })
        };
        const updatedHistory = [...((existing.revisionHistory as Array<any>) || []), partialEntry];
        await this.updateChangeRequest(id, { revisionHistory: updatedHistory as any });
        console.log(`[CR_WORKFLOW] CR ${id} — non-final approver ${reviewerId} overrode ${overriddenChanges.length} field(s) at ${activeStep.approvalLevel}, recorded in revisionHistory`);
      }

      await this.updateChangeRequestApprovalStep(activeStep.id, {
        status: 'Approved',
        actionByUserId: reviewerId,
        actionAt: now,
        remarks: comment
      });
      console.log(`[CR_WORKFLOW] CR ${id} — ${activeStep.approvalLevel} approved; awaiting ${remainingSteps.length} more level(s)`);
      return (await this.getChangeRequest(id))!;
    }

    // All steps approved — mark the final step AND finalise atomically in one transaction.
    console.log(`[CR_WORKFLOW] CR ${id} — all approval levels satisfied, finalising`);
    return this.finaliseApprovedCRWithStep(id, existing, activeStep.id, reviewerId, comment, now, overriddenChanges);
  }

  /**
   * Apply approved changes to the target PMS entity (non-transactional version)
   * Routes changes to the correct handler based on targetType
   * Note: For transactional safety, use applyApprovedChangesInTx instead
   */
  async applyApprovedChanges(changeRequest: ChangeRequest): Promise<{ appliedFieldCount: number }> {
    const db = await getDb();
    return this.applyApprovedChangesInTx(db, changeRequest);
  }

  /**
   * Apply approved changes within a transaction context
   * Routes changes to the correct handler based on targetType
   * All updates use the provided transaction for atomicity
   */
  private async applyApprovedChangesInTx(tx: any, changeRequest: ChangeRequest): Promise<{ appliedFieldCount: number }> {
    const { targetType, targetId, proposedChangesJson } = changeRequest;
    
    if (!targetType || !targetId) {
      console.log(`[CR_APPLY] No target specified for CR ${changeRequest.id}, skipping apply`);
      return { appliedFieldCount: 0 };
    }
    
    if (!proposedChangesJson || !Array.isArray(proposedChangesJson) || proposedChangesJson.length === 0) {
      console.log(`[CR_APPLY] No proposed changes for CR ${changeRequest.id}, skipping apply`);
      return { appliedFieldCount: 0 };
    }
    
    console.log(`[CR_APPLY] Applying ${proposedChangesJson.length} changes to ${targetType} ${targetId}`);
    
    // Build update object from proposed changes
    // Each change has structure: { id, field, oldValue, newValue, justification }
    // Handle both old-style nested field names (e.g., "componentInfo.serialNo") 
    // and new direct column names (e.g., "serialNo")
    const updateData: Record<string, any> = {};
    for (const change of proposedChangesJson as Array<{ field: string; newValue: any }>) {
      if (change.field && change.newValue !== undefined) {
        // Extract the actual column name from the field path
        // e.g., "componentInfo.serialNo" -> "serialNo"
        // e.g., "partName" -> "partName"
        const fieldPath = change.field;
        let columnName = fieldPath;
        
        // If field path contains a dot, extract the last segment as the column name
        if (fieldPath.includes('.')) {
          const segments = fieldPath.split('.');
          columnName = segments[segments.length - 1];
          console.log(`[CR_APPLY] Translated nested field "${fieldPath}" -> "${columnName}"`);
        }
        
        updateData[columnName] = change.newValue;
      }
    }
    
    if (Object.keys(updateData).length === 0) {
      console.log(`[CR_APPLY] No valid field updates extracted for CR ${changeRequest.id}`);
      return { appliedFieldCount: 0 };
    }
    
    // Route to appropriate update handler based on target type
    switch (targetType) {
      case 'component':
        await this.applyComponentChangesInTx(tx, targetId, updateData);
        break;
      case 'job':
        await this.applyJobChangesInTx(tx, targetId, updateData);
        break;
      case 'work_order':
        await this.applyWorkOrderChangesInTx(tx, targetId, updateData);
        break;
      case 'spare':
        await this.applySpareChangesInTx(tx, targetId, updateData);
        break;
      case 'store':
        await this.applyStoreChangesInTx(tx, targetId, updateData);
        break;
      default:
        console.warn(`[CR_APPLY] Unknown target type: ${targetType}`);
        throw new Error(`Unknown target type: ${targetType}`);
    }
    
    console.log(`[CR_APPLY] Successfully applied ${Object.keys(updateData).length} field changes to ${targetType} ${targetId}`);
    return { appliedFieldCount: Object.keys(updateData).length };
  }

  /**
   * Apply changes to a Component record within a transaction
   */
  private async applyComponentChangesInTx(tx: any, componentId: string, updateData: Record<string, any>): Promise<void> {
    // Verify component exists using dual-lookup (UUID or legacy ID)
    const existing = await tx.select().from(components).where(
      or(eq(components.cuuid, componentId), eq(components.id, componentId))
    );
    if (!existing[0]) {
      throw new Error(`Component ${componentId} not found`);
    }
    const beforeState = existing[0];
    const resolvedCuuid = beforeState.cuuid;

    // Filter out fields that shouldn't be updated directly
    const safeUpdateData = { ...updateData };
    delete safeUpdateData.id;
    delete safeUpdateData.createdAt;
    delete safeUpdateData.vesselId;

    if (Object.keys(safeUpdateData).length === 0) {
      console.log(`[CR_APPLY] Component ${componentId}: No valid fields to update`);
      return;
    }

    // Rotational Item rules (Task #356): CR approval must enforce the same stamp
    // rules as normal component saves. Normalize Yes/No strings and validate here
    // (throw → whole approval rolls back); registry sync happens after the update.
    let rotationalTouched = false;
    if ('rotationalItem' in safeUpdateData || 'currentStamp' in safeUpdateData) {
      rotationalTouched = true;
      const rotSvc = await import('./modules/rotational-items/services/rotationalItemService');
      const rawFlag = safeUpdateData.rotationalItem;
      const effectiveRotational = rawFlag !== undefined
        ? (rawFlag === true || rawFlag === 'Yes' || rawFlag === 'yes' || rawFlag === 'true')
        : beforeState.rotationalItem === true;
      if ('rotationalItem' in safeUpdateData) safeUpdateData.rotationalItem = effectiveRotational;
      let effectiveStamp = 'currentStamp' in safeUpdateData ? safeUpdateData.currentStamp : beforeState.currentStamp;
      effectiveStamp = typeof effectiveStamp === 'string' && effectiveStamp.trim() !== '' ? effectiveStamp.trim() : null;
      if (!effectiveRotational) {
        effectiveStamp = null;
      } else if (!effectiveStamp) {
        const { ValidationError } = await import('./modules/shared/errors');
        throw new ValidationError('Stamp is mandatory when Rotational Item is Yes');
      } else if (beforeState.vesselId) {
        // Strict master-first (Task #366): stamp must exist in the Rotation Item Master;
        // installed-on link is derived via components.current_stamp (no back-pointer).
        const clash = await rotSvc.getByStamp(beforeState.vesselId, effectiveStamp);
        const { ValidationError } = await import('./modules/shared/errors');
        if (!clash) {
          throw new ValidationError(`Stamp "${effectiveStamp}" not found in Rotation Item Master. Create it first under PMS → Admin → Master Data → Rotation Item Master List (or bulk import).`);
        }
        if (clash.status === 'Retired') {
          throw new ValidationError(`Stamp "${effectiveStamp}" is retired and cannot be fitted to a component.`);
        }
        if (clash.status === 'Installed') {
          const holder = await rotSvc.getComponentHoldingStamp(beforeState.vesselId, effectiveStamp);
          if (holder && holder.cuuid !== resolvedCuuid) {
            throw new ValidationError(`Stamp "${effectiveStamp}" is already installed on another component on this vessel. Stamps must be unique.`);
          }
        }
      }
      safeUpdateData.currentStamp = effectiveStamp;
    }

    // Log before values for each field being updated
    console.log(`[CR_APPLY] Component ${componentId} (resolved cuuid: ${resolvedCuuid}) BEFORE update:`);
    for (const field of Object.keys(safeUpdateData)) {
      console.log(`  - ${field}: "${beforeState[field]}" -> "${safeUpdateData[field]}"`);
    }

    const result = await tx.update(components)
      .set({ ...safeUpdateData, updatedAt: new Date() })
      .where(eq(components.cuuid, resolvedCuuid))
      .returning();
    
    if (!result[0]) {
      throw new Error(`Failed to update component ${componentId} - no rows returned`);
    }
    
    // Verify the update by comparing returned values
    const afterState = result[0];

    // Rotational registry sync after an approved CR touched the two fields.
    // Delegates to the shared componentService state machine (create/rename/
    // detach/relink of spare stamps) — single source of truth with normal saves.
    // Runs on a separate connection: if the outer approval tx still fails after this
    // point, the next component save re-syncs the registry (sync is idempotent).
    if (rotationalTouched) {
      const { syncRotationalRegistry } = await import('./modules/components/services/componentService');
      await syncRotationalRegistry(beforeState, afterState);
    }

    console.log(`[CR_APPLY] Component ${componentId} AFTER update:`);
    for (const field of Object.keys(safeUpdateData)) {
      const applied = afterState[field];
      const expected = safeUpdateData[field];
      const success = String(applied) === String(expected);
      console.log(`  - ${field}: "${applied}" (${success ? 'OK' : 'MISMATCH - expected: ' + expected})`);
      if (!success) {
        console.warn(`[CR_APPLY] WARNING: Field ${field} was not updated correctly`);
      }
    }
    // Phase 0 / P0.3a (defect D2): sync field logging — tx-JOINED, symmetric with the
    // work_orders / spares / stores applies. `components` is a ONE_WAY_SHORE_TO_SHIP row table,
    // so shore→ship transport still happens via updated_at; the log is the audit/field-level
    // record the other three applies already write (and what the engine's §2a callback
    // contract expects). Throwing on log failure is intentional (apply-without-log not allowed).
    await logFieldChanges('components', resolvedCuuid, beforeState.vesselId || null, beforeState, afterState, 'system', tx);
  }

  /**
   * Apply changes to a Job record within a transaction
   */
  private async applyJobChangesInTx(tx: any, jobId: string, updateData: Record<string, any>): Promise<void> {
    // Verify job exists using dual-lookup (UUID or legacy ID)
    const existing = await tx.select().from(jobs).where(
      or(eq(jobs.juuid, jobId), eq(jobs.id, jobId))
    );
    if (!existing[0]) {
      throw new Error(`Job ${jobId} not found`);
    }
    const beforeState = existing[0];
    const resolvedJuuid = beforeState.juuid;

    // Filter out fields that shouldn't be updated directly
    const safeUpdateData = { ...updateData };
    delete safeUpdateData.id;
    delete safeUpdateData.createdAt;
    delete safeUpdateData.vesselId;
    delete safeUpdateData.level2ReviewerRankId;
    if (Object.prototype.hasOwnProperty.call(safeUpdateData, 'officeReviewerRoleRuids')) {
      safeUpdateData.officeReviewerRoleRuids = await this.validateJobReviewerSelection(
        tx, safeUpdateData.officeReviewerRoleRuids, beforeState.officeReviewerRoleRuids,
      );
      // Same rule as updateJob: a real change of the roles retires the legacy "Reviewer Rank".
      if (!sameOfficeReviewerRoles(beforeState.officeReviewerRoleRuids, safeUpdateData.officeReviewerRoleRuids)) {
        safeUpdateData.level2ReviewerRankId = null;
      }
    }

    // Legacy field translations for jobs - UI uses different field names than schema
    // woTitle -> jobTitle (UI uses woTitle for display, schema uses jobTitle)
    if ('woTitle' in safeUpdateData) {
      console.log(`[CR_APPLY] Job field translation: woTitle -> jobTitle`);
      safeUpdateData.jobTitle = safeUpdateData.woTitle;
      delete safeUpdateData.woTitle;
    }

    // taskType -> maintenanceType (UI uses taskType, schema uses maintenanceType)
    if ('taskType' in safeUpdateData) {
      console.log(`[CR_APPLY] Job field translation: taskType -> maintenanceType`);
      safeUpdateData.maintenanceType = safeUpdateData.taskType;
      delete safeUpdateData.taskType;
    }

    // woTemplateCode -> jobNo (UI uses woTemplateCode, schema column is jobNo)
    if ('woTemplateCode' in safeUpdateData) {
      console.log(`[CR_APPLY] Job field translation: woTemplateCode -> jobNo`);
      safeUpdateData.jobNo = safeUpdateData.woTemplateCode;
      delete safeUpdateData.woTemplateCode;
    }

    // Reject blank jobNo values if jobNo is being changed via CR approval
    if ('jobNo' in safeUpdateData) {
      const trimmed = (safeUpdateData.jobNo || '').trim();
      if (!trimmed) {
        throw new Error('Job code cannot be blank. Please provide a valid job code.');
      }
      safeUpdateData.jobNo = trimmed;
    }

    // Component-scoped duplicate check for jobNo changes via CR approval
    // Covers both legacy direct assignment and many-to-many job-component links
    if ('jobNo' in safeUpdateData && safeUpdateData.jobNo !== beforeState.jobNo) {
      const vesselId = beforeState.vesselId;
      // Collect all component IDs this job is linked to
      const links = await tx.select({ componentId: jobComponentLinks.componentId })
        .from(jobComponentLinks)
        .where(eq(jobComponentLinks.jobId, resolvedJuuid));
      const componentIds = Array.from(
        new Set<string>([
          ...links.map((l: any) => l.componentId as string),
          ...(beforeState.componentId ? [beforeState.componentId as string] : [])
        ])
      );

      for (const compId of componentIds) {
        // Check direct-assignment siblings
        const direct = await tx.select({ juuid: jobs.juuid }).from(jobs)
          .where(and(
            eq(jobs.vesselId, vesselId),
            eq(jobs.componentId, compId),
            eq(jobs.jobNo, safeUpdateData.jobNo)
          ));
        if (direct.find((j: any) => j.juuid !== resolvedJuuid)) {
          throw new Error(`Job code "${safeUpdateData.jobNo}" is already used by another job on this component. Please choose a different code.`);
        }
        // Check many-to-many linked siblings
        const siblingLinks = await tx.select({ jobId: jobComponentLinks.jobId })
          .from(jobComponentLinks)
          .where(eq(jobComponentLinks.componentId, compId));
        for (const sl of siblingLinks) {
          if (sl.jobId === resolvedJuuid) continue;
          const linked = await tx.select({ jobNo: jobs.jobNo }).from(jobs)
            .where(eq(jobs.juuid, sl.jobId));
          if (linked[0]?.jobNo === safeUpdateData.jobNo) {
            throw new Error(`Job code "${safeUpdateData.jobNo}" is already used by another job on this component. Please choose a different code.`);
          }
        }
      }
      console.log(`[CR_APPLY] Job ${resolvedJuuid}: jobNo duplicate check passed for "${safeUpdateData.jobNo}"`);
    }

    // Remove any fields that don't exist in the jobs table schema
    const invalidFields = ['componentName', 'componentCode', 'nextDueReading'];
    for (const field of invalidFields) {
      if (field in safeUpdateData) {
        console.log(`[CR_APPLY] Removing invalid job field: ${field}`);
        delete safeUpdateData[field];
      }
    }

    if (Object.keys(safeUpdateData).length === 0) {
      console.log(`[CR_APPLY] Job ${jobId}: No valid fields to update`);
      return;
    }

    // Log before values for each field being updated
    console.log(`[CR_APPLY] Job ${jobId} (resolved juuid: ${resolvedJuuid}) BEFORE update:`);
    for (const field of Object.keys(safeUpdateData)) {
      console.log(`  - ${field}: "${beforeState[field]}" -> "${safeUpdateData[field]}"`);
    }

    const result = await tx.update(jobs)
      .set({ ...safeUpdateData, updatedAt: new Date() })
      .where(eq(jobs.juuid, resolvedJuuid))
      .returning();
    
    if (!result[0]) {
      throw new Error(`Failed to update job ${jobId} - no rows returned`);
    }
    
    // Verify the update by comparing returned values
    const afterState = result[0];
    console.log(`[CR_APPLY] Job ${jobId} AFTER update:`);
    for (const field of Object.keys(safeUpdateData)) {
      const applied = afterState[field];
      const expected = safeUpdateData[field];
      const success = String(applied) === String(expected);
      console.log(`  - ${field}: "${applied}" (${success ? 'OK' : 'MISMATCH - expected: ' + expected})`);
    }
    // Phase 0 / P0.3a (defect D2): sync field logging — tx-JOINED, symmetric with the
    // work_orders / spares / stores applies (see applyComponentChangesInTx for the rationale).
    await logFieldChanges('jobs', resolvedJuuid, beforeState.vesselId || null, beforeState, afterState, 'system', tx);
  }

  /**
   * Apply changes to a Work Order record within a transaction
   */
  private async applyWorkOrderChangesInTx(tx: any, workOrderId: string, updateData: Record<string, any>): Promise<void> {
    // Verify work order exists using dual-lookup (UUID or legacy ID)
    const existing = await tx.select().from(workOrders).where(
      or(eq(workOrders.wouuid, workOrderId), eq(workOrders.id, workOrderId))
    );
    if (!existing[0]) {
      throw new Error(`Work Order ${workOrderId} not found`);
    }
    const beforeState = existing[0];
    const resolvedWouuid = beforeState.wouuid;

    // Filter out fields that shouldn't be updated directly
    const safeUpdateData = withoutWorkOrderObservation(updateData);
    delete safeUpdateData.id;
    delete safeUpdateData.createdAt;
    delete safeUpdateData.vesselId;
    delete safeUpdateData.status; // Status changes should go through dedicated workflow

    if (Object.keys(safeUpdateData).length === 0) {
      console.log(`[CR_APPLY] Work Order ${workOrderId}: No valid fields to update`);
      return;
    }

    // Log before values for each field being updated
    console.log(`[CR_APPLY] Work Order ${workOrderId} (resolved wouuid: ${resolvedWouuid}) BEFORE update:`);
    for (const field of Object.keys(safeUpdateData)) {
      console.log(`  - ${field}: "${beforeState[field]}" -> "${safeUpdateData[field]}"`);
    }

    const result = await tx.update(workOrders)
      .set({ ...safeUpdateData, updatedAt: new Date() })
      .where(eq(workOrders.wouuid, resolvedWouuid))
      .returning();
    
    if (!result[0]) {
      throw new Error(`Failed to update work order ${workOrderId} - no rows returned`);
    }
    
    // Verify the update by comparing returned values
    const afterState = result[0];
    console.log(`[CR_APPLY] Work Order ${workOrderId} AFTER update:`);
    for (const field of Object.keys(safeUpdateData)) {
      const applied = afterState[field];
      const expected = safeUpdateData[field];
      const success = String(applied) === String(expected);
      console.log(`  - ${field}: "${applied}" (${success ? 'OK' : 'MISMATCH - expected: ' + expected})`);
    }
    // Sync field logging — tx-JOINED (plan §9.5, pulled forward): the log commits or rolls back
    // WITH the CR apply. Previously the log was written on the GLOBAL pool while this tx was
    // still open — a CR-finalize ROLLBACK left a phantom field log for changes that never
    // applied, which would sync a false value to the other side. Throwing on log failure is
    // intentional here: apply-without-log is not allowed (atomicity contract).
    await logFieldChanges('work_orders', resolvedWouuid, beforeState.vesselId || null, beforeState, afterState, 'system', tx);
  }

  /**
   * Apply changes to a Spare record within a transaction
   */
  private async applySpareChangesInTx(tx: any, spareId: string, updateData: Record<string, any>): Promise<void> {
    // Verify spare exists using dual-lookup (UUID or legacy integer ID)
    const numId = Number(spareId);
    const existing = await tx.select().from(spares).where(
      or(eq(spares.suuid, spareId), ...(Number.isInteger(numId) && numId > 0 ? [eq(spares.id, numId)] : []))
    );
    if (!existing[0]) {
      throw new Error(`Spare ${spareId} not found`);
    }
    const beforeState = existing[0];
    const resolvedSuuid = beforeState.suuid;

    // Filter out fields that shouldn't be updated directly
    const safeUpdateData = { ...updateData };
    delete safeUpdateData.id;
    delete safeUpdateData.createdAt;
    delete safeUpdateData.vesselId;

    // Handle ROB-related fields through proper methods if present
    const robFields = ['rob', 'robLocationA', 'robLocationB'];
    const hasRobChanges = robFields.some(f => f in safeUpdateData);

    if (hasRobChanges) {
      console.log(`[CR_APPLY] Spare ${spareId} has ROB changes - these require dedicated adjustment methods`);
      robFields.forEach(f => delete safeUpdateData[f]);
    }

    if (Object.keys(safeUpdateData).length === 0) {
      console.log(`[CR_APPLY] Spare ${spareId}: No valid fields to update`);
      return;
    }

    // Log before values for each field being updated
    console.log(`[CR_APPLY] Spare ${spareId} (resolved suuid: ${resolvedSuuid}) BEFORE update:`);
    for (const field of Object.keys(safeUpdateData)) {
      console.log(`  - ${field}: "${beforeState[field]}" -> "${safeUpdateData[field]}"`);
    }

    const result = await tx.update(spares)
      .set({ ...safeUpdateData, updatedAt: new Date() })
      .where(eq(spares.suuid, resolvedSuuid))
      .returning();
    
    if (!result[0]) {
      throw new Error(`Failed to update spare ${spareId} - no rows returned`);
    }
    
    // Verify the update
    const afterState = result[0];
    console.log(`[CR_APPLY] Spare ${spareId} AFTER update:`);
    for (const field of Object.keys(safeUpdateData)) {
      const applied = afterState[field];
      const expected = safeUpdateData[field];
      const success = String(applied) === String(expected);
      console.log(`  - ${field}: "${applied}" (${success ? 'OK' : 'MISMATCH - expected: ' + expected})`);
    }
    // Sync field logging — spare entity changes applied by CR approval (best-effort)
    // Tx-joined logging (see applyWorkOrderChangesInTx comment — phantom-log-on-rollback fix).
    await logFieldChanges('spares', resolvedSuuid, beforeState.vesselId || null, beforeState, afterState, 'system', tx);
  }

  /**
   * Apply changes to a Store Item record within a transaction
   */
  private async applyStoreChangesInTx(tx: any, storeId: string, updateData: Record<string, any>): Promise<void> {
    // Verify store item exists using dual-lookup (UUID or legacy integer ID)
    const numId = Number(storeId);
    const existing = await tx.select().from(storesItems).where(
      or(eq(storesItems.stuuid, storeId), ...(Number.isInteger(numId) && numId > 0 ? [eq(storesItems.id, numId)] : []))
    );
    if (!existing[0]) {
      throw new Error(`Store item ${storeId} not found`);
    }
    const beforeState = existing[0];
    const resolvedStuuid = beforeState.stuuid;

    // Filter out fields that shouldn't be updated directly
    const safeUpdateData = { ...updateData };
    delete safeUpdateData.id;
    delete safeUpdateData.createdAt;
    delete safeUpdateData.vesselId;

    // Handle ROB-related fields through proper methods if present
    const robFields = ['rob', 'robLocationA', 'robLocationB'];
    const hasRobChanges = robFields.some(f => f in safeUpdateData);

    if (hasRobChanges) {
      console.log(`[CR_APPLY] Store ${storeId} has ROB changes - these require dedicated adjustment methods`);
      robFields.forEach(f => delete safeUpdateData[f]);
    }

    if (Object.keys(safeUpdateData).length === 0) {
      console.log(`[CR_APPLY] Store ${storeId}: No valid fields to update`);
      return;
    }

    // Log before values for each field being updated
    console.log(`[CR_APPLY] Store ${storeId} (resolved stuuid: ${resolvedStuuid}) BEFORE update:`);
    for (const field of Object.keys(safeUpdateData)) {
      console.log(`  - ${field}: "${beforeState[field]}" -> "${safeUpdateData[field]}"`);
    }

    const result = await tx.update(storesItems)
      .set({ ...safeUpdateData, updatedAt: new Date() })
      .where(eq(storesItems.stuuid, resolvedStuuid))
      .returning();
    
    if (!result[0]) {
      throw new Error(`Failed to update store item ${storeId} - no rows returned`);
    }
    
    // Verify the update
    const afterState = result[0];
    console.log(`[CR_APPLY] Store ${storeId} AFTER update:`);
    for (const field of Object.keys(safeUpdateData)) {
      const applied = afterState[field];
      const expected = safeUpdateData[field];
      const success = String(applied) === String(expected);
      console.log(`  - ${field}: "${applied}" (${success ? 'OK' : 'MISMATCH - expected: ' + expected})`);
    }
    // Sync field logging — store entity changes applied by CR approval (best-effort)
    // Tx-joined logging (see applyWorkOrderChangesInTx comment — phantom-log-on-rollback fix).
    await logFieldChanges('stores_items', resolvedStuuid, beforeState.vesselId || null, beforeState, afterState, 'system', tx);
  }

  async rejectChangeRequest(id: number, reviewerId: string, comment: string, role?: string): Promise<ChangeRequest> {
    const existing = await this.getChangeRequest(id);
    const now = new Date();

    // Load approval steps (25-Sep-2026: Superseded rows are settled history, not gates)
    const steps = (await this.getChangeRequestApprovalSteps(id)).filter(s => s.status !== 'Superseded');

    if (steps.some(s => s.status === 'Pending')) {
      // Level-aware rejection
      const activeStep = steps.find(s => s.status === 'Pending');
      if (!activeStep) {
        throw new Error('No pending approval step found');
      }

      // Sail Admin is always authorised to reject any level.
      // Other roles are checked against moc_approvers configuration.
      const isSailAdmin = role === 'Sail Admin';
      if (!isSailAdmin) {
        const isAuthorised = await this.verifyApproverForLevel(reviewerId, activeStep.approvalLevel);
        if (!isAuthorised) {
          throw new Error(`Not authorised to reject at ${activeStep.approvalLevel}`);
        }
      }

      // Mark active step Rejected
      await this.updateChangeRequestApprovalStep(activeStep.id, {
        status: 'Rejected',
        actionByUserId: reviewerId,
        actionAt: now,
        remarks: comment
      });

      // Mark all remaining Pending steps Rejected
      const remainingPending = steps.filter(s => s.id !== activeStep.id && s.status === 'Pending');
      for (const step of remainingPending) {
        await this.updateChangeRequestApprovalStep(step.id, { status: 'Rejected' });
      }
    }

    const updated = await this.updateChangeRequest(id, {
      status: 'rejected',
      reviewedByUserId: reviewerId,
      reviewedAt: now,
    });

    // Audit log entry
    try {
      await this.createAuditLog({
        entityType: 'change_request',
        entityId: existing?.cruuid || String(id),
        actionType: 'reject',
        userId: reviewerId,
        source: 'web_ui',
        vesselCode: existing?.vesselId ?? null,
        componentCode: null,
        fieldName: null,
        oldValue: null,
        newValue: null,
        payload: {
          changeRequestId: id,
          rejectedAt: now.toISOString(),
          rejectionComments: comment ?? null,
        },
      });
    } catch (auditError) {
      console.error('Failed to create audit log entry for change request rejection:', auditError);
    }

    return updated;
  }

  async returnChangeRequest(id: number, reviewerId: string, comment: string): Promise<ChangeRequest> {
    return this.updateChangeRequest(id, { 
      status: 'returned', 
      reviewedByUserId: reviewerId, 
      reviewedAt: new Date() 
    });
  }

  // ============= MODULE 12: CHANGE REQUEST ATTACHMENTS =============

  async getChangeRequestAttachments(changeRequestId: number): Promise<ChangeRequestAttachment[]> {
    const db = await getDb();
    return await db.select().from(changeRequestAttachment)
      .where(eq(changeRequestAttachment.changeRequestId, changeRequestId));
  }

  async createChangeRequestAttachment(attachment: InsertChangeRequestAttachment): Promise<ChangeRequestAttachment> {
    const db = await getDb();
    const changeRequestUuid = attachment.changeRequestUuid ?? await this.crUuid(attachment.changeRequestId);
    const result = await db.insert(changeRequestAttachment).values({ ...attachment, changeRequestUuid }).returning();
    const created = result[0];
    // Sync field logging — INSERT (parent-resolved vessel_id via change_request)
    try {
      const vId = await this.crVesselId(created.changeRequestId);
      await logFieldChanges('change_request_attachment', created.crauuid, vId, null, created, 'system');
    } catch (e) { console.error('[FieldLogger] CRAttach create:', e); }
    // Queue binary file for sync if stored locally (not base64 data URIs or external URLs)
    if (created.url && (created.url.startsWith('local://') || created.url.startsWith('.private/'))) {
      try { await FileSyncProcessor.queueFileForSync('change_request_attachment', created.crauuid, created.url, created.filename, null, null); } catch (e) { console.error('[FileSyncQueue] CRAttach:', e); }
    }
    return created;
  }

  // ============= MODULE 12: CHANGE REQUEST COMMENTS =============

  async getChangeRequestComments(changeRequestId: number): Promise<ChangeRequestComment[]> {
    const db = await getDb();
    return await db.select().from(changeRequestComment)
      .where(eq(changeRequestComment.changeRequestId, changeRequestId))
      .orderBy(asc(changeRequestComment.createdAt));
  }

  async createChangeRequestComment(comment: InsertChangeRequestComment): Promise<ChangeRequestComment> {
    const db = await getDb();
    const changeRequestUuid = comment.changeRequestUuid ?? await this.crUuid(comment.changeRequestId);
    const result = await db.insert(changeRequestComment).values({ ...comment, changeRequestUuid }).returning();
    // Sync field logging — INSERT (parent-resolved vessel_id via change_request)
    try {
      const vId = await this.crVesselId(result[0].changeRequestId);
      await logFieldChanges('change_request_comment', result[0].crcuuid, vId, null, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] CRComment create:', e); }
    return result[0];
  }

  // ============= MODULE 13: IHM ITEMS =============

  async getIhmItem(id: string, type: 'component' | 'spare'): Promise<IhmItem | undefined> {
    const db = await getDb();
    let result: IhmItem[];
    
    if (type === 'component') {
      result = await db.select().from(ihmItems).where(eq(ihmItems.componentId, id));
    } else {
      result = await db.select().from(ihmItems).where(eq(ihmItems.spareId, id));
    }
    
    return result[0];
  }

  async getIhmItems(vesselId?: string): Promise<IhmItem[]> {
    const db = await getDb();
    if (vesselId) {
      return await db.select().from(ihmItems).where(eq(ihmItems.vesselId, vesselId));
    }
    return await db.select().from(ihmItems);
  }

  async upsertIhmItem(item: InsertIhmItem): Promise<IhmItem> {
    const db = await getDb();
    
    // Check if item exists
    let existing: IhmItem | undefined;
    if (item.componentId) {
      const results = await db.select().from(ihmItems).where(eq(ihmItems.componentId, item.componentId));
      existing = results[0];
    } else if (item.spareId) {
      const results = await db.select().from(ihmItems).where(eq(ihmItems.spareId, item.spareId));
      existing = results[0];
    }
    
    if (existing) {
      // Update existing item
      const result = await db.update(ihmItems)
        .set({ ...item, updatedAt: new Date() })
        .where(eq(ihmItems.id, existing.id))
        .returning();
      // Sync field logging — UPDATE
      try { await logFieldChanges('ihm_items', String(existing.id), (existing as any).vesselId || null, existing, result[0], 'system'); } catch (e) { console.error('[FieldLogger] ihm update:', e); }
      return result[0];
    } else {
      // Insert new item
      const result = await db.insert(ihmItems).values(item).returning();
      // Sync field logging — INSERT
      try { await logFieldChanges('ihm_items', String(result[0].id), (result[0] as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] ihm create:', e); }
      return result[0];
    }
  }

  async deleteIhmItem(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(ihmItems).where(eq(ihmItems.id, id));
  }

  // ============= MODULE 13: IHM MAINTENANCE LOG =============

  async getIhmMaintenanceLog(filters: { vesselId?: string; componentId?: string; spareId?: string; workOrderId?: string }): Promise<IhmMaintenanceLog[]> {
    const db = await getDb();
    let conditions: any[] = [];
    
    if (filters.vesselId) {
      conditions.push(eq(ihmMaintenanceLog.vesselId, filters.vesselId));
    }
    if (filters.componentId) {
      conditions.push(eq(ihmMaintenanceLog.targetComponent, filters.componentId));
    }
    if (filters.spareId) {
      conditions.push(eq(ihmMaintenanceLog.targetSpare, filters.spareId));
    }
    if (filters.workOrderId) {
      conditions.push(eq(ihmMaintenanceLog.workOrderId, filters.workOrderId));
    }
    
    if (conditions.length > 0) {
      return await db.select().from(ihmMaintenanceLog)
        .where(and(...conditions))
        .orderBy(desc(ihmMaintenanceLog.createdAt));
    }
    return await db.select().from(ihmMaintenanceLog).orderBy(desc(ihmMaintenanceLog.createdAt));
  }

  async createIhmMaintenanceLogEntry(entry: InsertIhmMaintenanceLog): Promise<IhmMaintenanceLog> {
    const db = await getDb();
    const result = await db.insert(ihmMaintenanceLog).values(entry).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('ihm_maintenance_log', String(result[0].id), (result[0] as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] ihmLog create:', e); }
    return result[0];
  }

  async getIhmStatusReport(vesselId: string, vesselIds?: string[]): Promise<IhmItem[]> {
    const db = await getDb();
    if (vesselIds && vesselIds.length > 0) {
      return await db.select().from(ihmItems).where(inArray(ihmItems.vesselId, vesselIds));
    }
    if (!vesselId || vesselId === 'all') {
      return await db.select().from(ihmItems);
    }
    return await db.select().from(ihmItems).where(eq(ihmItems.vesselId, vesselId));
  }

  // ============= MODULE 14: FLEET VESSEL MAPPING =============

  async getFleetVesselMappings(fleetEquipmentCode?: string): Promise<FleetVesselMapping[]> {
    const db = await getDb();
    if (fleetEquipmentCode) {
      return await db.select().from(fleetVesselMapping)
        .where(and(
          eq(fleetVesselMapping.fleetEquipmentCode, fleetEquipmentCode),
          eq(fleetVesselMapping.isActive, true)
        ));
    }
    return await db.select().from(fleetVesselMapping)
      .where(eq(fleetVesselMapping.isActive, true));
  }

  async getFleetVesselMappingsByVessel(vesselCode: string): Promise<FleetVesselMapping[]> {
    const db = await getDb();
    return await db.select().from(fleetVesselMapping)
      .where(and(
        eq(fleetVesselMapping.vesselCode, vesselCode),
        eq(fleetVesselMapping.isActive, true)
      ));
  }

  async createFleetVesselMappingRecord(mapping: InsertFleetVesselMapping): Promise<FleetVesselMapping> {
    const db = await getDb();
    const result = await db.insert(fleetVesselMapping).values({
      fleetEquipmentCode: mapping.fleetEquipmentCode,
      vesselCode: mapping.vesselCode,
      vesselName: mapping.vesselName ?? null,
      mappedBy: mapping.mappedBy,
      isActive: mapping.isActive ?? true,
    }).returning();
    return result[0];
  }

  async removeFleetVesselMappingRecord(fleetEquipmentCode: string, vesselCode: string): Promise<void> {
    const db = await getDb();
    await db.update(fleetVesselMapping)
      .set({ isActive: false })
      .where(and(
        eq(fleetVesselMapping.fleetEquipmentCode, fleetEquipmentCode),
        eq(fleetVesselMapping.vesselCode, vesselCode)
      ));
  }

  // ============= MODULE 14: FLEET COMPONENT MAPPING =============

  async getFleetComponentMappings(fleetEquipmentCode: string): Promise<FleetComponentMapping[]> {
    const db = await getDb();
    return await db.select().from(fleetComponentMapping)
      .where(and(
        eq(fleetComponentMapping.fleetEquipmentCode, fleetEquipmentCode),
        eq(fleetComponentMapping.isActive, true)
      ));
  }

  async getFleetComponentMappingsByVessel(vesselCode: string): Promise<FleetComponentMapping[]> {
    const db = await getDb();
    return await db.select().from(fleetComponentMapping)
      .where(and(
        eq(fleetComponentMapping.vesselCode, vesselCode),
        eq(fleetComponentMapping.isActive, true)
      ));
  }

  async createFleetComponentMappingRecord(mapping: InsertFleetComponentMapping): Promise<FleetComponentMapping> {
    const db = await getDb();
    const result = await db.insert(fleetComponentMapping).values({
      fleetEquipmentCode: mapping.fleetEquipmentCode,
      vesselCode: mapping.vesselCode,
      componentCode: mapping.componentCode,
      componentId: mapping.componentId ?? null,
      componentName: mapping.componentName ?? null,
      mappedBy: mapping.mappedBy,
      isActive: mapping.isActive ?? true,
    }).returning();
    return result[0];
  }

  async removeFleetComponentMappingRecord(fleetEquipmentCode: string, vesselCode: string, componentCode: string): Promise<void> {
    const db = await getDb();
    await db.update(fleetComponentMapping)
      .set({ isActive: false })
      .where(and(
        eq(fleetComponentMapping.fleetEquipmentCode, fleetEquipmentCode),
        eq(fleetComponentMapping.vesselCode, vesselCode),
        eq(fleetComponentMapping.componentCode, componentCode)
      ));
  }

  // ============= MODULE 14: FLEET JOB VESSEL MAPPING =============

  async getFleetJobVesselMappings(fleetEquipmentCode?: string, jobCode?: string): Promise<FleetJobVesselMapping[]> {
    const db = await getDb();
    let conditions: any[] = [eq(fleetJobVesselMapping.isActive, true)];
    
    if (fleetEquipmentCode) {
      conditions.push(eq(fleetJobVesselMapping.fleetEquipmentCode, fleetEquipmentCode));
    }
    if (jobCode) {
      conditions.push(eq(fleetJobVesselMapping.jobCode, jobCode));
    }
    
    return await db.select().from(fleetJobVesselMapping)
      .where(and(...conditions));
  }

  async createFleetJobVesselMappingRecord(mapping: InsertFleetJobVesselMapping): Promise<FleetJobVesselMapping> {
    const db = await getDb();
    const result = await db.insert(fleetJobVesselMapping).values({
      fleetEquipmentCode: mapping.fleetEquipmentCode,
      jobCode: mapping.jobCode,
      jobId: mapping.jobId ?? null,
      vesselCode: mapping.vesselCode,
      vesselName: mapping.vesselName ?? null,
      mappedBy: mapping.mappedBy,
      isActive: mapping.isActive ?? true,
    }).returning();
    return result[0];
  }

  async removeFleetJobVesselMappingRecord(jobCode: string, vesselCode: string, jobId?: string): Promise<void> {
    const db = await getDb();
    const conditions = [
      eq(fleetJobVesselMapping.jobCode, jobCode),
      eq(fleetJobVesselMapping.vesselCode, vesselCode),
    ];
    if (jobId) {
      conditions.push(eq(fleetJobVesselMapping.jobId, jobId));
    }
    await db.update(fleetJobVesselMapping)
      .set({ isActive: false })
      .where(and(...conditions));
  }

  // ============= MODULE 14: FLEET SPARE VESSEL MAPPING =============

  async getFleetSpareVesselMappings(fleetEquipmentCode?: string, partCode?: string): Promise<FleetSpareVesselMapping[]> {
    const db = await getDb();
    let conditions: any[] = [eq(fleetSpareVesselMapping.isActive, true)];
    
    if (fleetEquipmentCode) {
      conditions.push(eq(fleetSpareVesselMapping.fleetEquipmentCode, fleetEquipmentCode));
    }
    if (partCode) {
      conditions.push(eq(fleetSpareVesselMapping.partCode, partCode));
    }
    
    return await db.select().from(fleetSpareVesselMapping)
      .where(and(...conditions));
  }

  async createFleetSpareVesselMappingRecord(mapping: InsertFleetSpareVesselMapping): Promise<FleetSpareVesselMapping> {
    const db = await getDb();
    return db.transaction(async tx => {
      const [fleet] = await tx.select().from(fleetSpares).where(and(
        eq(fleetSpares.partCode, mapping.partCode), eq(fleetSpares.fleetEquipmentCode, mapping.fleetEquipmentCode),
        eq(fleetSpares.isDeleted, false),
      ));
      const [saved] = mapping.spareId ? await tx.select().from(spares).where(and(
        eq(spares.suuid, mapping.spareId), eq(spares.vesselId, mapping.vesselCode),
      )).for('update') : [];
      if (!fleet || !saved) throw Object.assign(new Error('Fleet spare or vessel spare not found within the mapping scope.'), { statusCode: 400 });
      const { classificationForWrite } = await import('./modules/spares/classification');
      const pair = await classificationForWrite({ spareCategory: fleet.spareCategory, optimumQty: fleet.optimumQty }, saved, false, tx);
      const [existingMapping] = await tx.select().from(fleetSpareVesselMapping).where(and(
        eq(fleetSpareVesselMapping.spareId, saved.suuid),
        eq(fleetSpareVesselMapping.partCode, mapping.partCode),
        eq(fleetSpareVesselMapping.vesselCode, mapping.vesselCode),
        eq(fleetSpareVesselMapping.fleetEquipmentCode, mapping.fleetEquipmentCode),
        eq(fleetSpareVesselMapping.isActive, true),
      ));
      if (existingMapping) return existingMapping; // retries never implicitly resync
      const [updated] = await tx.update(spares).set({ ...pair, updatedAt: new Date() }).where(eq(spares.suuid, saved.suuid)).returning();
      await logFieldChanges('spares', saved.suuid, saved.vesselId, saved, updated, 'system', tx);
      const result = await tx.insert(fleetSpareVesselMapping).values({
      fleetEquipmentCode: mapping.fleetEquipmentCode,
      partCode: mapping.partCode,
      spareId: mapping.spareId ?? null,
      vesselCode: mapping.vesselCode,
      vesselName: mapping.vesselName ?? null,
      mappedBy: mapping.mappedBy,
      isActive: mapping.isActive ?? true,
    }).returning();
      return result[0];
    });
  }

  async removeFleetSpareVesselMappingRecord(partCode: string, vesselCode: string, spareId?: string): Promise<void> {
    const db = await getDb();
    const conditions = [
      eq(fleetSpareVesselMapping.partCode, partCode),
      eq(fleetSpareVesselMapping.vesselCode, vesselCode),
    ];
    if (spareId) {
      conditions.push(eq(fleetSpareVesselMapping.spareId, spareId));
    }
    await db.update(fleetSpareVesselMapping)
      .set({ isActive: false })
      .where(and(...conditions));
  }

  // ============= MODULE 15: IMPORT ENGINE =============

  async createImportHistory(history: InsertImportHistory): Promise<ImportHistory> {
    const db = await getDb();
    const result = await db.insert(importHistory).values({
      id: history.id,
      type: history.type,
      mode: history.mode,
      archiveMissing: history.archiveMissing ?? false,
      userId: history.userId,
      vesselId: history.vesselId ?? null,
      created: history.created ?? 0,
      updated: history.updated ?? 0,
      skipped: history.skipped ?? 0,
      archived: history.archived ?? 0,
      status: history.status,
      originalName: history.originalName ?? null,
      fileSize: history.fileSize ?? null,
      storedFilePath: history.storedFilePath ?? null,
      undoneAt: history.undoneAt ?? null,
      errorMessage: history.errorMessage ?? null,
    }).returning();
    return result[0];
  }

  async getImportHistory(type?: string, limit: number = 20, offset: number = 0): Promise<{ items: ImportHistory[]; total: number }> {
    const db = await getDb();
    
    let query = db.select().from(importHistory);
    let countQuery = db.select({ count: sql<number>`count(*)` }).from(importHistory);
    
    if (type) {
      query = query.where(eq(importHistory.type, type)) as typeof query;
      countQuery = countQuery.where(eq(importHistory.type, type)) as typeof countQuery;
    }
    
    const items = await query
      .orderBy(desc(importHistory.startedAt))
      .limit(limit)
      .offset(offset);
    
    const countResult = await countQuery;
    const total = Number(countResult[0]?.count ?? 0);
    
    return { items, total };
  }

  async getImportHistoryById(id: string): Promise<ImportHistory | undefined> {
    const db = await getDb();
    const result = await db.select().from(importHistory)
      .where(eq(importHistory.id, id));
    return result[0];
  }

  async updateImportHistory(id: string, data: Partial<ImportHistory>): Promise<ImportHistory> {
    const db = await getDb();
    const result = await db.update(importHistory)
      .set(data)
      .where(eq(importHistory.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Import history with id ${id} not found`);
    }
    return result[0];
  }

  async createImportChangeLog(log: InsertImportChangeLog): Promise<ImportChangeLog> {
    const db = await getDb();
    const result = await db.insert(importChangeLog).values({
      id: log.id,
      importHistoryId: log.importHistoryId,
      entityType: log.entityType,
      entityId: log.entityId,
      operation: log.operation,
      previousData: log.previousData ?? null,
      newData: log.newData ?? null,
      checksum: log.checksum,
    }).returning();
    return result[0];
  }

  async getImportChangeLogs(importHistoryId: string): Promise<ImportChangeLog[]> {
    const db = await getDb();
    return await db.select().from(importChangeLog)
      .where(eq(importChangeLog.importHistoryId, importHistoryId))
      .orderBy(desc(importChangeLog.createdAt));
  }

  async deleteImportChangeLogs(importHistoryId: string): Promise<void> {
    const db = await getDb();
    await db.delete(importChangeLog)
      .where(eq(importChangeLog.importHistoryId, importHistoryId));
  }

  // ============= MODULE 16: BULK IMPORT =============

  async getBulkImportHistory(vesselCode?: string, moduleType?: string): Promise<BulkImportHistory[]> {
    const db = await getDb();
    let conditions: any[] = [];
    
    if (vesselCode) {
      conditions.push(eq(bulkImportHistory.vesselCode, vesselCode));
    }
    if (moduleType) {
      conditions.push(eq(bulkImportHistory.moduleType, moduleType));
    }
    
    if (conditions.length > 0) {
      return await db.select().from(bulkImportHistory)
        .where(and(...conditions))
        .orderBy(desc(bulkImportHistory.uploadedAt));
    }
    
    return await db.select().from(bulkImportHistory)
      .orderBy(desc(bulkImportHistory.uploadedAt));
  }

  async getBulkImportHistoryItem(id: string): Promise<BulkImportHistory | undefined> {
    const db = await getDb();
    const result = await db.select().from(bulkImportHistory)
      .where(eq(bulkImportHistory.biuuid, id));
    return result[0];
  }

  async createBulkImportHistory(history: InsertBulkImportHistory): Promise<BulkImportHistory> {
    const db = await getDb();
    const result = await db.insert(bulkImportHistory).values({
      biuuid: randomUUID(),
      vesselCode: history.vesselCode ?? null,
      vesselName: history.vesselName ?? null,
      moduleType: history.moduleType,
      sheetName: history.sheetName ?? null,
      fileName: history.fileName,
      fileSize: history.fileSize ?? null,
      uploadedBy: history.uploadedBy,
      uploadedByName: history.uploadedByName ?? null,
      totalRows: history.totalRows ?? 0,
      successCount: history.successCount ?? 0,
      failedCount: history.failedCount ?? 0,
      skippedCount: history.skippedCount ?? 0,
      status: history.status ?? 'Processing',
      errorSummary: history.errorSummary ?? null,
      isFleetImport: history.isFleetImport ?? false,
      templateVersion: history.templateVersion ?? null,
      processingTimeMs: history.processingTimeMs ?? null,
    }).returning();
    return result[0];
  }

  async updateBulkImportHistory(id: string, data: Partial<BulkImportHistory>): Promise<BulkImportHistory> {
    const db = await getDb();
    const result = await db.update(bulkImportHistory)
      .set(data)
      .where(eq(bulkImportHistory.biuuid, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Bulk Import History with id ${id} not found`);
    }
    return result[0];
  }

  async getBulkImportErrors(importId: string): Promise<BulkImportError[]> {
    const db = await getDb();
    return await db.select().from(bulkImportErrors)
      .where(eq(bulkImportErrors.importUuid, importId))
      .orderBy(asc(bulkImportErrors.rowNumber));
  }

  async createBulkImportError(error: InsertBulkImportError): Promise<BulkImportError> {
    const db = await getDb();
    const result = await db.insert(bulkImportErrors).values({
      importId: error.importId,
      importUuid: error.importUuid,
      rowNumber: error.rowNumber,
      fieldName: error.fieldName ?? null,
      fieldValue: error.fieldValue ?? null,
      errorType: error.errorType,
      errorDescription: error.errorDescription,
      recommendedFix: error.recommendedFix ?? null,
      severity: error.severity ?? 'Error',
      rawRowData: error.rawRowData ?? null,
    }).returning();
    return result[0];
  }

  async createBulkImportErrors(errors: InsertBulkImportError[]): Promise<BulkImportError[]> {
    if (errors.length === 0) return [];
    const db = await getDb();
    const results: BulkImportError[] = [];
    
    for (const error of errors) {
      const result = await this.createBulkImportError(error);
      results.push(result);
    }
    
    return results;
  }

  // ============= MODULE 17: AUDIT LOG =============

  async createAuditLog(data: InsertAuditLog, tx?: FormsMasterTransaction): Promise<AuditLog> {
    const db = tx ?? await getDb();

    // Audit identity (Phase 0). The request-context actor is AUTHORITATIVE for audit_log.user_id
    // (= "who acted"), regardless of any name/rank a controller injected into data.userId for its
    // own operational use. The frozen human identity is also stored in payload (survives crew
    // changes, never resolved live). With NO request context (machine/cron) the explicit token is
    // preserved (e.g. 'auto-generation'), falling back to 'system'.
    const inRequest = getRequestContext() !== undefined;
    const actor = getAuditActor(); // ctx.actor when in a request, else SYSTEM_ACTOR
    const PLACEHOLDER_AUDIT_USER_IDS = new Set(['system', 'admin', 'System', '']);
    const callerUserId = data.userId == null ? '' : String(data.userId);
    const resolvedUserId = inRequest
      ? actor.actorId
      : (callerUserId && !PLACEHOLDER_AUDIT_USER_IDS.has(callerUserId) ? callerUserId : actor.actorId);

    const basePayload =
      data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
        ? (data.payload as Record<string, any>)
        : data.payload != null
        ? { value: data.payload }
        : {};
    const frozenPayload: Record<string, any> = {
      ...basePayload,
      actorLabel: basePayload.actorLabel ?? actor.actorLabel,
      actorType: basePayload.actorType ?? actor.actorType,
      actorEmail: basePayload.actorEmail ?? actor.actorEmail,
      actorRole: basePayload.actorRole ?? actor.actorRole,
    };

    const result = await db.insert(auditLog).values({
      userId: resolvedUserId,
      vesselCode: data.vesselCode ?? null,
      componentCode: data.componentCode ?? null,
      entityType: data.entityType,
      entityId: data.entityId,
      actionType: data.actionType,
      fieldName: data.fieldName ?? null,
      oldValue: data.oldValue ?? null,
      newValue: data.newValue ?? null,
      source: data.source,
      payload: frozenPayload,
    }).returning();
    return result[0];
  }

  // Audit viewer (Phase 3) — shared filter builder. Read-only; additive filters (userId, source,
  // entityTypes[]) added for the audit trail viewer. NEVER mutates audit rows.
  private buildAuditLogConditions(filters?: {
    vesselCode?: string;
    componentCode?: string;
    entityType?: string;
    entityTypes?: string[];
    entityId?: string;
    actionType?: string;
    userId?: string;
    source?: string;
    actor?: string;
    entityCode?: string;
    startDate?: Date;
    endDate?: Date;
  }): any[] {
    const conditions: any[] = [];
    // Audit Phase 4 — soft-disposed rows leave active views (the audit viewer + its counts).
    conditions.push(isNull(auditLog.disposedAt));
    if (!filters) return conditions;
    if (filters.vesselCode) conditions.push(eq(auditLog.vesselCode, filters.vesselCode));
    if (filters.componentCode) conditions.push(eq(auditLog.componentCode, filters.componentCode));
    if (filters.entityType) conditions.push(eq(auditLog.entityType, filters.entityType));
    if (filters.entityTypes && filters.entityTypes.length > 0) conditions.push(inArray(auditLog.entityType, filters.entityTypes));
    if (filters.entityId) conditions.push(eq(auditLog.entityId, filters.entityId));
    if (filters.actionType) conditions.push(eq(auditLog.actionType, filters.actionType));
    if (filters.userId) conditions.push(eq(auditLog.userId, filters.userId));
    if (filters.source) conditions.push(eq(auditLog.source, filters.source));
    // Actor free-text: match the frozen label (payload.actorLabel) OR the canonical id.
    if (filters.actor) {
      const a = `%${filters.actor}%`;
      conditions.push(sql`(${auditLog.userId} ILIKE ${a} OR ${auditLog.payload}->>'actorLabel' ILIKE ${a})`);
    }
    // Entity/equipment code free-text: component code, entity id, or WO number from payload.
    if (filters.entityCode) {
      const c = `%${filters.entityCode}%`;
      conditions.push(sql`(${auditLog.componentCode} ILIKE ${c} OR ${auditLog.entityId} ILIKE ${c} OR ${auditLog.payload}->>'workOrderNo' ILIKE ${c} OR ${auditLog.payload}->>'componentCode' ILIKE ${c})`);
    }
    if (filters.startDate) conditions.push(gte(auditLog.timestamp, filters.startDate));
    if (filters.endDate) conditions.push(lte(auditLog.timestamp, filters.endDate));
    return conditions;
  }

  async countAuditLogs(filters?: Parameters<PostgresStorage['buildAuditLogConditions']>[0]): Promise<number> {
    const db = await getDb();
    const conditions = this.buildAuditLogConditions(filters);
    let q = db.select({ n: sql<number>`count(*)::int` }).from(auditLog) as any;
    if (conditions.length > 0) q = q.where(and(...conditions));
    const r = await q;
    return Number(r[0]?.n ?? 0);
  }

  async getAuditLogs(filters?: {
    vesselCode?: string;
    componentCode?: string;
    entityType?: string;
    entityTypes?: string[];
    entityId?: string;
    actionType?: string;
    userId?: string;
    source?: string;
    actor?: string;
    entityCode?: string;
    startDate?: Date;
    endDate?: Date;
    limit?: number;
    offset?: number;
  }): Promise<AuditLog[]> {
    const db = await getDb();
    const conditions = this.buildAuditLogConditions(filters);

    let query = db.select().from(auditLog);
    
    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as typeof query;
    }
    
    query = query.orderBy(desc(auditLog.timestamp)) as typeof query;
    
    if (filters?.limit) {
      query = query.limit(filters.limit) as typeof query;
    }
    if (filters?.offset) {
      query = query.offset(filters.offset) as typeof query;
    }
    
    return await query;
  }

  async getAuditLogsByEntity(entityType: string, entityId: string): Promise<AuditLog[]> {
    const db = await getDb();
    return await db.select().from(auditLog)
      .where(and(
        eq(auditLog.entityType, entityType),
        eq(auditLog.entityId, entityId)
      ))
      .orderBy(desc(auditLog.timestamp));
  }

  async getAuditLogsByUser(userId: string, limit: number = 100): Promise<AuditLog[]> {
    const db = await getDb();
    return await db.select().from(auditLog)
      .where(eq(auditLog.userId, userId))
      .orderBy(desc(auditLog.timestamp))
      .limit(limit);
  }

  // ============= SUPERINTENDENT NOTIFICATIONS (Layer 5) =============

  async createSuperintendentNotification(notification: InsertSuperintendentNotification): Promise<SuperintendentNotification> {
    const db = await getDb();
    const [result] = await db.insert(superintendentNotifications).values(notification).returning();
    // Sync field logging — INSERT (enables ship→shore sync of new notification rows)
    try { await logFieldChanges('superintendent_notifications', (result as any).snuuid || String(result.id), (notification as any).vesselId || (result as any).vesselId || null, null, result, 'system'); } catch (e) { console.error('[FieldLogger] supn create:', e); }
    return result;
  }

  async getSuperintendentNotifications(vesselName?: string): Promise<SuperintendentNotification[]> {
    const db = await getDb();
    const conditions = [
      eq(superintendentNotifications.isAcknowledged, false),
      or(eq(superintendentNotifications.isDeleted, false), isNull(superintendentNotifications.isDeleted))!,
    ];
    if (vesselName) {
      conditions.push(eq(superintendentNotifications.vesselName, vesselName));
    }
    return await db.select().from(superintendentNotifications)
      .where(and(...conditions))
      .orderBy(desc(superintendentNotifications.createdAt));
  }

  async getAllSuperintendentNotifications(vesselName?: string): Promise<SuperintendentNotification[]> {
    const db = await getDb();
    const activeCondition = or(
      eq(superintendentNotifications.isDeleted, false),
      isNull(superintendentNotifications.isDeleted),
    );
    return await db.select().from(superintendentNotifications)
      .where(vesselName
        ? and(activeCondition, eq(superintendentNotifications.vesselName, vesselName))
        : activeCondition)
      .orderBy(desc(superintendentNotifications.createdAt));
  }

  async acknowledgeSuperintendentNotification(id: number): Promise<SuperintendentNotification> {
    const db = await getDb();
    const [existing] = await db.select().from(superintendentNotifications).where(eq(superintendentNotifications.id, id));
    const [result] = await db.update(superintendentNotifications)
      .set({ isAcknowledged: true, acknowledgedAt: new Date() })
      .where(eq(superintendentNotifications.id, id))
      .returning();
    // Sync field logging — acknowledgeSuperintendentNotification
    if (existing && result) {
      try { await logFieldChanges('superintendent_notifications', (existing as any).snuuid || String(id), (existing as any).vesselId || null, existing, result, 'system'); } catch (e) { console.error('[FieldLogger] supn ack:', e); }
    }
    return result;
  }

  // ============= WORK ORDER ANOMALIES (Layer 6) =============

  async createWorkOrderAnomaly(anomaly: InsertWorkOrderAnomaly): Promise<WorkOrderAnomaly> {
    const db = await getDb();
    const [result] = await db.insert(workOrderAnomalies).values(anomaly).returning();
    return result;
  }

  async getWorkOrderAnomalies(filters?: {
    status?: string;
    severity?: string;
    vesselId?: string;
    limit?: number;
    dateFrom?: Date;
    dateTo?: Date;
  }): Promise<WorkOrderAnomaly[]> {
    const db = await getDb();
    const conditions: any[] = [];

    if (filters?.status) {
      conditions.push(eq(workOrderAnomalies.status, filters.status));
    }
    if (filters?.severity) {
      conditions.push(eq(workOrderAnomalies.severity, filters.severity));
    }
    if (filters?.vesselId) {
      conditions.push(eq(workOrderAnomalies.vesselId, filters.vesselId));
    }
    if (filters?.dateFrom) {
      conditions.push(sql`${workOrderAnomalies.detectedAt} >= ${filters.dateFrom}`);
    }
    if (filters?.dateTo) {
      conditions.push(sql`${workOrderAnomalies.detectedAt} <= ${filters.dateTo}`);
    }

    const query = db.select().from(workOrderAnomalies);
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const results = whereClause
      ? await query.where(whereClause)
          .orderBy(
            sql`CASE ${workOrderAnomalies.severity} WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 3 ELSE 4 END`,
            desc(workOrderAnomalies.detectedAt)
          )
          .limit(filters?.limit || 50)
      : await query
          .orderBy(
            sql`CASE ${workOrderAnomalies.severity} WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 3 ELSE 4 END`,
            desc(workOrderAnomalies.detectedAt)
          )
          .limit(filters?.limit || 50);
    return results;
  }

  async getWorkOrderAnomalyByWorkOrderId(workOrderId: string): Promise<WorkOrderAnomaly[]> {
    const db = await getDb();
    return await db.select().from(workOrderAnomalies)
      .where(eq(workOrderAnomalies.workOrderId, workOrderId))
      .orderBy(desc(workOrderAnomalies.detectedAt));
  }

  async acknowledgeWorkOrderAnomaly(id: number, reviewedBy: string, notes?: string): Promise<WorkOrderAnomaly> {
    const db = await getDb();
    const [result] = await db.update(workOrderAnomalies)
      .set({
        status: 'ACKNOWLEDGED',
        reviewedBy,
        reviewedAt: new Date(),
        justification: notes || null,
        updatedAt: new Date(),
      })
      .where(eq(workOrderAnomalies.id, id))
      .returning();
    return result;
  }

  async getWorkOrderAnomalyStatistics(vesselId?: string): Promise<{
    totalPending: number;
    totalHigh: number;
    totalMedium: number;
    totalLow: number;
    lastDetected: Date | null;
    trendPercentage: number;
  }> {
    const db = await getDb();
    const conditions: any[] = [];
    if (vesselId) {
      conditions.push(eq(workOrderAnomalies.vesselId, vesselId));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const allAnomalies = whereClause
      ? await db.select().from(workOrderAnomalies).where(whereClause)
      : await db.select().from(workOrderAnomalies);

    const pending = allAnomalies.filter(a => a.status === 'PENDING_REVIEW');
    const lastDetected = allAnomalies.length > 0
      ? allAnomalies.reduce((latest, a) => {
          const d = a.detectedAt ? new Date(a.detectedAt) : new Date(0);
          return d > latest ? d : latest;
        }, new Date(0))
      : null;

    const now = new Date();
    const thisMonth = allAnomalies.filter(a => {
      const d = a.detectedAt ? new Date(a.detectedAt) : null;
      return d && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    }).length;
    const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonth = allAnomalies.filter(a => {
      const d = a.detectedAt ? new Date(a.detectedAt) : null;
      return d && d.getMonth() === lastMonthDate.getMonth() && d.getFullYear() === lastMonthDate.getFullYear();
    }).length;
    const trendPercentage = lastMonth > 0
      ? Math.round(((thisMonth - lastMonth) / lastMonth) * 100)
      : thisMonth > 0 ? 100 : 0;

    return {
      totalPending: pending.length,
      totalHigh: pending.filter(a => a.severity === 'HIGH').length,
      totalMedium: pending.filter(a => a.severity === 'MEDIUM').length,
      totalLow: pending.filter(a => a.severity === 'LOW').length,
      lastDetected: lastDetected && lastDetected.getTime() > 0 ? lastDetected : null,
      trendPercentage,
    };
  }

  // ============= WORK ORDER EXECUTIONS (Original) =============
  
  async getWorkOrderExecutions(componentId: string): Promise<WorkOrderExecution[]> {
    const db = await getDb();
    return await db.select().from(workOrderExecutions)
      .where(eq(workOrderExecutions.componentId, componentId))
      .orderBy(desc(workOrderExecutions.createdAt));
  }

  async getWorkOrderExecutionById(id: string): Promise<WorkOrderExecution | null> {
    const db = await getDb();
    const result = await db.select().from(workOrderExecutions)
      .where(eq(workOrderExecutions.id, id))
      .limit(1);
    return result[0] || null;
  }


  async updateWorkOrderExecution(id: string, data: Partial<InsertWorkOrderExecution>): Promise<WorkOrderExecution> {
    const db = await getDb();
    const result = await db.update(workOrderExecutions)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(workOrderExecutions.id, id))
      .returning();
    if (result.length === 0) {
      throw new Error(`WorkOrderExecution not found: ${id}`);
    }
    return result[0];
  }

  // ============= CERTIFICATES =============
  
  async getCertificates(): Promise<Certificate[]> {
    const db = await getDb();
    return await db.select().from(certificates)
      .where(eq(certificates.isActive, true))
      .orderBy(asc(certificates.certificateName));
  }

  async getCertificate(id: string): Promise<Certificate | undefined> {
    const db = await getDb();
    const result = await db.select().from(certificates)
      .where(eq(certificates.id, id))
      .limit(1);
    return result[0];
  }

  async createCertificate(certificate: InsertCertificate): Promise<Certificate> {
    const db = await getDb();
    const result = await db.insert(certificates).values({
      ...certificate,
      attachments: certificate.attachments || [],
    }).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('certificates', result[0].id, (result[0] as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] cert create:', e); }
    return result[0];
  }

  async updateCertificate(id: string, data: Partial<Certificate>): Promise<Certificate> {
    const db = await getDb();
    // Fetch existing for sync field logging
    const existingCert = await this.getCertificate(id);
    const { id: _, createdAt: __, ...updateData } = data as any;
    const result = await db.update(certificates)
      .set({ ...updateData, updatedAt: new Date() })
      .where(eq(certificates.id, id))
      .returning();
    if (result.length === 0) {
      throw new Error(`Certificate not found: ${id}`);
    }
    // Sync field logging — UPDATE
    if (existingCert) {
      try { await logFieldChanges('certificates', id, (existingCert as any).vesselId || null, existingCert, result[0], 'system'); } catch (e) { console.error('[FieldLogger] cert update:', e); }
    }
    return result[0];
  }

  async deleteCertificate(id: string): Promise<void> {
    const db = await getDb();
    const existingCert = await this.getCertificate(id);
    const [result] = await db.update(certificates)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(certificates.id, id))
      .returning();
    // Sync field logging — deleteCertificate (soft-delete)
    if (existingCert && result) {
      try { await logFieldChanges('certificates', id, (existingCert as any).vesselId || null, existingCert, result, 'system'); } catch (e) { console.error('[FieldLogger] cert delete:', e); }
    }
  }

  // ============= SURVEYS =============
  
  async getSurveys(): Promise<Survey[]> {
    const db = await getDb();
    return await db.select().from(surveys)
      .where(eq(surveys.isActive, true))
      .orderBy(asc(surveys.surveyName));
  }

  async getSurvey(id: string): Promise<Survey | undefined> {
    const db = await getDb();
    const result = await db.select().from(surveys)
      .where(eq(surveys.id, id))
      .limit(1);
    return result[0];
  }

  async createSurvey(survey: InsertSurvey): Promise<Survey> {
    const db = await getDb();
    const result = await db.insert(surveys).values({
      ...survey,
      attachments: survey.attachments || [],
    }).returning();
    // Sync field logging — INSERT
    try { await logFieldChanges('surveys', result[0].id, (result[0] as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] survey create:', e); }
    return result[0];
  }

  async updateSurvey(id: string, data: Partial<Survey>): Promise<Survey> {
    const db = await getDb();
    // Fetch existing for sync field logging
    const existingSurvey = await this.getSurvey(id);
    const { id: _, createdAt: __, ...updateData } = data as any;
    const result = await db.update(surveys)
      .set({ ...updateData, updatedAt: new Date() })
      .where(eq(surveys.id, id))
      .returning();
    if (result.length === 0) {
      throw new Error(`Survey not found: ${id}`);
    }
    // Sync field logging — UPDATE
    if (existingSurvey) {
      try { await logFieldChanges('surveys', id, (existingSurvey as any).vesselId || null, existingSurvey, result[0], 'system'); } catch (e) { console.error('[FieldLogger] survey update:', e); }
    }
    return result[0];
  }

  async deleteSurvey(id: string): Promise<void> {
    const db = await getDb();
    const existingSurvey = await this.getSurvey(id);
    const [result] = await db.update(surveys)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(surveys.id, id))
      .returning();
    // Sync field logging — deleteSurvey (soft-delete)
    if (existingSurvey && result) {
      try { await logFieldChanges('surveys', id, (existingSurvey as any).vesselId || null, existingSurvey, result, 'system'); } catch (e) { console.error('[FieldLogger] survey delete:', e); }
    }
  }

  // ============= WORK ORDER EXECUTION DETAILS =============
  
  async getWorkOrderExecutionDetails(workOrderId: string): Promise<WorkOrderExecutionDetails[]> {
    const db = await getDb();
    return await db.select().from(workOrderExecutionDetails)
      .where(eq(workOrderExecutionDetails.workOrderId, workOrderId))
      .orderBy(desc(workOrderExecutionDetails.createdAt));
  }

  async getWorkOrderExecutionDetailById(id: number): Promise<WorkOrderExecutionDetails | undefined> {
    const db = await getDb();
    const result = await db.select().from(workOrderExecutionDetails)
      .where(eq(workOrderExecutionDetails.id, id))
      .limit(1);
    return result[0];
  }

  async createWorkOrderExecutionDetail(detail: InsertWorkOrderExecutionDetails): Promise<WorkOrderExecutionDetails> {
    const db = await getDb();
    const result = await db.insert(workOrderExecutionDetails).values(detail).returning();

    // Sync field logging — WO execution detail INSERT
    try {
      const row = result[0] as any;
      await logFieldChanges('work_order_execution_details', row.woeduuid || String(row.id), row.vesselId || null, null, row, 'system');
    } catch (err) { console.error('[FieldLogger] WOExecDetail create:', err); }

    return result[0];
  }

  async updateWorkOrderExecutionDetail(id: number, data: Partial<WorkOrderExecutionDetails>): Promise<WorkOrderExecutionDetails> {
    const db = await getDb();

    // Fetch-before-update for sync field logging
    const existing = await db.select().from(workOrderExecutionDetails).where(eq(workOrderExecutionDetails.id, id));

    const { id: _, createdAt: __, ...updateData } = data as any;
    const result = await db.update(workOrderExecutionDetails)
      .set({ ...updateData, updatedAt: new Date() })
      .where(eq(workOrderExecutionDetails.id, id))
      .returning();
    if (result.length === 0) {
      throw new Error(`WorkOrderExecutionDetail not found: ${id}`);
    }

    // Sync field logging — WO execution detail UPDATE
    if (existing[0]) {
      try {
        const old = existing[0] as any;
        const row = result[0] as any;
        await logFieldChanges('work_order_execution_details', old.woeduuid || String(old.id), old.vesselId || null, old, row, 'system');
      } catch (err) { console.error('[FieldLogger] WOExecDetail update:', err); }
    }

    return result[0];
  }

  // ============= WORK ORDER POSTPONEMENTS (History/Audit Table) =============

  async getWorkOrderPostponements(vesselId: string, filters?: { 
    workOrderId?: string; 
    status?: string; 
    dateFrom?: string; 
    dateTo?: string;
  }, vesselIds?: string[]): Promise<WorkOrderPostponement[]> {
    const db = await getDb();
    
    const conditions: any[] = vesselId && vesselId !== 'all'
      ? [eq(workOrderPostponements.vesselId, vesselId)]
      : vesselIds?.length
        ? [inArray(workOrderPostponements.vesselId, vesselIds)]
        : [];
    
    if (filters?.workOrderId) {
      conditions.push(eq(workOrderPostponements.workOrderId, filters.workOrderId));
    }
    if (filters?.status && filters.status !== 'All') {
      conditions.push(eq(workOrderPostponements.status, filters.status));
    }
    if (filters?.dateFrom) {
      conditions.push(gte(workOrderPostponements.submittedDate, filters.dateFrom));
    }
    if (filters?.dateTo) {
      conditions.push(lte(workOrderPostponements.submittedDate, filters.dateTo));
    }
    
    return await db.select().from(workOrderPostponements)
      .where(and(...conditions))
      .orderBy(desc(workOrderPostponements.submittedDate));
  }

  async getWorkOrderPostponementById(id: string): Promise<WorkOrderPostponement | undefined> {
    const db = await getDb();
    const result = await db.select().from(workOrderPostponements)
      .where(eq(workOrderPostponements.id, id));
    return result[0];
  }

  async getWorkOrderPostponementsByWorkOrderId(workOrderId: string): Promise<WorkOrderPostponement[]> {
    const db = await getDb();
    return await db.select().from(workOrderPostponements)
      .where(eq(workOrderPostponements.workOrderId, workOrderId))
      .orderBy(desc(workOrderPostponements.postponementNumber));
  }

  async getWorkOrderPostponementCount(workOrderId: string): Promise<number> {
    const db = await getDb();
    const result = await db.select({ count: sql<number>`count(*)` })
      .from(workOrderPostponements)
      .where(eq(workOrderPostponements.workOrderId, workOrderId));
    return Number(result[0]?.count || 0);
  }

  async createWorkOrderPostponement(postponement: InsertWorkOrderPostponement): Promise<WorkOrderPostponement> {
    const db = await getDb();
    const result = await db.insert(workOrderPostponements).values(postponement).returning();

    // Sync field logging — WO postponement INSERT
    try {
      const row = result[0] as any;
      await logFieldChanges('work_order_postponements', row.id, row.vesselId || null, null, row, 'system');
    } catch (err) { console.error('[FieldLogger] WOPostponement create:', err); }

    return result[0];
  }

  async updateWorkOrderPostponement(id: string, updates: Partial<InsertWorkOrderPostponement>): Promise<WorkOrderPostponement> {
    const db = await getDb();

    // Fetch-before-update for sync field logging
    const existing = await this.getWorkOrderPostponementById(id);

    const { id: _, ...updateData } = updates as any;
    const result = await db.update(workOrderPostponements)
      .set({ ...updateData, updatedAt: new Date() })
      .where(eq(workOrderPostponements.id, id))
      .returning();
    if (result.length === 0) {
      throw new Error(`WorkOrderPostponement not found: ${id}`);
    }

    // Sync field logging — WO postponement UPDATE
    if (existing) {
      try {
        const row = result[0] as any;
        await logFieldChanges('work_order_postponements', id, (existing as any).vesselId || null, existing, row, 'system');
      } catch (err) { console.error('[FieldLogger] WOPostponement update:', err); }
    }

    return result[0];
  }

  // ── WO Postponement Approval Steps ──────────────────────

  async getWoPostponementApprovalSteps(postponementId: string): Promise<WoPostponementApproval[]> {
    const db = await getDb();
    return db.select().from(woPostponementApprovals)
      .where(and(
        eq(woPostponementApprovals.postponementId, postponementId),
        eq(woPostponementApprovals.isDeleted, false)
      ))
      .orderBy(woPostponementApprovals.approvalLevel);
  }

  async createWoPostponementApprovalStep(step: InsertWoPostponementApproval): Promise<WoPostponementApproval> {
    const db = await getDb();
    const result = await db.insert(woPostponementApprovals).values(step).returning();

    // Sync field logging — WO postponement approval step INSERT (parent-resolved vessel_id)
    try {
      const vId = await this.wopVesselId(result[0].postponementId);
      await logFieldChanges('wo_postponement_approvals', result[0].wpauuid, vId, null, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] WOPApproval create:', e); }

    return result[0];
  }

  async updateWoPostponementApprovalStep(id: number, data: Partial<WoPostponementApproval>): Promise<WoPostponementApproval> {
    const db = await getDb();

    // Fetch-before-update for sync field logging (diff old vs new)
    const existing = (await db.select().from(woPostponementApprovals)
      .where(eq(woPostponementApprovals.id, id)).limit(1))[0];

    const result = await db.update(woPostponementApprovals)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(woPostponementApprovals.id, id))
      .returning();
    if (!result[0]) throw new Error(`WO postponement approval step ${id} not found`);

    // Sync field logging — WO postponement approval step UPDATE (parent-resolved vessel_id)
    try {
      const vId = await this.wopVesselId(result[0].postponementId);
      await logFieldChanges('wo_postponement_approvals', result[0].wpauuid, vId, existing ?? null, result[0], 'system');
    } catch (e) { console.error('[FieldLogger] WOPApproval update:', e); }

    return result[0];
  }

  /**
   * Phase 0 / P0.3d (defect D3): the postponement-approval finalize as ONE transaction.
   * Previously approvePostponement issued four sequential writes on the global pool (WO update,
   * WO field log, decision-row insert, its field log) and never touched the 'Awaiting Approval'
   * request row — a dangling row per approval that getLatestAwaitingPostponement kept matching
   * (DEFECT-REPRODUCTION-REPORT.md §3). Here: WO update + log, request row → 'Approved' + log,
   * decision row insert + log — all tx-joined, so a failure rolls every write back.
   * The caller still decides the business values; this method only owns atomicity.
   */
  async finalizePostponementApproval(params: {
    workOrderId: string;               // work_orders.id (or wouuid) — same dual lookup as updateWorkOrder
    woUpdates: Partial<InsertWorkOrder>;
    awaitingPostponementId: string | null;
    awaitingUpdates: Partial<InsertWorkOrderPostponement>;
    decisionRow: InsertWorkOrderPostponement;
    actor: string;
  }): Promise<WorkOrder> {
    const db = await getDb();
    return db.transaction(async (tx) => {
      const before = (await tx.select().from(workOrders)
        .where(or(eq(workOrders.wouuid, params.workOrderId), eq(workOrders.id, params.workOrderId))).limit(1))[0];
      if (!before) throw new Error(`Work order ${params.workOrderId} not found`);

      const updated = (await tx.update(workOrders)
        .set({ ...withoutWorkOrderObservation(params.woUpdates), updatedAt: new Date() })
        .where(eq(workOrders.wouuid, before.wouuid))
        .returning())[0];
      // tx-JOINED field logs: commit or roll back WITH the writes (same contract as the CR applies).
      await logFieldChanges('work_orders', before.wouuid, before.vesselId || null, before, updated, params.actor, tx);

      if (params.awaitingPostponementId) {
        const reqBefore = (await tx.select().from(workOrderPostponements)
          .where(eq(workOrderPostponements.id, params.awaitingPostponementId)).limit(1))[0];
        if (reqBefore) {
          const reqAfter = (await tx.update(workOrderPostponements)
            .set({ ...params.awaitingUpdates, updatedAt: new Date() } as any)
            .where(eq(workOrderPostponements.id, params.awaitingPostponementId))
            .returning())[0];
          await logFieldChanges('work_order_postponements', params.awaitingPostponementId, (reqBefore as any).vesselId || null, reqBefore, reqAfter, params.actor, tx);
        }
      }

      const decision = (await tx.insert(workOrderPostponements).values(params.decisionRow).returning())[0];
      await logFieldChanges('work_order_postponements', decision.id, decision.vesselId || null, null, decision, params.actor, tx);

      return updated;
    });
  }

  async getLatestAwaitingPostponement(workOrderId: string): Promise<WorkOrderPostponement | undefined> {
    const db = await getDb();
    const rows = await db.select().from(workOrderPostponements)
      .where(and(
        eq(workOrderPostponements.workOrderId, workOrderId),
        eq(workOrderPostponements.status, 'Awaiting Approval')
      ))
      .orderBy(desc(workOrderPostponements.postponementNumber));
    return rows[0];
  }

  async verifyApproverForLevel(reviewerId: string, approvalLevel: string): Promise<boolean> {
    return this.verifyApproverForLevel_internal(reviewerId, approvalLevel);
  }

  // ============= REMAINING FILE-BOUND METHODS =============
  
  async getRunningHourParents(vesselId: string): Promise<Array<Component & { childCount: number; latestUpdate?: string }>> {
    const db = await getDb();
    
    // Get parent components
    const parents = await db.select().from(components)
      .where(and(
        eq(components.vesselId, vesselId),
        eq(components.isParent, true),
        eq(components.isActive, true)
      ))
      .orderBy(asc(components.name));
    
    // Enhance with child counts
    const result: Array<Component & { childCount: number; latestUpdate?: string }> = [];
    
    for (const parent of parents) {
      const children = await db.select().from(components)
        .where(eq(components.parentId, parent.id));
      
      result.push({
        ...parent,
        childCount: children.length,
        latestUpdate: parent.lastUpdated || undefined,
      });
    }
    
    return result;
  }

  async cascadeRunningHoursUpdate(params: {
    parentComponentId: string;
    mode: 'setTotal' | 'addDelta';
    value: number;
    dateUpdated: string;
    comments?: string;
    userId?: string;
    userUuid?: string;
    meterReplaced?: boolean;
    oldMeterFinal?: string;
    newMeterStart?: string;
    isRenewalReset?: boolean;
    renewalActionType?: string;
    renewalReason?: string;
    renewalReference?: string;
    renewalEvidenceUrls?: string[];
    // Internal service flag: set only after the authenticated Sail Admin role
    // has authorized a normal (non-meter-replacement) validation bypass.
    rhValidationBypassed?: boolean;
  } & RhCascadeExecution): Promise<RhCascadeResult> {
    const db = await getDb();
    const { parentComponentId, mode, value, comments, userId, userUuid, meterReplaced, oldMeterFinal, newMeterStart, isRenewalReset, renewalActionType, renewalReason, renewalReference, renewalEvidenceUrls, rhValidationBypassed } = params;
    const now = new Date();
    // Reading date: when the hours were actually observed (user-entered date), not when
    // the row is written. Falls back to "now" only when omitted or unparseable.
    // enteredAtUTC and updatedAt stay "now" — they are the server-write audit trail.
    // Task #427: canonical calendar-day contract — every persisted date text
    // (date_updated_local, components.last_updated, rotational stamp dates) is
    // YYYY-MM-DD via the shared parser; no locale text ever reaches storage.
    const dateUpdated = requireReadingDayInput(params.dateUpdated ?? null) ?? formatReadingDay(now);
    const readingDate = parseReadingDayStrict(dateUpdated)!;

    // ── Phase 1: Reads + Validation (outside transaction) ──

    // First resolve the parent component (dual-lookup: cuuid or legacy id)
    const parentResult = await db.select().from(components)
      .where(or(eq(components.cuuid, parentComponentId), eq(components.id, parentComponentId)))
      .limit(1);

    // Use resolved cuuid for all subsequent queries
    const resolvedParentId = parentResult.length > 0 ? parentResult[0].cuuid : parentComponentId;

    // Get all child components (by parentId - structural hierarchy)
    const children = await db.select().from(components)
      .where(or(eq(components.parentId, resolvedParentId), eq(components.parentId, parentComponentId)));

    let newRH = 0;
    let updateData: any = {};
    let parentAuditValues: any = null;
    let inheritedComponents: any[] = [];
    let inheritedDelta = 0;
    let currentRH = 0;
    let structuralDelta = 0;
    // Master's TOTAL running hours (meterReplacedLastRh + newRH). Hoisted so the inherited
    // cascade inside the transaction can cache it on each child. For a meter replacement this
    // is the preserved total; for a normal update it is the master's cumulative reading.
    let masterTotalRH = 0;

    // Recompute ALL RH-derived values from a given parent row. Called once in Phase 1
    // (for validation) and AGAIN inside the transaction after taking a per-component
    // lock (Task #374): two overlapping identical submissions must not both compute a
    // positive delta — the second must see the committed value and apply delta 0.
    const computeDerived = (parent: typeof parentResult[0]) => {
      currentRH = parseFloat(parent.currentCumulativeRH || parent.rhCurrentMaster || '0');

      let previousTotalForReplacement = 0;
      if (meterReplaced) {
        const existingMeterReplacedLastRh = parseFloat(parent.meterReplacedLastRh || '0');
        previousTotalForReplacement = existingMeterReplacedLastRh + currentRH;
        newRH = value;
      } else {
        newRH = mode === 'addDelta' ? currentRH + value : value;
      }

      if (!Number.isFinite(newRH) || newRH < 0) {
        throw new Error('Invalid Running Hours. Resulting reading cannot be negative.');
      }

      updateData = {
        currentCumulativeRH: newRH.toString(),
        lastUpdated: dateUpdated,
        updatedAt: now
      };
      if (meterReplaced) {
        updateData.meterReplacedLastRh = previousTotalForReplacement.toString();
        updateData.meterReplacedDate = now;
      }
      if (parent.rhCounterType === 'MASTER') {
        updateData.rhCurrentMaster = newRH.toString();
        updateData.rhMasterUpdatedAt = readingDate;
        updateData.rhMasterUpdateSource = 'MANUAL';
      }

      const totalCumulativeRH = meterReplaced
        ? previousTotalForReplacement + newRH
        : (parseFloat(parent.meterReplacedLastRh || '0') + newRH);
      masterTotalRH = totalCumulativeRH;

      parentAuditValues = {
        vesselId: parent.vesselId || 'unknown',
        componentId: resolvedParentId,
        previousRH: currentRH.toString(),
        newRH: newRH.toString(),
        cumulativeRH: totalCumulativeRH.toString(),
        dateUpdatedLocal: dateUpdated,
        dateUpdatedTZ: 'UTC',
        enteredAtUTC: now,
        userId: userId || 'system',
        actorLabel: getAuditActor().actorLabel, // Audit Phase 0: frozen human actor at write time
        updatedByUuid: userUuid || null,
        source: 'cascade',
        notes: meterReplaced
          ? `Meter replaced. Old meter final: ${oldMeterFinal || currentRH}. New meter start: ${newMeterStart || value}. ${comments || ''}`
          : rhValidationBypassed
            ? `RH validation bypassed by Sail Admin. ${comments || ''}`.trim()
          : comments,
        meterReplaced: meterReplaced || false,
        isRenewalReset: isRenewalReset || false,
        renewalActionType: renewalActionType || null,
        renewalReason: renewalReason || null,
        renewalReference: renewalReference || null,
        renewalEvidenceUrls: renewalEvidenceUrls || null,
        componentCode: parent.componentCode || null,
        componentName: parent.name || null,
      };

      // Meter replacement: the master's TOTAL increases by the new meter reading (newRH),
      // because the old reading is preserved in meterReplacedLastRh. The normal-path delta
      // (newRH - currentRH) would be hugely negative on a meter reset (old large reading ->
      // fresh ~0 reading) and collapse every inherited component, so use the true Total
      // change instead. For a normal update both expressions equal the master's RH increase.
      inheritedDelta = meterReplaced ? newRH : (newRH - currentRH);
      structuralDelta = mode === 'addDelta' ? value : (newRH - currentRH);
    };

    let checkStoredParent: ((parent: Component) => void) | undefined;
    if (parentResult.length > 0) {
      const parent = parentResult[0];
      // Reads stay outside the transaction; enforce the state-dependent checks
      // only after the locked replay lookup for identified operations.
      let winningDay: Date | undefined;
      if (!rhValidationBypassed) {
        const { selectWinningRhEvent } = await import('./modules/running-hours/rhEventComparator');
        const { getPool } = await import('./db');
        const winner = await selectWinningRhEvent(await getPool(), resolvedParentId);
        winningDay = winner?.readingDay;
      }
      checkStoredParent = (parent: Component) => {
      currentRH = parseFloat(parent.currentCumulativeRH || parent.rhCurrentMaster || '0');
      const requestedRH = meterReplaced
        ? value
        : mode === 'addDelta'
          ? currentRH + value
          : value;
      enforceFreshRHMonotonicity({
        currentRH,
        submittedRH: requestedRH,
        currentRHDate: parent.lastUpdated || null,
        submittedRHDate: dateUpdated,
        approvedReset: !!meterReplaced || !!isRenewalReset,
      });

      if (!rhValidationBypassed) {
        // VALIDATION 1: Date Rule - Check if entry date is not earlier than latest saved RH entry date
        // Task #427: the date guard uses the SAME winner selection as every other
        // RH consumer (shared calendar-day parser + latest-reading-wins ranking).
        {
          if (winningDay) {
            const newDay = parseReadingDayStrict(dateUpdated);
            if (newDay && newDay.getTime() < winningDay.getTime()) {
              throw new Error(`Invalid date. You cannot add a Running Hours entry earlier than the latest saved entry date (${formatReadingDay(winningDay)}).`);
            }
          }
        }

        // VALIDATION 2: Value Rule - RH must never go backwards (except when isRenewalReset is true for 0)
        if (mode === 'setTotal' && value < currentRH && !meterReplaced && !isRenewalReset) {
          throw new Error(`Invalid Running Hours. Reading cannot be less than the last saved reading (Last: ${currentRH}).`);
        }

        // VALIDATION 3: When value is 0, isRenewalReset must be true
        if (mode === 'setTotal' && value === 0 && !isRenewalReset) {
          throw new Error('Running Hours cannot be set to 0 without confirming renewal/replacement.');
        }
      }

      // Compute all derived values from the Phase-1 read (recomputed inside the tx
      // after locking — see below).
      computeDerived(parent);
      };
      if (!params.requestIdentity) checkStoredParent(parent);

      // If parent is MASTER, fetch inherited components for cascade (read outside tx)
      if (parent.rhCounterType === 'MASTER') {
        const masterComponentCode = parent.componentCode || '';
        const masterVesselId = parent.vesselId;

        if (!masterVesselId) {
          console.warn(`⚠️ [updateRunningHoursBulk] Cannot determine vesselId for master "${parentComponentId}" - skipping inherited cascade to prevent cross-vessel leak`);
        } else {
          inheritedComponents = await db.select().from(components)
            .where(and(
              eq(components.rhCounterType, 'INHERITED'),
              eq(components.vesselId, masterVesselId),
              or(
                eq(components.rhMasterComponentId, resolvedParentId),
                eq(components.rhMasterComponentId, parentComponentId),
                eq(components.rhMasterComponentId, masterComponentCode),
                eq(components.rhCounterSource, masterComponentCode)
              )
            ));
        }
      }
    } else {
      // No parent resolved: delta for structural children falls back to the raw value
      structuralDelta = mode === 'addDelta' ? value : newRH;
    }

    // ── Phase 2: All writes in one transaction ──
    const result = await db.transaction(async (tx): Promise<RhCascadeResult> => {
      let updatedComponents = 0;
      let auditsCreated = 0;
      let metadata: Pick<RhCascadeResult, 'noChange' | 'validation'> = {};
      const finish = async (): Promise<RhCascadeResult> => {
        const result = { updatedComponents, auditsCreated, workOrdersGenerated: 0, workOrders: [], ...metadata };
        if (params.requestIdentity) await saveRhCascadeRequest(tx, params.requestIdentity, result, userUuid);
        return result;
      };

      if (params.requestIdentity) {
        // Request lock also serializes accidental reuse on DIFFERENT components.
        // Always acquire it before the component lock to avoid lock-order cycles.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`rh-request:${params.requestIdentity.requestId}`}))`);
        const replay = await findRhCascadeRequest(params.requestIdentity, tx);
        if (replay) return replay;
      }

      // Parent update + audit
      if (parentResult.length > 0) {
        // Duplicate-submission guard (Task #374): serialize concurrent updates of the
        // same component, then RE-READ the parent inside the transaction and recompute
        // every derived value. Component totals are absolute (idempotent), but stamp
        // accrual is delta-based — without this, two overlapping identical submissions
        // both read the stale value and each add the same delta to installed stamps.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${resolvedParentId}))`);
        const freshParentResult = await tx.select().from(components)
          .where(eq(components.cuuid, resolvedParentId))
          .limit(1);
        if (freshParentResult.length > 0) {
          computeDerived(freshParentResult[0]);
        }
        const freshParent = freshParentResult[0] || parentResult[0];
        if (params.validateFreshParent) {
          metadata = params.validateFreshParent(freshParent);
          if (metadata.noChange) return finish();
        }
        if (params.requestIdentity) checkStoredParent?.(freshParent);
        // checkStoredParent used the pre-lock baseline only for legacy guards;
        // restore all derived values from the locked, fresh component.
        computeDerived(freshParent);
        const monotonicity = enforceFreshRHMonotonicity({
          currentRH,
          submittedRH: newRH,
          currentRHDate: freshParent.lastUpdated || null,
          submittedRHDate: dateUpdated,
          approvedReset: !!meterReplaced || !!isRenewalReset,
        });
        if (monotonicity.reason === 'EQUAL_CURRENT_RH') {
          return finish();
        }

        // Re-read the inherited children's VALUES inside the locked tx too: their
        // per-child current RH must not come from the stale pre-lock read, or a
        // waiting duplicate would overwrite the first submission's child updates.
        if (inheritedComponents.length > 0) {
          inheritedComponents = await tx.select().from(components)
            .where(inArray(components.cuuid, inheritedComponents.map((i: any) => i.cuuid)));
        }

        await tx.update(components)
          .set(updateData)
          .where(eq(components.cuuid, resolvedParentId));

        const parentAuditResult = await tx.insert(runningHoursAudit).values(parentAuditValues).returning();
        // Sync field logging — parent audit INSERT
        await logFieldChanges('running_hours_audit', parentAuditResult[0].rhauuid, parentAuditResult[0].vesselId || null, null, parentAuditResult[0], userId || 'system', tx);

        // RH follows the Stamp: accrue the DELTA onto the parent's Installed rotational item
        // (Task #369). Skipped on meter replacement / renewal reset — those are baseline
        // resets, not hours actually run by the stamp.
        if (!meterReplaced && !isRenewalReset) {
          await this.accrueStampRhDelta(tx, freshParent.vesselId, freshParent.currentStamp, newRH - currentRH, dateUpdated, userId || null);
        }

        updatedComponents++;
        auditsCreated++;

        // Inherited components cascade (if MASTER)
        for (const inherited of inheritedComponents) {
          const inheritedCurrentRH = parseFloat(inherited.currentCumulativeRH || inherited.rhCurrentInheritedCached || '0');
          // Inherited components mirror the master's TOTAL running hours. They never carry their
          // own meterReplacedLastRh, so currentCumulativeRH must accumulate the full total change.
          // Clamp non-negative for parity with updateMasterRunningHours.
          const newInheritedRH = Math.max(0, inheritedCurrentRH + inheritedDelta);

          await tx.update(components)
            .set({
              // Cache the master's TOTAL (meterReplacedLastRh + newRH), not the raw new meter
              // reading, so the inherited display matches the master after a meter replacement.
              rhCurrentInheritedCached: masterTotalRH.toString(),
              rhInheritedUpdatedAt: readingDate,
              currentCumulativeRH: newInheritedRH.toString(),
              lastUpdated: dateUpdated,
              updatedAt: now
            })
            .where(eq(components.cuuid, inherited.cuuid));

          const inheritedAuditResult = await tx.insert(runningHoursAudit).values({
            vesselId: inherited.vesselId || 'unknown',
            componentId: inherited.cuuid,
            previousRH: inheritedCurrentRH.toString(),
            newRH: newInheritedRH.toString(),
            cumulativeRH: newInheritedRH.toString(),
            dateUpdatedLocal: dateUpdated,
            dateUpdatedTZ: 'UTC',
            enteredAtUTC: now,
            userId: userId || 'system',
            actorLabel: getAuditActor().actorLabel, // Audit Phase 0: frozen human actor at write time
            updatedByUuid: userUuid || null,
            source: 'inherited_cascade',
            // Cascade description intentionally not persisted; mapping to notes requires a separate approved change.
          }).returning();
          // Sync field logging — inherited audit INSERT
          await logFieldChanges('running_hours_audit', inheritedAuditResult[0].rhauuid, inherited.vesselId || null, null, inheritedAuditResult[0], userId || 'system', tx);

          // RH follows the Stamp: accrue the DELTA onto the inherited child's Installed item (Task #369)
          if (!meterReplaced && !isRenewalReset) {
            await this.accrueStampRhDelta(tx, inherited.vesselId || parentResult[0]?.vesselId || null, inherited.currentStamp, inheritedDelta, dateUpdated, userId || null);
          }

          updatedComponents++;
          auditsCreated++;
        }
      }

      // Skip structural children that were already updated by the inherited RH cascade above.
      // A component can be BOTH an RH-inherited component and a structural child (parentId).
      // The structural loop uses structuralDelta (newRH - currentRH), which is strongly negative
      // on a meter reset and would overwrite the correct inherited values written above (and
      // re-cache the raw meter reading). Process each overlapping row exactly once via the
      // meter-replacement-aware inherited cascade.
      const inheritedCuuidSet = new Set(inheritedComponents.map((i: any) => i.cuuid));

      // Re-read structural children's values inside the locked tx (Task #374): their
      // delta math must not run on stale pre-lock reads.
      const freshChildren = children.length > 0
        ? await tx.select().from(components)
            .where(inArray(components.cuuid, children.map((c: any) => c.cuuid)))
        : [];

      // Preserve the existing parent/child cascade invariant: every structural
      // child receives the parent's exact delta. An authorized downward
      // correction must therefore fail atomically when that delta would make a
      // child negative, rather than clamping only that child and causing it to
      // diverge from its parent.
      for (const child of freshChildren) {
        if (inheritedCuuidSet.has(child.cuuid)) continue;
        const childCurrentRH = parseFloat(child.currentCumulativeRH || '0');
        if (!Number.isFinite(childCurrentRH) || childCurrentRH + structuralDelta < 0) {
          throw new Error(
            `Running Hours correction would make structural child "${child.componentCode || child.name || child.cuuid}" negative.`
          );
        }
      }

      // Update all structural children (by parentId hierarchy)
      for (const child of freshChildren) {
        if (inheritedCuuidSet.has(child.cuuid)) continue;

        const childCurrentRH = parseFloat(child.currentCumulativeRH || '0');
        const childNewRH = childCurrentRH + structuralDelta;

        const childUpdateData: any = {
          currentCumulativeRH: childNewRH.toString(),
          lastUpdated: dateUpdated,
          updatedAt: now
        };

        if (child.rhCounterType === 'MASTER') {
          childUpdateData.rhCurrentMaster = childNewRH.toString();
          childUpdateData.rhMasterUpdatedAt = now;
        }

        if (child.rhCounterType === 'INHERITED' && child.rhMasterComponentId === parentComponentId) {
          // Cache the master's TOTAL, not the raw new meter reading, so a meter replacement
          // does not collapse the inherited display on this path (reached only when the inherited
          // cascade was bypassed, e.g. master vesselId unresolved).
          childUpdateData.rhCurrentInheritedCached = masterTotalRH.toString();
          childUpdateData.rhInheritedUpdatedAt = now;
        }

        await tx.update(components)
          .set(childUpdateData)
          .where(eq(components.cuuid, child.cuuid));

        const childAuditResult = await tx.insert(runningHoursAudit).values({
          vesselId: child.vesselId || 'unknown',
          componentId: child.cuuid,
          previousRH: childCurrentRH.toString(),
          newRH: childNewRH.toString(),
          cumulativeRH: childNewRH.toString(),
          dateUpdatedLocal: dateUpdated,
          dateUpdatedTZ: 'UTC',
          enteredAtUTC: now,
          userId: userId || 'system',
          actorLabel: getAuditActor().actorLabel, // Audit Phase 0: frozen human actor at write time
          updatedByUuid: userUuid || null,
          source: 'cascade',
          // Cascade description intentionally not persisted; mapping to notes requires a separate approved change.
        }).returning();
        // Sync field logging — structural child audit INSERT
        await logFieldChanges('running_hours_audit', childAuditResult[0].rhauuid, child.vesselId || null, null, childAuditResult[0], userId || 'system', tx);

        // RH follows the Stamp: accrue the DELTA onto the structural child's Installed item (Task #369)
        if (!meterReplaced && !isRenewalReset) {
          await this.accrueStampRhDelta(tx, child.vesselId, child.currentStamp, structuralDelta, dateUpdated, userId || null);
        }

        updatedComponents++;
        auditsCreated++;
      }

      return finish();
    });

    return result;
  }

  async bulkCreateComponents(componentsData: InsertComponent[]): Promise<Component[]> {
    if (componentsData.length === 0) return [];
    const db = await getDb();
    const result = await db.insert(components).values(componentsData.map(component => ({ id: sql`default`, ...component }))).returning();
    return result;
  }

  async bulkUpdateComponents(updates: { id: string; cuuid: string; data: Partial<Component> }[]): Promise<Component[]> {
    const db = await getDb();
    const results: Component[] = [];
    
    for (const update of updates) {
      const { id: _, ...updateData } = update.data as any;
      const result = await db.update(components)
        .set(updateData)
        .where(eq(components.cuuid, update.cuuid))
        .returning();
      if (result.length > 0) {
        results.push(result[0]);
      }
    }
    
    return results;
  }


  async archiveComponentsByIds(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const db = await getDb();
    const result = await db.update(components)
      .set({ isActive: false })
      .where(inArray(components.cuuid, ids))
      .returning();
    return result.length;
  }

  async getComponentsByCodes(codes: string[], vesselId?: string): Promise<Map<string, Component>> {
    if (codes.length === 0) return new Map();
    const db = await getDb();
    
    let results: Component[];
    if (vesselId) {
      results = await db.select().from(components)
        .where(and(
          inArray(components.componentCode, codes),
          eq(components.vesselId, vesselId)
        ));
    } else {
      results = await db.select().from(components)
        .where(inArray(components.componentCode, codes));
    }
    
    const resultMap = new Map<string, Component>();
    for (const comp of results) {
      if (comp.componentCode) {
        resultMap.set(comp.componentCode, comp);
      }
    }
    return resultMap;
  }

  async archiveComponent(id: string): Promise<Component> {
    const db = await getDb();
    const result = await db.update(components)
      .set({ isActive: false })
      .where(or(eq(components.cuuid, id), eq(components.id, id)))
      .returning();
    if (result.length === 0) {
      throw new Error(`Component not found: ${id}`);
    }
    return result[0];
  }

  async archiveJob(id: string): Promise<Job> {
    const db = await getDb();
    const result = await db.update(jobs)
      .set({ isActive: false })
      .where(or(eq(jobs.juuid, id), eq(jobs.id, id)))
      .returning();
    if (result.length === 0) {
      throw new Error(`Job not found: ${id}`);
    }
    return result[0];
  }

  async archiveWorkOrder(id: string): Promise<WorkOrder> {
    const db = await getDb();
    const existingWO = await this.getWorkOrder(id);
    const result = await db.update(workOrders)
      .set({ isActive: false })
      .where(or(eq(workOrders.wouuid, id), eq(workOrders.id, id)))
      .returning();
    if (result.length === 0) {
      throw new Error(`WorkOrder not found: ${id}`);
    }
    // Sync field logging — archiveWorkOrder (soft-delete)
    if (existingWO) {
      try { await logFieldChanges('work_orders', result[0].wouuid, result[0].vesselId || null, existingWO, result[0], 'system'); } catch (e) { console.error('[FieldLogger] WO archive:', e); }
    }
    return result[0];
  }

  async calculateAndUpdateRecurringDefects(vesselId: string): Promise<void> {
    // Recalculate recurring defects for a vessel
    const db = await getDb();
    const vesselDefects = await db.select().from(defects)
      .where(eq(defects.vesselId, vesselId));
    
    // Group defects by defect type/category to find recurrences
    const defectGroups = new Map<string, typeof vesselDefects>();
    
    for (const defect of vesselDefects) {
      const key = `${defect.vesselId}-${defect.defectCategory || 'uncategorized'}`;
      if (!defectGroups.has(key)) {
        defectGroups.set(key, []);
      }
      defectGroups.get(key)!.push(defect);
    }
    
    // Mark groups with 2+ defects as recurring
    for (const [key, group] of Array.from(defectGroups)) {
      if (group.length >= 2) {
        for (const defect of group) {
          const [updated] = await db.update(defects)
            .set({ updatedAt: new Date() })
            .where(eq(defects.duuid, defect.duuid))
            .returning();
          // Sync field logging — calculateAndUpdateRecurringDefects
          if (updated) {
            try { await logFieldChanges('defects', defect.duuid, defect.vesselId || null, defect, updated, 'system'); } catch (e) { console.error('[FieldLogger] defect recurring:', e); }
          }
        }
      }
    }
  }

  async recalculateAllRecurringDefects(): Promise<void> {
    const db = await getDb();
    const allVessels = await db.select().from(vessels);
    
    for (const vessel of allVessels) {
      await this.calculateAndUpdateRecurringDefects(vessel.id);
    }
  }

  async purgeJobsAndLinkedData(vesselId: string): Promise<{ jobsDeleted: number; workOrdersDeleted: number }> {
    const db = await getDb();
    
    // Get all jobs for this vessel
    const vesselJobs = await db.select().from(jobs)
      .where(eq(jobs.vesselId, vesselId));
    
    const jobIds = vesselJobs.map(j => j.juuid);
    let workOrdersDeleted = 0;

    // Delete work orders linked to these jobs
    if (jobIds.length > 0) {
      const woResult = await db.delete(workOrders)
        .where(inArray(workOrders.jobId, jobIds))
        .returning();
      workOrdersDeleted = woResult.length;
    }
    
    // Delete the jobs
    const jobResult = await db.delete(jobs)
      .where(eq(jobs.vesselId, vesselId))
      .returning();
    
    return { jobsDeleted: jobResult.length, workOrdersDeleted };
  }

  async getVesselsByFleet(fleetId: string, options: { includeDeleted?: boolean } = {}): Promise<Vessel[]> {
    const db = await getDb();
    return await db.select().from(vessels).where(options.includeDeleted
      ? eq(vessels.fleetId, fleetId)
      : and(eq(vessels.fleetId, fleetId), or(eq(vessels.isDeleted, false), isNull(vessels.isDeleted))));
  }

  async getVesselsWithFleets(options: { includeDeleted?: boolean } = {}): Promise<Array<Vessel & { fleetName?: string; fleetCode?: string }>> {
    const db = await getDb();
    const allVessels = options.includeDeleted
      ? await db.select().from(vessels)
      : await db.select().from(vessels).where(or(eq(vessels.isDeleted, false), isNull(vessels.isDeleted)));
    const allFleets = await db.select().from(fleets);
    
    const fleetMap = new Map(allFleets.map(f => [f.id, f]));
    
    return allVessels.map(vessel => {
      const fleet = vessel.fleetId ? fleetMap.get(vessel.fleetId) : undefined;
      return {
        ...vessel,
        fleetName: fleet?.name,
        fleetCode: fleet?.code,
      };
    });
  }

  async getFleetAdminMetrics(): Promise<{
    totalMakers: number;
    totalModels: number;
    totalFleetComponents: number;
    totalMasterLists: number;
  }> {
    const db = await getDb();
    
    const makersResult = await db.select({ count: sql<number>`count(*)` }).from(makers);
    const masterListsResult = await db.select({ count: sql<number>`count(*)` }).from(masterLists);
    const fleetComponentsResult = await db.select({ count: sql<number>`count(*)` })
      .from(components)
      .where(eq(components.dataScope, 'fleet'));
    
    // Count unique models from components
    const modelsResult = await db.select({ count: sql<number>`count(distinct model)` })
      .from(components)
      .where(sql`model is not null`);
    
    return {
      totalMakers: Number(makersResult[0]?.count || 0),
      totalModels: Number(modelsResult[0]?.count || 0),
      totalFleetComponents: Number(fleetComponentsResult[0]?.count || 0),
      totalMasterLists: Number(masterListsResult[0]?.count || 0),
    };
  }

  // ============= FLEET VESSEL MAPPING (Rule #16) =============
  

  async deleteFleetVesselMapping(id: string): Promise<void> {
    const db = await getDb();
    await db.delete(fleetVesselMapping)
      .where(eq(fleetVesselMapping.id, parseInt(id)));
  }


  // ============= POSTPONED WO REAPPEARANCE (Rule #5) =============
  
  async checkAndRevertPostponedWorkOrders(vesselId?: string): Promise<{
    revertedCount: number;
    revertedWorkOrders: WorkOrder[];
  }> {
    const db = await getDb();
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    
    // Find postponed work orders past their postponed date.
    // "Awaiting Office Approval" WOs are intentionally excluded — they must not
    // be auto-reverted until the office acts. Only "Postponed" (legacy) and
    // "Postponement Approved" (Plan B) WOs are eligible.
    let query = db.select().from(workOrders)
      .where(and(
        or(
          eq(workOrders.status, 'Postponed'),
          eq(workOrders.status, 'Postponement Approved')
        ),
        eq(workOrders.isActive, true)
      ));
    
    const postponedWOs = await query;
    const revertedWorkOrders: WorkOrder[] = [];
    
    for (const wo of postponedWOs) {
      // Check if vessel filter applies
      if (vesselId && wo.vesselId !== vesselId) continue;
      
      // Check if postponed date has passed
      // Postponement expiry not implemented; stored dates use DD-Mon-YYYY, so a separate approved task must handle parsing before activating it.
    }
    
    return {
      revertedCount: revertedWorkOrders.length,
      revertedWorkOrders,
    };
  }

  // ============= COMPONENT VESSEL MAPPING =============
  
  async getComponentVesselMappings(): Promise<any[]> {
    const db = await getDb();
    const rows = await db
      .select({
        id: fleetComponentMapping.id,
        fleetEquipmentCode: fleetComponentMapping.fleetEquipmentCode,
        vesselCode: fleetComponentMapping.vesselCode,
        componentCode: fleetComponentMapping.componentCode,
        componentId: fleetComponentMapping.componentId,
        componentName: fleetComponentMapping.componentName,
        mappedBy: fleetComponentMapping.mappedBy,
        mappedAt: fleetComponentMapping.mappedAt,
        isActive: fleetComponentMapping.isActive,
        vesselName: vessels.name,
      })
      .from(fleetComponentMapping)
      .leftJoin(vessels, eq(fleetComponentMapping.vesselCode, vessels.vuuid));
    return rows;
  }

  async createComponentVesselMapping(data: {
    fleetEquipmentCode: string;
    vesselCode: string;
    vesselName: string;
    componentCode?: string;
    componentName?: string;
    componentId?: string;
  }): Promise<any> {
    const db = await getDb();
    const componentCode = data.componentCode || data.fleetEquipmentCode;

    const result = await db.insert(fleetComponentMapping).values({
      fleetEquipmentCode: data.fleetEquipmentCode,
      vesselCode: data.vesselCode,
      componentCode: componentCode,
      componentName: data.componentName,
      componentId: data.componentId ?? null,
      mappedBy: 'admin',
    }).onConflictDoNothing({
      target: [fleetComponentMapping.fleetEquipmentCode, fleetComponentMapping.vesselCode, fleetComponentMapping.componentCode],
    }).returning();

    if (result.length > 0) {
      return result[0];
    }

    const existing = await db.select().from(fleetComponentMapping)
      .where(
        and(
          eq(fleetComponentMapping.fleetEquipmentCode, data.fleetEquipmentCode),
          eq(fleetComponentMapping.vesselCode, data.vesselCode),
          eq(fleetComponentMapping.componentCode, componentCode),
        )
      )
      .limit(1);
    return existing[0];
  }

  async deleteComponentVesselMapping(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(fleetComponentMapping)
      .where(eq(fleetComponentMapping.id, id));
  }

  // ============= PMS VESSEL SETTINGS =============
  
  async createOrUpdatePmsVesselSettings(settings: InsertPmsVesselSettings): Promise<PmsVesselSettings> {
    const db = await getDb();
    
    // Check if settings exist for this vessel
    const existing = await db.select().from(pmsVesselSettings)
      .where(eq(pmsVesselSettings.vesselId, settings.vesselId))
      .limit(1);
    
    if (existing.length > 0) {
      // Update existing
      const result = await db.update(pmsVesselSettings)
        .set({ ...settings, updatedAt: new Date() })
        .where(eq(pmsVesselSettings.vesselId, settings.vesselId))
        .returning();
      return result[0];
    } else {
      // Create new
      const result = await db.insert(pmsVesselSettings).values(settings).returning();
      return result[0];
    }
  }

  // ============= COMPANY STANDARD GRACE SETTINGS =============

  async getCompanyStandardGraceSettings(): Promise<CompanyStandardGraceSettings | undefined> {
    const db = await getDb();
    const result = await db.select().from(companyStandardGraceSettings).limit(1);
    return result[0];
  }

  async upsertCompanyStandardGraceSettings(settings: InsertCompanyStandardGraceSettings): Promise<CompanyStandardGraceSettings> {
    const db = await getDb();
    const existing = await db.select().from(companyStandardGraceSettings).limit(1);
    
    if (existing.length > 0) {
      const result = await db.update(companyStandardGraceSettings)
        .set({ ...settings, updatedAt: new Date() })
        .where(eq(companyStandardGraceSettings.id, existing[0].id))
        .returning();
      return result[0];
    } else {
      const result = await db.insert(companyStandardGraceSettings).values(settings).returning();
      return result[0];
    }
  }

  async getCompanyApprovalSettings(): Promise<CompanyApprovalSettings | undefined> {
    const db = await getDb();
    const result = await db.select().from(companyApprovalSettings).limit(1);
    return result[0];
  }

  async upsertCompanyApprovalSettings(settings: { superintendentLockEnabled: boolean; updatedBy?: string | null }): Promise<CompanyApprovalSettings> {
    const db = await getDb();
    const existing = await db.select().from(companyApprovalSettings).limit(1);

    if (existing.length > 0) {
      // updated_at bump is what the ONE_WAY_SHORE_TO_SHIP gather keys on.
      const result = await db.update(companyApprovalSettings)
        .set({ superintendentLockEnabled: settings.superintendentLockEnabled, updatedBy: settings.updatedBy ?? null, updatedAt: new Date() })
        .where(eq(companyApprovalSettings.id, existing[0].id))
        .returning();
      return result[0];
    } else {
      const result = await db.insert(companyApprovalSettings)
        .values({ singletonKey: 'ACTIVE', superintendentLockEnabled: settings.superintendentLockEnabled, updatedBy: settings.updatedBy ?? null })
        .returning();
      return result[0];
    }
  }

  async getDefectApprovalSettings(): Promise<DefectApprovalSettings | undefined> {
    const db = await getDb();
    const result = await db.select().from(defectApprovalSettings)
      .where(eq(defectApprovalSettings.singletonKey, 'default'))
      .limit(1);
    return result[0];
  }

  async upsertDefectApprovalSettings(settings: {
    longExtensionDays: number;
    showRejectedClosuresOnReport: boolean;
    updatedByUuid?: string | null;
  }): Promise<DefectApprovalSettings> {
    const db = await getDb();
    const values = {
      longExtensionDays: settings.longExtensionDays,
      showRejectedClosuresOnReport: settings.showRejectedClosuresOnReport,
      updatedByUuid: settings.updatedByUuid ?? null,
      updatedAt: new Date(),
    };
    const result = await db.insert(defectApprovalSettings)
      .values({
        singletonKey: 'default',
        ...values,
        createdByUuid: settings.updatedByUuid ?? null,
      })
      .onConflictDoUpdate({
        target: defectApprovalSettings.singletonKey,
        set: values,
      })
      .returning();
    return result[0];
  }

  async hasActiveUserVesselAssignment(userUuid: string, vesselId: string): Promise<boolean> {
    const db = await getDb();
    const result = await db.select({ id: masterUserVessels.id }).from(masterUserVessels)
      .where(and(
        eq(masterUserVessels.userUuid, userUuid),
        eq(masterUserVessels.vesselId, vesselId),
        eq(masterUserVessels.isActive, true),
      ))
      .limit(1);
    return result.length > 0;
  }

  // ============= FLEET MANAGEMENT =============

  async getAllFleets(): Promise<Fleet[]> {
    const db = await getDb();
    return await db.select().from(fleets)
      .orderBy(asc(fleets.name));
  }

  async getFleetById(id: string): Promise<Fleet | undefined> {
    const db = await getDb();
    const result = await db.select().from(fleets)
      .where(eq(fleets.id, id))
      .limit(1);
    return result[0];
  }

  async assignVesselToFleet(vesselId: string, fleetId: string | null): Promise<Vessel> {
    const db = await getDb();
    const result = await db.update(vessels)
      .set({ fleetId: fleetId, updatedAt: new Date() })
      .where(eq(vessels.vuuid, vesselId))
      .returning();
    
    if (result.length === 0) {
      throw new Error(`Vessel not found: ${vesselId}`);
    }
    return result[0];
  }

  // ============= INVENTORY MANAGEMENT: LOCATIONS =============

  async getLocations(vesselId: string): Promise<Location[]> {
    const db = await getDb();
    return await db.select().from(locations)
      .where(eq(locations.vesselId, vesselId))
      .orderBy(asc(locations.locationName));
  }

  async getLocationById(id: number): Promise<Location | undefined> {
    const db = await getDb();
    const result = await db.select().from(locations).where(eq(locations.id, id));
    return result[0];
  }

  async getLocationByName(vesselId: string, locationName: string): Promise<Location | undefined> {
    const db = await getDb();
    const normalizedName = locationName.trim().toUpperCase();
    const result = await db.select().from(locations)
      .where(and(
        eq(locations.vesselId, vesselId),
        sql`UPPER(TRIM(${locations.locationName})) = ${normalizedName}`
      ));
    return result[0];
  }

  async createLocation(location: InsertLocation): Promise<Location> {
    const db = await getDb();
    const normalizedName = location.locationName.trim();
    const result = await db.insert(locations).values({
      ...location,
      locationName: normalizedName,
    }).returning();
    return result[0];
  }

  async findLocationStrict(vesselId: string, locationName: string): Promise<Location> {
    const existing = await this.getLocationByName(vesselId, locationName);
    if (!existing) {
      throw new Error(`Location "${locationName}" not found for this vessel. Please import or add the location first.`);
    }
    return existing;
  }

  async findOrCreateLocation(vesselId: string, locationName: string, createdBy: string): Promise<Location> {
    const existing = await this.getLocationByName(vesselId, locationName);
    if (existing) {
      return existing;
    }
    return await this.createLocation({
      vesselId,
      locationName: locationName.trim(),
      createdBy,
    });
  }

  async updateLocation(id: number, data: Partial<Location>): Promise<Location> {
    const db = await getDb();
    const existingLoc = await this.getLocationById(id);
    const result = await db.update(locations)
      .set(data)
      .where(eq(locations.id, id))
      .returning();
    if (!result[0]) {
      throw new Error(`Location ${id} not found`);
    }
    // Sync field logging — updateLocation
    if (existingLoc) {
      try { await logFieldChanges('locations', (existingLoc as any).luuid || String(id), existingLoc.vesselId || null, existingLoc, result[0], 'system'); } catch (e) { console.error('[FieldLogger] location update:', e); }
    }
    return result[0];
  }

  async deleteLocation(id: number): Promise<void> {
    const db = await getDb();
    await db.delete(locations).where(eq(locations.id, id));
  }

  // ============= INVENTORY MANAGEMENT: SPARE-COMPONENT LINKS =============

  async getSpareComponentLinks(vesselId: string): Promise<SpareComponentLink[]> {
    const db = await getDb();
    return await db.select().from(spareComponentLinks)
      .where(eq(spareComponentLinks.vesselId, vesselId));
  }

  async getSpareComponentLinksBySpare(spareId: number): Promise<SpareComponentLink[]> {
    const db = await getDb();
    return await db.select().from(spareComponentLinks)
      .where(eq(spareComponentLinks.spareId, spareId));
  }

  async getSpareComponentLinkCountByVessel(vesselId: string): Promise<number> {
    const db = await getDb();
    const result = await db.select({ count: sql<number>`count(*)` })
      .from(spareComponentLinks)
      .where(eq(spareComponentLinks.vesselId, vesselId));
    return Number(result[0]?.count ?? 0);
  }

  async getSpareComponentLinksByComponent(componentId: string): Promise<SpareComponentLink[]> {
    const db = await getDb();
    return await db.select().from(spareComponentLinks)
      .where(eq(spareComponentLinks.componentId, componentId));
  }

  async createSpareComponentLink(link: InsertSpareComponentLink, skipSiblingSync: boolean = false): Promise<SpareComponentLink> {
    const db = await getDb();

    try {
      const result = await db.insert(spareComponentLinks).values(link)
        .onConflictDoNothing({ target: [spareComponentLinks.spareId, spareComponentLinks.componentId, spareComponentLinks.vesselId] })
        .returning();

      if (result.length === 0) {
        const existing = await db.select().from(spareComponentLinks).where(
          and(
            eq(spareComponentLinks.spareId, link.spareId),
            eq(spareComponentLinks.componentId, link.componentId),
            eq(spareComponentLinks.vesselId, link.vesselId)
          )
        );
        return existing[0];
      }

      const created = result[0];

      // Sync field logging — spare_component_links INSERT
      try {
        await logFieldChanges('spare_component_links', (created as any).scluuid || String((created as any).id), link.vesselId || null, null, created, link.linkedBy || 'system');
      } catch (err) { console.error('[FieldLogger] SpareComponentLink create:', err); }

      if (!skipSiblingSync && link.componentId && link.vesselId) {
        try {
          await this.createSiblingLinks(link.spareId, link.spareUuid, link.componentId, link.vesselId, link.linkedBy);
        } catch (siblingError: any) {
          console.warn(`[createSpareComponentLink] Sibling sync failed for spare ${link.spareId}: ${siblingError.message}`);
        }
      }

      return created;
    } catch (insertError: any) {
      if (insertError.message?.includes('duplicate') || insertError.code === '23505') {
        const existing = await db.select().from(spareComponentLinks).where(
          and(
            eq(spareComponentLinks.spareId, link.spareId),
            eq(spareComponentLinks.componentId, link.componentId),
            eq(spareComponentLinks.vesselId, link.vesselId)
          )
        );
        if (existing.length > 0) return existing[0];
      }
      throw insertError;
    }
  }

  async getComponentSiblings(componentId: string): Promise<Array<{ cuuid: string; name: string | null }>> {
    const db = await getDb();
    const comp = await db.select().from(components).where(
      or(eq(components.cuuid, componentId), eq(components.id, componentId))
    );
    if (!comp[0] || !comp[0].parentId) return [];

    const siblings = await db.select({ cuuid: components.cuuid, name: components.name })
      .from(components)
      .where(and(
        eq(components.parentId, comp[0].parentId),
        sql`${components.cuuid} != ${componentId}`
      ));
    return siblings;
  }

  private async createSiblingLinks(
    spareId: number, spareUuid: string, componentId: string,
    vesselId: string, linkedBy: string
  ): Promise<number> {
    const siblings = await this.getComponentSiblings(componentId);
    if (siblings.length === 0) return 0;

    const existingLinks = await this.getSpareComponentLinksBySpare(spareId);
    const existingCompIds = new Set(existingLinks.map(l => l.componentId));
    let created = 0;

    for (const sibling of siblings) {
      if (existingCompIds.has(sibling.cuuid)) continue;
      try {
        await this.createSpareComponentLink({
          spareId,
          spareUuid,
          componentId: sibling.cuuid,
          vesselId,
          linkedBy,
        }, true);
        created++;
      } catch (e: any) {
        if (!e.message?.includes('duplicate')) {
          console.warn(`[createSiblingLinks] Failed to link spare ${spareId} → sibling ${sibling.cuuid}: ${e.message}`);
        }
      }
    }
    return created;
  }

  async backfillSiblingLinks(vesselId: string): Promise<{ linksCreated: number; sparesProcessed: number; errors: number }> {
    const db = await getDb();

    const result = await db.execute(sql`
      WITH existing_links AS (
        SELECT scl.spare_id, scl.spare_uuid, scl.component_id, scl.vessel_id, c.parent_id
        FROM spare_component_links scl
        JOIN components c ON c.cuuid = scl.component_id
        WHERE scl.vessel_id = ${vesselId} AND c.parent_id IS NOT NULL
      ),
      sibling_pairs AS (
        SELECT DISTINCT
          el.spare_id, el.spare_uuid, sib.cuuid AS sibling_cuuid, el.vessel_id
        FROM existing_links el
        JOIN components sib ON sib.parent_id = el.parent_id AND sib.cuuid != el.component_id
        WHERE NOT EXISTS (
          SELECT 1 FROM spare_component_links x
          WHERE x.spare_id = el.spare_id AND x.component_id = sib.cuuid
        )
      ),
      inserted AS (
        INSERT INTO spare_component_links (spare_id, spare_uuid, component_id, vessel_id, linked_by)
        SELECT spare_id, spare_uuid, sibling_cuuid, vessel_id, 'system-sibling-backfill'
        FROM sibling_pairs
        ON CONFLICT (spare_id, component_id, vessel_id) DO NOTHING
        RETURNING spare_id
      )
      SELECT
        (SELECT COUNT(*) FROM inserted) AS links_created,
        (SELECT COUNT(DISTINCT spare_id) FROM existing_links) AS spares_processed
    `);

    const row = (result as any).rows?.[0] || (result as any)[0] || {};
    return {
      linksCreated: Number(row.links_created || 0),
      sparesProcessed: Number(row.spares_processed || 0),
      errors: 0,
    };
  }

  async deleteSpareComponentLink(spareId: number, componentId: string): Promise<void> {
    const db = await getDb();
    // Fetch-before-delete for sync field logging
    const existing = await db.select().from(spareComponentLinks).where(
      and(eq(spareComponentLinks.spareId, spareId), eq(spareComponentLinks.componentId, componentId))
    );

    await db.delete(spareComponentLinks)
      .where(and(
        eq(spareComponentLinks.spareId, spareId),
        eq(spareComponentLinks.componentId, componentId)
      ));

    // Sync field logging — spare_component_links DELETE
    if (existing[0]) {
      try {
        const row = existing[0] as any;
        await logSoftDelete('spare_component_links', row.scluuid || String(row.id), row.vesselId || null, 'system');
      } catch (err) { console.error('[FieldLogger] SpareComponentLink delete:', err); }
    }
  }

  async getLinkedComponentsForSpare(spareId: number, vesselId?: string): Promise<Array<{ componentId: string; componentCode: string; componentName: string }>> {
    const db = await getDb();
    const conditions = [eq(spareComponentLinks.spareId, spareId)];
    if (vesselId) {
      conditions.push(eq(components.vesselId, vesselId));
    }
    const links = await db.select({
      componentId: spareComponentLinks.componentId,
      componentCode: components.componentCode,
      componentName: components.name,
    })
    .from(spareComponentLinks)
    .innerJoin(components, eq(spareComponentLinks.componentId, components.cuuid))
    .where(and(...conditions));
    
    return links.map(l => ({
      componentId: l.componentId,
      componentCode: l.componentCode || '',
      componentName: l.componentName || '',
    }));
  }

  // ============= JOB-COMPONENT LINKS (Many-to-Many for Shared Jobs) =============

  async getJobComponentLinks(vesselId: string): Promise<JobComponentLink[]> {
    const db = await getDb();
    return await db.select().from(jobComponentLinks)
      .where(eq(jobComponentLinks.vesselId, vesselId));
  }

  async getAllJobComponentLinks(): Promise<JobComponentLink[]> {
    const db = await getDb();
    return await db.select().from(jobComponentLinks);
  }

  async getMaintenanceHistoryByJobAndComponent(jobId: string, componentCode: string): Promise<any[]> {
    const db = await getDb();
    
    // First try to match by jobId directly
    let results = await db.select().from(componentMaintenanceHistory)
      .where(and(
        visibleMaintenanceHistory,
        eq(componentMaintenanceHistory.jobId, jobId),
        eq(componentMaintenanceHistory.componentCode, componentCode)
      ))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
    
    if (results.length > 0) return results;
    
    // Fallback: Match by jobNo in work_order_no (for legacy records without jobId)
    // WO format: "MKR-IN-00063-601.004.03-2026-001" -> jobNo is "MKR-IN-00063"
    const job = await db.select().from(jobs).where(eq(jobs.juuid, jobId)).limit(1);
    if (job.length === 0 || !job[0].jobNo) return [];
    
    const jobNo = job[0].jobNo;
    const vessel = job[0].vesselId
      ? await db.select({ vCode: vessels.vCode }).from(vessels).where(eq(vessels.vuuid, job[0].vesselId)).limit(1)
      : [];
    const vesselCode = vessel[0]?.vCode;
    
    // Get all maintenance history for this component, then filter by jobNo match
    const allRecords = await db.select().from(componentMaintenanceHistory)
      .where(and(visibleMaintenanceHistory, eq(componentMaintenanceHistory.componentCode, componentCode),
        or(eq(componentMaintenanceHistory.vesselCode, job[0].vesselId ?? ''),
          eq(componentMaintenanceHistory.vesselCode, vesselCode ?? ''))))
      .orderBy(desc(componentMaintenanceHistory.dateCompleted));
    
    // Legacy and vessel-prefixed work order numbers both resolve to the
    // underlying job number before comparison.
    return allRecords.filter(record => {
      if (!record.workOrderNo) return false;
      return extractJobNoFromWorkOrderNo(record.workOrderNo, vesselCode) === jobNo;
    });
  }

  async getJobComponentLinksByJob(jobId: string): Promise<JobComponentLink[]> {
    const db = await getDb();
    return await db.select().from(jobComponentLinks)
      .where(eq(jobComponentLinks.jobId, jobId));
  }

  async getJobComponentLinksByComponent(componentId: string): Promise<JobComponentLink[]> {
    const db = await getDb();
    return await db.select().from(jobComponentLinks)
      .where(eq(jobComponentLinks.componentId, componentId));
  }

  async createJobComponentLink(link: InsertJobComponentLink): Promise<JobComponentLink> {
    const db = await getDb();
    const result = await db.insert(jobComponentLinks).values(link).returning();
    return result[0];
  }

  async deleteJobComponentLink(jobId: string, componentId: string): Promise<void> {
    const db = await getDb();
    await db.delete(jobComponentLinks)
      .where(and(
        eq(jobComponentLinks.jobId, jobId),
        eq(jobComponentLinks.componentId, componentId)
      ));
  }

  async getLinkedComponentsForJob(jobId: string): Promise<Array<{ componentId: string; componentCode: string; componentName: string }>> {
    const db = await getDb();
    const links = await db.select({
      componentId: jobComponentLinks.componentId,
      componentCode: components.componentCode,
      componentName: components.name,
    })
    .from(jobComponentLinks)
    .innerJoin(components, eq(jobComponentLinks.componentId, components.cuuid))
    .where(eq(jobComponentLinks.jobId, jobId));
    
    return links.map(l => ({
      componentId: l.componentId,
      componentCode: l.componentCode || '',
      componentName: l.componentName || '',
    }));
  }

  /**
   * Batch variant of getLinkedComponentsForJob — fetches links for MANY jobs in
   * a single query and returns them grouped by jobId. Used by the job-due
   * scanner to KILL the per-job N+1 (previously one query per RH/Dual job).
   * Jobs with no links are simply absent from the returned map.
   */
  async getLinkedComponentsForJobs(jobIds: string[]): Promise<Map<string, Array<{ componentId: string; componentCode: string; componentName: string }>>> {
    const result = new Map<string, Array<{ componentId: string; componentCode: string; componentName: string }>>();
    if (!jobIds || jobIds.length === 0) return result;

    const db = await getDb();
    const links = await db.select({
      jobId: jobComponentLinks.jobId,
      componentId: jobComponentLinks.componentId,
      componentCode: components.componentCode,
      componentName: components.name,
    })
    .from(jobComponentLinks)
    .innerJoin(components, eq(jobComponentLinks.componentId, components.cuuid))
    .where(inArray(jobComponentLinks.jobId, jobIds));

    for (const l of links) {
      const arr = result.get(l.jobId) ?? [];
      arr.push({
        componentId: l.componentId,
        componentCode: l.componentCode || '',
        componentName: l.componentName || '',
      });
      result.set(l.jobId, arr);
    }
    return result;
  }

  async getLinkedJobsForComponent(componentId: string): Promise<Array<{ jobId: string; jobNo: string; jobTitle: string }>> {
    const db = await getDb();
    const links = await db.select({
      jobId: jobComponentLinks.jobId,
      jobNo: jobs.jobNo,
      jobTitle: jobs.jobTitle,
    })
    .from(jobComponentLinks)
    .innerJoin(jobs, eq(jobComponentLinks.jobId, jobs.juuid))
    .where(eq(jobComponentLinks.componentId, componentId));
    
    return links.map(l => ({
      jobId: l.jobId,
      jobNo: l.jobNo || '',
      jobTitle: l.jobTitle || '',
    }));
  }

  // ============= INVENTORY MANAGEMENT: SPARE LOCATION STOCK =============

  async getSpareLocationStock(spareId: number): Promise<SpareLocationStock[]> {
    const db = await getDb();
    return await db.select().from(spareLocationStock)
      .where(eq(spareLocationStock.spareId, spareId));
  }

  async getSpareLocationStockByLocation(locationId: number): Promise<SpareLocationStock[]> {
    const db = await getDb();
    return await db.select().from(spareLocationStock)
      .where(eq(spareLocationStock.locationId, locationId));
  }

  async getSpareLocationStockItem(spareId: number, locationId: number): Promise<SpareLocationStock | undefined> {
    const db = await getDb();
    const result = await db.select().from(spareLocationStock)
      .where(and(
        eq(spareLocationStock.spareId, spareId),
        eq(spareLocationStock.locationId, locationId)
      ));
    return result[0];
  }

  async upsertSpareLocationStock(data: Omit<InsertSpareLocationStock, 'spareUuid'> & { spareUuid?: string }, txConn?: any): Promise<SpareLocationStock> {
    const conn = txConn || await getDb();

    // Auto-resolve locationUuid from locations.luuid if not provided
    // This ensures every spare_location_stock row has the UUID companion FK for cross-instance sync
    if (!data.locationUuid && data.locationId) {
      try {
        const loc = await this.getLocationById(data.locationId);
        if (loc && (loc as any).luuid) {
          data = { ...data, locationUuid: (loc as any).luuid };
        }
      } catch (_) { /* best-effort — locationUuid is nullable */ }
    }

    const existing = await this.getSpareLocationStockItem(data.spareId, data.locationId);

    if (existing) {
      const updateSet: any = { qty: data.qty };
      // Backfill locationUuid on existing rows that don't have it yet
      if (data.locationUuid && !existing.locationUuid) {
        updateSet.locationUuid = data.locationUuid;
      }
      const result = await conn.update(spareLocationStock)
        .set(updateSet)
        .where(eq(spareLocationStock.id, existing.id))
        .returning();
      // Sync field logging — UPDATE
      try { await logFieldChanges('spare_location_stock', result[0].slsuuid, (result[0] as any).vesselId || (data as any).vesselId || null, existing, result[0], 'system'); } catch (e) { console.error('[FieldLogger] spare_location_stock update:', e); }
      return result[0];
    } else {
      // New-row inserts without spareUuid still fail by design until a separate fix.
      const result = await conn.insert(spareLocationStock).values({ spareUuid: sql`default`, ...data }).returning();
      // Sync field logging — INSERT
      try { await logFieldChanges('spare_location_stock', result[0].slsuuid, (result[0] as any).vesselId || (data as any).vesselId || null, null, result[0], 'system'); } catch (e) { console.error('[FieldLogger] spare_location_stock create:', e); }
      return result[0];
    }
  }

  async updateSpareLocationStockQty(spareId: number, locationId: number, qtyChange: number): Promise<SpareLocationStock> {
    const db = await getDb();
    const existing = await this.getSpareLocationStockItem(spareId, locationId);

    if (!existing) {
      throw new Error(`No stock record found for spare ${spareId} at location ${locationId}`);
    }

    const newQty = existing.qty + qtyChange;
    if (newQty < 0) {
      throw new Error(`Cannot reduce stock below zero. Current: ${existing.qty}, Requested change: ${qtyChange}`);
    }

    const result = await db.update(spareLocationStock)
      .set({ qty: newQty })
      .where(eq(spareLocationStock.id, existing.id))
      .returning();
    // Sync field logging — UPDATE
    try { await logFieldChanges('spare_location_stock', result[0].slsuuid, (result[0] as any).vesselId || null, existing, result[0], 'system'); } catch (e) { console.error('[FieldLogger] spare_location_stock qty update:', e); }
    return result[0];
  }

  async getSpareRobTotal(spareId: number): Promise<number> {
    const stockRecords = await this.getSpareLocationStock(spareId);
    return stockRecords.reduce((sum, s) => sum + s.qty, 0);
  }

  async getSpareLocationsWithQty(spareId: number, activeLocationNames?: string[]): Promise<Array<{ locationId: number; locationName: string; qty: number }>> {
    const db = await getDb();
    const result = await db.select({
      locationId: spareLocationStock.locationId,
      locationName: locations.locationName,
      qty: spareLocationStock.qty,
    })
    .from(spareLocationStock)
    .innerJoin(locations, eq(spareLocationStock.locationId, locations.id))
    .where(eq(spareLocationStock.spareId, spareId));
    
    if (activeLocationNames && activeLocationNames.length > 0) {
      const normalizedNames = activeLocationNames.map(n => n.toLowerCase().trim());
      return result.filter(r => normalizedNames.includes(r.locationName.toLowerCase().trim()));
    }
    
    return result;
  }

  async getSparesAtLocation(locationId: number): Promise<Array<{ spareId: number; partCode: string; partName: string; qty: number }>> {
    const db = await getDb();
    const result = await db.select({
      spareId: spareLocationStock.spareId,
      partCode: spares.partCode,
      partName: spares.partName,
      qty: spareLocationStock.qty,
    })
    .from(spareLocationStock)
    .innerJoin(spares, eq(spareLocationStock.spareUuid, spares.suuid))
    .where(and(
      eq(spareLocationStock.locationId, locationId),
      eq(spares.deleted, false),
      or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
    ));
    
    return result;
  }

  async getFullSparesAtLocation(locationId: number, vesselId: string): Promise<any[]> {
    const db = await getDb();
    const result = await db.select({
      id: spares.id,
      partCode: spares.partCode,
      partName: spares.partName,
      componentId: spares.componentId,
      componentName: spares.componentName,
      componentCode: spares.componentCode,
      partNumber: spares.partNumber,
      critical: spares.critical,
      rob: spares.rob,
      min: spares.min,
      max: spares.max,
      location: spares.location,
      location2: spares.location2,
      robLocationA: spares.robLocationA,
      robLocationB: spares.robLocationB,
      vesselId: spares.vesselId,
      uom: spares.uom,
      ihm: spares.ihm,
      remarks: spares.remarks,
      criticality: spares.criticality,
      specification: spares.specification,
      maker: spares.maker,
      makerCode: spares.makerCode,
      drawingNumber: spares.drawingNumber,
      positionNumber: spares.positionNumber,
      note: spares.note,
      isActive: spares.isActive,
      isRotationItem: spares.isRotationItem,
      locationQty: spareLocationStock.qty,
    })
    .from(spareLocationStock)
    .innerJoin(spares, eq(spareLocationStock.spareUuid, spares.suuid))
    .where(and(
      eq(spareLocationStock.locationId, locationId),
      eq(spares.vesselId, vesselId),
      eq(spares.deleted, false),
      or(eq(spares.isDeleted, false), isNull(spares.isDeleted)),
      gt(spareLocationStock.qty, 0)
    ));
    
    return result;
  }

  async getLocationsWithStock(vesselId: string): Promise<Array<{ id: number; locationName: string; sparesCount: number }>> {
    const db = await getDb();
    const result = await db.select({
      id: locations.id,
      locationName: locations.locationName,
      sparesCount: sql<number>`count(distinct ${spareLocationStock.spareId})`.as('spares_count'),
    })
    .from(spareLocationStock)
    .innerJoin(locations, eq(spareLocationStock.locationId, locations.id))
    .innerJoin(spares, eq(spareLocationStock.spareUuid, spares.suuid))
    .where(and(
      eq(spares.vesselId, vesselId),
      eq(spares.deleted, false),
      or(eq(spares.isDeleted, false), isNull(spares.isDeleted)),
      gt(spareLocationStock.qty, 0)
    ))
    .groupBy(locations.id, locations.locationName)
    .orderBy(asc(locations.locationName));
    
    return result;
  }

  // ============= INVENTORY MANAGEMENT: TRANSACTIONS =============

  async createInventoryTransaction(txn: InsertInventoryTransaction, txConn?: any): Promise<InventoryTransaction> {
    // Auto-resolve locationUuid from locations.luuid if not provided
    // This ensures every inventory_transaction row has the UUID companion FK for cross-instance sync
    let enrichedTxn = txn;
    if (!(txn as any).locationUuid && txn.locationId) {
      try {
        const loc = await this.getLocationById(txn.locationId);
        if (loc && (loc as any).luuid) {
          enrichedTxn = { ...txn, locationUuid: (loc as any).luuid } as any;
        }
      } catch (_) { /* best-effort — locationUuid is nullable */ }
    }

    let created: InventoryTransaction;
    if (txConn) {
      const result = await txConn.insert(inventoryTransactions).values(enrichedTxn).returning();
      created = result[0];
    } else {
      created = await this.insertWithSequenceRepair('inventory_transactions', async () => {
        const db = await getDb();
        const result = await db.insert(inventoryTransactions).values(enrichedTxn).returning();
        return result[0];
      });
    }
    // Sync field logging — INSERT (best-effort, outside tx)
    try { await logFieldChanges('inventory_transactions', created.ituuid, (created as any).vesselId || null, null, created, (txn as any).userId || 'system'); } catch (e) { console.error('[FieldLogger] inventory_transactions create:', e); }
    return created;
  }

  async getInventoryTransactions(vesselId: string, options?: {
    spareId?: number;
    locationId?: number;
    eventType?: InventoryEventType;
    limit?: number;
  }): Promise<InventoryTransaction[]> {
    const db = await getDb();
    
    const conditions = [eq(inventoryTransactions.vesselId, vesselId)];
    
    if (options?.spareId) {
      conditions.push(eq(inventoryTransactions.spareId, options.spareId));
    }
    if (options?.locationId) {
      conditions.push(eq(inventoryTransactions.locationId, options.locationId));
    }
    if (options?.eventType) {
      conditions.push(eq(inventoryTransactions.eventType, options.eventType));
    }
    
    let query = db.select().from(inventoryTransactions)
      .where(and(...conditions))
      .orderBy(desc(inventoryTransactions.txnDatetime));
    
    if (options?.limit) {
      query = query.limit(options.limit) as typeof query;
    }
    
    return await query;
  }

  async performInventoryTransaction(input: {
    vesselId: string;
    spareId: number;
    locationId: number;
    eventType: InventoryEventType;
    qtyChange: number;
    referenceType: InventoryReferenceType;
    referenceId?: string;
    referenceNote?: string;
    userId: string;
  }): Promise<{ transaction: InventoryTransaction; newLocationQty: number; newTotalRob: number }> {
    await this.getOperationalSpare(String(input.spareId));
    const db = await getDb();
    
    // Validate location exists
    const location = await this.getLocationById(input.locationId);
    if (!location) {
      throw new Error(`Location ${input.locationId} not found`);
    }
    
    // Get current stock levels — with auto-sync from legacy fields if no record exists
    let currentLocationStock = await this.getSpareLocationStockItem(input.spareId, input.locationId);
    
    if (!currentLocationStock) {
      // GUARD against double-counting (the "2x ROB" drift bug): auto-seed from legacy
      // ROB is capped at the RESIDUAL — the portion of the legacy total NOT already
      // represented by existing spare_location_stock rows at other locations.
      // residual = max(0, legacy rob - sum(existing rows)). Seeding at most the
      // residual provably cannot double-count: total seeded never exceeds legacy rob.
      const existingStockRows = await this.getSpareLocationStock(input.spareId);
      const spareForSync = await db.select().from(spares).where(eq(spares.id, input.spareId));
      const spareLegacy = spareForSync[0];
      if (spareLegacy) {
        const existingSum = existingStockRows.reduce((s, r) => s + (r.qty ?? 0), 0);
        const residual = Math.max(0, (spareLegacy.rob ?? 0) - existingSum);
        const locName = (location.locationName || '').toLowerCase().trim();
        const spareLegacyLocA = (spareLegacy.location || '').toLowerCase().trim();
        const spareLegacyLocB = (spareLegacy.location2 || '').toLowerCase().trim();
        
        let labelQty: number | null = null;
        if (spareLegacyLocA && locName === spareLegacyLocA) {
          labelQty = spareLegacy.robLocationA ?? 0;
        } else if (spareLegacyLocB && locName === spareLegacyLocB) {
          labelQty = spareLegacy.robLocationB ?? 0;
        } else if (spareLegacyLocA && !spareLegacyLocB) {
          labelQty = spareLegacy.robLocationA ?? 0;
        } else if (!spareLegacyLocA && spareLegacyLocB) {
          labelQty = spareLegacy.robLocationB ?? 0;
        } else if (!spareLegacyLocA && !spareLegacyLocB) {
          labelQty = spareLegacy.rob ?? 0;
        }
        
        const seedQty = labelQty !== null ? Math.min(labelQty, residual) : null;
        if (seedQty !== null) {
          console.log(`[performInventoryTransaction] AUTO-SYNC: No spare_location_stock record for spare ${input.spareId} at location ${input.locationId}. Seeding from legacy ROB: ${seedQty}`);
          await this.upsertSpareLocationStock({
            vesselId: input.vesselId,
            spareId: input.spareId,
            spareUuid: spareLegacy.suuid,
            locationId: input.locationId,
            qty: seedQty,
          });
          currentLocationStock = await this.getSpareLocationStockItem(input.spareId, input.locationId);
        }
      }
    }
    
    const currentLocationQty = currentLocationStock?.qty ?? 0;
    const currentTotalRob = await this.getSpareRobTotal(input.spareId);
    
    // Calculate new values
    const newLocationQty = currentLocationQty + input.qtyChange;
    const newTotalRob = currentTotalRob + input.qtyChange;
    
    // CRITICAL: Enforce no negative stock at any level
    if (newLocationQty < 0) {
      throw new Error(`NEGATIVE_STOCK_PREVENTED: Cannot consume ${Math.abs(input.qtyChange)} from location. Current stock: ${currentLocationQty}`);
    }
    
    if (newTotalRob < 0) {
      throw new Error(`NEGATIVE_STOCK_PREVENTED: Transaction would result in negative total ROB. Current total: ${currentTotalRob}, Change: ${input.qtyChange}`);
    }
    
    // Additional validation for CONSUME: ensure consume qty doesn't exceed location stock
    if (input.eventType === 'CONSUME') {
      const consumeQty = Math.abs(input.qtyChange);
      if (currentLocationQty < consumeQty) {
        throw new Error(`INSUFFICIENT_STOCK: Available at location: ${currentLocationQty}, Requested: ${consumeQty}`);
      }
    }
    
    // Get spare info for updating legacy ROB fields
    const spareResult = await db.select().from(spares).where(eq(spares.id, input.spareId));
    const spare = spareResult[0];
    if (!spare) {
      throw new Error(`Spare ${input.spareId} not found`);
    }
    
    // ========== CALCULATE LEGACY ROB VALUES (pure computation, outside tx) ==========
    // Calculate these BEFORE the transaction to determine target location and new ROB values
    // The legacy spares table (robLocationA, robLocationB) is the authoritative source for ROB
    //
    // LOCATION MAPPING STRATEGY:
    // The vessel has exactly 2 fixed locations (A and B) as per business rules.
    // We use STRICT NAME MATCHING ONLY to ensure correct A/B designation:
    // - spare.location = text label for Location A
    // - spare.location2 = text label for Location B
    // If the transaction's location name matches one of these, we update that location's ROB.
    // If it matches neither, the transaction fails to prevent inventory corruption.

    const locationName = (location.locationName || '').toLowerCase().trim();
    const spareLocationA = (spare.location || '').toLowerCase().trim();
    const spareLocationB = (spare.location2 || '').toLowerCase().trim();

    // Determine which location (A or B) this transaction applies to using STRICT NAME MATCHING
    let targetLocation: 'A' | 'B' | null = null;

    if (spareLocationA && locationName === spareLocationA) {
      targetLocation = 'A';
    } else if (spareLocationB && locationName === spareLocationB) {
      targetLocation = 'B';
    }

    // Special case: If spare has only one location configured, use that
    if (!targetLocation) {
      if (spareLocationA && !spareLocationB) {
        // Spare only has Location A configured
        targetLocation = 'A';
        console.log(`[performInventoryTransaction] Spare ${input.spareId} has only Location A configured ("${spareLocationA}"). Using Location A.`);
      } else if (!spareLocationA && spareLocationB) {
        // Spare only has Location B configured
        targetLocation = 'B';
        console.log(`[performInventoryTransaction] Spare ${input.spareId} has only Location B configured ("${spareLocationB}"). Using Location B.`);
      } else if (!spareLocationA && !spareLocationB) {
        // Spare has no legacy locations configured - use A as default (backward compatibility)
        targetLocation = 'A';
        console.warn(`[performInventoryTransaction] Spare ${input.spareId} has no legacy locations configured. Defaulting to Location A.`);
      }
    }

    // If name matching failed and spare has both locations configured, fail the transaction
    // This is a data integrity safeguard - ambiguous location mapping must be resolved
    if (!targetLocation) {
      const errorMsg = `LOCATION_MAPPING_FAILED: Location name "${locationName}" does not match ` +
        `spare's configured locations: A="${spareLocationA}", B="${spareLocationB}". ` +
        `Please ensure location names are consistent between the locations table and spare configuration. ` +
        `Spare ID: ${input.spareId}, Location ID: ${input.locationId}.`;
      console.error(`[performInventoryTransaction] ${errorMsg}`);
      throw new Error(errorMsg);
    }

    // Calculate the new location-specific ROB values from legacy spares table (authoritative source)
    const currentRobA = spare.robLocationA ?? 0;
    const currentRobB = spare.robLocationB ?? 0;

    let newRobA = currentRobA;
    let newRobB = currentRobB;

    if (targetLocation === 'A') {
      newRobA = Math.max(0, currentRobA + input.qtyChange);
    } else {
      newRobB = Math.max(0, currentRobB + input.qtyChange);
    }

    // Total ROB is the sum of both locations (derived value) - THIS IS THE CORRECT ROB AFTER
    const calculatedTotalRob = newRobA + newRobB;

    // Consistency check: Verify the calculated total matches what we expect
    // This helps catch any discrepancies between the new inventory system and legacy fields
    if (calculatedTotalRob !== newTotalRob) {
      console.warn(`[performInventoryTransaction] CONSISTENCY_WARNING: Calculated legacy ROB (${calculatedTotalRob}) ` +
        `differs from new inventory system ROB (${newTotalRob}) for spare ${input.spareId}. ` +
        `Using legacy calculated value for data integrity.`);
    }
    // ========== END LEGACY ROB CALCULATION ==========

    // Prepare history reference (pure computation, outside tx)
    let historyReference = input.referenceId ?? null;
    if (input.referenceNote) {
      const woMatch = input.referenceNote.match(/WO[- ]?\d+[-/]?\d*/i);
      if (woMatch) {
        historyReference = woMatch[0];
      } else if (input.referenceType === 'WORK_ORDER') {
        historyReference = input.referenceNote;
      }
    }

    // ── Phase 2: All writes in one transaction ──
    const txResult = await db.transaction(async (tx) => {
      // 1. Upsert location stock
      await this.upsertSpareLocationStock({
        vesselId: input.vesselId,
        spareId: input.spareId,
        spareUuid: spare.suuid,
        locationId: input.locationId,
        qty: newLocationQty,
      }, tx);

      // 2. Create inventory transaction record
      const transaction = await this.createInventoryTransaction({
        vesselId: input.vesselId,
        spareId: input.spareId,
        spareUuid: spare.suuid,
        locationId: input.locationId,
        eventType: input.eventType,
        qtyChange: input.qtyChange,
        robTotalBefore: currentTotalRob,
        robTotalAfter: newTotalRob,
        robLocationBefore: currentLocationQty,
        robLocationAfter: newLocationQty,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        referenceNote: input.referenceNote,
        userId: input.userId,
      }, tx);

      // 3. Update legacy ROB fields on spares table
      const spareOld = { rob: spare.rob, robLocationA: spare.robLocationA, robLocationB: spare.robLocationB };
      await tx.update(spares)
        .set({
          rob: calculatedTotalRob,
          robLocationA: newRobA,
          robLocationB: newRobB,
          updatedAt: new Date(),
          updatedBy: input.userId
        })
        .where(eq(spares.id, input.spareId));

      // Sync field logging — spares ROB change
      try {
        await logFieldChanges(
          'spares', spare.suuid, input.vesselId,
          spareOld,
          { rob: calculatedTotalRob, robLocationA: newRobA, robLocationB: newRobB },
          input.userId, tx
        );
      } catch (e) { console.error('[FieldLogger] spares ROB tx update:', e); }

      console.log(`[performInventoryTransaction] Updated legacy ROB fields for spare ${input.spareId}: ` +
        `Location ${targetLocation} (${locationName}), ` +
        `robLocationA: ${currentRobA} → ${newRobA}, robLocationB: ${currentRobB} → ${newRobB}, ` +
        `total ROB: ${calculatedTotalRob}`);

      // 4. Create spares_history record (inside tx for atomicity, matching d2ae1393 pattern)
      await this.createSpareHistory({
        timestampUTC: new Date(),
        vesselId: input.vesselId,
        spareId: input.spareId,
        spareUuid: spare.suuid,
        partCode: spare.partCode ?? spare.componentSpareCode ?? `SP-${spare.id}`,
        partName: spare.partName,
        componentId: spare.componentId || '',
        componentCode: spare.componentCode ?? null,
        componentName: spare.componentName,
        componentSpareCode: spare.componentSpareCode ?? null,
        eventType: input.eventType,
        qtyChange: input.qtyChange,
        robAfter: calculatedTotalRob,
        userId: input.userId,
        remarks: input.referenceNote ?? null,
        reference: historyReference,
        dateLocal: new Date().toISOString().split('T')[0],
        tz: null,
        place: location.locationName ?? null,
      }, tx);

      console.log(`[performInventoryTransaction] Created spares_history entry for spare ${input.spareId}, event: ${input.eventType}, qty: ${input.qtyChange}, robAfter: ${calculatedTotalRob}, ref: ${historyReference || 'N/A'}`);

      return { transaction };
    });

    return {
      transaction: txResult.transaction,
      newLocationQty,
      newTotalRob: calculatedTotalRob,
    };
  }

  async getSpareWithInventory(spareId: string): Promise<SpareWithInventory | null> {
    const spare = await this.getSpare(spareId);
    if (!spare || spare.deleted || spare.isDeleted) return null;
    
    // Include ALL stock rows (no name filtering) so no location stock is silently dropped
    const locationsWithQty = await this.getSpareLocationsWithQty(spare.id);
    const robTotal = locationsWithQty.reduce((sum, l) => sum + l.qty, 0);
    const linkedComponents = await this.getLinkedComponentsForSpare(spare.id, spare.vesselId || undefined);
    
    const stockStatus: "OK" | "At Min" = robTotal <= (spare.min ?? 0) ? "At Min" : "OK";
    
    return {
      spare,
      robTotal,
      stockStatus,
      locations: locationsWithQty,
      linkedComponents,
    };
  }

  async getSparesWithInventoryByVessel(vesselId: string): Promise<SpareWithInventory[]> {
    const db = await getDb();

    // Single JOINed query replaces the N+1 pattern (was 3N+1 queries: getSpare + getLocations + getLinkedComponents per spare).
    // Locations are filtered to match spare.location / spare.location_2 (same logic as getSpareLocationsWithQty).
    // linkedComponents filtered to same vessel (same logic as getLinkedComponentsForSpare).
    const result = await db.execute(sql`
      SELECT s.*,
        COALESCE(json_agg(DISTINCT jsonb_build_object(
          'locationId', sls.location_id,
          'locationName', l.location_name,
          'qty', sls.qty
        )) FILTER (WHERE sls.id IS NOT NULL), '[]'::json) AS locations,
        COALESCE(json_agg(DISTINCT jsonb_build_object(
          'componentId', scl.component_id,
          'componentCode', c.component_code,
          'componentName', c.name
        )) FILTER (WHERE scl.id IS NOT NULL AND c.vessel_id = s.vessel_id), '[]'::json) AS linked_components
      FROM spares s
      LEFT JOIN spare_location_stock sls ON sls.spare_id = s.id
      LEFT JOIN locations l ON sls.location_id = l.id
      LEFT JOIN spare_component_links scl ON scl.spare_id = s.id
      LEFT JOIN components c ON scl.component_id = c.cuuid
      WHERE ${vesselId === 'all' ? sql`TRUE` : sql`s.vessel_id = ${vesselId}`}
        AND s.deleted = false
        AND (s.is_deleted IS NULL OR s.is_deleted = false)
        AND s.data_scope = 'vessel'
      GROUP BY s.id
    `);

    const rows = result.rows as any[];
    return rows.map((row: any) => {
      // Parse JSON aggregated columns (may already be parsed by the driver)
      const locs: Array<{ locationId: number; locationName: string; qty: number }> =
        typeof row.locations === 'string' ? JSON.parse(row.locations) : (row.locations || []);
      const linked: Array<{ componentId: string; componentCode: string; componentName: string }> =
        typeof row.linked_components === 'string' ? JSON.parse(row.linked_components) : (row.linked_components || []);

      const robTotal = locs.reduce((sum, l) => sum + (l.qty || 0), 0);

      // Map snake_case DB columns back to camelCase Spare object
      const spare: any = {
        id: row.id,
        partCode: row.part_code,
        partName: row.part_name,
        componentId: row.component_id,
        componentCode: row.component_code,
        componentName: row.component_name,
        componentSpareCode: row.component_spare_code,
        critical: row.critical,
        spareCategory: row.spare_category,
        optimumQty: row.optimum_qty,
        rob: row.rob,
        robLocationA: row.rob_location_a,
        robLocationB: row.rob_location_b,
        min: row.min,
        max: row.max,
        unitCost: row.unit_cost,
        stockingNumber: row.stocking_number,
        leadTime: row.lead_time,
        supplier: row.supplier,
        lastOrderDate: row.last_order_date,
        location: row.location,
        vesselId: row.vessel_id,
        deleted: row.deleted,
        dataScope: row.data_scope,
        fleetEquipmentCode: row.fleet_equipment_code,
        fleetPartCode: row.fleet_part_code,
        partNumber: row.part_number,
        uom: row.uom,
        drawingNumber: row.drawing_number,
        drawingNo: row.drawing_no,
        location2: row.location_2,
        remarks: row.remarks,
        unit: row.unit,
        positionNumber: row.position_number,
        note: row.note,
        specification: row.specification,
        maker: row.maker,
        makerCode: row.maker_code,
        model: row.model,
        manualName: row.manual_name,
        pageNumber: row.page_number,
        criticality: row.criticality,
        isActive: row.is_active,
        ihm: row.ihm,
        ihmPresence: row.ihm_presence,
        evidenceType: row.evidence_type,
        partCategory: row.part_category,
        applicableVesselIds: row.applicable_vessel_ids,
        scopeNotes: row.scope_notes,
        createdAt: row.created_at,
        createdBy: row.created_by,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by,
        suuid: row.suuid,
        sortOrder: row.sort_order,
        createdByUuid: row.created_by_uuid,
        updatedByUuid: row.updated_by_uuid,
        isDeleted: row.is_deleted,
        isSync: row.is_sync,
        isRotationItem: row.is_rotation_item,
      };

      return {
        spare,
        robTotal,
        stockStatus: robTotal <= (spare.min ?? 0) ? "At Min" as const : "OK" as const,
        locations: locs,
        linkedComponents: linked.map(l => ({
          componentId: l.componentId,
          componentCode: l.componentCode || '',
          componentName: l.componentName || '',
        })),
      };
    });
  }

  async getSparesWithInventoryByVesselPaged(
    vesselId: string,
    opts: {
      page: number;
      pageSize: number;
      search?: string;
      criticality?: 'Critical' | 'Non-critical';
      rotation?: 'Rotation Items' | 'Non-Rotation Items';
      stockStatus?: 'OK' | 'Low' | 'At Min';
      sortBy?: 'partCode';
      sortDir?: 'asc' | 'desc';
      activeOnly?: boolean;
      componentId?: string;
      vesselIds?: string[];
    }
  ): Promise<{ items: SpareWithInventory[]; total: number; page: number; pageSize: number }> {
    const db = await getDb();

    const page = Math.max(1, Math.floor(opts.page || 1));
    const pageSize = Math.min(200, Math.max(1, Math.floor(opts.pageSize || 50)));
    const offset = (page - 1) * pageSize;
    const dir = (opts.sortDir || 'asc').toLowerCase() === 'desc' ? sql.raw('DESC') : sql.raw('ASC');

    // Build dynamic WHERE filter on spares table (rob/min are columns on s)
    // vesselId === 'all' means the "All Vessel" selection: omit the per-vessel
    // filter and return spares across every vessel (still paginated).
    const filters: any[] = [
      sql`s.deleted = false`,
      sql`(s.is_deleted IS NULL OR s.is_deleted = false)`,
      sql`s.data_scope = 'vessel'`,
    ];
    if (vesselId !== 'all') {
      filters.push(sql`s.vessel_id = ${vesselId}`);
    } else if (opts.vesselIds && opts.vesselIds.length > 0) {
      // 'my' scope: restrict the all-vessel aggregate to the assigned mini-fleet.
      // Bind each id as an explicit text-array parameter (matching the proven
      // pattern elsewhere in this file). A raw `ANY(${jsArray})` does NOT bind a
      // JS array as a Postgres text[] under node-postgres, so it matched nothing.
      filters.push(
        sql`s.vessel_id = ANY(ARRAY[${sql.join(opts.vesselIds.map((id) => sql`${id}`), sql`, `)}]::text[])`
      );
    }

    if (opts.search && opts.search.trim()) {
      const q = `%${opts.search.trim()}%`;
      filters.push(sql`(
        s.part_code ILIKE ${q} OR
        s.part_name ILIKE ${q} OR
        s.component_code ILIKE ${q} OR
        s.component_name ILIKE ${q} OR
        s.location ILIKE ${q} OR
        s.location_2 ILIKE ${q}
      )`);
    }

    if (opts.criticality === 'Critical') {
      filters.push(sql`(s.critical = 'Critical' OR s.critical = 'Yes')`);
    } else if (opts.criticality === 'Non-critical') {
      filters.push(sql`(s.critical IS NULL OR (s.critical <> 'Critical' AND s.critical <> 'Yes'))`);
    }

    if (opts.rotation === 'Rotation Items') {
      filters.push(sql`s.is_rotation_item = true`);
    } else if (opts.rotation === 'Non-Rotation Items') {
      filters.push(sql`(s.is_rotation_item IS NULL OR s.is_rotation_item = false)`);
    }

    if (opts.stockStatus === 'Low') {
      filters.push(sql`COALESCE(s.rob, 0) < COALESCE(s.min, 0)`);
    } else if (opts.stockStatus === 'At Min') {
      filters.push(sql`COALESCE(s.rob, 0) = COALESCE(s.min, 0)`);
    } else if (opts.stockStatus === 'OK') {
      filters.push(sql`COALESCE(s.rob, 0) > COALESCE(s.min, 0)`);
    }

    if (opts.activeOnly) {
      filters.push(sql`(s.is_active IS NULL OR s.is_active = true)`);
    }

    // Component scope filter — mirrors client isComponentMatch:
    // matches when the spare's primary component_code equals the selected id
    // or is a dotted descendant of it, OR when ANY linked component (via
    // spare_component_links) has a component_code matching the same rule.
    if (opts.componentId && opts.componentId.trim()) {
      const cid = opts.componentId.trim();
      const cidPrefix = `${cid}.%`;
      filters.push(sql`(
        s.component_code = ${cid}
        OR s.component_code LIKE ${cidPrefix}
        OR EXISTS (
          SELECT 1 FROM spare_component_links scl
          JOIN components c ON c.cuuid = scl.component_id
          WHERE scl.spare_id = s.id
            AND c.vessel_id = s.vessel_id
            AND (c.component_code = ${cid} OR c.component_code LIKE ${cidPrefix})
        )
      )`);
    }

    // Join filters with AND
    let whereClause = filters[0];
    for (let i = 1; i < filters.length; i++) {
      whereClause = sql`${whereClause} AND ${filters[i]}`;
    }

    // COUNT
    const countResult = await db.execute(sql`
      SELECT COUNT(*)::int AS total FROM spares s WHERE ${whereClause}
    `);
    const total = Number((countResult.rows as any[])[0]?.total || 0);

    // PAGE — filter+paginate spare rows first, then attach aggregations only for that page
    const pageResult = await db.execute(sql`
      WITH filtered AS (
        SELECT * FROM spares s WHERE ${whereClause}
        ORDER BY s.part_code ${dir} NULLS LAST, s.id ASC
        LIMIT ${pageSize} OFFSET ${offset}
      )
      SELECT f.*,
        COALESCE((
          SELECT json_agg(jsonb_build_object(
            'locationId', sls.location_id,
            'locationName', l.location_name,
            'qty', sls.qty
          ))
          FROM spare_location_stock sls
          JOIN locations l ON l.id = sls.location_id
          WHERE sls.spare_id = f.id
        ), '[]'::json) AS locations,
        COALESCE((
          SELECT json_agg(jsonb_build_object(
            'componentId', scl.component_id,
            'componentCode', c.component_code,
            'componentName', c.name
          ))
          FROM spare_component_links scl
          JOIN components c ON c.cuuid = scl.component_id
          WHERE scl.spare_id = f.id AND c.vessel_id = f.vessel_id
        ), '[]'::json) AS linked_components
      FROM filtered f
      ORDER BY f.part_code ${dir} NULLS LAST, f.id ASC
    `);

    const rows = pageResult.rows as any[];
    const items = rows.map((row: any) => {
      const locs: Array<{ locationId: number; locationName: string; qty: number }> =
        typeof row.locations === 'string' ? JSON.parse(row.locations) : (row.locations || []);
      const linked: Array<{ componentId: string; componentCode: string; componentName: string }> =
        typeof row.linked_components === 'string' ? JSON.parse(row.linked_components) : (row.linked_components || []);

      const robTotal = locs.reduce((sum, l) => sum + (l.qty || 0), 0);

      const spare: any = {
        id: row.id,
        partCode: row.part_code,
        partName: row.part_name,
        componentId: row.component_id,
        componentCode: row.component_code,
        componentName: row.component_name,
        componentSpareCode: row.component_spare_code,
        critical: row.critical,
        spareCategory: row.spare_category,
        optimumQty: row.optimum_qty,
        rob: row.rob,
        robLocationA: row.rob_location_a,
        robLocationB: row.rob_location_b,
        min: row.min,
        max: row.max,
        unitCost: row.unit_cost,
        stockingNumber: row.stocking_number,
        leadTime: row.lead_time,
        supplier: row.supplier,
        lastOrderDate: row.last_order_date,
        location: row.location,
        vesselId: row.vessel_id,
        deleted: row.deleted,
        dataScope: row.data_scope,
        fleetEquipmentCode: row.fleet_equipment_code,
        fleetPartCode: row.fleet_part_code,
        partNumber: row.part_number,
        uom: row.uom,
        drawingNumber: row.drawing_number,
        drawingNo: row.drawing_no,
        location2: row.location_2,
        remarks: row.remarks,
        unit: row.unit,
        positionNumber: row.position_number,
        note: row.note,
        specification: row.specification,
        maker: row.maker,
        makerCode: row.maker_code,
        model: row.model,
        manualName: row.manual_name,
        pageNumber: row.page_number,
        criticality: row.criticality,
        isActive: row.is_active,
        ihm: row.ihm,
        ihmPresence: row.ihm_presence,
        evidenceType: row.evidence_type,
        partCategory: row.part_category,
        applicableVesselIds: row.applicable_vessel_ids,
        scopeNotes: row.scope_notes,
        createdAt: row.created_at,
        createdBy: row.created_by,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by,
        suuid: row.suuid,
        sortOrder: row.sort_order,
        createdByUuid: row.created_by_uuid,
        updatedByUuid: row.updated_by_uuid,
        isDeleted: row.is_deleted,
        isSync: row.is_sync,
        isRotationItem: row.is_rotation_item,
      };

      return {
        spare,
        robTotal,
        stockStatus: (() => {
          const rob = Number(spare.rob ?? 0);
          const min = Number(spare.min ?? 0);
          if (rob < min) return "Low" as const;
          if (rob === min) return "At Min" as const;
          return "OK" as const;
        })(),
        locations: locs,
        linkedComponents: linked.map(l => ({
          componentId: l.componentId,
          componentCode: l.componentCode || '',
          componentName: l.componentName || '',
        })),
      } as SpareWithInventory;
    });

    return { items, total, page, pageSize };
  }

  async getSparesWithInventoryByComponent(componentId: string): Promise<SpareWithInventory[]> {
    const db = await getDb();
    
    // MANY-TO-MANY SUPPORT: Get spares directly assigned to component
    // AND spares linked via spare_component_links table
    const directSpares = await db.select().from(spares)
      .where(and(
        eq(spares.componentId, componentId),
        eq(spares.deleted, false),
        or(eq(spares.isDeleted, false), isNull(spares.isDeleted))
      ));
    
    // Get spares linked via spare_component_links
    const links = await this.getSpareComponentLinksByComponent(componentId);
    
    // Combine and deduplicate by spare ID
    const spareIdSet = new Set<number>();
    const results: SpareWithInventory[] = [];
    
    // Add direct spares first
    for (const spare of directSpares) {
      if (!spareIdSet.has(spare.id)) {
        spareIdSet.add(spare.id);
        const withInventory = await this.getSpareWithInventory(spare.suuid);
        if (withInventory) {
          results.push(withInventory);
        }
      }
    }
    
    // Add linked spares (deduplicated)
    for (const link of links) {
      if (!spareIdSet.has(link.spareId)) {
        spareIdSet.add(link.spareId);
        // Look up spare by integer ID to get suuid for getSpareWithInventory
        const linkedSpareResult = await db.select().from(spares).where(eq(spares.id, link.spareId));
        const linkedSpare = linkedSpareResult[0];
        if (linkedSpare) {
          const withInventory = await this.getSpareWithInventory(linkedSpare.suuid);
          if (withInventory) {
            results.push(withInventory);
          }
        }
      }
    }

    return results;
  }

  async getSparesWithInventoryByComponentCode(vesselId: string, componentCode: string): Promise<SpareWithInventory[]> {
    const db = await getDb();
    
    // Get spares that match the componentCode for this vessel (direct assignment)
    const matchingSpares = await db.select().from(spares)
      .where(
        and(
          eq(spares.vesselId, vesselId),
          eq(spares.componentCode, componentCode)
        )
      );
    
    // Also get spares linked via spare_component_links by joining with components table
    // (spare_component_links has componentId, so we need to join with components to match by componentCode)
    const linkedSpares = await db.select({
      spareId: spareComponentLinks.spareId
    })
    .from(spareComponentLinks)
    .innerJoin(components, eq(spareComponentLinks.componentId, components.cuuid))
    .where(
      and(
        eq(components.componentCode, componentCode),
        eq(spareComponentLinks.vesselId, vesselId)
      )
    );
    
    const linkedSpareIds = new Set(linkedSpares.map(l => l.spareId));
    
    // Combine and deduplicate by spare ID
    const spareIdSet = new Set<number>();
    const results: SpareWithInventory[] = [];
    
    // Add direct spares first
    for (const spare of matchingSpares) {
      if (!spareIdSet.has(spare.id)) {
        spareIdSet.add(spare.id);
        const withInventory = await this.getSpareWithInventory(spare.suuid);
        if (withInventory) {
          results.push(withInventory);
        }
      }
    }
    
    // Add linked spares (deduplicated)
    for (const spareId of Array.from(linkedSpareIds)) {
      if (!spareIdSet.has(spareId)) {
        spareIdSet.add(spareId);
        // Look up spare by integer ID to get suuid for getSpareWithInventory
        const linkedSpareResult = await db.select().from(spares).where(eq(spares.id, spareId));
        const linkedSpare = linkedSpareResult[0];
        if (linkedSpare) {
          const withInventory = await this.getSpareWithInventory(linkedSpare.suuid);
          if (withInventory) {
            results.push(withInventory);
          }
        }
      }
    }

    return results;
  }

  async getSpareInventoryByPartNumbers(vesselId: string, partNumbers: string[]): Promise<Map<string, { rob: number; robLocationA: number; robLocationB: number }>> {
    const db = await getDb();
    const result = new Map<string, { rob: number; robLocationA: number; robLocationB: number }>();
    
    if (!partNumbers || partNumbers.length === 0) {
      return result;
    }
    
    const matchingSpares = await db.select({
      partNumber: spares.partNumber,
      rob: spares.rob,
      robLocationA: spares.robLocationA,
      robLocationB: spares.robLocationB
    })
    .from(spares)
    .where(
      and(
        eq(spares.vesselId, vesselId),
        inArray(spares.partNumber, partNumbers)
      )
    );
    
    for (const spare of matchingSpares) {
      if (spare.partNumber) {
        result.set(spare.partNumber, {
          rob: spare.rob,
          robLocationA: spare.robLocationA,
          robLocationB: spare.robLocationB
        });
      }
    }
    
    return result;
  }

  async getSpareInventoryByPartCodes(vesselId: string, partCodes: string[]): Promise<Map<string, { rob: number; robLocationA: number; robLocationB: number; partNumber: string | null }>> {
    const db = await getDb();
    const result = new Map<string, { rob: number; robLocationA: number; robLocationB: number; partNumber: string | null }>();
    
    if (!partCodes || partCodes.length === 0) {
      return result;
    }
    
    const matchingSpares = await db.select({
      partCode: spares.partCode,
      partNumber: spares.partNumber,
      rob: spares.rob,
      robLocationA: spares.robLocationA,
      robLocationB: spares.robLocationB
    })
    .from(spares)
    .where(
      and(
        eq(spares.vesselId, vesselId),
        inArray(spares.partCode, partCodes)
      )
    );
    
    for (const spare of matchingSpares) {
      result.set(spare.partCode, {
        rob: spare.rob,
        robLocationA: spare.robLocationA,
        robLocationB: spare.robLocationB,
        partNumber: spare.partNumber
      });
    }
    
    return result;
  }

  // RECONCILIATION: Resync normalized spare_location_stock from legacy ROB fields
  // This should be run to fix any data drift caused by previous sync failures
  async reconcileSpareLocationStock(vesselId: string, userId: string = 'System'): Promise<{ synced: number; errors: number }> {
    const db = await getDb();
    const sparesInVessel = await this.getSpares(vesselId);
    let synced = 0;
    let errors = 0;

    for (const spare of sparesInVessel) {
      try {
        // NON-DESTRUCTIVE: only backfill spares that have NO spare_location_stock rows.
        // Previously this deleted + rewrote all rows from legacy ROB, which wiped out
        // transaction-derived location stock and caused ROB drift. Existing rows are
        // now left untouched — spare_location_stock and legacy columns are kept in
        // lockstep by the transactional write paths instead.
        const existingRows = await this.getSpareLocationStock(spare.id);
        if (existingRows.length > 0) {
          continue;
        }

        const robA = spare.robLocationA ?? 0;
        const robB = spare.robLocationB ?? 0;

        let locationSynced = false;
        if (spare.location) {
          try {
            const locationAObj = await this.findLocationStrict(vesselId, spare.location);
            await db.insert(spareLocationStock).values({ vesselId, spareId: spare.id, spareUuid: spare.suuid, locationId: locationAObj.id, qty: robA });
            locationSynced = true;
          } catch (locErr: any) {
            console.warn(`[reconcileSpareLocationStock] Failed to sync Location A for spare ${spare.id}: ${locErr.message}`);
          }
        }
        if (spare.location2) {
          try {
            const locationBObj = await this.findLocationStrict(vesselId, spare.location2);
            await db.insert(spareLocationStock).values({ vesselId, spareId: spare.id, spareUuid: spare.suuid, locationId: locationBObj.id, qty: robB });
            locationSynced = true;
          } catch (locErr: any) {
            console.warn(`[reconcileSpareLocationStock] Failed to sync Location B for spare ${spare.id}: ${locErr.message}`);
          }
        }
        if (locationSynced) synced++;
      } catch (err: any) {
        console.warn(`[reconcileSpareLocationStock] Failed to sync spare ${spare.id}: ${err.message}`);
        errors++;
      }
    }

    console.log(`[reconcileSpareLocationStock] Vessel ${vesselId}: synced ${synced} spares, ${errors} errors`);
    return { synced, errors };
  }

  async getRoleByName(roleName: string): Promise<AdmnRoleMaster | undefined> {
    const db = await getDb();
    const result = await db
      .select()
      .from(admnRoleMaster)
      .where(and(eq(admnRoleMaster.assignedRole, roleName), eq(admnRoleMaster.isActive, true)));
    return result[0];
  }

  async getActiveRoles(): Promise<AdmnRoleMaster[]> {
    const db = await getDb();
    return db
      .select()
      .from(admnRoleMaster)
      .where(and(
        eq(admnRoleMaster.isActive, true),
        or(eq(admnRoleMaster.isDeleted, false), isNull(admnRoleMaster.isDeleted))
      ))
      .orderBy(asc(admnRoleMaster.sortOrder));
  }

  async getActiveMenuItems(): Promise<AdmMenumasterAc[]> {
    const db = await getDb();
    return db
      .select()
      .from(admMenumasterAc)
      .where(and(
        eq(admMenumasterAc.isActive, true),
        or(eq(admMenumasterAc.isDeleted, false), isNull(admMenumasterAc.isDeleted))
      ))
      .orderBy(asc(admMenumasterAc.sortOrder));
  }

  async getRoleMenuPermissions(roleRuid: string): Promise<AdmRoleMenuAccess[]> {
    const db = await getDb();
    return db
      .select()
      .from(admRoleMenuAccess)
      .where(and(
        eq(admRoleMenuAccess.roleRuid, roleRuid),
        // Removed permissions are kept as soft-deleted rows (so sync can carry the removal
        // to ships); every reader sees active rows only. NULL counts as not deleted.
        or(eq(admRoleMenuAccess.isDeleted, false), isNull(admRoleMenuAccess.isDeleted)),
      ));
  }

  async saveRoleMenuPermissions(roleRuid: string, permissions: Array<{
    menuMuid: string;
    canView: boolean;
    canCreate: boolean;
    canEdit: boolean;
    canDelete: boolean;
  }>): Promise<{ count: number }> {
    const db = await getDb();
    await db.transaction(async (tx) => {
      // No hard delete: a deleted row would never reach ships (shore→ship sync only sends
      // rows that still exist). Removed menus become soft-delete markers instead.
      const existing = await tx
        .select({
          menuMuid: admRoleMenuAccess.menuMuid,
          canView: admRoleMenuAccess.canView,
          canCreate: admRoleMenuAccess.canCreate,
          canEdit: admRoleMenuAccess.canEdit,
          canDelete: admRoleMenuAccess.canDelete,
          isDeleted: admRoleMenuAccess.isDeleted,
        })
        .from(admRoleMenuAccess)
        .where(eq(admRoleMenuAccess.roleRuid, roleRuid));
      const plan = planRoleMenuPermissionSave(existing, permissions);
      const now = new Date();
      if (plan.insert.length > 0) {
        await tx.insert(admRoleMenuAccess).values(plan.insert.map((g) => ({
          roleRuid,
          menuMuid: g.menuMuid,
          canView: g.canView,
          canCreate: g.canCreate,
          canEdit: g.canEdit,
          canDelete: g.canDelete,
          isDeleted: false,
          updatedAt: now,
        })));
      }
      for (const g of plan.update) {
        await tx.update(admRoleMenuAccess)
          .set({ canView: g.canView, canCreate: g.canCreate, canEdit: g.canEdit, canDelete: g.canDelete, isDeleted: false, updatedAt: now })
          .where(and(eq(admRoleMenuAccess.roleRuid, roleRuid), eq(admRoleMenuAccess.menuMuid, g.menuMuid)));
      }
      if (plan.softDelete.length > 0) {
        await tx.update(admRoleMenuAccess)
          .set({ canView: false, canCreate: false, canEdit: false, canDelete: false, isDeleted: true, updatedAt: now })
          .where(and(eq(admRoleMenuAccess.roleRuid, roleRuid), inArray(admRoleMenuAccess.menuMuid, plan.softDelete)));
      }
    });
    return { count: permissions.length };
  }

  async getApprovalWorkflowConfig(): Promise<ApprovalWorkflowConfig[]> {
    const db = await getDb();
    return db.select()
      .from(approvalWorkflowConfig)
      .where(eq(approvalWorkflowConfig.isDeleted, false))
      .orderBy(approvalWorkflowConfig.functionId, approvalWorkflowConfig.variableName);
  }

  async getLocalApprovers(): Promise<any[]> {
    const db = await getDb();
    return db.select()
      .from(mocApprovers)
      .where(and(eq(mocApprovers.isDeleted, false), eq(mocApprovers.modulename, 'Technical')));
  }

  async upsertApprovalWorkflowConfig(
    rows: Array<{
      moduleId: string;
      subModuleId: string;
      functionId: string;
      variableName: string;
      level1Enabled: boolean;
      level2Enabled: boolean;
    }>,
    updatedByUuid?: string
  ): Promise<ApprovalWorkflowConfig[]> {
    const db = await getDb();
    const results: ApprovalWorkflowConfig[] = [];
    for (const row of rows) {
      const [updated] = await db
        .insert(approvalWorkflowConfig)
        .values({
          moduleId: row.moduleId,
          subModuleId: row.subModuleId,
          functionId: row.functionId,
          variableName: row.variableName,
          level1Enabled: row.level1Enabled,
          level2Enabled: row.level2Enabled,
          updatedByUuid,
        })
        .onConflictDoUpdate({
          target: [approvalWorkflowConfig.functionId, approvalWorkflowConfig.variableName],
          set: {
            level1Enabled: sql`EXCLUDED.level1_enabled`,
            level2Enabled: sql`EXCLUDED.level2_enabled`,
            updatedByUuid: sql`EXCLUDED.updated_by_uuid`,
            updatedAt: new Date(),
          },
        })
        .returning();
      results.push(updated);
    }
    return results;
  }
}

export const postgresStorage = new PostgresStorage();

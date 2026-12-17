import { z } from "zod";

/**
 * Critical Equipment Deactivation Permit — pure rules & shared helpers.
 * No database or server imports; shared by server and client.
 */

export type DeactivationPermitConfig = {
  critical: boolean;
  jobSetting: 'yes' | 'no' | 'blank';
};

export type PermitRequirement = 'never' | 'not_required' | 'required' | 'ask_crew';

export const JOB_DEACTIVATION_PERMIT_VALUES = ['yes', 'no'] as const;
export type JobDeactivationPermitRequired = typeof JOB_DEACTIVATION_PERMIT_VALUES[number];

export const TAKES_OUT_OF_SERVICE_VALUES = ['yes', 'no', 'already'] as const;
export type TakesOutOfServiceAnswer = typeof TAKES_OUT_OF_SERVICE_VALUES[number];

export const jobDeactivationPermitRequiredSchema = z.enum(JOB_DEACTIVATION_PERMIT_VALUES).nullable();
export const takesOutOfServiceSchema = z.enum(TAKES_OUT_OF_SERVICE_VALUES).nullable();

/**
 * Parse and validate a Job's deactivation_permit_required value.
 * Accepts 'yes', 'no', null, or undefined (blank). Throws if invalid.
 */
export function parseJobDeactivationPermitRequired(value: unknown): 'yes' | 'no' | null {
  if (value === null || value === undefined || value === '') return null;
  if (value === 'yes' || value === 'no') return value;
  throw new Error('Deactivation permit required must be "yes", "no", or empty.');
}

/**
 * Lenient normalizer for reading stored Job values (never throws).
 */
export function normalizeJobDeactivationPermitRequired(value: unknown): 'yes' | 'no' | null {
  if (value === 'yes' || value === 'no') return value;
  return null;
}

/**
 * Safely normalize a stored work_orders.deactivation_permit_config JSONB value.
 */
export function normalizeDeactivationPermitConfig(raw: unknown): DeactivationPermitConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.critical !== 'boolean') return null;
  const js = obj.jobSetting;
  if (js !== 'yes' && js !== 'no' && js !== 'blank') return null;
  return { critical: obj.critical, jobSetting: js };
}

function toFiniteNumber(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Pure rule determining whether a Work Order requires a Critical Equipment Deactivation Permit.
 */
export function permitRequirement(
  wo: {
    deactivationPermitConfig: unknown;
    workOrderType: string | null;
    takesOutOfService: string | null;
    estimatedOutOfServiceHours: string | number | null;
  },
  threshold: { enabled: boolean; hours: string | number | null },
): PermitRequirement {
  const config = normalizeDeactivationPermitConfig(wo.deactivationPermitConfig);
  if (!config) return 'not_required';
  if (!config.critical) return 'never';

  const isUnplanned = (wo.workOrderType ?? '').trim().toLowerCase() === 'unplanned';

  if (!isUnplanned) {
    if (config.jobSetting === 'yes') return 'required';
    if (config.jobSetting === 'no') return 'not_required';
  }

  // Planned with jobSetting === 'blank', or Unplanned: depends on crew's answers
  const answer = wo.takesOutOfService;
  if (!answer) return 'ask_crew';
  if (answer === 'no') return 'not_required';
  if (answer === 'already') return 'never';

  if (answer === 'yes') {
    if (!threshold.enabled) return 'required';
    const estHours = toFiniteNumber(wo.estimatedOutOfServiceHours);
    if (estHours === null || estHours <= 0) return 'ask_crew';
    const thresholdHours = toFiniteNumber(threshold.hours);
    if (thresholdHours === null) return 'required';
    return estHours > thresholdHours ? 'required' : 'not_required';
  }

  return 'ask_crew';
}

export function jobDeactivationPermitLabel(value: unknown): string {
  if (value === 'yes') return 'Yes';
  if (value === 'no') return 'No';
  return 'Not set';
}

export function takesOutOfServiceLabel(value: unknown): string {
  if (value === 'yes') return 'Yes';
  if (value === 'no') return 'No';
  if (value === 'already') return 'Already out of service';
  return 'Not answered';
}

export function permitRequirementText(req: PermitRequirement): string {
  switch (req) {
    case 'required':
      return 'Deactivation permit: required';
    case 'not_required':
      return 'Deactivation permit: not required';
    case 'never':
      return 'Deactivation permit: not required';
    case 'ask_crew':
      return 'Deactivation permit: answer out-of-service question';
  }
}

export const SUBMITTED_WO_STATUSES = new Set([
  'Pending Approval',
  'Pending Office Review',
  'Completed',
  'Approved',
]);

export function isWorkOrderSubmittedForPermitQuestions(status: string | null | undefined): boolean {
  return SUBMITTED_WO_STATUSES.has(String(status ?? ''));
}

// ── Step B: Permit contents, snapshots, calculated statuses, UTC date formatting ──

export type VesselLocationChoice = 'at_sea' | 'in_port';
export type ChecklistAnswerValue = 'yes' | 'no' | 'na';

export interface PermitChecklistAnswer {
  itemUuid: string;
  itemText: string;
  answer: ChecklistAnswerValue | null;
}

export interface PermitDocumentRef {
  id: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  documentType?: string;
}

export interface PermitContents {
  place?: string;
  vesselLocation?: VesselLocationChoice | null;
  checklist?: PermitChecklistAnswer[];
  reasonForShutdown?: string;
  worstCaseScenario?: string;
  alternativeBackupEquipment?: string;
  recoveryAndMitigatingActions?: string;
  requiredSparesAndToolsOnBoard?: string;
  changeToOperatingProcedure?: string;
  additionalSafetyProcedures?: string;
  /** File IDs owned by this permit (written only by the server at upload/removal). */
  documentIds?: string[];
  /** Unsent extension draft (Step E). */
  extensionDraft?: {
    newEndTime?: string | null;
    reason?: string;
    documentIds?: string[];
  } | null;
}

export interface PermitSubmissionSnapshot {
  permitNo: string;
  vesselName: string;
  equipmentName: string;
  equipmentCode: string;
  maintenanceCase: string;
  contents: PermitContents;
  windowFrom: string | null;
  windowTo: string | null;
  linkedWorkOrders: Array<{
    workOrderId: string;
    workOrderNo: string;
    jobTitle: string;
    isOrigin: boolean;
  }>;
  documents: PermitDocumentRef[];
  noAnswerWarnings: string[];
}

export type CalculatedPermitStatus =
  | 'Draft'
  | 'Sent, waiting to sync'
  | 'Waiting for office approval';

export type CalculatedWaiverStatus =
  | 'Sent, waiting to sync'
  | 'Waiting for office approval';

/**
 * Calculate permit status from facts (status is never stored in the database).
 * On the vessel, stays "Sent, waiting to sync" until an office action `received` arrives (never reads is_sync).
 */
export function calculatePermitStatus(
  permit: { lastSubmissionNo: number },
  ctx: { isShip: boolean; hasReceivedAction?: boolean },
): CalculatedPermitStatus {
  if (!permit.lastSubmissionNo || permit.lastSubmissionNo <= 0) {
    return 'Draft';
  }
  if (ctx.isShip && !ctx.hasReceivedAction) {
    return 'Sent, waiting to sync';
  }
  return 'Waiting for office approval';
}

/**
 * Calculate waiver status from facts (status is never stored in the database).
 * On the vessel, stays "Sent, waiting to sync" until an office action `received` arrives (never reads is_sync).
 */
export function calculateWaiverStatus(
  ctx: { isShip: boolean; hasReceivedAction?: boolean },
): CalculatedWaiverStatus {
  if (ctx.isShip && !ctx.hasReceivedAction) {
    return 'Sent, waiting to sync';
  }
  return 'Waiting for office approval';
}

const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Format a UTC timestamp as "16 Sep 2026, 1150 Z".
 */
export function formatPermitUtcDate(input: string | Date | null | undefined): string {
  if (!input) return '—';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '—';
  const day = String(d.getUTCDate()).padStart(2, '0');
  const mon = UTC_MONTHS[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon} ${year}, ${hh}${mm} Z`;
}


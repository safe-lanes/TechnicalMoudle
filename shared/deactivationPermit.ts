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

export type PermitStatus =
  | 'draft'
  | 'awaiting_sync'
  | 'awaiting_office'
  | 'no_approver'
  | 'returned'
  | 'withdrawn'
  | 'approved'
  | 'approval_cancelled'
  | 'expired_unused'
  | 'deactivated'
  | 'window_ended'
  | 'reactivated'
  | 'closed_unused';

export type WaiverStatus =
  | 'awaiting_sync'
  | 'awaiting_office'
  | 'no_approver'
  | 'refused'
  | 'waived'
  | 'withdrawn';

export type PermitSide = 'ship' | 'shore';

export interface PermitStatusInput {
  permit: {
    lastSubmissionNo: number;
    shutdownAt?: string | Date | null;
    reactivatedAt?: string | Date | null;
    closedUnusedAt?: string | Date | null;
    windowTo?: string | Date | null;
  };
  submissions: ReadonlyArray<{
    dpsuuid: string;
    kind: string;
    submissionNo: number;
    snapshot?: unknown;
    submittedAt?: string | Date | null;
  }>;
  officeActions: ReadonlyArray<{
    submissionUuid?: string | null;
    waiverUuid?: string | null;
    action: string;
    remarks?: string | null;
    actedAt?: string | Date | null;
  }>;
  now?: Date;
  side: PermitSide;
  /** True when an approval engine request is currently running for the latest submission (clears an earlier immutable no_approver row). */
  hasRunningRequest?: boolean;
}

function toValidDate(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Approved end time = windowTo of the approved permit submission, or the newEndTime of the latest APPROVED extension.
 */
export function getApprovedEndTime(
  submissions: PermitStatusInput['submissions'],
  officeActions: PermitStatusInput['officeActions'],
): Date | null {
  const permitSubs = submissions
    .filter((s) => s.kind === 'permit')
    .sort((a, b) => a.submissionNo - b.submissionNo);
  const latestPermitSub = permitSubs[permitSubs.length - 1];
  if (!latestPermitSub) return null;

  const isPermitApproved = officeActions.some(
    (a) => a.submissionUuid === latestPermitSub.dpsuuid && a.action === 'approved',
  );
  if (!isPermitApproved) return null;

  const snap = (latestPermitSub.snapshot ?? {}) as { windowTo?: string | null };
  let endTime = toValidDate(snap.windowTo);

  // Check approved extensions (ordered by submissionNo ascending; latest approved wins)
  const extSubs = submissions
    .filter((s) => s.kind === 'extension')
    .sort((a, b) => a.submissionNo - b.submissionNo);
  for (const ext of extSubs) {
    const extApproved = officeActions.some(
      (a) => a.submissionUuid === ext.dpsuuid && a.action === 'approved',
    );
    if (extApproved) {
      const extSnap = (ext.snapshot ?? {}) as { newEndTime?: string | null };
      const extEnd = toValidDate(extSnap.newEndTime);
      if (extEnd) endTime = extEnd;
    }
  }
  return endTime;
}

/**
 * True when an office cancellation arrived after the vessel had already recorded shutdown.
 */
export function hasLateCancellation(input: Pick<PermitStatusInput, 'permit' | 'submissions' | 'officeActions'>): boolean {
  if (!input.permit.shutdownAt) return false;
  const permitSubs = input.submissions
    .filter((s) => s.kind === 'permit')
    .sort((a, b) => a.submissionNo - b.submissionNo);
  const latest = permitSubs[permitSubs.length - 1];
  if (!latest) return false;
  return input.officeActions.some((a) => a.submissionUuid === latest.dpsuuid && a.action === 'cancelled');
}

/**
 * Authoritative pure permit status calculator (Section 3).
 * Precedence: reactivated > shutdown recorded > closed unused > cancelled > approved/returned/withdrawn > no_approver > received > sent.
 */
export function permitStatus(input: PermitStatusInput): PermitStatus {
  const { permit, submissions, officeActions, side } = input;
  const now = input.now ?? new Date();

  if (permit.reactivatedAt) return 'reactivated';

  if (permit.shutdownAt) {
    const endTime = getApprovedEndTime(submissions, officeActions) ?? toValidDate(permit.windowTo);
    if (endTime && now.getTime() > endTime.getTime()) {
      return 'window_ended';
    }
    return 'deactivated';
  }

  if (permit.closedUnusedAt) return 'closed_unused';

  const permitSubs = submissions
    .filter((s) => s.kind === 'permit')
    .sort((a, b) => a.submissionNo - b.submissionNo);
  const latest = permitSubs[permitSubs.length - 1];

  if (!latest || !permit.lastSubmissionNo || permit.lastSubmissionNo <= 0) {
    return 'draft';
  }

  const actions = officeActions
    .filter((a) => a.submissionUuid === latest.dpsuuid)
    .sort((a, b) => (toValidDate(a.actedAt)?.getTime() ?? 0) - (toValidDate(b.actedAt)?.getTime() ?? 0));

  if (actions.some((a) => a.action === 'cancelled')) return 'approval_cancelled';

  const finalAction = actions.find(
    (a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn',
  );
  if (finalAction) {
    if (finalAction.action === 'approved') {
      const endTime = getApprovedEndTime(submissions, officeActions) ?? toValidDate(permit.windowTo);
      if (endTime && now.getTime() > endTime.getTime()) {
        return 'expired_unused';
      }
      return 'approved';
    }
    if (finalAction.action === 'returned') return 'returned';
    return 'withdrawn';
  }

  if (input.hasRunningRequest) return 'awaiting_office';

  // No final decision yet: latest of received / no_approver / started decides (Point 5).
  // Actions such as reactivation_notified do not affect status.
  const statusEvents = actions.filter(
    (a) => a.action === 'received' || a.action === 'no_approver' || a.action === 'started',
  );
  const latestEvent = statusEvents[statusEvents.length - 1];
  if (latestEvent?.action === 'no_approver') return 'no_approver';
  if (latestEvent?.action === 'started' || latestEvent?.action === 'received') return 'awaiting_office';

  return side === 'ship' ? 'awaiting_sync' : 'awaiting_office';
}

export function permitCanEditContents(status: PermitStatus): boolean {
  return (
    status === 'draft' ||
    status === 'returned' ||
    status === 'withdrawn' ||
    status === 'approval_cancelled' ||
    status === 'expired_unused'
  );
}

export function permitStatusLabel(status: PermitStatus): string {
  switch (status) {
    case 'draft': return 'Draft';
    case 'awaiting_sync': return 'Sent, waiting to sync';
    case 'awaiting_office': return 'Waiting for office approval';
    case 'no_approver': return 'No approver assigned';
    case 'returned': return 'Returned';
    case 'withdrawn': return 'Withdrawn';
    case 'approved': return 'Approved';
    case 'approval_cancelled': return 'Approval cancelled';
    case 'expired_unused': return 'Expired (unused)';
    case 'deactivated': return 'Equipment deactivated';
    case 'window_ended': return 'Window ended';
    case 'reactivated': return 'Reactivated';
    case 'closed_unused': return 'Closed (not used)';
  }
}

/**
 * Authoritative pure waiver status calculator (Section 3).
 */
export function waiverStatus(
  waiver: { dpwvuuid: string; withdrawnAt?: string | Date | null },
  officeActions: ReadonlyArray<{ waiverUuid?: string | null; action: string; actedAt?: string | Date | null }>,
  side: PermitSide,
  hasRunningRequest = false,
): WaiverStatus {
  const actions = officeActions
    .filter((a) => a.waiverUuid === waiver.dpwvuuid)
    .sort((a, b) => (toValidDate(a.actedAt)?.getTime() ?? 0) - (toValidDate(b.actedAt)?.getTime() ?? 0));

  const finalAction = actions.find(
    (a) => a.action === 'approved' || a.action === 'returned' || a.action === 'withdrawn',
  );
  if (finalAction) {
    if (finalAction.action === 'approved') return 'waived';
    if (finalAction.action === 'returned') return 'refused';
    return 'withdrawn';
  }
  if (waiver.withdrawnAt) return 'withdrawn';
  if (hasRunningRequest) return 'awaiting_office';

  // Latest of received / no_approver / started decides (Point 5)
  const statusEvents = actions.filter(
    (a) => a.action === 'received' || a.action === 'no_approver' || a.action === 'started',
  );
  const latestEvent = statusEvents[statusEvents.length - 1];
  if (latestEvent?.action === 'no_approver') return 'no_approver';
  if (latestEvent?.action === 'started' || latestEvent?.action === 'received') return 'awaiting_office';
  return side === 'ship' ? 'awaiting_sync' : 'awaiting_office';
}

export function waiverStatusLabel(status: WaiverStatus): string {
  switch (status) {
    case 'awaiting_sync': return 'Sent, waiting to sync';
    case 'awaiting_office': return 'Waiting for office approval';
    case 'no_approver': return 'No approver assigned';
    case 'refused': return 'Refused';
    case 'waived': return 'Waived';
    case 'withdrawn': return 'Withdrawn';
  }
}

// ── Step E: Pure Work Order submission/completion gate (Section 9) ───────────

export interface PermitGateInput {
  enabled: boolean;
  requirement: PermitRequirement;
  waiverApproved: boolean;
  linkedPermits: ReadonlyArray<{
    permitNo: string;
    status: PermitStatus;
    lastSubmissionNo: number;
    /** True when the Work Order link was part of an approved permit version OR its link request was approved. */
    linkAccepted: boolean;
  }>;
}

export interface PermitGateResult {
  allowed: boolean;
  reason: string | null;
  code: 'OK' | 'ASK_CREW' | 'OPEN_PERMIT' | 'PERMIT_REQUIRED';
}

export function permitGate(input: PermitGateInput): PermitGateResult {
  if (!input.enabled) {
    return { allowed: true, reason: null, code: 'OK' };
  }

  if (input.requirement === 'ask_crew') {
    return {
      allowed: false,
      reason: "Answer 'Takes equipment out of service?' in Part A first.",
      code: 'ASK_CREW',
    };
  }

  // Condition 2: no linked permit is open (sent at least once, not reactivated and not closed as not used).
  // A voluntary permit counts from the moment it is sent. An unsent draft (lastSubmissionNo === 0) does not count.
  const openPermit = input.linkedPermits.find(
    (p) => p.lastSubmissionNo > 0 && p.status !== 'reactivated' && p.status !== 'closed_unused',
  );
  if (openPermit) {
    return {
      allowed: false,
      reason: 'Submission locked: report job completion and reactivation in Part P first. You can still save a draft.',
      code: 'OPEN_PERMIT',
    };
  }

  // Condition 1: not_required/never OR waiverApproved OR at least one reactivated permit with an accepted link.
  const requirementSatisfied =
    input.requirement === 'not_required' ||
    input.requirement === 'never' ||
    input.waiverApproved ||
    input.linkedPermits.some((p) => p.status === 'reactivated' && p.linkAccepted);

  if (!requirementSatisfied) {
    return {
      allowed: false,
      reason: 'Submission locked: report job completion and reactivation in Part P first. You can still save a draft.',
      code: 'PERMIT_REQUIRED',
    };
  }

  return { allowed: true, reason: null, code: 'OK' };
}

// Backwards-compatible aliases for Step C tests
export function calculatePermitStatus(
  permit: { lastSubmissionNo: number },
  ctx: { isShip: boolean; hasReceivedAction?: boolean },
): string {
  const st = permitStatus({
    permit,
    submissions: permit.lastSubmissionNo > 0 ? [{ dpsuuid: 's1', kind: 'permit', submissionNo: permit.lastSubmissionNo }] : [],
    officeActions: ctx.hasReceivedAction ? [{ submissionUuid: 's1', action: 'received' }] : [],
    side: ctx.isShip ? 'ship' : 'shore',
  });
  return permitStatusLabel(st);
}

export function calculateWaiverStatus(
  ctx: { isShip: boolean; hasReceivedAction?: boolean },
): string {
  const st = waiverStatus(
    { dpwvuuid: 'w1' },
    ctx.hasReceivedAction ? [{ waiverUuid: 'w1', action: 'received' }] : [],
    ctx.isShip ? 'ship' : 'shore',
  );
  return waiverStatusLabel(st);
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


/**
 * 18-Nov-2026 — "Job's Office Reviewers": a special approver for the approval engine.
 *
 * In Admin → Approval Workflow a step can name this special approver instead of a fixed role.
 * When a request is submitted, the engine (card.expandSlot) replaces it with the Office Reviewer
 * roles of the work order, one approval box per role, and uses the work order's rule:
 * 'any' = Any one (OR, default), 'all' = All (AND).
 * Each box is then resolved like any role (vessel-scoped, resolveRoleApproverUserIds).
 *
 * 19-Nov-2026 (Jeevan): the roles + rule are read from the WORK ORDER'S OWN COPY
 * (work_orders.office_review_config, taken from the Job when the work order was generated), NOT
 * from the Job as it is now. A later change to the Job affects only work orders generated
 * afterwards. A work order without a copy has no office review configuration (one-click review).
 *
 * Used by "Work Order Office Review" (pms-wo-office-review) and, later, form approvals
 * (Jeevan's Form Integration plan, Stage 4), which follow the same Job roles and rule.
 */
import { eq, inArray } from 'drizzle-orm';
import type { RoleSlotDef, SlotExpansion } from '../approval-engine';
import { getPostgresClient } from '../../postgresClient';
import { getCurrentTenantContext } from '../../utils/asyncLocalStorage';
import { admnRoleMaster, workOrders } from '@shared/schema';
import { normalizeWorkOrderOfficeReviewConfig } from '@shared/officeReviewer';

export const JOB_OFFICE_REVIEWERS_ROLE = 'job:office-reviewers';
export const JOB_OFFICE_REVIEWERS_LABEL = "Job's Office Reviewers";
export const OFFICE_REVIEW_SCREEN = 'pms-wo-office-review';
export const OFFICE_REVIEW_CLASSIFICATION = 'Office Review';
/** 2-Dec-2026: approval of a work order form set to "Office Approval Before Starting Work". The subject is the
 *  form (work_order_forms.wofuuid); who approves comes from the form's WORK ORDER, exactly as for office review. */
export const FORM_APPROVAL_SCREEN = 'pms-wo-form-approval';
export const FORM_APPROVAL_CLASSIFICATION = 'Form Approval';

/** Step D: Critical Equipment Deactivation Permit approval scopes & classifications. */
export const DEACTIVATION_APPROVAL_SCREEN = 'pms-deactivation-approval';
export const DEACTIVATION_EXTENSION_SCREEN = 'pms-deactivation-extension';
export const DEACTIVATION_REPEAT_EXTENSION_SCREEN = 'pms-deactivation-repeat-extension';
export const DEACTIVATION_WAIVER_SCREEN = 'pms-deactivation-waiver';
export const DEACTIVATION_PERMIT_SCREENS = [
  DEACTIVATION_APPROVAL_SCREEN,
  DEACTIVATION_EXTENSION_SCREEN,
  DEACTIVATION_REPEAT_EXTENSION_SCREEN,
  DEACTIVATION_WAIVER_SCREEN,
] as const;
export const isDeactivationPermitScreen = (screenId: string): boolean =>
  (DEACTIVATION_PERMIT_SCREENS as readonly string[]).includes(screenId);
export const DEACTIVATION_CLASS_JOB_REVIEWERS = 'Job reviewers';
export const DEACTIVATION_CLASS_NO_JOB_REVIEWERS = 'No job reviewers';

/** 19-Nov-2026 (Jeevan, C1): the role that may complete an office review in place of the assigned roles. */
export const OFFICE_REVIEW_DIRECT_APPROVER_ROLE = 'Sail Admin';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

export interface JobOfficeReviewConfig {
  jobRef: string;
  roleIds: string[];
  rule: 'any' | 'all';
}

/** The work order's own office review configuration, or null when it has none / is not found. */
export async function officeReviewConfigForWorkOrder(woUuid: string): Promise<JobOfficeReviewConfig | null> {
  const wo = (await db().select({ jobId: workOrders.jobId, config: workOrders.officeReviewConfig })
    .from(workOrders).where(eq(workOrders.wouuid, woUuid)).limit(1))[0];
  const cfg = normalizeWorkOrderOfficeReviewConfig(wo?.config);
  if (!wo || !cfg) return null;
  return { jobRef: wo.jobId ?? '', roleIds: cfg.roles, rule: cfg.rule };
}

/**
 * The engine expansion for a work order: one slot per role of the WO's copy (labels from Access
 * Control, deleted roles left out) and the WO's AND/OR. Empty slots when the WO has no usable role; the
 * engine then refuses the submit (EMPTY_SLOT_EXPANSION) and the caller keeps today's behaviour.
 */
export async function jobOfficeReviewersExpansion(woUuid: string): Promise<SlotExpansion> {
  const cfg = await officeReviewConfigForWorkOrder(woUuid);
  if (!cfg || cfg.roleIds.length === 0) return { slots: [] };
  const roles = await db()
    .select({ ruid: admnRoleMaster.ruid, name: admnRoleMaster.assignedRole, isDeleted: admnRoleMaster.isDeleted })
    .from(admnRoleMaster)
    .where(inArray(admnRoleMaster.ruid, cfg.roleIds));
  const byId = new Map(roles.filter((r) => !r.isDeleted).map((r) => [r.ruid, r.name]));
  const slots: RoleSlotDef[] = cfg.roleIds
    .filter((id) => byId.has(id))
    .map((id) => ({ roleId: id, roleLabel: byId.get(id) as string }));
  return { slots, quorum: { rule: cfg.rule } };
}

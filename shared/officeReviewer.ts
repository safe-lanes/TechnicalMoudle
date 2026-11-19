import { z } from "zod";

/**
 * 18-Nov-2026 (Jeevan): how the Job's Office Reviewer roles approve, like the approval workflow:
 *   'any' = Any one (OR) — one of the roles approving is enough (DEFAULT, = behaviour before)
 *   'all' = All (AND)    — each role must approve (different people)
 * Only meaningful with 2+ roles. Stored in jobs.office_reviewer_rule (migration 185).
 */
export const OFFICE_REVIEWER_RULES = ["any", "all"] as const;
export type OfficeReviewerRule = (typeof OFFICE_REVIEWER_RULES)[number];
export const officeReviewerRuleSchema = z.enum(OFFICE_REVIEWER_RULES);

/** Labels shown on every screen (Job form, Modify PMS, WO). */
export const OFFICE_REVIEWER_RULE_LABELS: Record<OfficeReviewerRule, string> = { any: "Any one", all: "All" };
export function officeReviewerRuleLabel(value: unknown): string {
  return OFFICE_REVIEWER_RULE_LABELS[normalizeOfficeReviewerRule(value)];
}

/** 19-Nov-2026 (spec A2 / S2): Office Reviewer accepts shore (office) roles only. */
export const VESSEL_ROLE_TYPE = "Ship";
export type OfficeReviewerCatalogRole = { ruid: string; isActive?: boolean | null; isDeleted?: boolean | null; roletype?: string | null; assignedRole?: string | null };
/** The selected role IDs that are vessel roles in the given role list. */
export function vesselRolesInSelection(value: unknown, roles: Iterable<OfficeReviewerCatalogRole>): OfficeReviewerCatalogRole[] {
  const selected = new Set(normalizeOfficeReviewerRoles(value));
  return Array.from(roles).filter((role) => selected.has(role.ruid) && role.roletype === VESSEL_ROLE_TYPE);
}

/** Anything that is not exactly 'all' reads as 'any' (the default), so old rows keep today's behaviour. */
export function normalizeOfficeReviewerRule(value: unknown): OfficeReviewerRule {
  return value === "all" ? "all" : "any";
}

/**
 * 19-Nov-2026 (Jeevan): the work order's OWN copy of the Job's Office Reviewer roles and rule,
 * taken when the work order is generated (work_orders.office_review_config, migration 186).
 * null = no configuration on this work order → one-click office review.
 */
export type WorkOrderOfficeReviewConfig = { roles: string[]; rule: OfficeReviewerRule };

/** What a new work order copies from its Job; null when the Job has no Office Reviewer roles. */
export function officeReviewConfigFromJob(
  job: { officeReviewerRoleRuids?: unknown; officeReviewerRule?: unknown } | null | undefined,
): WorkOrderOfficeReviewConfig | null {
  const roles = normalizeOfficeReviewerRoles(job?.officeReviewerRoleRuids);
  return roles.length === 0 ? null : { roles, rule: normalizeOfficeReviewerRule(job?.officeReviewerRule) };
}

/** Reads the stored copy; anything without at least one role reads as null (no configuration). */
export function normalizeWorkOrderOfficeReviewConfig(value: unknown): WorkOrderOfficeReviewConfig | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { roles?: unknown; rule?: unknown };
  const roles = normalizeOfficeReviewerRoles(v.roles);
  return roles.length === 0 ? null : { roles, rule: normalizeOfficeReviewerRule(v.rule) };
}

/** Job configuration only: this selection does not grant reviewer permissions. */
export const officeReviewerRoleRuidsSchema = z.array(
  z.string().min(1).refine(id => id.trim() === id, "Role IDs must not contain surrounding whitespace"),
).refine(ids => new Set(ids).size === ids.length, "Role IDs must be unique");

/** Normalize persisted null/absent configuration, never a legacy Office value. */
export function normalizeOfficeReviewerRoles(value: unknown): string[] {
  return Array.isArray(value)
    ? Array.from(new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))).sort()
    : [];
}

/** Strict reader for the new typed column; only SQL NULL/absence means no selection. */
export function normalizeOfficeReviewerRoleRuids(value: unknown): string[] {
  return value == null ? [] : officeReviewerRoleRuidsSchema.parse(value).slice().sort();
}

export function sameOfficeReviewerRoles(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalizeOfficeReviewerRoleRuids(a)) === JSON.stringify(normalizeOfficeReviewerRoleRuids(b));
}

export function officeReviewerRolesEqual(a: unknown, b: unknown): boolean {
  const left = normalizeOfficeReviewerRoles(a);
  const right = normalizeOfficeReviewerRoles(b);
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export function requiresOfficeReview(value: unknown): boolean {
  return normalizeOfficeReviewerRoles(value).length > 0;
}

/**
 * Job-level decision (Ghazi, 23-Oct-2026): office review is on when the Job has Office Reviewer roles, OR —
 * while that list is empty — when the legacy "Reviewer Rank" (level2_reviewer_rank_id; the old screen offered only
 * "Office") is set. Role names differ per company, so legacy values cannot be copied into role IDs; existing Jobs
 * therefore keep their review until someone changes the Office Reviewer roles (which clears the legacy value).
 */
export function jobRequiresOfficeReview(
  job: { officeReviewerRoleRuids?: unknown; level2ReviewerRankId?: unknown } | null | undefined,
): boolean {
  if (!job) return false;
  if (requiresOfficeReview(job.officeReviewerRoleRuids)) return true;
  return typeof job.level2ReviewerRankId === "string" && job.level2ReviewerRankId.trim() !== "";
}

/**
 * Newly added IDs must be active; unchanged IDs survive catalog lag/deactivation.
 * 19-Nov-2026: a vessel role is refused whether it is new or was already on the Job (Jeevan C4:
 * the Job cannot be saved until the vessel role is replaced by a shore role).
 */
export function validateOfficeReviewerRoles(
  value: unknown,
  existing: unknown,
  activeRoles: Iterable<string | { ruid: string; isActive: boolean | null; isDeleted?: boolean | null; roletype?: string | null; assignedRole?: string | null }>,
): string[] {
  const ids = officeReviewerRoleRuidsSchema.parse(value);
  const retained = new Set(normalizeOfficeReviewerRoles(existing));
  const active = new Set<string>();
  for (const role of Array.from(activeRoles)) {
    if (typeof role === 'string') active.add(role);
    else if (role.isActive && !role.isDeleted) active.add(role.ruid);
  }
  const catalog: OfficeReviewerCatalogRole[] = [];
  for (const role of Array.from(activeRoles)) if (typeof role !== 'string') catalog.push(role);
  const vessel = vesselRolesInSelection(ids, catalog);
  if (vessel.length) {
    const names = vessel.map((r) => `"${r.assignedRole || r.ruid}"`).join(', ');
    throw new Error(`Office Reviewer accepts shore (office) roles only. ${names} ${vessel.length === 1 ? 'is a vessel role' : 'are vessel roles'}: replace ${vessel.length === 1 ? 'it' : 'them'} with a shore role.`);
  }
  for (const id of ids) {
    if (!retained.has(id) && !active.has(id)) {
      throw new Error(`Office Reviewer role "${id}" is not active or does not exist`);
    }
  }
  return [...ids].sort();
}

export type ApprovalFieldOverride = {
  field: string;
  approverNewValue: string | string[];
};

export function isOfficeReviewerField(field: string): boolean {
  return field.split(".").pop() === "officeReviewerRoleRuids";
}

/** Preserve the typed array only for this field; other editors retain text semantics. */
export function normalizeApprovalOverride(field: string, value: unknown): string | string[] {
  return isOfficeReviewerField(field)
    ? officeReviewerRoleRuidsSchema.parse(value).slice().sort()
    : String(value ?? "");
}

export function approvalValuesEqual(field: string, a: unknown, b: unknown): boolean {
  return isOfficeReviewerField(field)
    ? officeReviewerRolesEqual(a, b)
    : String(a ?? "") === String(b ?? "");
}

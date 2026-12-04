import { officeReviewerRoleRuidsSchema, officeReviewerRuleSchema, validateOfficeReviewerRoles, VESSEL_ROLE_TYPE } from '@shared/officeReviewer';
import * as jobRepo from '../repositories/jobRepository';
import { ValidationError } from '../../shared/errors';
import { getCurrentTenantContext } from '../../../utils/asyncLocalStorage';

// ── Jobs bulk import (19-Nov-2026, Ghazi): "Office Reviewer" and "Office Reviewer Rule" columns ──────────────
// "Office Reviewer" holds shore ROLE NAMES, ';' separated (role IDs differ per company, names are what users know).
// "Office Reviewer Rule" holds Any one / All. A BLANK cell leaves that part of the Job as it is on update (so an
// older sheet without these columns never clears a Job's reviewers) and means none / Any one on a new Job.
export type ResolvedOfficeReviewerCells = { error: string | null; roles?: string[]; rule?: 'any' | 'all' };

const RULE_WORDS: Record<string, 'any' | 'all'> = { 'any one': 'any', 'anyone': 'any', 'any': 'any', 'or': 'any', 'all': 'all', 'and': 'all' };
// Keyed by company (tenant): roles and their IDs differ per company, so one company's list must never serve another.
const roleListCache = new Map<string, { at: number; roles: Awaited<ReturnType<typeof jobRepo.getActiveRoles>> }>();
async function activeRolesForImport() {
  // One import validates and writes many rows: read the role list once per 30 seconds, not once per row.
  const key = getCurrentTenantContext()?.tuid ?? 'single-tenant';
  let hit = roleListCache.get(key);
  if (!hit || Date.now() - hit.at > 30_000) {
    hit = { at: Date.now(), roles: await jobRepo.getActiveRoles() };
    roleListCache.set(key, hit);
  }
  return hit.roles;
}
const blankCell = (value: unknown) => value === undefined || value === null || String(value).trim() === '';

export async function resolveOfficeReviewerCells(rolesCell: unknown, ruleCell: unknown): Promise<ResolvedOfficeReviewerCells> {
  const out: ResolvedOfficeReviewerCells = { error: null };
  if (!blankCell(ruleCell)) {
    const rule = RULE_WORDS[String(ruleCell).trim().toLowerCase()];
    if (!rule) return { error: `Office Reviewer Rule '${String(ruleCell).trim()}' is not valid. Allowed values: Any one, All` };
    out.rule = rule;
  }
  if (blankCell(rolesCell)) return out;

  const names = Array.from(new Map(String(rolesCell).split(';').map((n) => n.trim()).filter(Boolean).map((n) => [n.toLowerCase(), n])).values());
  const active = (await activeRolesForImport()).filter((r) => r.isActive && !r.isDeleted);
  const roles: string[] = [];
  for (const name of names) {
    const matches = active.filter((r) => String(r.assignedRole ?? '').trim().toLowerCase() === name.toLowerCase());
    const shore = matches.filter((r) => r.roletype !== VESSEL_ROLE_TYPE);
    if (!matches.length) return { error: `Office Reviewer role '${name}' was not found in the active roles` };
    if (!shore.length) return { error: `Office Reviewer accepts shore (office) roles only. '${name}' is a vessel role` };
    if (shore.length > 1) return { error: `Office Reviewer role name '${name}' matches more than one shore role. Set this Job's Office Reviewer on the Job form` };
    roles.push(shore[0].ruid);
  }
  out.roles = Array.from(new Set(roles)).sort();
  if (!out.rule) out.rule = 'any'; // roles given, rule blank = Any one
  return out;
}

/** The Approval rule of the Office Reviewer roles: 'any' (Any one) or 'all' (All). */
export function validateReviewerRule(value: unknown): 'any' | 'all' {
  const result = officeReviewerRuleSchema.safeParse(value);
  if (!result.success) throw new ValidationError('Office Reviewer approval rule must be "any" (Any one) or "all" (All)');
  return result.data;
}

export async function validateReviewerSelection(value: unknown, retained: unknown = []): Promise<string[]> {
  try {
    // 23-Oct-2026: an empty selection needs no lookup, so ordinary Job saves do not hit the role table.
    // 19-Nov-2026: any non-empty selection reads the role list — shore roles only, also for roles
    // already on the Job (Jeevan C4). This runs only when the Office Reviewer field is part of the save.
    const ids = officeReviewerRoleRuidsSchema.parse(value);
    const activeRoles = ids.length ? await jobRepo.getActiveRoles() : [];
    return validateOfficeReviewerRoles(ids, retained, activeRoles);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : 'Invalid Office Reviewer selection');
  }
}

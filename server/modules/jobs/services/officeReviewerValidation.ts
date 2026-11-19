import { officeReviewerRoleRuidsSchema, officeReviewerRuleSchema, validateOfficeReviewerRoles } from '@shared/officeReviewer';
import * as jobRepo from '../repositories/jobRepository';
import { ValidationError } from '../../shared/errors';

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

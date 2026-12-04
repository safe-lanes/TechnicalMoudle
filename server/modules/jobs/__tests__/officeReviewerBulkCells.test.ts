import { describe, expect, it, vi } from 'vitest';

// 19-Nov-2026: Jobs bulk import — "Office Reviewer" (shore role names) and "Office Reviewer Rule" cells.
vi.mock('../repositories/jobRepository', () => ({
  getActiveRoles: async () => [
    { ruid: 'O1', assignedRole: 'Technical Superintendent', roletype: 'Office', isActive: true, isDeleted: false },
    { ruid: 'O2', assignedRole: 'Technical Manager', roletype: 'Office', isActive: true, isDeleted: false },
    { ruid: 'O3', assignedRole: 'Duplicate Name', roletype: 'Office', isActive: true, isDeleted: false },
    { ruid: 'O4', assignedRole: 'Duplicate Name', roletype: 'Office', isActive: true, isDeleted: false },
    { ruid: 'S1', assignedRole: 'Chief Engineer', roletype: 'Ship', isActive: true, isDeleted: false },
  ],
}));
import { resolveOfficeReviewerCells } from '../services/officeReviewerValidation';

describe('Jobs bulk import: Office Reviewer cells', () => {
  it('both cells blank → nothing to change', async () => {
    expect(await resolveOfficeReviewerCells(undefined, '  ')).toEqual({ error: null });
  });

  it('role names (any case, ";" separated, repeated) → role IDs; blank rule = Any one', async () => {
    expect(await resolveOfficeReviewerCells(' technical manager ; Technical Superintendent;TECHNICAL MANAGER', null))
      .toEqual({ error: null, roles: ['O1', 'O2'], rule: 'any' });
  });

  it.each([['All', 'all'], ['all', 'all'], ['AND', 'all'], ['Any one', 'any'], ['any', 'any'], ['OR', 'any']])(
    'rule "%s" → %s', async (cell, rule) => {
      expect(await resolveOfficeReviewerCells('Technical Manager', cell)).toEqual({ error: null, roles: ['O2'], rule });
    });

  it('rule alone (roles blank) changes only the rule', async () => {
    expect(await resolveOfficeReviewerCells('', 'All')).toEqual({ error: null, rule: 'all' });
  });

  it('refuses an unknown rule, an unknown role, a vessel role and an ambiguous name', async () => {
    expect((await resolveOfficeReviewerCells('Technical Manager', 'Both')).error).toMatch(/Allowed values: Any one, All/);
    expect((await resolveOfficeReviewerCells('Nobody', '')).error).toMatch(/'Nobody' was not found/);
    expect((await resolveOfficeReviewerCells('Technical Manager; Chief Engineer', '')).error).toMatch(/shore \(office\) roles only\. 'Chief Engineer' is a vessel role/);
    expect((await resolveOfficeReviewerCells('Duplicate Name', '')).error).toMatch(/more than one shore role/);
  });
});

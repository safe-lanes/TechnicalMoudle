import { describe, expect, it, vi } from 'vitest';

vi.mock('../repositories/workOrderRepository', () => ({}));
vi.mock('../services/woApprovalHistory', () => ({ recordWoEvent: vi.fn() }));

import { finishedOfficeReviewFromHistory } from '../services/workOrderOfficeReviewService';

// 20-Nov-2026: on the vessel (and for a one-click review) there is no approval request to read,
// so the finished office review is read from the last attempt of the work order's approval history.
const ev = (type: string, label: string, byName: string | null = null, remarks: string | null = null) => ({ type, label, byName, at: '2026-11-20T10:00:00.000Z', remarks });
const SUBMITTED = ev('submitted', 'Submitted', 'Third Engineer');
const FORWARDED = ev('forwarded', 'Approved — sent for office review', 'Chief Engineer');
const ROLES = ['Technical Superintendent', 'Technical Manager'];

describe('finishedOfficeReviewFromHistory', () => {
  it('no office review in the attempt: nothing to show', () => {
    expect(finishedOfficeReviewFromHistory([SUBMITTED], 'Pending Approval', ROLES)).toBeNull();
  });

  it('review still running (only one of two approvals): nothing to show', () => {
    const a = [SUBMITTED, FORWARDED, ev('approved', 'Approved — Office review — Technical Superintendent', 'A')];
    expect(finishedOfficeReviewFromHistory(a, 'Pending Office Review', ROLES)).toBeNull();
  });

  it('All rule, both approved, work order Completed', () => {
    const a = [SUBMITTED, FORWARDED,
      ev('approved', 'Approved — Office review — Technical Superintendent', 'A', 'ok 1'),
      ev('approved', 'Approved — Office review — Technical Manager', 'B', 'ok 2'), ev('completed', 'Completed')];
    const r = finishedOfficeReviewFromHistory(a, 'Completed', ROLES);
    expect(r?.reviewStatus).toBe('approved');
    expect(r?.roles).toMatchObject([{ state: 'approved', byName: 'A', remarks: 'ok 1' }, { state: 'approved', byName: 'B', remarks: 'ok 2' }]);
  });

  it('Any one rule: the role that did not decide is shown as not required', () => {
    const a = [SUBMITTED, FORWARDED, ev('approved', 'Approved — Office review — Technical Manager', 'B'), ev('completed', 'Completed')];
    expect(finishedOfficeReviewFromHistory(a, 'Completed', ROLES)?.roles.map((x) => x.state)).toEqual(['not-required', 'approved']);
  });

  it('rejected by one role: returned, that role rejected', () => {
    const a = [SUBMITTED, FORWARDED, ev('rejected', 'Rejected — Office review — Technical Manager', 'B', 'photos missing'), ev('reopened', 'Reopened')];
    const r = finishedOfficeReviewFromHistory(a, 'Reopened', ROLES);
    expect(r?.reviewStatus).toBe('returned');
    expect(r?.roles).toMatchObject([{ state: 'not-required' }, { state: 'rejected', byName: 'B', remarks: 'photos missing' }]);
  });

  it('one-click review or Sail Admin in place of the roles: completed, no role shown as having reviewed', () => {
    const a = [SUBMITTED, FORWARDED, ev('approved', 'Approved — Office review — Sail Admin (override)', 'Admin'), ev('completed', 'Completed')];
    const r = finishedOfficeReviewFromHistory(a, 'Completed', ROLES);
    expect(r?.reviewStatus).toBe('approved');
    expect(r?.roles.map((x) => x.state)).toEqual(['not-required', 'not-required']);
  });

  it('a role name that is the end of another role name is not confused', () => {
    const a = [SUBMITTED, FORWARDED, ev('approved', 'Approved — Office review — Senior Technical Manager', 'S'), ev('completed', 'Completed')];
    expect(finishedOfficeReviewFromHistory(a, 'Completed', ['Technical Manager', 'Senior Technical Manager'])?.roles.map((x) => x.state)).toEqual(['not-required', 'approved']);
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { resolvePostgres } from '../../../postgresClient';
import {
  getApprovedEndTime,
  hasLateCancellation,
  permitCanEditContents,
  permitStatus,
  waiverStatus,
} from '@shared/deactivationPermit';
import {
  DEACTIVATION_APPROVAL_SCREEN,
  DEACTIVATION_CLASS_JOB_REVIEWERS,
  DEACTIVATION_CLASS_NO_JOB_REVIEWERS,
  DEACTIVATION_EXTENSION_SCREEN,
  DEACTIVATION_PERMIT_SCREENS,
  DEACTIVATION_REPEAT_EXTENSION_SCREEN,
  DEACTIVATION_WAIVER_SCREEN,
  FORM_APPROVAL_SCREEN,
  OFFICE_REVIEW_SCREEN,
} from '../../approvals/jobOfficeReviewers';
import { technicalApprovalCard } from '../../approvals/approvalCard';
import { approvalActorCanDecide } from '../../approvals/engineGateway';
import {
  isSailAdminRoleName,
  WORKFLOW_FALLBACK_CHAIN,
} from '../services/deactivationPermitApprovalService';
import { SUBJECT_TYPES } from '../../approvals/approvalWithdrawalService';

describe('Step D — Pure permitStatus & waiverStatus (Section 3)', () => {
  const basePermit = {
    lastSubmissionNo: 1,
    shutdownAt: null,
    reactivatedAt: null,
    closedUnusedAt: null,
    windowTo: '2026-12-20T12:00:00Z',
  };
  const sub1 = {
    dpsuuid: 'sub-1',
    kind: 'permit',
    submissionNo: 1,
    snapshot: { windowTo: '2026-12-20T12:00:00Z' },
    submittedAt: '2026-12-17T08:00:00Z',
  };
  const nowBeforeEnd = new Date('2026-12-18T10:00:00Z');
  const nowAfterEnd = new Date('2026-12-21T10:00:00Z');

  it('computes all 13 permit statuses accurately', () => {
    expect(permitStatus({ permit: { lastSubmissionNo: 0 }, submissions: [], officeActions: [], side: 'ship' })).toBe('draft');
    expect(permitStatus({ permit: basePermit, submissions: [sub1], officeActions: [], side: 'ship', now: nowBeforeEnd })).toBe('awaiting_sync');
    expect(permitStatus({ permit: basePermit, submissions: [sub1], officeActions: [], side: 'shore', now: nowBeforeEnd })).toBe('awaiting_office');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'received', actedAt: '2026-12-17T08:05:00Z' }],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('awaiting_office');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [
        { submissionUuid: 'sub-1', action: 'received', actedAt: '2026-12-17T08:05:00Z' },
        { submissionUuid: 'sub-1', action: 'no_approver', actedAt: '2026-12-17T08:06:00Z' },
      ],
      side: 'shore',
      now: nowBeforeEnd,
    })).toBe('no_approver');
    // Once workflow is fixed and engine request runs, hasRunningRequest clears no_approver
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'no_approver', actedAt: '2026-12-17T08:06:00Z' }],
      side: 'shore',
      now: nowBeforeEnd,
      hasRunningRequest: true,
    })).toBe('awaiting_office');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'returned', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('returned');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'withdrawn', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('withdrawn');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('approved');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowAfterEnd,
    })).toBe('expired_unused');
    expect(permitStatus({
      permit: basePermit,
      submissions: [sub1],
      officeActions: [
        { submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' },
        { submissionUuid: 'sub-1', action: 'cancelled', actedAt: '2026-12-17T10:00:00Z' },
      ],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('approval_cancelled');
    expect(permitStatus({
      permit: { ...basePermit, shutdownAt: '2026-12-18T08:00:00Z' },
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('deactivated');
    expect(permitStatus({
      permit: { ...basePermit, shutdownAt: '2026-12-18T08:00:00Z' },
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowAfterEnd,
    })).toBe('window_ended');
    expect(permitStatus({
      permit: { ...basePermit, shutdownAt: '2026-12-18T08:00:00Z', reactivatedAt: '2026-12-19T08:00:00Z' },
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowAfterEnd,
    })).toBe('reactivated');
    expect(permitStatus({
      permit: { ...basePermit, closedUnusedAt: '2026-12-18T08:00:00Z' },
      submissions: [sub1],
      officeActions: [{ submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' }],
      side: 'ship',
      now: nowBeforeEnd,
    })).toBe('closed_unused');
  });

  it('precedence: late cancellation after shutdown keeps status deactivated and sets hasLateCancellation', () => {
    const input = {
      permit: { ...basePermit, shutdownAt: '2026-12-18T08:00:00Z' },
      submissions: [sub1],
      officeActions: [
        { submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T09:00:00Z' },
        { submissionUuid: 'sub-1', action: 'cancelled', actedAt: '2026-12-18T09:00:00Z' },
      ],
      side: 'shore' as const,
      now: nowBeforeEnd,
    };
    expect(permitStatus(input)).toBe('deactivated');
    expect(hasLateCancellation(input)).toBe(true);
  });

  it('only the LATEST permit submission counts — a late decision on Version 1 changes nothing for Version 2', () => {
    const sub2 = { ...sub1, dpsuuid: 'sub-2', submissionNo: 2 };
    const status = permitStatus({
      permit: { ...basePermit, lastSubmissionNo: 2 },
      submissions: [sub1, sub2],
      officeActions: [
        { submissionUuid: 'sub-1', action: 'returned', actedAt: '2026-12-17T09:00:00Z' },
        { submissionUuid: 'sub-1', action: 'approved', actedAt: '2026-12-17T10:00:00Z' },
        { submissionUuid: 'sub-2', action: 'received', actedAt: '2026-12-17T11:00:00Z' },
      ],
      side: 'shore',
      now: nowBeforeEnd,
    });
    expect(status).toBe('awaiting_office');
  });

  it('approved end time moves only on APPROVED extensions (refused extensions keep old end time)', () => {
    const ext1 = { dpsuuid: 'ext-1', kind: 'extension', submissionNo: 1, snapshot: { newEndTime: '2026-12-22T12:00:00Z' } };
    const ext2 = { dpsuuid: 'ext-2', kind: 'extension', submissionNo: 2, snapshot: { newEndTime: '2026-12-25T12:00:00Z' } };
    const actions = [
      { submissionUuid: 'sub-1', action: 'approved' },
      { submissionUuid: 'ext-1', action: 'approved' },
      { submissionUuid: 'ext-2', action: 'returned' },
    ];
    expect(getApprovedEndTime([sub1, ext1, ext2], actions)?.toISOString()).toBe('2026-12-22T12:00:00.000Z');
  });

  it('permitCanEditContents is true only for draft, returned, withdrawn, approval_cancelled, expired_unused', () => {
    expect(permitCanEditContents('draft')).toBe(true);
    expect(permitCanEditContents('returned')).toBe(true);
    expect(permitCanEditContents('withdrawn')).toBe(true);
    expect(permitCanEditContents('approval_cancelled')).toBe(true);
    expect(permitCanEditContents('expired_unused')).toBe(true);
    expect(permitCanEditContents('awaiting_office')).toBe(false);
    expect(permitCanEditContents('approved')).toBe(false);
    expect(permitCanEditContents('deactivated')).toBe(false);
    expect(permitCanEditContents('reactivated')).toBe(false);
  });

  it('computes all 6 waiver statuses accurately', () => {
    const w = { dpwvuuid: 'w-1', withdrawnAt: null };
    expect(waiverStatus(w, [], 'ship')).toBe('awaiting_sync');
    expect(waiverStatus(w, [], 'shore')).toBe('awaiting_office');
    expect(waiverStatus(w, [{ waiverUuid: 'w-1', action: 'no_approver' }], 'shore')).toBe('no_approver');
    expect(waiverStatus(w, [{ waiverUuid: 'w-1', action: 'no_approver' }], 'shore', true)).toBe('awaiting_office');
    expect(waiverStatus(w, [{ waiverUuid: 'w-1', action: 'returned' }], 'ship')).toBe('refused');
    expect(waiverStatus(w, [{ waiverUuid: 'w-1', action: 'approved' }], 'ship')).toBe('waived');
    expect(waiverStatus(w, [{ waiverUuid: 'w-1', action: 'withdrawn' }], 'ship')).toBe('withdrawn');
  });
});

describe('Step D — Approval Engine Scopes, Fallbacks, Sail/Super/PMS Admin Exclusion & Withdrawal (Section 4)', () => {
  beforeAll(async () => {
    await resolvePostgres();
  });
  it('registers all 4 deactivation permit scopes with both classifications', () => {
    for (const screenId of DEACTIVATION_PERMIT_SCREENS) {
      const scope = technicalApprovalCard.scopes.find((s) => s.screenId === screenId);
      expect(scope).toBeDefined();
      const clsIds = scope!.classifications.map((c) => c.id);
      expect(clsIds).toEqual([DEACTIVATION_CLASS_JOB_REVIEWERS, DEACTIVATION_CLASS_NO_JOB_REVIEWERS]);
    }
  });

  it('defines exact fallback chains for all 4 scopes', () => {
    expect(WORKFLOW_FALLBACK_CHAIN[DEACTIVATION_APPROVAL_SCREEN]).toEqual([DEACTIVATION_APPROVAL_SCREEN]);
    expect(WORKFLOW_FALLBACK_CHAIN[DEACTIVATION_EXTENSION_SCREEN]).toEqual([
      DEACTIVATION_EXTENSION_SCREEN,
      DEACTIVATION_APPROVAL_SCREEN,
    ]);
    expect(WORKFLOW_FALLBACK_CHAIN[DEACTIVATION_REPEAT_EXTENSION_SCREEN]).toEqual([
      DEACTIVATION_REPEAT_EXTENSION_SCREEN,
      DEACTIVATION_EXTENSION_SCREEN,
      DEACTIVATION_APPROVAL_SCREEN,
    ]);
    expect(WORKFLOW_FALLBACK_CHAIN[DEACTIVATION_WAIVER_SCREEN]).toEqual([
      DEACTIVATION_WAIVER_SCREEN,
      DEACTIVATION_APPROVAL_SCREEN,
    ]);
  });

  it('forbids Sail Admin, Super Admin, and PMS Admin from rescuing empty steps or overriding deactivation permits, while preserving Office Review & Form Approval', async () => {
    const ctx = { tenantId: 'default' };
    for (const screenId of DEACTIVATION_PERMIT_SCREENS) {
      for (const role of ['Sail Admin', 'Super Admin', 'PMS Admin']) {
        const rescue = await technicalApprovalCard.adminMayRescueEmptyStep!(ctx, {
          scope: { moduleId: 'technical', screenId, actionId: '' },
          classification: DEACTIVATION_CLASS_JOB_REVIEWERS,
          subjectRef: 'sub-1',
          actor: { userId: 'u-admin', role },
        });
        expect(rescue).toBe(false);

        const direct = await technicalApprovalCard.adminMayDecide!(ctx, {
          scope: { moduleId: 'technical', screenId, actionId: '' },
          classification: DEACTIVATION_CLASS_JOB_REVIEWERS,
          subjectRef: 'sub-1',
          actor: { userId: 'u-admin', role },
        });
        expect(direct).toBe(false);
      }

      // Mirror check in approvalActorCanDecide with an empty/stuck step
      const fakeEmptyReq = {
        status: 'pending',
        scope: { moduleId: 'technical', screenId, actionId: '' },
        snapshot: { nodes: [{ key: 'step-1', type: 'approval-step', quorum: 'any', slots: [] }] },
        slots: [{ nodeKey: 'step-1', slotOrdinal: 0, status: 'active', resolvedApproverIds: [] }],
      } as any;
      expect(approvalActorCanDecide(fakeEmptyReq, 'u-admin', 'Sail Admin').canDecide).toBe(false);
      expect(approvalActorCanDecide(fakeEmptyReq, 'u-admin', 'Super Admin').canDecide).toBe(false);
      expect(approvalActorCanDecide(fakeEmptyReq, 'u-admin', 'PMS Admin').canDecide).toBe(false);
    }

    // Existing Office Review & Form Approval keep their exact previous behavior
    for (const screenId of [OFFICE_REVIEW_SCREEN, FORM_APPROVAL_SCREEN]) {
      expect(
        await technicalApprovalCard.adminMayRescueEmptyStep!(ctx, {
          scope: { moduleId: 'technical', screenId, actionId: '' },
          classification: 'Office Review',
          subjectRef: 'wo-1',
          actor: { userId: 'u-admin', role: 'Sail Admin' },
        }),
      ).toBe(true);
      expect(
        await technicalApprovalCard.adminMayDecide!(ctx, {
          scope: { moduleId: 'technical', screenId, actionId: '' },
          classification: 'Office Review',
          subjectRef: 'wo-1',
          actor: { userId: 'u-admin', role: 'Sail Admin' },
        }),
      ).toBe(true);
    }
  });

  it('refuses saving Sail Admin as a role in a deactivation permit workflow', async () => {
    expect(isSailAdminRoleName('Sail Admin')).toBe(true);
    expect(isSailAdminRoleName('sail  admin')).toBe(true);
    expect(isSailAdminRoleName('Tech Superintendent')).toBe(false);

    await expect(
      technicalApprovalCard.validateWorkflow!(
        { tenantId: 'default' },
        {
          scope: { moduleId: 'technical', screenId: DEACTIVATION_APPROVAL_SCREEN, actionId: '' },
          classification: DEACTIVATION_CLASS_JOB_REVIEWERS,
          nodes: [
            {
              key: 'step-1',
              type: 'approval-step',
              slots: [{ roleId: 'r-sail', roleLabel: 'Sail Admin' }],
            },
          ],
        } as any,
      ),
    ).rejects.toThrow(/Sail Admin cannot be assigned/i);
  });

  it('registers deactivation-permit, deactivation-extension, and deactivation-waiver in approvalWithdrawalService', () => {
    expect(SUBJECT_TYPES).toContain('deactivation-permit');
    expect(SUBJECT_TYPES).toContain('deactivation-extension');
    expect(SUBJECT_TYPES).toContain('deactivation-waiver');
  });
});

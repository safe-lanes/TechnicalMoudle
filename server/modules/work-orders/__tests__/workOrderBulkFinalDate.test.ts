import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({
  findById: vi.fn(),
  findJob: vi.fn(),
  update: vi.fn(),
  createAuditLog: vi.fn(),
}));
const finalizeWorkOrderCompletion = vi.hoisted(() => vi.fn());

vi.mock('../repositories/workOrderRepository', () => repo);
// Work Order Batching (9-Dec-2026): these tests are about work orders that are not in a batch.
vi.mock('../repositories/workOrderLinkRepository', () => ({
  findActiveTouching: vi.fn(async () => []), findActiveByMaster: vi.fn(async () => []), findActiveByVessel: vi.fn(async () => []), findActiveAll: vi.fn(async () => []),
}));
vi.mock('../../form-library/services/workOrderFormService', () => ({
  // Migration 200: these work orders have no forms, so nothing is blocked.
  gateForWorkOrder: vi.fn(async () => ({ workAllowed: true, workLockReason: null, submitAllowed: true, submitBlockReasons: [], overrideWarnings: [] })),
}));
vi.mock('../../form-library/services/workOrderFormApprovalService', () => ({ assertVesselApproverMayApprove: vi.fn(async () => {}) }));
vi.mock('../../ranks/hodResolutionService', () => ({
  resolveHodForDepartment: vi.fn().mockResolvedValue({
    rankName: 'Chief Engineer',
    source: 'fallback',
    resolved: false,
  }),
}));
vi.mock('../services/complianceAnomalyService', () => ({
  invalidateComplianceCache: vi.fn(),
}));
vi.mock('../../sync', () => ({
  logFieldChanges: vi.fn(),
}));
vi.mock('../services/workOrderCompletionService', () => ({
  finalizeWorkOrderCompletion,
}));
vi.mock('../services/workOrderService', () => ({
  isSuperintendentLockEnabled: vi.fn().mockResolvedValue(false),
}));

const baseWorkOrder = {
  id: 'wo-1',
  wouuid: 'wouuid-1',
  vesselId: 'vessel-1',
  component: 'component-1',
  componentCode: '278.010.01',
  jobId: 'job-1',
  workOrderNo: 'WO-1',
  jobTitle: 'Test Job',
  department: 'Engine',
  approver: 'Chief Engineer',
  maintenanceBasis: 'Calendar',
  frequencyValue: '1',
  frequencyUnit: 'Weeks',
  dueDate: '20-Sep-2026',
  nextDueDate: '20-Sep-2026',
  dateCompleted: '2026-09-20T16:38:00.000Z',
  completionDateTime: '2026-09-10T14:36:00.000Z',
  missedCycles: 0,
  approvalTier: 'standard',
};

describe('final approval date projection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.findJob.mockResolvedValue({ juuid: 'job-1', level2ReviewerRankId: null, officeReviewerRoleRuids: [] });
    repo.update.mockImplementation(async (_id, updates) => ({ ...baseWorkOrder, ...updates }));
    repo.createAuditLog.mockResolvedValue(undefined);
    finalizeWorkOrderCompletion.mockResolvedValue(undefined);
  });

  it('bulk approval preserves dateCompleted and runs Job completion projection', async () => {
    repo.findById.mockResolvedValueOnce({ ...baseWorkOrder, status: 'Pending Approval' });
    const { bulkApprove } = await import('../services/workOrderBulkService');

    const result = await bulkApprove(['wo-1'], 'Chief Engineer');

    expect(result.results.failed).toEqual([]);
    expect(repo.update).toHaveBeenCalledWith(
      'wo-1',
      expect.objectContaining({ dateCompleted: baseWorkOrder.dateCompleted }),
    );
    expect(finalizeWorkOrderCompletion).toHaveBeenCalledWith('wo-1');
  });

  // Ghazi, 23-Oct-2026: the roles decide; while they are empty the legacy "Reviewer Rank" still turns review on.
  it.each([
    { selection: null, legacy: 'Office', review: true },
    { selection: [], legacy: 'Office', review: true },
    { selection: [], legacy: null, review: false },
    { selection: ['role-A'], legacy: null, review: true },
    { selection: ['role-A', 'role-B'], legacy: 'Office', review: true },
  ])(
    'bulk approval: roles $selection + legacy $legacy → office review $review', async ({ selection, legacy, review }) => {
      repo.findJob.mockResolvedValue({ juuid: 'job-1', level2ReviewerRankId: legacy, officeReviewerRoleRuids: selection });
      repo.findById.mockResolvedValueOnce({ ...baseWorkOrder, status: 'Pending Approval' });
      const { bulkApprove } = await import('../services/workOrderBulkService');
      const result = await bulkApprove(['wo-1'], 'Chief Engineer');
      expect(result.results.failed).toEqual([]);
      expect(repo.update).toHaveBeenCalledWith('wo-1', expect.objectContaining({
        status: review ? 'Pending Office Review' : 'Completed',
      }));
      expect(finalizeWorkOrderCompletion.mock.calls.length).toBe(review ? 0 : 1);
    }
  );

  it('reviewer approval preserves dateCompleted before running Job completion projection', async () => {
    repo.findById.mockResolvedValueOnce({ ...baseWorkOrder, status: 'Pending Office Review' });
    const { reviewerApprove } = await import('../services/workOrderBulkService');

    await reviewerApprove('wo-1', 'Reviewed', 'reviewer-1');

    expect(repo.update).toHaveBeenCalledWith(
      'wo-1',
      expect.objectContaining({ dateCompleted: baseWorkOrder.dateCompleted }),
    );
    expect(finalizeWorkOrderCompletion).toHaveBeenCalledWith('wo-1');
  });

  it('bulk approval accepts an invalid historical B2 boundary when stored Pending Approval', async () => {
    repo.findById.mockResolvedValueOnce({
      ...baseWorkOrder,
      status: 'Pending Approval',
      startDateTime: '2026-07-15T08:00',
      lastDoneDateSnapshot: '15-Jul-2026',
    });
    const { bulkApprove } = await import('../services/workOrderBulkService');

    const result = await bulkApprove(['wo-1'], 'Chief Engineer');

    expect(result.results.failed).toEqual([]);
    expect(result.results.success).toEqual(['wo-1']);
    expect(repo.update).toHaveBeenCalled();
  });

  it('level-2 approval accepts an invalid historical B2 boundary already in review', async () => {
    repo.findById.mockResolvedValueOnce({
      ...baseWorkOrder,
      status: 'Pending Office Review',
      maintenanceBasis: 'Running Hours',
      startDateTime: '2026-07-16T08:00',
      lastDoneDateSnapshot: '15-Jul-2026',
      woCompletionRh: '5000',
      rhLastDoneSnapshot: '5000',
    });
    const { reviewerApprove } = await import('../services/workOrderBulkService');

    await expect(reviewerApprove('wo-1', 'Reviewed', 'reviewer-1')).resolves.toEqual({
      message: 'Work order approved by reviewer',
      workOrderId: 'wo-1',
    });
    expect(repo.update).toHaveBeenCalled();
  });

  it('bulk approval rejects a computed-only Pending Approval label', async () => {
    repo.findById.mockResolvedValueOnce({
      ...baseWorkOrder,
      status: 'Due',
      computedStatus: 'Pending Approval',
    });
    const { bulkApprove } = await import('../services/workOrderBulkService');

    const result = await bulkApprove(['wo-1'], 'Chief Engineer');

    expect(result.results.success).toEqual([]);
    expect(result.results.failed[0]?.error).toBe(
      'Work order is not pending approval (status: Due)',
    );
    expect(repo.update).not.toHaveBeenCalled();
  });
});
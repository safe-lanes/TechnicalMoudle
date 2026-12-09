import { beforeEach, describe, expect, it, vi } from 'vitest';

// The first test imports the whole route/service tree; under full-suite load that import alone can pass 5s
// (passes alone). Same remedy as 0c79296d2.
vi.setConfig({ testTimeout: 30_000 });

const repo = {
  findById: vi.fn(),
  findJob: vi.fn(),
  findComponent: vi.fn(),
  findComponentByCode: vi.fn(),
  findComponents: vi.fn(),
  findMaintenanceHistoryByWorkOrderId: vi.fn(),
  createMaintenanceHistory: vi.fn(),
  updateJob: vi.fn(),
  createAuditLog: vi.fn(),
  update: vi.fn(),
};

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
vi.mock('../../sync', () => ({
  logFieldChanges: vi.fn(async () => {}),
  logFieldChangesBatch: vi.fn(async () => {}),
}));
vi.mock('../../../storage', () => ({
  storage: {
    getPmsVesselSettings: vi.fn(async () => ({ superintendentLockEnabled: false })),
    getVessel: vi.fn(async () => ({ vCode: 'V001' })),
  },
}));
vi.mock('../../ranks/hodResolutionService', () => ({
  resolveHodForDepartment: vi.fn(async () => ({
    rankName: 'Chief Engineer',
    source: 'fallback',
    resolved: false,
  })),
  getHodShortLabel: vi.fn(() => 'C/E'),
}));
vi.mock('../../sync/syncRole', () => ({
  isShipInstance: vi.fn(async () => false),
}));
vi.mock('../services/workOrderGenerationGate', () => ({
  isOfficeRhEntryEnabled: vi.fn(async () => false),
}));

describe('PATCH Work Order B2 snapshot validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.findComponent.mockResolvedValue({
      cuuid: 'component-1',
      name: 'Main Engine',
      componentCode: '651.001',
      rhCounterType: 'MASTER',
    });
    repo.findJob.mockResolvedValue({
      juuid: 'job-1',
      jobNo: 'JOB-1',
      level2ReviewerRankId: null, // no office review: these cases are about B2 validation, not review routing
      officeReviewerRoleRuids: [],
      lastDoneRH: 6000,
      nextDueRH: 6500,
      intervalRunningHour: 500,
    });
    repo.findMaintenanceHistoryByWorkOrderId.mockResolvedValue({});
    repo.update.mockImplementation(async (_id, updates) => ({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Pending Approval',
      maintenanceBasis: 'Running Hours',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      consumedSpareParts: [],
      ...updates,
    }));
  });

  it('rejects an earlier Calendar Start Date before persistence', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Active',
      maintenanceBasis: 'Calendar',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      lastDoneDateSnapshot: '15-Jul-2026',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      startDateTime: '2026-07-14T08:00',
    })).rejects.toMatchObject({
      message: 'Start Date must be after Last Completed On (2026-07-15).',
    });
  });

  it('rejects lower RH completion hours before persistence', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Active',
      maintenanceBasis: 'Running Hours',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      rhLastDoneSnapshot: '5000',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      woCompletionRh: '4999',
    })).rejects.toMatchObject({
      message: 'WO Completion RH must be greater than Last Completed At (5000 Hours).',
    });
  });

  it('rejects a Part B mutation included in a legacy approval payload', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Pending Approval',
      maintenanceBasis: 'Running Hours',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      startDateTime: '2026-07-16T08:00',
      lastDoneDateSnapshot: '15-Jul-2026',
      woCompletionRh: '5000',
      rhLastDoneSnapshot: '5000',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      status: 'Completed',
      approvalAction: 'approved',
      startDateTime: '2026-07-17T08:00',
    })).rejects.toMatchObject({
      message: expect.stringContaining('Cannot modify [startDateTime]'),
      details: expect.objectContaining({
        code: 'PENDING_APPROVAL_EXECUTION_FIELDS_READ_ONLY',
      }),
    });
  });

  it('approves an unchanged legacy Pending Approval payload without rewriting echoed Part B', async () => {
    const legacyWO = {
      id: 'wo-1',
      wouuid: 'wo-uuid',
      workOrderNo: 'JOB-1-2026-1',
      status: 'Pending Approval',
      maintenanceBasis: 'Running Hours',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      jobId: 'job-1',
      startDateTime: '2026-07-15T08:00',
      completionDateTime: '2026-07-16T09:00:00.000Z',
      // The authoritative persisted final date may differ from the execution
      // timestamp echoed by the production approval UI.
      dateCompleted: '2026-07-16T12:00:00.000Z',
      lastDoneDateSnapshot: '15-Jul-2026',
      runningHours: '5000',
      woCompletionRh: '5000',
      rhLastDoneSnapshot: '5000',
      approvalTier: 'standard',
      missedCycles: 0,
      consumedSpareParts: [],
      performedBy: 'Third Engineer',
    };
    repo.findById.mockResolvedValue(legacyWO);
    repo.update.mockImplementation(async (_id, updates) => ({ ...legacyWO, ...updates }));

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      status: 'Completed',
      approvalAction: 'approved',
      userId: 'Chief Engineer',
      startDateTime: legacyWO.startDateTime,
      woCompletionRh: legacyWO.woCompletionRh,
      // Exact WorkOrderFormPage.handleApprove payload shape.
      dateCompleted: legacyWO.completionDateTime,
    })).resolves.toMatchObject({
      workOrder: { status: 'Completed' },
    });

    const firstApprovalUpdate = repo.update.mock.calls.find(
      ([, updates]) => updates.status === 'Completed',
    )?.[1];
    expect(firstApprovalUpdate).toBeDefined();
    expect(firstApprovalUpdate).not.toHaveProperty('startDateTime');
    expect(firstApprovalUpdate).not.toHaveProperty('woCompletionRh');
    expect(firstApprovalUpdate).not.toHaveProperty('completionDateTime');
    expect(firstApprovalUpdate).not.toHaveProperty('performedBy');
    expect(firstApprovalUpdate.dateCompleted).toBe(legacyWO.dateCompleted);
    expect(repo.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'approve',
        userId: 'Chief Engineer',
      }),
    );
    expect(repo.updateJob).not.toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({ lastDoneRH: expect.anything() }),
    );
    expect(repo.updateJob).not.toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({ nextDueRH: expect.anything() }),
    );
  });

  it.each([null, [], ['role-A'], ['role-A', 'role-B']].map(selection => ({ selection })))(
    'single approval with roles $selection + legacy Office → office review', async ({ selection }) => {
      const pending = {
        id: 'wo-1', wouuid: 'wo-uuid', workOrderNo: 'JOB-1-2026-1',
        status: 'Pending Approval', maintenanceBasis: 'Calendar',
        component: 'component-1', componentCode: '651.001', vesselId: 'vessel-1',
        jobId: 'job-1', dateCompleted: '2026-07-16T12:00:00.000Z',
        approvalTier: 'standard', missedCycles: 0, consumedSpareParts: [],
      };
      repo.findById.mockResolvedValue(pending);
      repo.findJob.mockResolvedValue({
        // Ghazi, 23-Oct-2026: with no roles, the legacy "Reviewer Rank" ('Office') still turns review on.
        juuid: 'job-1', jobNo: 'JOB-1', level2ReviewerRankId: 'Office',
        officeReviewerRoleRuids: selection, maintenanceBasis: 'Calendar',
      });
      repo.update.mockImplementation(async (_id, updates) => ({ ...pending, ...updates }));
      const { updateWorkOrder } = await import('../services/workOrderService');
      const result = await updateWorkOrder('wo-1', {
        status: 'Completed', approvalAction: 'approved', userId: 'Chief Engineer',
      });
      expect(result.workOrder.status).toBe('Pending Office Review');
    }
  );

  it('rejects a Pending Approval work order without replacing the submitted performer', async () => {
    const pendingWO = {
      id: 'wo-1',
      wouuid: 'wo-uuid',
      workOrderNo: 'JOB-1-2026-1',
      status: 'Pending Approval',
      maintenanceBasis: 'Calendar',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      performedBy: 'Third Engineer',
      consumedSpareParts: [],
    };
    repo.findById.mockResolvedValue(pendingWO);
    repo.update.mockImplementation(async (_id, updates) => ({ ...pendingWO, ...updates }));

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      status: 'Rejected',
      approvalAction: 'rejected',
      rejectionComments: 'Execution details require correction.',
      userId: 'Chief Engineer',
    })).resolves.toMatchObject({
      workOrder: {
        status: 'Due',
        performedBy: 'Third Engineer',
      },
    });

    expect(repo.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'reject',
        userId: 'Chief Engineer',
      }),
    );
  });

  it('still rejects an explicit performer change while Pending Approval', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      workOrderNo: 'JOB-1-2026-1',
      status: 'Pending Approval',
      maintenanceBasis: 'Calendar',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      performedBy: 'Third Engineer',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      status: 'Completed',
      approvalAction: 'approved',
      performedBy: 'Chief Engineer',
      userId: 'Chief Engineer',
    })).rejects.toMatchObject({
      details: expect.objectContaining({
        code: 'PENDING_APPROVAL_EXECUTION_FIELDS_READ_ONLY',
        disallowedFields: ['performedBy'],
      }),
    });
  });

  it('preserves an explicitly supplied performer on a normal execution update', async () => {
    const activeWO = {
      id: 'wo-1',
      wouuid: 'wo-uuid',
      workOrderNo: 'JOB-1-2026-1',
      status: 'Active',
      maintenanceBasis: 'Calendar',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      performedBy: null,
      consumedSpareParts: [],
    };
    repo.findById.mockResolvedValue(activeWO);
    repo.update.mockImplementation(async (_id, updates) => ({ ...activeWO, ...updates }));

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      performedBy: 'Third Engineer',
      userId: 'Third Engineer',
    })).resolves.toMatchObject({
      workOrder: {
        performedBy: 'Third Engineer',
      },
    });

    expect(repo.update).toHaveBeenCalledWith(
      'wo-1',
      expect.objectContaining({ performedBy: 'Third Engineer' }),
    );
  });

  it('rejects mutation of legacy RH metadata during approval', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Pending Approval',
      maintenanceBasis: 'Running Hours',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      completionDateTime: '2026-07-16T09:00:00.000Z',
      completionRH: '5000',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      status: 'Completed',
      approvalAction: 'approved',
      completionRH: '4999',
    })).rejects.toMatchObject({
      details: expect.objectContaining({
        code: 'PENDING_APPROVAL_EXECUTION_FIELDS_READ_ONLY',
        disallowedFields: ['completionRH'],
      }),
    });
  });

  it('rejects a genuinely changed completion date during approval', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Pending Approval',
      maintenanceBasis: 'Calendar',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      completionDateTime: '2026-07-16T09:00:00.000Z',
      dateCompleted: '2026-07-16T12:00:00.000Z',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      status: 'Completed',
      approvalAction: 'approved',
      dateCompleted: '2026-07-17T09:00:00.000Z',
    })).rejects.toMatchObject({
      details: expect.objectContaining({
        code: 'PENDING_APPROVAL_EXECUTION_FIELDS_READ_ONLY',
        disallowedFields: ['dateCompleted'],
      }),
    });
  });

  it('rejects an invalid Start Date through Pending Approval office edit', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Pending Approval',
      maintenanceBasis: 'Calendar',
      component: 'component-1',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      lastDoneDateSnapshot: '15-Jul-2026',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      partBOfficeEdit: true,
      userRole: 'Office',
      startDateTime: '2026-07-15T08:00',
    })).rejects.toMatchObject({
      message: 'Start Date must be after Last Completed On (2026-07-15).',
    });

    expect(repo.update).not.toHaveBeenCalled();
  });

  it('persists a draft-only update when component resolution succeeds without changing live fields', async () => {
    const existingWO = {
      id: 'wo-1',
      wouuid: 'wo-uuid',
      workOrderNo: 'WO-001',
      status: 'Overdue',
      component: 'Main Engine',
      componentCode: '651.001',
      vesselId: 'vessel-1',
      completionDateTime: '2026-06-01T08:00:00.000Z',
      dateCompleted: '2026-06-01T08:00:00.000Z',
      runningHours: '7000',
      dueDate: '2026-05-01',
      nextDueDate: '2026-11-01',
      draftExecutionData: null,
    };
    repo.findById.mockResolvedValue(existingWO);
    repo.findComponent.mockResolvedValue({
      cuuid: 'component-1',
      name: 'Main Engine',
      componentCode: '651.001',
      rhCounterType: 'MASTER',
    });
    const draftExecutionData = {
      workCarriedOut: 'Inspected the engine.',
      currentReading: '7050',
      currentReadingDate: '2026-11-30',
    };
    repo.update.mockImplementation(async (_id, updates) => ({
      ...existingWO,
      ...updates,
    }));

    const { updateWorkOrder } = await import('../services/workOrderService');
    const saved = await updateWorkOrder('wo-1', {
      draftExecutionData,
      userId: 'Chief Engineer',
      userRole: 'Office',
      userUuid: 'user-uuid',
    });

    expect(repo.findComponent).toHaveBeenCalledWith('Main Engine');
    expect(repo.update).toHaveBeenCalledTimes(1);
    const persistedPatch = repo.update.mock.calls[0][1];
    expect(Object.keys(persistedPatch)).toEqual(['draftExecutionData']);
    expect(persistedPatch.draftExecutionData).toMatchObject({
      workCarriedOut: 'Inspected the engine.',
      currentReading: '7050',
      currentReadingDate: '2026-11-30',
    });
    expect(saved).toMatchObject({
      status: 'Overdue',
      completionDateTime: existingWO.completionDateTime,
      dateCompleted: existingWO.dateCompleted,
      runningHours: existingWO.runningHours,
      dueDate: existingWO.dueDate,
      nextDueDate: existingWO.nextDueDate,
    });
  });

  it('continues rejecting an explicitly supplied component field on a draft-only request', async () => {
    repo.findById.mockResolvedValue({
      id: 'wo-1',
      wouuid: 'wo-uuid',
      status: 'Due',
      component: 'Main Engine',
      componentCode: '651.001',
      vesselId: 'vessel-1',
    });
    repo.findComponent.mockResolvedValue({
      cuuid: 'component-1',
      name: 'Main Engine',
      componentCode: '651.001',
      rhCounterType: 'MASTER',
    });

    const { updateWorkOrder } = await import('../services/workOrderService');
    await expect(updateWorkOrder('wo-1', {
      draftExecutionData: { workCarriedOut: 'Draft note.' },
      componentCode: '651.001',
      userId: 'Chief Engineer',
      userRole: 'Office',
      userUuid: 'user-uuid',
    })).rejects.toMatchObject({
      message: 'Draft save must contain only draftExecutionData',
    });
    expect(repo.update).not.toHaveBeenCalled();
  });
});

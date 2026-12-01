import { beforeEach, describe, expect, it, vi } from 'vitest';

const fakes = vi.hoisted(() => ({
  isShipInstance: vi.fn(),
  evaluateDirectGeneration: vi.fn(),
  resolveGateRole: vi.fn(),
  runScan: vi.fn(),
  runAfterGenerateNow: vi.fn(),
}));

vi.mock('../../sync/syncRole', () => ({
  isShipInstance: fakes.isShipInstance,
}));
vi.mock('../services/workOrderGenerationGate', () => ({
  evaluateDirectGeneration: fakes.evaluateDirectGeneration,
  resolveGateRole: fakes.resolveGateRole,
}));
vi.mock('../../../services/jobDueScanner', () => ({
  jobDueScanner: { runScan: fakes.runScan },
}));
vi.mock('../../../services/workOrderStatusObserver', () => ({
  workOrderStatusObserver: { runAfterGenerateNow: fakes.runAfterGenerateNow },
}));

import { generateNow } from '../controllers/workOrderController';

const successfulScan = {
  calendarWOsGenerated: 1,
  rhWOsGenerated: 0,
  dualWOsGenerated: 0,
  calendarJobsChecked: 2,
  rhJobsChecked: 0,
  dualJobsChecked: 0,
  skipped: false,
};
const makeResponse = () => {
  const response: any = {
    statusCode: 200,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  return response;
};

beforeEach(() => {
  vi.clearAllMocks();
  fakes.isShipInstance.mockResolvedValue(false);
  fakes.resolveGateRole.mockReturnValue('Sail Admin');
  fakes.evaluateDirectGeneration.mockResolvedValue({ allowed: true, state: null });
  fakes.runScan.mockResolvedValue(successfulScan);
  fakes.runAfterGenerateNow.mockResolvedValue({ scanned: 4, changed: 1, skipped: false });
});

describe('Generate Now status refresh', () => {
  it('refreshes the selected vessel after generation finishes and returns both outcomes', async () => {
    const order: string[] = [];
    fakes.runScan.mockImplementation(async () => { order.push('generation'); return successfulScan; });
    fakes.runAfterGenerateNow.mockImplementation(async () => {
      order.push('status-refresh');
      return { scanned: 4, changed: 1, skipped: false };
    });
    const response = makeResponse();

    await generateNow({ body: { vesselId: 'vessel-2' }, user: {} } as any, response);

    expect(order).toEqual(['generation', 'status-refresh']);
    expect(fakes.runAfterGenerateNow).toHaveBeenCalledWith('vessel-2');
    expect(response.body).toMatchObject({
      success: true,
      vesselId: 'vessel-2',
      generated: 1,
      statusRefresh: { outcome: 'completed', scanned: 4, changed: 1 },
    });
  });

  it('does not refresh when generation is skipped or fails', async () => {
    fakes.runScan.mockResolvedValue({ ...successfulScan, skipped: true });
    const skippedResponse = makeResponse();
    await generateNow({ body: { vesselId: 'vessel-2' }, user: {} } as any, skippedResponse);
    expect(skippedResponse.statusCode).toBe(409);
    expect(fakes.runAfterGenerateNow).not.toHaveBeenCalled();

    fakes.runScan.mockRejectedValueOnce(new Error('generation failed'));
    await expect(generateNow(
      { body: { vesselId: 'vessel-2' }, user: {} } as any,
      makeResponse(),
    )).rejects.toThrow('generation failed');
    expect(fakes.runAfterGenerateNow).not.toHaveBeenCalled();
  });

  it('keeps generation successful but reports an unsuccessful refresh for retry', async () => {
    fakes.runAfterGenerateNow.mockRejectedValueOnce(new Error('observation failure'));
    const response = makeResponse();

    await generateNow({ body: { vesselId: 'vessel-2' }, user: {} } as any, response);

    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      generated: 1,
      statusRefresh: { outcome: 'failed', scanned: 0, changed: 0 },
    });
  });

  it('reports a skipped refresh separately from a completed generation', async () => {
    fakes.runAfterGenerateNow.mockResolvedValueOnce({ scanned: 0, changed: 0, skipped: true });
    const response = makeResponse();

    await generateNow({ body: { vesselId: 'vessel-2' }, user: {} } as any, response);

    expect(response.body).toMatchObject({
      success: true,
      generated: 1,
      statusRefresh: { outcome: 'skipped', scanned: 0, changed: 0 },
    });
  });
});

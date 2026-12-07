import { describe, expect, it, vi } from 'vitest';
import type { Defect } from '@shared/schema';
import { firstActionDescription, listActionDescription } from '../paging/defectLogReader';
import { createDefectLogMatcher } from '../paging/compatibility';
import { getComputedStatus } from '../../../../client/src/lib/defectStatusUtils';

vi.mock('../../../db', () => ({ getDb: vi.fn() }));

// Deliberately exercise historical JSON shapes which the static schema cannot express.
function row(actions: unknown, fallback: unknown = 'Saved description'): Defect {
  return {
    id: 'READ-1', duuid: 'read-1', vesselId: 'a', vesselName: 'Alpha',
    issueDate: '2026-10-29', targetCloseDate: null, status: 'Open',
    description: 'Pump', actions, actionTakenRequested: fallback,
  } as unknown as Defect;
}

describe('ordinary Defect Log optional-action display', () => {
  it.each([
    undefined, null, [], [null], [undefined], [false], [3], ['text'],
    {}, { length: 1 }, 'text', [{}], [{ actionDescription: null }],
    [{ actionDescription: false }], [{ actionDescription: 12 }],
    [{ actionDescription: {} }], [{ actionDescription: [] }],
    [{ actionDescription: '' }],
  ].map(actions => ({ actions })))('keeps the record and fallback for malformed/missing actions $actions', ({ actions }) => {
    const original = row(actions);
    const before = structuredClone(original);
    const result = listActionDescription(original);
    expect(result).toEqual({ ...before, actionTakenRequested: 'Saved description' });
    expect(result.actions).toBe(original.actions);
    expect(original).toEqual(before);
    expect(result).not.toBe(original);
  });

  it.each([undefined, null, '', 3, {}, []].map(fallback => ({ fallback })))('uses an empty display for an unusable saved fallback $fallback', ({ fallback }) => {
    const original = row([null]);
    // An explicit undefined is different from the fixture helper's default.
    Object.assign(original, { actionTakenRequested: fallback });
    expect(listActionDescription(original).actionTakenRequested).toBe('');
  });

  it.each([[], null, [{ actionDescription: '' }], [{ actionDescription: 'First' }]].map(actions => ({ actions })))(
    'preserves the legacy result for valid actions $actions', ({ actions }) => {
      expect(listActionDescription(row(actions))).toEqual(firstActionDescription(row(actions)));
    },
  );

  it('does not select a later action or mutate any raw record fields', () => {
    const original = row([null, { actionDescription: 'Do not substitute this action' }]);
    expect(listActionDescription(original)).toEqual({ ...original, actionTakenRequested: 'Saved description' });
    expect(original.actions?.[0]).toBeNull();
  });

  it('leaves legacy export normalization unchanged, including its existing malformed-action failure', () => {
    expect(() => firstActionDescription(row([null]))).toThrow(TypeError);
  });

  it('keeps missing-target-date records readable without changing matching or computed status', () => {
    const original = row([null]);
    const result = listActionDescription(original);
    const options = { timeZone: 'UTC', locale: 'en-US', now: '2026-10-29T12:00:00Z' };
    expect(createDefectLogMatcher(options)(result)).toBe(true);
    expect(createDefectLogMatcher({ ...options, dueOverdue: 'overdue' })(result)).toBe(false);
    expect(getComputedStatus(result)).toEqual(getComputedStatus(original));
    expect(result.targetCloseDate).toBeNull();
  });
});

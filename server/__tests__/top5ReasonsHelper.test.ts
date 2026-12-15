import { describe, expect, it } from 'vitest';
import {
  computeTop5Reasons,
  parseDashboardDate,
  type Top5ReasonWorkOrder,
} from '../../client/src/pages/pms/top5ReasonsHelper';

describe('top5ReasonsHelper', () => {
  it('parses ISO, DD-MMM-YYYY, DD-MM-YYYY, and Date values reliably', () => {
    const d1 = parseDashboardDate('09-Apr-2026');
    expect(d1?.getFullYear()).toBe(2026);
    expect(d1?.getMonth()).toBe(3);
    expect(d1?.getDate()).toBe(9);

    const d2 = parseDashboardDate('2026-12-15');
    expect(d2?.getFullYear()).toBe(2026);
    expect(d2?.getMonth()).toBe(11);
    expect(d2?.getDate()).toBe(15);

    const d3 = parseDashboardDate('02-02-2026');
    expect(d3?.getFullYear()).toBe(2026);
    expect(d3?.getMonth()).toBe(1);
    expect(d3?.getDate()).toBe(2);

    expect(parseDashboardDate('')).toBeNull();
    expect(parseDashboardDate(null)).toBeNull();
  });

  it('includes carry-over active overdue WOs from earlier months inside the current month period', () => {
    const dec2026 = {
      from: new Date(2026, 11, 1, 0, 0, 0),
      to: new Date(2026, 11, 31, 23, 59, 59),
    };

    const wos: Top5ReasonWorkOrder[] = [
      { computedStatus: 'Overdue', dueDate: '09-Apr-2026', overdueReason: 'Waiting for spares or consumables' },
      { computedStatus: 'Overdue', dueDate: '02-Feb-2026', overdueReason: 'Crew workload / manpower limitation' },
      { computedStatus: 'Overdue', dueDate: '15-Nov-2026', overdueReason: 'Waiting for spares or consumables' },
      { computedStatus: 'Overdue', dueDate: '10-Oct-2026', overdueReason: null },
      { computedStatus: 'Overdue', dueDate: '09-Apr-2026', overdueReason: 'Execution should be excluded', isExecution: true },
    ];

    const res = computeTop5Reasons(wos, dec2026);
    expect(res.activeOverdueCount).toBe(4);
    expect(res.unrecordedOverdueCount).toBe(1);
    expect(res.overdueTop5.map((r) => [r.reason, r.count])).toEqual([
      ['Waiting for spares or consumables', 2],
      ['Crew workload / manpower limitation', 1],
    ]);
  });

  it('includes Postponed, Postponement Approved, Awaiting Office Approval, and elapsed postponements', () => {
    const dec2026 = {
      from: new Date(2026, 11, 1, 0, 0, 0),
      to: new Date(2026, 11, 31, 23, 59, 59),
    };

    const wos: Top5ReasonWorkOrder[] = [
      { status: 'Postponement Approved', computedStatus: 'Overdue', dueDate: '05-Aug-2026', postponementEndDate: '05-Aug-2026', postponementReason: 'Awaiting spare parts onboard.' },
      { status: 'Awaiting Office Approval', computedStatus: 'Awaiting Office Approval', dueDate: '07-Apr-2026', postponementReason: 'Awaiting spare parts onboard.' },
      { status: 'Postponed', computedStatus: 'Postponed', dueDate: '20-Dec-2026', postponementReason: 'Vessel in port operations.' },
      { status: 'Completed', computedStatus: 'Completed', dueDate: '10-Mar-2026', postponementReason: 'Completed in earlier month' },
      { status: 'Completed', computedStatus: 'Completed', dueDate: '10-Dec-2026', postponementReason: 'Completed in Dec' },
    ];

    const res = computeTop5Reasons(wos, dec2026);
    expect(res.postponeTop5.map((r) => [r.reason, r.count])).toEqual([
      ['Awaiting spare parts onboard.', 2],
      ['Completed in Dec', 1],
      ['Vessel in port operations.', 1],
    ]);

    // When period is cleared (all-time), even historical completed postponements appear
    const allTime = computeTop5Reasons(wos, null);
    expect(allTime.postponeTop5.map((r) => r.reason)).toContain('Completed in earlier month');
  });

  it('limits output to top 5 reasons sorted by descending count', () => {
    const reasons = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6'];
    const wos: Top5ReasonWorkOrder[] = [];
    reasons.forEach((reason, idx) => {
      for (let i = 0; i < idx + 1; i++) {
        wos.push({ computedStatus: 'Overdue', dueDate: '2026-12-05', overdueReason: reason });
      }
    });

    const res = computeTop5Reasons(wos, null);
    expect(res.overdueTop5).toHaveLength(5);
    expect(res.overdueTop5.map((r) => [r.reason, r.count])).toEqual([
      ['R6', 6],
      ['R5', 5],
      ['R4', 4],
      ['R3', 3],
      ['R2', 2],
    ]);
  });
});

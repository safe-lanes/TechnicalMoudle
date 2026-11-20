import { describe, expect, it, vi } from 'vitest';

vi.mock('../engineGateway', () => ({ listPendingEngineRequests: vi.fn() }));
vi.mock('../approvalNotifier', () => ({ notifyUsers: vi.fn(), subjectLine: vi.fn() }));
vi.mock('../../../postgresClient', () => ({ getPostgresClient: vi.fn() }));
vi.mock('../../../utils/asyncLocalStorage', () => ({ getCurrentTenantContext: vi.fn() }));
vi.mock('../../../storage', () => ({ storage: { createAuditLog: vi.fn() } }));

import { findDueReminders, MAX_REMINDERS } from '../approvalReminders';

// 20-Nov-2026 (spec A11): office review reminders — after 24 h, every 24 h, at most 3, to roles still waiting.
const H = 3_600_000;
const now = new Date('2026-11-20T12:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * H);
const slot = (o: Partial<any>) => ({ status: 'active', roleLabel: 'Technical Superintendent', resolvedApproverIds: ['u1'], decidedBy: null, ...o });
const req = (hoursWaiting: number, slots: any[]) => ({ requuid: 'r1', submittedAt: ago(hoursWaiting).toISOString(), slots });
const none = new Map<string, { count: number; lastAt: Date | null }>();
const sent = (count: number, lastHoursAgo: number) => new Map([['r1', { count, lastAt: ago(lastHoursAgo) }]]);

describe('findDueReminders', () => {
  it('nothing before 24 hours', () => {
    expect(findDueReminders([req(23, [slot({})])], none, now, 24 * H)).toHaveLength(0);
  });

  it('first reminder after 24 hours, to the users of the waiting role', () => {
    const due = findDueReminders([req(25, [slot({ resolvedApproverIds: ['u1', 'u2'] })])], none, now, 24 * H);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ requuid: 'r1', number: 1, userIds: ['u1', 'u2'], roleLabels: ['Technical Superintendent'], waitedHours: 25 });
  });

  it('second reminder only 24 hours after the first', () => {
    expect(findDueReminders([req(40, [slot({})])], sent(1, 15), now, 24 * H)).toHaveLength(0);
    expect(findDueReminders([req(49, [slot({})])], sent(1, 24), now, 24 * H)[0]).toMatchObject({ number: 2 });
  });

  it('stops after the third reminder', () => {
    expect(findDueReminders([req(73, [slot({})])], sent(2, 24), now, 24 * H)[0]).toMatchObject({ number: MAX_REMINDERS });
    expect(findDueReminders([req(500, [slot({})])], sent(MAX_REMINDERS, 400), now, 24 * H)).toHaveLength(0);
  });

  it('after a long stop only ONE reminder is due, not three at once', () => {
    const due = findDueReminders([req(100, [slot({})])], none, now, 24 * H);
    expect(due).toHaveLength(1);
    expect(due[0].number).toBe(1);
    // the next one waits 24 hours from the reminder just sent
    expect(findDueReminders([req(101, [slot({})])], sent(1, 1), now, 24 * H)).toHaveLength(0);
  });

  it('All rule: only the roles still waiting are reminded, never the user who already approved', () => {
    const due = findDueReminders([req(30, [
      slot({ status: 'approved', roleLabel: 'Technical Manager', resolvedApproverIds: ['u9'], decidedBy: 'u9' }),
      slot({ roleLabel: 'Technical Superintendent', resolvedApproverIds: ['u1', 'u9'] }),
    ])], none, now, 24 * H);
    expect(due[0]).toMatchObject({ userIds: ['u1'], roleLabels: ['Technical Superintendent'] });
  });

  it('Any one rule: roles no longer needed (superseded) are not reminded', () => {
    const due = findDueReminders([req(30, [
      slot({ status: 'superseded', roleLabel: 'Technical Manager', resolvedApproverIds: ['u5'] }),
      slot({ resolvedApproverIds: ['u1'] }),
    ])], none, now, 24 * H);
    expect(due[0].userIds).toEqual(['u1']);
  });

  it('a waiting role with no user: nobody to remind, no reminder counted', () => {
    expect(findDueReminders([req(30, [slot({ resolvedApproverIds: [] })])], none, now, 24 * H)).toHaveLength(0);
  });
});

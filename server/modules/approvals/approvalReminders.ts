/**
 * Approval reminders (20-Nov-2026 — Office Review spec A11, Ghazi: in-app + email, 3 times, then nothing).
 *
 * A work order's office review that nobody has acted on for 24 hours: the users holding the reviewer
 * roles that are STILL WAITING get a reminder (in-app notification + email, the same delivery as the
 * "Approval required" notification). Repeated every 24 hours, at most 3 times per review round, then
 * it stops; the review simply stays waiting.
 *
 * Where it is logged (same places as every other approval notification):
 *   - one approval_notifications row per user and reminder (kind 'approval-reminder', with the
 *     email status: sent / skipped / error ...), which is also what limits the count to 3;
 *   - one audit log row per reminder ('approval_reminder_sent': which reminder, to whom);
 *   - a server log line.
 *
 * Only the actions listed in REMINDER_SCREENS get reminders: change requests, postponements and
 * defects are not changed. Shore-only: runs inside the hourly ApprovalEmailRetryScheduler tick, per
 * company. Read-only against the engine; writes only notification and audit rows. A new review
 * round (after a rejection) is a new request, so it gets its own 3 reminders.
 */
import { and, eq } from 'drizzle-orm';
import { storage } from '../../storage';
import { getPostgresClient } from '../../postgresClient';
import { getCurrentTenantContext } from '../../utils/asyncLocalStorage';
import { approvalNotifications } from './notificationSchema';
import { listPendingEngineRequests } from './engineGateway';
import { notifyUsers, subjectLine } from './approvalNotifier';

export const MAX_REMINDERS = 3;
const DEFAULT_REMINDER_AFTER_MS = 24 * 60 * 60 * 1000;
/** Actions that get reminders, with the words used in the reminder. */
const REMINDER_SCREENS: Record<string, string> = {
  'pms-wo-office-review': 'Work Order Office Review',
  'pms-wo-form-approval': 'Work Order Form Approval',
  'pms-deactivation-approval': 'Deactivation Permit Approval',
  'pms-deactivation-extension': 'Deactivation Permit Extension',
  'pms-deactivation-repeat-extension': 'Deactivation Permit Repeat Extension',
  'pms-deactivation-waiver': 'Deactivation Permit Waiver',
};

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};

type SlotLike = { status: string; resolvedApproverIds: string[] | null; decidedBy: string | null; roleLabel: string };
export interface ReminderDue { requuid: string; number: number; userIds: string[]; roleLabels: string[]; waitedHours: number }

/**
 * Pure: which pending requests are due their next reminder.
 * `sent` = per request, how many reminders went out and when the last one did.
 * The next reminder is due `afterMs` after the review started, or after the previous reminder,
 * whichever is later, so a server that was down never sends two reminders close together.
 */
export function findDueReminders(
  requests: Array<{ requuid: string; submittedAt: string; slots: SlotLike[] }>,
  sent: Map<string, { count: number; lastAt: Date | null }>,
  now: Date,
  afterMs: number,
): ReminderDue[] {
  const out: ReminderDue[] = [];
  for (const r of requests) {
    const done = sent.get(r.requuid) ?? { count: 0, lastAt: null };
    if (done.count >= MAX_REMINDERS) continue;
    const started = Date.parse(r.submittedAt);
    if (Number.isNaN(started)) continue;
    const since = Math.max(started, done.lastAt ? done.lastAt.getTime() : 0);
    if (now.getTime() - since < afterMs) continue;
    const waiting = r.slots.filter((s) => s.status === 'active');
    // Someone who already approved in this round is not reminded for another role of the same round.
    const decided = new Set(r.slots.filter((s) => s.decidedBy).map((s) => s.decidedBy as string));
    const userIds = Array.from(new Set(waiting.flatMap((s) => s.resolvedApproverIds ?? []))).filter((u) => !decided.has(u));
    if (userIds.length === 0) continue; // nobody to remind (the stalled-approval warning covers that case)
    out.push({
      requuid: r.requuid, number: done.count + 1, userIds,
      roleLabels: Array.from(new Set(waiting.map((s) => s.roleLabel))),
      waitedHours: Math.floor((now.getTime() - started) / 3_600_000),
    });
  }
  return out;
}

/** One pass for the CURRENT company. Exported for the scheduler and tests. */
export async function runApprovalReminderPass(now = new Date()): Promise<{ reminded: number }> {
  const afterMs = parseInt(process.env.APPROVAL_REMINDER_AFTER_MS || '', 10) || DEFAULT_REMINDER_AFTER_MS;
  const pending = (await listPendingEngineRequests())
    .filter((r) => r.scope.moduleId === 'technical' && REMINDER_SCREENS[r.scope.screenId] !== undefined);
  if (pending.length === 0) return { reminded: 0 };

  const sent = new Map<string, { count: number; lastAt: Date | null }>();
  for (const r of pending) {
    const rows = await db().select({ title: approvalNotifications.title, createdAt: approvalNotifications.createdAt })
      .from(approvalNotifications)
      .where(and(eq(approvalNotifications.requuid, r.requuid), eq(approvalNotifications.kind, 'approval-reminder')));
    if (rows.length === 0) continue;
    // One reminder = one title ("Reminder 2 of 3: ...") sent to several users.
    const lastAt = rows.reduce<Date | null>((max, row) => (!max || row.createdAt > max ? row.createdAt : max), null);
    sent.set(r.requuid, { count: new Set(rows.map((row) => row.title)).size, lastAt });
  }

  let reminded = 0;
  for (const due of findDueReminders(pending, sent, now, afterMs)) {
    const req = pending.find((p) => p.requuid === due.requuid);
    if (!req) continue;
    const what = REMINDER_SCREENS[req.scope.screenId];
    const subject = await subjectLine(req.scope, req.subjectRef, req.vesselId);
    await notifyUsers(due.userIds, {
      requuid: req.requuid, scope: req.scope, subjectRef: req.subjectRef, vesselId: req.vesselId,
      kind: 'approval-reminder',
      title: `Reminder ${due.number} of ${MAX_REMINDERS}: ${what} — ${subject}`,
      message: `This ${what.toLowerCase()} has been waiting for ${due.waitedHours} hours.\n\n${subject}\n\n`
        + `Waiting for: ${due.roleLabels.join(', ')}\n\nOpen the PMS Technical module to review and approve or reject.`,
    });
    try {
      await storage.createAuditLog({
        entityType: 'approval_request', entityId: req.requuid, actionType: 'approval_reminder_sent',
        userId: 'approval-engine', source: 'approval-engine',
        payload: { scope: req.scope, subjectRef: req.subjectRef, reminder: due.number, of: MAX_REMINDERS, userIds: due.userIds, roles: due.roleLabels, waitedHours: due.waitedHours },
      } as Parameters<typeof storage.createAuditLog>[0]);
    } catch (e) { console.error('[approvals] reminder audit row failed:', e); }
    console.log(`[approvals] REMINDER ${due.number}/${MAX_REMINDERS} request=${req.requuid} subject=${req.subjectRef} → ${due.userIds.length} user(s)`);
    reminded++;
  }
  return { reminded };
}

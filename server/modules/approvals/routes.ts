/**
 * Approval notifications inbox API (Sahil: in-app + email — this is the in-app read side).
 * Rows are written shore-side by the notifier; on ships the table is empty (engine shore-only),
 * so these routes answer empty lists there — the bell stays quiet, nothing breaks.
 * Identity = the authenticated request's userUuid (forwarded x-user-id); users only ever see
 * and mutate their OWN rows.
 */
import { Router } from 'express';
import { and, desc, eq, isNull, like, or } from 'drizzle-orm';
import { asyncHandler } from '../shared/middleware';
import type { AuthenticatedRequest } from '../../middleware/auth';
import { requireRole } from '../../middleware/auth';
import { requirePermission } from '../../middleware/permissions';
import * as diagnosticsCtrl from './approvalDiagnosticsController';
import * as withdrawalCtrl from './approvalWithdrawalController';
import { getPostgresClient } from '../../postgresClient';
import { getCurrentTenantContext } from '../../utils/asyncLocalStorage';
import { approvalNotifications } from './notificationSchema';
import { setApprovalEmailEnabled } from './companyApprovalSettingsRepository';
import { emailConfigStatus, approvalEmailToggleEnabled } from './approvalNotifier';
import { resolveApproverNames } from './approvalCard';
import { isVesselScopeStrict } from './vesselScopeFlag';

const db = () => {
  const ctx = getCurrentTenantContext();
  return ctx ? ctx.db : getPostgresClient().db;
};
const me = (req: AuthenticatedRequest): string => req.user?.userUuid ?? 'anonymous';
/**
 * Work Order Batching (10-Dec-2026): a rank is not stored on the user record, so a notice for "the approver"
 * is addressed to the rank on the vessel (rank:<vessel>:<rank>). Whoever is logged in with that rank sees it.
 * Without a vessel on the user (a vessel installation serves one vessel) the rank matches on any vessel.
 */
const mine = (req: AuthenticatedRequest) => {
  const user = req.user as { userUuid?: string; rank_name?: string | null; vesselId?: string | null } | undefined;
  const rank = String(user?.rank_name ?? '').trim().toLowerCase().replace(/[%_\\]/g, '');
  const own = eq(approvalNotifications.userUuid, me(req));
  if (!rank) return own;
  return user?.vesselId
    ? or(own, eq(approvalNotifications.userUuid, `rank:${user.vesselId}:${rank}`))!
    : or(own, like(approvalNotifications.userUuid, `rank:%:${rank}`))!;
};

const router = Router();

// GET /approvals/config — client-readable runtime flags for the approval gates.
// vesselScopeStrict drives the client read-only gate (and mirrors the server resolver);
// read on every surface so "flag off restores current behaviour" holds end to end.
router.get('/approvals/config', asyncHandler(async (_req, res) => {
  res.json({ vesselScopeStrict: isVesselScopeStrict() });
}));

// GET /approvals/notifications?unread=1 — newest first, capped
router.get('/approvals/notifications', asyncHandler(async (req, res) => {
  const unreadOnly = String(req.query.unread ?? '') === '1';
  const where = unreadOnly
    ? and(mine(req as AuthenticatedRequest), isNull(approvalNotifications.readAt))
    : mine(req as AuthenticatedRequest);
  const rows = await db().select().from(approvalNotifications).where(where)
    .orderBy(desc(approvalNotifications.createdAt)).limit(50);
  res.json(rows);
}));

// GET /approvals/role-approvers?roleId=<ruid|moc:Level N> — F7: resolved approver NAMES for the
// admin read-only "View configured approvers" panel. Office-only (same audience as the builder).
// Approvals QA (Jeevan #13): the read-only panel is shown to everyone who may VIEW the Approval Workflow page
// (PMS or Defects) — the old admin-name-only guard returned 403 to those viewers and the screen showed it as
// "no approver resolved".
// 23-Oct-2026 (browser check): the page itself is shown by the Access Control menu 'admin-approval-workflow' and to
// roles with no Access Control rows — this read-only list follows exactly that, or the page shows "could not load".
router.get('/approvals/role-approvers', requirePermission(['admin-approval-workflow', 'approval-workflow-pms', 'approval-workflow-defects'], 'view', { enforce: true }), asyncHandler(async (req, res) => {
  const roleId = String(req.query.roleId ?? '');
  if (!roleId) return void res.status(400).json({ error: 'roleId required' });
  res.json(await resolveApproverNames(roleId));
}));

// GET /approvals/email-config — F4: admin-visible email delivery status (no secrets exposed).
// Lets the Approval Engine admin screen show "email not configured — in-app only" instead of a
// silent no-email. Does not send anything; mirrors the notifier's transport guard.
// Also carries the per-tenant admin toggle state (mig 172) for the switch beside the banner.
router.get('/approvals/email-config', asyncHandler(async (_req, res) => {
  res.json({ ...emailConfigStatus(), emailEnabled: await approvalEmailToggleEnabled() });
}));

// PUT /approvals/email-config — the admin ON/OFF toggle for approval emails (mig 172).
// Per tenant (each tenant DB holds its own company_approval_settings singleton — a table
// IN ACTIVE USE for this flag; its legacy superintendent-lock column is retired). Guarded
// like every other approval config write. In-app notifications are never affected; with
// the toggle OFF the notifier records email_status='disabled' and makes no SES call.
router.put('/approvals/email-config',
  requireRole(['PMS Admin', 'Sail Admin', 'Super Admin']),
  asyncHandler(async (req, res) => {
    const enabled = (req.body as { enabled?: unknown })?.enabled;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must be { enabled: boolean }' });
    }
    const actor = (req as AuthenticatedRequest).user?.userUuid ?? null;
    await setApprovalEmailEnabled(enabled, actor); // repository write + field log (Sahil E4)
    res.json({ ...emailConfigStatus(), emailEnabled: enabled });
  }));

// ── Approval diagnostics (28-Sep-2026, Sahil C3/C4/C5) ──
// GET — read-only health checks for Technical + failed updates across modules (Access Control view).
// POST …/reapply — "Apply again": re-deliver a finished request's decision (edit on that module's menu).
const diagnosticsView = requirePermission('approval-workflow-pms', 'view', { enforce: true, unconfigured: 'deny' });
router.get('/approvals/diagnostics',
  (req, res, next) => diagnosticsView(req as AuthenticatedRequest, res, next),
  asyncHandler(diagnosticsCtrl.getDiagnostics));
router.post('/approvals/diagnostics/:requuid/reapply',
  asyncHandler(diagnosticsCtrl.guardReapply),
  asyncHandler(diagnosticsCtrl.reapply));

// ── Sender withdrawals (28-Sep-2026, Sahil E6) ──
// POST — the SENDER withdraws a pending CR / WO postponement / defect extension (sender checked in the
// service; ship rows are cancelled by the office when they arrive). GET ?subjectRef= — history + notes.
router.get('/approvals/withdrawals/status', asyncHandler(withdrawalCtrl.getWithdrawalStatus));
router.post('/approvals/withdrawals', asyncHandler(withdrawalCtrl.createWithdrawal));
router.get('/approvals/withdrawals', asyncHandler(withdrawalCtrl.listWithdrawals));

// GET /approvals/notifications/count — unread badge
router.get('/approvals/notifications/count', asyncHandler(async (req, res) => {
  const rows = await db().select({ id: approvalNotifications.id }).from(approvalNotifications)
    .where(and(mine(req as AuthenticatedRequest), isNull(approvalNotifications.readAt)));
  res.json({ count: rows.length });
}));

// PATCH /approvals/notifications/:anuuid/read — own rows only
router.patch('/approvals/notifications/:anuuid/read', asyncHandler(async (req, res) => {
  const updated = await db().update(approvalNotifications).set({ readAt: new Date() })
    .where(and(eq(approvalNotifications.anuuid, req.params.anuuid), mine(req as AuthenticatedRequest), isNull(approvalNotifications.readAt)))
    .returning({ anuuid: approvalNotifications.anuuid });
  res.json({ success: true, updated: updated.length });
}));

// POST /approvals/notifications/read-all
router.post('/approvals/notifications/read-all', asyncHandler(async (req, res) => {
  const updated = await db().update(approvalNotifications).set({ readAt: new Date() })
    .where(and(mine(req as AuthenticatedRequest), isNull(approvalNotifications.readAt)))
    .returning({ anuuid: approvalNotifications.anuuid });
  res.json({ success: true, updated: updated.length });
}));

export default router;

/**
 * 10-Dec-2026 — Work Order Batching: ONE notification per batch (Ghazi, 9-Dec-2026: in-app and e-mail).
 *
 *   - batch submitted  → the approver of the Master (the Head of Department rank on that vessel);
 *   - batch decided on board, or in office review → the person who submitted the batch.
 *
 * It uses the notification inbox and e-mail sender PMS already has for approvals (approval_notifications,
 * approvalNotifier.notifyUsers). Facts that limit it, stated plainly:
 *   - a rank is not stored on the user record (it comes with the login), so the approver is addressed BY RANK:
 *     the notice is shown in the bell of whoever is logged in with that rank on that vessel. Users whose record
 *     does carry the rank (designation) are addressed personally as well, and only they can get the e-mail;
 *   - the inbox is not synced: a notice is seen on the installation where the action was taken (submit and
 *     approval on board → on the vessel; office review → in the office);
 *   - e-mail leaves only from an installation where approval e-mail is configured (the office).
 * Nothing here can fail or delay a submit or an approval.
 */
import type { WorkOrder } from '@shared/schema';
import * as repo from '../repositories/workOrderRepository';
import * as links from '../repositories/workOrderLinkRepository';
import type { BatchActor } from './workOrderBatchService';

export const BATCH_NOTIFY_SCOPE = { moduleId: 'technical', screenId: 'pms-wo-batch', actionId: '' } as const;
/** Address of "whoever holds this rank on this vessel" in the notification inbox. */
export const rankAddress = (vesselId: string, rank: string) => `rank:${vesselId}:${rank.trim().toLowerCase()}`;

async function vesselName(vesselId: string | null | undefined): Promise<string> {
  try { const v = vesselId ? await repo.getStorage().getVessel(vesselId) : undefined; return (v as { name?: string } | undefined)?.name ?? ''; } catch { return ''; }
}
async function send(userIds: string[], master: WorkOrder, kind: 'pending-approval' | 'approved' | 'returned', title: string, message: string): Promise<void> {
  const { notifyUsers } = await import('../../approvals/approvalNotifier');
  await notifyUsers(userIds, { requuid: master.wouuid, scope: { ...BATCH_NOTIFY_SCOPE }, subjectRef: master.wouuid, vesselId: master.vesselId ?? null, kind, title, message });
}

/** The batch was submitted: tell the approver. */
export async function notifyBatchSubmitted(masterRef: string, submittedNos: string[], actor: BatchActor): Promise<void> {
  try {
    const master = await repo.findById(masterRef) as WorkOrder | undefined;
    if (!master?.vesselId || submittedNos.length === 0) return;
    const rank = String(master.approver ?? '').trim();
    if (!rank) return;
    const personal = (await links.findUserIdsByDesignation(rank, master.vesselId)).filter((id) => id !== actor.uuid);
    const ship = await vesselName(master.vesselId);
    const title = `Batch submitted for approval: Master ${master.workOrderNo ?? ''} (${submittedNos.length} work order${submittedNos.length === 1 ? '' : 's'})${ship ? ` — ${ship}` : ''}`;
    const message = [`A batch of work orders was submitted for your approval${actor.name ? ` by ${actor.name}` : ''}.`, '',
      `Master work order: ${master.workOrderNo ?? ''} — ${master.jobTitle ?? ''}`, `Vessel: ${ship || master.vesselId}`,
      `Work orders (${submittedNos.length}): ${submittedNos.join(', ')}`, '', 'Open the Master work order in PMS and use Approve batch.'].join('\n');
    await send([rankAddress(master.vesselId, rank), ...personal], master, 'pending-approval', title, message);
  } catch (e) { console.error('[work-order-batch] submit notification failed (non-blocking):', e); }
}

/** Who submitted the batch last (kept in the audit entry of the submit). */
async function submitterOf(master: WorkOrder): Promise<string | null> {
  try {
    const rows = await repo.getStorage().getAuditLogsByEntity('work_order_batch', master.wouuid);
    const last = rows.find((r) => r.actionType === 'batch_submitted');
    const payload = last?.payload as { actorUuid?: string | null } | null | undefined;
    return payload?.actorUuid ?? null;
  } catch { return null; }
}

/** The batch was decided (on board or in office review): tell the person who submitted it. */
export async function notifyBatchDecided(
  masterRef: string, results: Array<{ workOrderNo: string | null; action: string; ok: boolean; status: string | null; message: string | null }>,
  stage: 'approval' | 'office_review', actor: BatchActor,
): Promise<void> {
  try {
    const master = await repo.findById(masterRef) as WorkOrder | undefined;
    if (!master) return;
    const done = results.filter((r) => r.ok && (r.action === 'approve' || r.action === 'reject'));
    if (done.length === 0) return;
    const submitter = await submitterOf(master);
    if (!submitter || submitter === actor.uuid) return;
    const approved = done.filter((r) => r.action === 'approve'); const rejected = done.filter((r) => r.action === 'reject');
    const ship = await vesselName(master.vesselId);
    const where = stage === 'office_review' ? 'Office review' : 'Approval';
    const counts = [approved.length ? `${approved.length} approved` : '', rejected.length ? `${rejected.length} ${stage === 'office_review' ? 'sent back' : 'rejected'}` : ''].filter(Boolean).join(', ');
    const title = `${where} of the batch of Master ${master.workOrderNo ?? ''}: ${counts}${ship ? ` — ${ship}` : ''}`;
    const message = [`${where} of your batch was decided${actor.name ? ` by ${actor.name}` : ''}.`, '',
      ...done.map((r) => `${r.workOrderNo ?? ''}: ${r.message ?? r.status ?? ''}`), '',
      rejected.length ? 'A work order that was rejected on its own has left the batch and is corrected as a single work order. If the Master was rejected, correct the batch on the Master and submit it again.' : ''].filter((l) => l !== undefined).join('\n');
    await send([submitter], master, rejected.length ? 'returned' : 'approved', title, message);
  } catch (e) { console.error('[work-order-batch] decision notification failed (non-blocking):', e); }
}

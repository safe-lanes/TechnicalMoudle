/**
 * Critical Equipment Deactivation Permit — Overdue Alert Evaluator (Step F, Section 10).
 *
 * Fires when:
 *   - approvedEndTime < now
 *   - shutdownAt is set AND reactivatedAt is null
 *   - NO extension is approved beyond now or currently waiting
 *
 * Dedupe key: `deactivation_permit_overdue:${permitUuid}:${approvedEndTime.toISOString()}`
 *   → fires ONCE per permit and approved end time.
 *   → auto-closes when reactivation is recorded or an extension is approved.
 *
 * Vessel text: "Approved time has ended. Report reactivation or request an extension."
 * Office text: "No reactivation received yet. Last sync: <UTC>."
 *   (Office must NEVER claim equipment is overdue as a fact, because the vessel may not have synced.)
 */

import type { AlertPolicy } from '@shared/schema';
import { formatPermitUtcDate } from '@shared/deactivationPermit';
import type { PmsDateAlert } from './certificateEvaluators';

export interface OverdueDeactivationCandidate {
  permitUuid: string;
  permitNo: string;
  vesselId: string;
  vesselName: string;
  equipmentName: string;
  shutdownAt: Date | null;
  reactivatedAt: Date | null;
  approvedEndTime: Date | null;
  hasWaitingExtension: boolean;
  lastSyncAt: Date | string | null;
}

export function evaluateDeactivationPermitOverdue(
  candidates: OverdueDeactivationCandidate[],
  policy: AlertPolicy,
  existingDedupeKeys: Set<string>,
  options: { isShip: boolean; now?: Date },
): { alerts: PmsDateAlert[]; resolvedPermitUuids: string[] } {
  const now = options.now ?? new Date();
  const alerts: PmsDateAlert[] = [];
  const resolvedPermitUuids: string[] = [];

  for (const c of candidates) {
    // Auto-close condition: reactivated OR approved end time moved into the future
    if (c.reactivatedAt || !c.shutdownAt || !c.approvedEndTime || c.approvedEndTime.getTime() > now.getTime()) {
      resolvedPermitUuids.push(c.permitUuid);
      continue;
    }

    // Do NOT fire while an extension request is waiting
    if (c.hasWaitingExtension) continue;

    const dedupeKey = `deactivation_permit_overdue:${c.permitUuid}:${c.approvedEndTime.toISOString()}`;
    if (existingDedupeKeys.has(dedupeKey)) continue;

    const message = options.isShip
      ? 'Approved time has ended. Report reactivation or request an extension.'
      : `No reactivation received yet. Last sync: ${c.lastSyncAt ? formatPermitUtcDate(c.lastSyncAt) : 'Unknown'}.`;

    alerts.push({
      dedupeKey,
      objectType: 'deactivation_permit',
      objectId: c.permitUuid,
      vesselId: c.vesselId,
      state: 'overdue',
      priority: policy.priority,
      payload: {
        permitUuid: c.permitUuid,
        permitNo: c.permitNo,
        vesselId: c.vesselId,
        vesselName: c.vesselName,
        equipmentName: c.equipmentName,
        approvedEndTime: c.approvedEndTime.toISOString(),
        lastSyncAt: c.lastSyncAt ? new Date(c.lastSyncAt).toISOString() : null,
        message,
        title: `${c.permitNo} — ${c.equipmentName || 'Critical Equipment'}`,
      },
    });
  }

  return { alerts, resolvedPermitUuids };
}

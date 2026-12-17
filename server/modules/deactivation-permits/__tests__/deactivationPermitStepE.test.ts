import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  permitGate,
  permitStatus,
  hasLateCancellation,
} from '@shared/deactivationPermit';
import { resolvePostgres } from '../../../postgresClient';
import { initStorage } from '../../../storage';
import {
  components,
  deactivationPermitOfficeActions,
  deactivationPermits,
  deactivationPermitSubmissions,
  deactivationPermitWorkOrders,
  vessels,
  workOrders,
} from '@shared/schema';
import * as settingsService from '../services/deactivationPermitSettingsService';
import * as permitService from '../services/deactivationPermitService';
import * as repo from '../repositories/deactivationPermitRepository';

describe('Step E — Pure permitGate (Section 9)', () => {
  it('allows everything when feature switch is OFF', () => {
    expect(permitGate({ enabled: false, requirement: 'required', waiverApproved: false, linkedPermits: [] }).allowed).toBe(true);
  });

  it('blocks ask_crew with exact Part A prompt', () => {
    const g = permitGate({ enabled: true, requirement: 'ask_crew', waiverApproved: false, linkedPermits: [] });
    expect(g.allowed).toBe(false);
    expect(g.reason).toBe("Answer 'Takes equipment out of service?' in Part A first.");
  });

  it('allows never / not_required and unsent voluntary drafts, but blocks once a voluntary permit is sent', () => {
    expect(permitGate({ enabled: true, requirement: 'never', waiverApproved: false, linkedPermits: [] }).allowed).toBe(true);
    expect(permitGate({ enabled: true, requirement: 'not_required', waiverApproved: false, linkedPermits: [] }).allowed).toBe(true);
    // Unsent voluntary draft does not block
    expect(
      permitGate({
        enabled: true,
        requirement: 'not_required',
        waiverApproved: false,
        linkedPermits: [{ permitNo: 'V-26-001', status: 'draft', lastSubmissionNo: 0, linkAccepted: false }],
      }).allowed,
    ).toBe(true);
    // Voluntary permit sent -> blocks until reactivated or closed_unused
    const blocked = permitGate({
      enabled: true,
      requirement: 'not_required',
      waiverApproved: false,
      linkedPermits: [{ permitNo: 'V-26-001', status: 'awaiting_office', lastSubmissionNo: 1, linkAccepted: true }],
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain('Submission locked: report job completion and reactivation in Part P first');
  });

  it('handles waiver approved, waiting/refused waiver, and waived + new permit sent', () => {
    expect(permitGate({ enabled: true, requirement: 'required', waiverApproved: true, linkedPermits: [] }).allowed).toBe(true);
    expect(permitGate({ enabled: true, requirement: 'required', waiverApproved: false, linkedPermits: [] }).allowed).toBe(false);
    // Waived, then a new permit is sent -> blocked until reactivation
    expect(
      permitGate({
        enabled: true,
        requirement: 'required',
        waiverApproved: true,
        linkedPermits: [{ permitNo: 'V-26-002', status: 'deactivated', lastSubmissionNo: 1, linkAccepted: true }],
      }).allowed,
    ).toBe(false);
  });

  it('requires accepted link on reactivated permit (waiting or refused link does NOT release Work Order)', () => {
    expect(
      permitGate({
        enabled: true,
        requirement: 'required',
        waiverApproved: false,
        linkedPermits: [{ permitNo: 'V-26-003', status: 'reactivated', lastSubmissionNo: 1, linkAccepted: false }],
      }).allowed,
    ).toBe(false);
    expect(
      permitGate({
        enabled: true,
        requirement: 'required',
        waiverApproved: false,
        linkedPermits: [{ permitNo: 'V-26-003', status: 'reactivated', lastSubmissionNo: 1, linkAccepted: true }],
      }).allowed,
    ).toBe(true);
  });
});

describe('Step E — P6 Shutdown, P7 Extensions, P8 Reactivation & Multi-WO release (DB integration)', () => {
  const ts = Date.now();
  const vesselId = `test-dp-stepe-v-${ts}`;
  const compId = `test-dp-stepe-c-${ts}`;
  const wo1Id = `test-dp-stepe-wo1-${ts}`;
  const wo2Id = `test-dp-stepe-wo2-${ts}`;
  const masterActor: permitService.PermitActor = {
    userUuid: `master-${ts}`,
    name: 'Capt. Test Master',
    position: 'Master',
    role: 'Ship',
    userType: 'Office',
  };
  const ceActor: permitService.PermitActor = {
    userUuid: `ce-${ts}`,
    name: 'CE Test Engineer',
    position: 'Chief Engineer',
    role: 'Ship',
    userType: 'Office',
  };
  const secondEngActor: permitService.PermitActor = {
    userUuid: `2e-${ts}`,
    name: '2E Officer',
    position: '2nd Engineer',
    role: 'Ship',
    userType: 'Office',
  };
  let originalSettings: { enabled: boolean; thresholdEnabled: boolean; thresholdHours: number | null } = {
    enabled: false,
    thresholdEnabled: false,
    thresholdHours: null,
  };

  beforeAll(async () => {
    const pg = await resolvePostgres();
    await initStorage();
    const cur = await settingsService.getSettings();
    originalSettings = { enabled: cur.enabled, thresholdEnabled: cur.thresholdEnabled, thresholdHours: cur.thresholdHours };
    await settingsService.updateSettings(
      { enabled: true, thresholdEnabled: cur.thresholdEnabled, thresholdHours: cur.thresholdHours },
      'test-stepe',
    );

    await pg.db.insert(vessels).values({
      id: vesselId,
      vuuid: vesselId,
      name: `Test Vessel E ${ts}`,
      code: `TE${String(ts).slice(-3)}`,
      vCode: `TE${String(ts).slice(-3)}`,
    } as any);

    await pg.db.insert(components).values({
      id: compId,
      cuuid: compId,
      vesselId,
      componentCode: `C-E-${ts}`,
      name: 'Main Engine Emergency Pump',
      critical: true,
    } as any);

    for (const [id, no] of [[wo1Id, `WO-E1-${ts}`], [wo2Id, `WO-E2-${ts}`]]) {
      await pg.db.insert(workOrders).values({
        id,
        wouuid: id,
        vesselId,
        workOrderNo: no,
        jobTitle: 'Critical Pump Overhaul',
        component: 'Main Engine Emergency Pump',
        componentCode: `C-E-${ts}`,
        assignedTo: 'Chief Engineer',
        status: 'Active',
        workOrderType: 'Planned',
        deactivationPermitConfig: { critical: true, jobSetting: 'yes' },
      } as any);
    }
  });

  afterAll(async () => {
    await settingsService.updateSettings(originalSettings, 'test-stepe');
    const pg = await resolvePostgres();
    await pg.db.delete(deactivationPermitWorkOrders).where(eq(deactivationPermitWorkOrders.vesselId, vesselId)).catch(() => {});
    await pg.db.delete(deactivationPermits).where(eq(deactivationPermits.vesselId, vesselId)).catch(() => {});
    await pg.db.delete(workOrders).where(eq(workOrders.vesselId, vesselId)).catch(() => {});
    await pg.db.delete(components).where(eq(components.vesselId, vesselId)).catch(() => {});
    await pg.db.delete(vessels).where(eq(vessels.id, vesselId)).catch(() => {});
  });

  it('enforces P6 shutdown rules, P7 extension new-file check, P8 Master/CE reactivation, and releases two linked Work Orders together', async () => {
    // 1. Both WOs are blocked before a reactivated permit exists
    await expect(permitService.assertWorkOrderPermitGate(wo1Id)).rejects.toThrow(/Submission locked/i);
    await expect(permitService.assertWorkOrderPermitGate(wo2Id)).rejects.toThrow(/Submission locked/i);

    // 2. Raise permit on WO1 and link WO2 while draft
    const permit = await permitService.raisePermit(wo1Id, masterActor);
    await permitService.linkWorkOrderToPermit(permit.dpuuid, wo2Id, masterActor);

    // Insert an approved submission directly for deterministic time-window testing
    const now = Date.now();
    const approvedAt = new Date(now - 2 * 3600_000);
    const windowFrom = new Date(now - 1 * 3600_000);
    const windowTo = new Date(now + 4 * 3600_000);
    const pg = await resolvePostgres();
    await pg.db
      .update(deactivationPermits)
      .set({ lastSubmissionNo: 1, windowFrom, windowTo })
      .where(eq(deactivationPermits.dpuuid, permit.dpuuid));

    const [sub] = await pg.db
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: permit.dpuuid,
        vesselId,
        kind: 'permit',
        submissionNo: 1,
        snapshot: {
          permitNo: permit.permitNo,
          windowFrom: windowFrom.toISOString(),
          windowTo: windowTo.toISOString(),
          linkedWorkOrders: [
            { workOrderId: wo1Id, workOrderNo: 'WO1', jobTitle: 'J1', isOrigin: true },
            { workOrderId: wo2Id, workOrderNo: 'WO2', jobTitle: 'J2', isOrigin: false },
          ],
          documents: [],
        },
        submittedByUuid: masterActor.userUuid,
        submittedByName: masterActor.name,
        submittedByPosition: 'Master',
      })
      .returning();

    await pg.db.insert(deactivationPermitOfficeActions).values({
      permitUuid: permit.dpuuid,
      submissionUuid: sub.dpsuuid,
      vesselId,
      action: 'approved',
      actedAt: approvedAt,
      actorName: 'Tech Supt',
      actorPosition: 'Tech Superintendent',
    });

    // 3. P6 Shutdown refusals: future and before approval
    await expect(
      permitService.recordShutdown(permit.dpuuid, { shutdownAt: new Date(now + 60_000).toISOString() }, masterActor),
    ).rejects.toThrow(/future/i);
    await expect(
      permitService.recordShutdown(permit.dpuuid, { shutdownAt: new Date(approvedAt.getTime() - 60_000).toISOString() }, masterActor),
    ).rejects.toThrow(/earlier than the office approval/i);

    // 4. P6 Shutdown before windowFrom -> warning first, then accepted with confirmEarly: true
    const earlyTime = new Date(windowFrom.getTime() - 10 * 60_000).toISOString();
    const warnRes = await permitService.recordShutdown(permit.dpuuid, { shutdownAt: earlyTime }, masterActor);
    expect(warnRes.requiresEarlyConfirmation).toBe(true);
    expect(warnRes.warning).toBe('Earlier than the approved start. Continue?');

    const okShutdown = await permitService.recordShutdown(
      permit.dpuuid,
      { shutdownAt: earlyTime, confirmEarly: true },
      masterActor,
    );
    expect(okShutdown.requiresEarlyConfirmation).toBe(false);

    // 5. P7 Extension without a new file -> refused
    await expect(
      permitService.submitExtension(
        permit.dpuuid,
        { newEndTime: new Date(windowTo.getTime() + 3600_000).toISOString(), reason: 'Need more time' },
        masterActor,
      ),
    ).rejects.toThrow(/new Risk Assessment file/i);

    // 6. Late cancellation after shutdown keeps status deactivated with hasLateCancellation = true
    await repo.insertOfficeAction({
      permitUuid: permit.dpuuid,
      submissionUuid: sub.dpsuuid,
      vesselId,
      action: 'cancelled',
      remarks: 'Too late',
      actorName: 'Tech Supt',
    });
    const afterCancel = await repo.findPermitByUuid(permit.dpuuid);
    const allSubs = await repo.findSubmissionsForPermit(permit.dpuuid);
    const allActs = await repo.findOfficeActionsForPermit(permit.dpuuid);
    expect(permitStatus({ permit: afterCancel!, submissions: allSubs, officeActions: allActs, side: 'shore' })).toBe('deactivated');
    expect(hasLateCancellation({ permit: afterCancel!, submissions: allSubs, officeActions: allActs })).toBe(true);

    // 7. P8 Reactivation by 2nd Engineer -> refused; by Chief Engineer -> succeeds & releases BOTH Work Orders!
    await expect(
      permitService.recordReactivation(
        permit.dpuuid,
        { reactivatedAt: new Date(now - 5 * 60_000).toISOString(), otherOfficerName: 'Capt. Test Master' },
        secondEngActor,
      ),
    ).rejects.toThrow(/Only the Master or Chief Engineer/i);

    const reactivated = await permitService.recordReactivation(
      permit.dpuuid,
      { reactivatedAt: new Date(now - 5 * 60_000).toISOString(), otherOfficerName: 'Capt. Test Master' },
      ceActor,
    );
    expect(reactivated.reactivatedMasterName).toBe('Capt. Test Master');
    expect(reactivated.reactivatedCeName).toBe('CE Test Engineer');

    // Both linked Work Orders are now released together!
    await expect(permitService.assertWorkOrderPermitGate(wo1Id)).resolves.toBeUndefined();
    await expect(permitService.assertWorkOrderPermitGate(wo2Id)).resolves.toBeUndefined();
  });
});

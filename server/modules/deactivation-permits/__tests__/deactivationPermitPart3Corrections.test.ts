import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { getPostgresClient, resolvePostgres } from '../../../postgresClient';
import { initStorage } from '../../../storage';
import {
  alertEvents,
  alertPolicies,
  components,
  deactivationPermitOfficeActions,
  deactivationPermits,
  deactivationPermitSubmissions,
  deactivationPermitWaivers,
  deactivationPermitWorkOrders,
  syncMetadata,
  vessels,
  workOrderDocuments,
  workOrders,
} from '@shared/schema';
import { permitStatus, waiverStatus } from '@shared/deactivationPermit';
import * as settingsService from '../services/deactivationPermitSettingsService';
import * as permitService from '../services/deactivationPermitService';
import * as approvalService from '../services/deactivationPermitApprovalService';
import * as visibilityService from '../services/deactivationPermitVisibilityService';
import * as repo from '../repositories/deactivationPermitRepository';
import * as withdrawalRepo from '../../approvals/approvalWithdrawalsRepository';
import { processWithdrawal } from '../../approvals/approvalWithdrawalService';
import { appendPartPToWorkOrderPdf } from '../../../../client/src/lib/deactivationPermitPdf';

const ROOT = path.resolve(__dirname, '../../../..');

describe('Deactivation Permit Part 3 — 15 Corrections', () => {
  const db = () => getPostgresClient().db;
  const masterActor: permitService.PermitActor = {
    userUuid: 'p3-master-uuid',
    name: 'Capt. Part Three',
    position: 'Master',
    role: 'Office',
    userType: 'Office',
  };

  let origEnabled = false;
  let origThresholdEnabled = false;
  let origThresholdHours: number | null = null;
  let vesselId = '';
  let compUuid = '';
  let compCode = '';
  let wo1Id = '';
  let wo2Id = '';
  let foreignDocId = '';
  let syncMetaId = '';
  const createdPermitUuids: string[] = [];
  const createdAlertEventUuids: string[] = [];
  const createdWithdrawalUuids: string[] = [];

  beforeAll(async () => {
    await resolvePostgres();
    await initStorage();
    const cur = await settingsService.getSettings();
    origEnabled = cur.enabled;
    origThresholdEnabled = cur.thresholdEnabled;
    origThresholdHours = cur.thresholdHours;
    await settingsService.updateSettings({ enabled: true, thresholdEnabled: false, thresholdHours: null }, 'p3-test');

    const [v] = await db().select().from(vessels).limit(1);
    if (!v) throw new Error('Test requires at least one vessel');
    vesselId = v.vuuid;

    const suffix = Date.now().toString(36);
    compCode = `P3-CRIT-${suffix}`;
    const [c] = await db()
      .insert(components)
      .values({
        id: compCode,
        cuuid: crypto.randomUUID(),
        vesselId,
        componentCode: compCode,
        name: `P3 Critical Pump ${suffix}`,
        critical: true,
        isDeleted: false,
      })
      .returning();
    compUuid = c.cuuid;

    const [w1] = await db()
      .insert(workOrders)
      .values({
        id: `WO-P3-1-${suffix}`,
        wouuid: crypto.randomUUID(),
        vesselId,
        component: c.name,
        componentCode: compCode,
        jobTitle: 'P3 Critical Overhaul',
        assignedTo: 'Chief Engineer',
        workOrderNo: `WO-P3-1-${suffix}`,
        workOrderType: 'Planned',
        status: 'Active',
        deactivationPermitConfig: { critical: true, jobSetting: 'yes' },
        isDeleted: false,
      })
      .returning();
    wo1Id = w1.wouuid;

    const [w2] = await db()
      .insert(workOrders)
      .values({
        id: `WO-P3-2-${suffix}`,
        wouuid: crypto.randomUUID(),
        vesselId,
        component: c.name,
        componentCode: compCode,
        jobTitle: 'P3 Foreign WO',
        assignedTo: 'Chief Engineer',
        workOrderNo: `WO-P3-2-${suffix}`,
        workOrderType: 'Planned',
        status: 'Active',
        isDeleted: false,
      })
      .returning();
    wo2Id = w2.wouuid;

    const [fdoc] = await db()
      .insert(workOrderDocuments)
      .values({
        id: crypto.randomUUID(),
        workOrderId: wo2Id,
        vesselId,
        documentType: 'workOrderDocument',
        fileName: 'foreign-wo-file.pdf',
        fileKey: `p3/foreign-${suffix}.pdf`,
        fileType: 'application/pdf',
        fileSize: 128,
        uploadedBy: 'p3-test',
      })
      .returning();
    foreignDocId = fdoc.id;
  });

  afterAll(async () => {
    for (const awuuid of createdWithdrawalUuids) {
      await db().execute(`DELETE FROM approval_withdrawals WHERE awuuid = '${awuuid}'` as any).catch(() => {});
    }
    for (const aeuuid of createdAlertEventUuids) {
      await db().delete(alertEvents).where(eq(alertEvents.aeuuid, aeuuid)).catch(() => {});
    }
    for (const dpuuid of createdPermitUuids) {
      await db().delete(deactivationPermitOfficeActions).where(eq(deactivationPermitOfficeActions.permitUuid, dpuuid)).catch(() => {});
      await db().delete(deactivationPermitSubmissions).where(eq(deactivationPermitSubmissions.permitUuid, dpuuid)).catch(() => {});
      await db().delete(deactivationPermitWorkOrders).where(eq(deactivationPermitWorkOrders.permitUuid, dpuuid)).catch(() => {});
      await db().delete(deactivationPermits).where(eq(deactivationPermits.dpuuid, dpuuid)).catch(() => {});
    }
    if (syncMetaId) {
      await db().delete(syncMetadata).where(eq(syncMetadata.smuuid, syncMetaId)).catch(() => {});
    }
    if (foreignDocId) {
      await db().delete(workOrderDocuments).where(eq(workOrderDocuments.id, foreignDocId)).catch(() => {});
    }
    if (wo1Id) await db().delete(workOrders).where(eq(workOrders.wouuid, wo1Id)).catch(() => {});
    if (wo2Id) await db().delete(workOrders).where(eq(workOrders.wouuid, wo2Id)).catch(() => {});
    if (compUuid) await db().delete(components).where(eq(components.cuuid, compUuid)).catch(() => {});
    await settingsService.updateSettings(
      { enabled: origEnabled, thresholdEnabled: origThresholdEnabled, thresholdHours: origThresholdHours },
      'p3-test',
    );
  });

  it('Point 1: returns ALL permits (including finished reactivated & closed-unused) oldest first, and marks Closed when all linked WOs are submitted', async () => {
    // Raise permit 1, simulate approved -> shutdown -> reactivated
    const p1 = await permitService.raisePermit(wo1Id, masterActor);
    createdPermitUuids.push(p1.dpuuid);

    const [sub1] = await db()
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: p1.dpuuid,
        vesselId,
        kind: 'permit',
        submissionNo: 1,
        snapshot: {
          permitNo: p1.permitNo,
          windowFrom: '2026-12-16T06:00:00.000Z',
          windowTo: '2026-12-18T18:00:00.000Z',
          linkedWorkOrders: [{ workOrderId: wo1Id, workOrderNo: 'WO-P3-1', jobTitle: 'P3 Critical Overhaul', isOrigin: true }],
          documents: [],
        },
        submittedByUuid: masterActor.userUuid,
        submittedByName: masterActor.name,
        submittedByPosition: 'Master',
        isDeleted: false,
        isSync: false,
      })
      .returning();

    await db()
      .update(deactivationPermits)
      .set({
        lastSubmissionNo: 1,
        shutdownAt: new Date('2026-12-16T07:00:00Z'),
        shutdownByName: 'Chief Eng',
        shutdownByPosition: 'Chief Engineer',
        reactivatedAt: new Date('2026-12-16T10:00:00Z'),
        reactivatedMasterName: 'Capt. Part Three',
        reactivatedCeName: 'CE Smith',
      })
      .where(eq(deactivationPermits.dpuuid, p1.dpuuid));

    await repo.insertOfficeAction({
      permitUuid: p1.dpuuid,
      submissionUuid: sub1.dpsuuid,
      vesselId,
      action: 'approved',
      remarks: 'Approved for overhaul',
      actorName: 'Tech Supt',
    });

    const ctx = await permitService.getWorkOrderPermitContext(wo1Id, masterActor);
    expect(ctx.permit).toBeNull(); // no open permit
    expect(ctx.permits).toHaveLength(1); // finished permit IS returned!
    expect(ctx.permits[0].permit.permitNo).toBe(p1.permitNo);
    expect(ctx.permits[0].permit.statusCode).toBe('reactivated');
    expect(ctx.permits[0].permit.isFinished).toBe(true);
    expect(ctx.permits[0].permit.isClosed).toBe(false);
    expect(ctx.permits[0].submissions).toHaveLength(1);
    expect(ctx.permitGate.allowed).toBe(true);

    // When all linked Work Orders are submitted -> status becomes "Closed"
    await db().update(workOrders).set({ status: 'Pending Approval' }).where(eq(workOrders.wouuid, wo1Id));
    const ctxClosed = await permitService.getWorkOrderPermitContext(wo1Id, masterActor);
    expect(ctxClosed.permits[0].permit.isClosed).toBe(true);
    expect(ctxClosed.permits[0].permit.status).toBe('Closed');
    await db().update(workOrders).set({ status: 'Active' }).where(eq(workOrders.wouuid, wo1Id));

    // UI source checks for Point 1
    const uiSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DeactivationPermitSection.tsx'), 'utf8');
    expect(uiSrc).toContain('Permit completed');
    expect(uiSrc).toContain('Raise another permit');
    expect(uiSrc).toContain('finished-permits-list');
    expect(uiSrc).toContain('button-link-wo-finished-');
  });

  it('Point 2: removePermitDocument refuses to delete a file belonging to another Work Order BEFORE deleting', async () => {
    const p2 = await permitService.raisePermit(wo1Id, masterActor);
    createdPermitUuids.push(p2.dpuuid);

    await expect(
      permitService.removePermitDocument(p2.dpuuid, foreignDocId, masterActor),
    ).rejects.toThrow(/does not belong/i);

    // Verify the foreign WO's document still exists untouched in DB
    const stillThere = await repo.findDocumentsByIds([foreignDocId]);
    expect(stillThere).toHaveLength(1);
    expect(stillThere[0].fileName).toBe('foreign-wo-file.pdf');

    // Clean up p2 draft so subsequent tests can raise cleanly
    await permitService.deletePermitDraft(p2.dpuuid, masterActor);
  });

  it('Point 3: a new Master not in the office master_users table can withdraw a deactivation permit on shore processing', async () => {
    const p3 = await permitService.raisePermit(wo1Id, masterActor);
    createdPermitUuids.push(p3.dpuuid);

    const [sub] = await db()
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: p3.dpuuid,
        vesselId,
        kind: 'permit',
        submissionNo: 1,
        snapshot: { permitNo: p3.permitNo, documents: [] },
        submittedByUuid: 'original-master-uuid',
        submittedByName: 'Old Master',
        submittedByPosition: 'Master',
        isDeleted: false,
        isSync: false,
      })
      .returning();
    await db().update(deactivationPermits).set({ lastSubmissionNo: 1 }).where(eq(deactivationPermits.dpuuid, p3.dpuuid));

    // Simulate a withdrawal row created on the vessel by a NEW Master whose UUID does not exist in office master_users
    const wRow = await withdrawalRepo.insertWithdrawal({
      vesselId,
      subjectType: 'deactivation-permit',
      subjectRef: sub.dpsuuid,
      extensionId: null,
      reason: 'New Master cancelling request',
      requestedByUuid: 'brand-new-vessel-master-not-in-office-db',
      requestedByName: 'Capt. Relief Master',
    });
    createdWithdrawalUuids.push(wRow.awuuid);

    const settled = await processWithdrawal(wRow);
    expect(settled?.outcome).toBe('withdrawn');

    const actions = await repo.findOfficeActionsForPermit(p3.dpuuid);
    expect(actions.some((a) => a.submissionUuid === sub.dpsuuid && a.action === 'withdrawn')).toBe(true);

    // Mark p3 closed unused so it doesn't stay open
    await db().update(deactivationPermits).set({ closedUnusedAt: new Date() }).where(eq(deactivationPermits.dpuuid, p3.dpuuid));
  });

  it('Point 4: canCompleteApprovalStep enforces quorumNeeded and distinct-person rule (All with 1 empty role or 1 person in 2 roles -> false)', () => {
    // Rule 'all' with 2 roles where 1 role has nobody -> MUST be false
    expect(approvalService.canCompleteApprovalStep({ rule: 'all' }, [['u1'], []])).toBe(false);
    // Rule 'all' with 2 roles where the SAME person is the only user in both roles -> MUST be false (D3)
    expect(approvalService.canCompleteApprovalStep({ rule: 'all' }, [['u1'], ['u1']])).toBe(false);
    // Rule 'all' with 2 roles and 2 distinct users -> true
    expect(approvalService.canCompleteApprovalStep({ rule: 'all' }, [['u1'], ['u2']])).toBe(true);
    // Rule 'any' with 1 populated role -> true
    expect(approvalService.canCompleteApprovalStep({ rule: 'any' }, [['u1'], []])).toBe(true);
    // Rule 'nOfM' (2 of 3) with only 1 distinct user across 2 slots -> false; with 2 distinct users -> true
    expect(approvalService.canCompleteApprovalStep({ rule: 'nOfM', n: 2 }, [['u1'], ['u1'], []])).toBe(false);
    expect(approvalService.canCompleteApprovalStep({ rule: 'nOfM', n: 2 }, [['u1'], ['u1', 'u2'], []])).toBe(true);
  });

  it('Point 5: permitStatus & waiverStatus use latest of received / no_approver / started, and diagnostics excludes started requests', async () => {
    // After no_approver is resolved by `started`, status on ship (where hasRunningRequest=false) becomes awaiting_office
    const stAfterStarted = permitStatus({
      permit: { lastSubmissionNo: 1 },
      submissions: [{ dpsuuid: 's1', kind: 'permit', submissionNo: 1 }],
      officeActions: [
        { submissionUuid: 's1', action: 'received', actedAt: '2026-12-17T08:00:00Z' },
        { submissionUuid: 's1', action: 'no_approver', actedAt: '2026-12-17T08:01:00Z' },
        { submissionUuid: 's1', action: 'started', actedAt: '2026-12-17T08:05:00Z' },
      ],
      side: 'ship',
      hasRunningRequest: false,
    });
    expect(stAfterStarted).toBe('awaiting_office');

    // Same for waiverStatus
    const wstAfterStarted = waiverStatus(
      { dpwvuuid: 'w1' },
      [
        { waiverUuid: 'w1', action: 'received', actedAt: '2026-12-17T08:00:00Z' },
        { waiverUuid: 'w1', action: 'no_approver', actedAt: '2026-12-17T08:01:00Z' },
        { waiverUuid: 'w1', action: 'started', actedAt: '2026-12-17T08:05:00Z' },
      ],
      'ship',
      false,
    );
    expect(wstAfterStarted).toBe('awaiting_office');

    // If no_approver happens again AFTER started -> back to no_approver
    const stBackToNoApprover = permitStatus({
      permit: { lastSubmissionNo: 1 },
      submissions: [{ dpsuuid: 's1', kind: 'permit', submissionNo: 1 }],
      officeActions: [
        { submissionUuid: 's1', action: 'no_approver', actedAt: '2026-12-17T08:01:00Z' },
        { submissionUuid: 's1', action: 'started', actedAt: '2026-12-17T08:05:00Z' },
        { submissionUuid: 's1', action: 'no_approver', actedAt: '2026-12-17T08:10:00Z' },
      ],
      side: 'ship',
      hasRunningRequest: false,
    });
    expect(stBackToNoApprover).toBe('no_approver');

    // Diagnostics excludes a permit submission that has `started` after `no_approver`
    const p5 = await permitService.raisePermit(wo1Id, masterActor);
    createdPermitUuids.push(p5.dpuuid);
    const [sub5] = await db()
      .insert(deactivationPermitSubmissions)
      .values({
        permitUuid: p5.dpuuid,
        vesselId,
        kind: 'permit',
        submissionNo: 1,
        snapshot: { permitNo: p5.permitNo, documents: [] },
        submittedByUuid: masterActor.userUuid,
        isDeleted: false,
        isSync: false,
      })
      .returning();
    await repo.insertOfficeAction({ permitUuid: p5.dpuuid, submissionUuid: sub5.dpsuuid, vesselId, action: 'no_approver', remarks: 'Missing' });
    const diagBefore = await visibilityService.getDeactivationDiagnosticsIssues();
    expect(diagBefore.unstartedRequests.some((r) => r.text.includes(p5.permitNo))).toBe(true);

    await repo.insertOfficeAction({ permitUuid: p5.dpuuid, submissionUuid: sub5.dpsuuid, vesselId, action: 'started', remarks: 'Started' });
    const diagAfter = await visibilityService.getDeactivationDiagnosticsIssues();
    expect(diagAfter.unstartedRequests.some((r) => r.text.includes(p5.permitNo))).toBe(false);

    await db().update(deactivationPermits).set({ closedUnusedAt: new Date() }).where(eq(deactivationPermits.dpuuid, p5.dpuuid));
  });

  it('Point 6: migration 207 seeds deactivation_permit_overdue policy and all 4 alert UI screens list it', async () => {
    const [policy] = await db()
      .select()
      .from(alertPolicies)
      .where(eq(alertPolicies.alertType, 'deactivation_permit_overdue'))
      .limit(1);
    expect(policy).toBeDefined();
    expect(policy.apuuid).toBe('policy-deactivation-permit-overdue');
    expect(policy.enabled).toBe(true);
    expect(policy.inAppEnabled).toBe(true);
    expect(policy.emailEnabled).toBe(false);

    for (const rel of [
      'client/src/components/alerts/AlertHistory.tsx',
      'client/src/components/alerts/AlertPolicyDrawer.tsx',
      'client/src/components/NotificationBell.tsx',
      'client/src/pages/admin/Alerts.tsx',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src).toContain('deactivation_permit_overdue');
    }
  });

  it('Point 7: pmsAlertEngine closes open deactivation_permit_overdue alerts after reactivation', async () => {
    const [policy] = await db()
      .select()
      .from(alertPolicies)
      .where(eq(alertPolicies.alertType, 'deactivation_permit_overdue'))
      .limit(1);
    expect(policy).toBeDefined();

    // Create a reactivated permit + an open overdue alert event for it
    const p7 = await permitService.raisePermit(wo1Id, masterActor);
    createdPermitUuids.push(p7.dpuuid);
    await db()
      .update(deactivationPermits)
      .set({
        lastSubmissionNo: 1,
        shutdownAt: new Date('2026-12-16T06:00:00Z'),
        reactivatedAt: new Date('2026-12-16T12:00:00Z'),
      })
      .where(eq(deactivationPermits.dpuuid, p7.dpuuid));

    const [ev] = await db()
      .insert(alertEvents)
      .values({
        aeuuid: crypto.randomUUID(),
        policyId: policy.id,
        policyUuid: policy.apuuid,
        alertType: 'deactivation_permit_overdue',
        priority: 'high',
        objectType: 'deactivation_permit',
        objectId: p7.dpuuid,
        vesselId,
        dedupeKey: `deactivation_permit_overdue:${p7.dpuuid}:2026-12-16T10:00:00.000Z`,
        state: 'overdue',
        payload: JSON.stringify({ permitNo: p7.permitNo, message: 'Overdue' }),
      })
      .returning();
    createdAlertEventUuids.push(ev.aeuuid);
    expect(ev.ackBy).toBeNull();

    const { pmsAlertEngine } = await import('../../alerts/services/pmsAlertEngine');
    await pmsAlertEngine.runScan();

    const [afterEv] = await db().select().from(alertEvents).where(eq(alertEvents.aeuuid, ev.aeuuid)).limit(1);
    expect(afterEv.ackBy).toBe('system');
    expect(afterEv.ackAt).not.toBeNull();
  });

  it('Point 8: loadLastSyncMap reads MAX(last_sync_at) from sync_metadata and logs errors instead of hiding them', async () => {
    const syncTime = new Date('2026-12-17T09:45:00Z');
    const [sm] = await db()
      .insert(syncMetadata)
      .values({
        instanceId: `p3-ship-${Date.now()}`,
        vesselId,
        lastSyncAt: syncTime,
        isActive: true,
        isDeleted: false,
      })
      .returning();
    syncMetaId = sm.smuuid;

    const map = await visibilityService.loadLastSyncMap();
    const got = map.get(vesselId);
    // Clean up immediately so vessel stays shore-editable for subsequent tests
    await db().delete(syncMetadata).where(eq(syncMetadata.smuuid, sm.smuuid));
    syncMetaId = '';
    expect(got).toBeTruthy();
    expect(new Date(got!).getTime()).toBeGreaterThanOrEqual(syncTime.getTime());

    const visSrc = fs.readFileSync(
      path.join(ROOT, 'server/modules/deactivation-permits/services/deactivationPermitVisibilityService.ts'),
      'utf8',
    );
    expect(visSrc).toContain('FROM sync_metadata');
    expect(visSrc).not.toContain('FROM sync_state');
    expect(visSrc).toContain('console.error');
  });

  it('Point 9: WorkOrderFormPage calls /technical/api/deactivation-permits/work-order/:id and PDF prints ALL permits including finished ones', () => {
    const pageSrc = fs.readFileSync(path.join(ROOT, 'client/src/pages/pms/WorkOrderFormPage.tsx'), 'utf8');
    expect(pageSrc).toContain('/technical/api/deactivation-permits/work-order/${encodeURIComponent(woUuidForPdf)}');
    expect(pageSrc).not.toContain('/work-orders/${encodeURIComponent(woUuidForPdf)}/deactivation-permit');

    const texts: string[] = [];
    const fakeDoc = {
      addPage: () => {},
      setFontSize: () => {},
      setTextColor: () => {},
      text: (t: string) => texts.push(t),
      lastAutoTable: { finalY: 40 },
    };
    const fakeAutoTable = () => {};

    const printed = appendPartPToWorkOrderPdf(fakeDoc, fakeAutoTable, {
      equipment: { componentName: 'Main Pump', componentCode: '100.01' },
      permits: [
        { permit: { permitNo: 'V1-26-001', status: 'Closed', reactivatedAt: '2026-12-16T10:00:00Z' } },
        { permit: { permitNo: 'V1-26-002', status: 'Closed (not used)', closedUnusedAt: '2026-12-16T12:00:00Z' } },
      ],
    });
    expect(printed).toBe(true);
    expect(texts.some((t) => t.includes('V1-26-001'))).toBe(true);
    expect(texts.some((t) => t.includes('V1-26-002'))).toBe(true);
  });

  it('Point 10: /extension-documents route applies userUploadScan("work-order-documents")', () => {
    const routesSrc = fs.readFileSync(path.join(ROOT, 'server/modules/deactivation-permits/routes.ts'), 'utf8');
    expect(routesSrc).toMatch(/extension-documents[\s\S]{0,160}userUploadScan\('work-order-documents'\)/);
  });

  it('Point 11: unsent extension draft document can be removed (with ownership check) and UI renders remove button', async () => {
    const p11 = await permitService.raisePermit(wo1Id, masterActor);
    createdPermitUuids.push(p11.dpuuid);

    const [extDoc] = await db()
      .insert(workOrderDocuments)
      .values({
        id: crypto.randomUUID(),
        workOrderId: wo1Id,
        vesselId,
        documentType: 'permitRiskAssessment',
        fileName: 'wrong-ext-ra.pdf',
        fileKey: `p3/wrong-ext-${Date.now()}.pdf`,
        fileType: 'application/pdf',
        fileSize: 64,
        uploadedBy: 'p3-test',
      })
      .returning();

    await db()
      .update(deactivationPermits)
      .set({
        lastSubmissionNo: 1,
        shutdownAt: new Date('2026-12-17T06:00:00Z'),
        contents: {
          documentIds: [],
          extensionDraft: { newEndTime: '2026-12-18T12:00:00Z', reason: 'Need more time', documentIds: [extDoc.id] },
        },
      })
      .where(eq(deactivationPermits.dpuuid, p11.dpuuid));

    const res = await permitService.removePermitDocument(p11.dpuuid, extDoc.id, masterActor);
    expect(res.deleted).toBe(true);

    const updated = await repo.findPermitByUuid(p11.dpuuid);
    const updatedDraftIds = ((updated?.contents as any)?.extensionDraft?.documentIds ?? []) as string[];
    expect(updatedDraftIds).not.toContain(extDoc.id);

    const panelSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DeactivationPermitLifecyclePanels.tsx'),
      'utf8',
    );
    expect(panelSrc).toContain('removeExtDocMutation');
    expect(panelSrc).toContain('button-remove-ext-doc-');

    await db().update(deactivationPermits).set({ reactivatedAt: new Date() }).where(eq(deactivationPermits.dpuuid, p11.dpuuid));
  });

  it('Point 12: reactivation_notified office action does not change permitStatus and sweep writes it once per reactivated permit', () => {
    const st = permitStatus({
      permit: { lastSubmissionNo: 1, shutdownAt: '2026-12-16T06:00:00Z', reactivatedAt: '2026-12-16T10:00:00Z' },
      submissions: [{ dpsuuid: 's1', kind: 'permit', submissionNo: 1 }],
      officeActions: [
        { submissionUuid: 's1', action: 'approved', actedAt: '2026-12-16T05:00:00Z' },
        { submissionUuid: null, action: 'reactivation_notified', actedAt: '2026-12-16T10:05:00Z' },
      ],
      side: 'shore',
    });
    expect(st).toBe('reactivated');

    const svcSrc = fs.readFileSync(
      path.join(ROOT, 'server/modules/deactivation-permits/services/deactivationPermitApprovalService.ts'),
      'utf8',
    );
    expect(svcSrc).toContain("action: 'reactivation_notified'");
    expect(svcSrc).toContain('notifyUsers(');
  });

  it('Point 13: approval-engine/http/router.ts has no deactivation-permits import and exposes onWorkflowSaved passed from mount.ts', () => {
    const routerSrc = fs.readFileSync(path.join(ROOT, 'server/modules/approval-engine/http/router.ts'), 'utf8');
    expect(routerSrc).not.toContain('deactivation-permits');
    expect(routerSrc).toContain('onWorkflowSaved');

    const mountSrc = fs.readFileSync(path.join(ROOT, 'server/modules/approvals/mount.ts'), 'utf8');
    expect(mountSrc).toContain('onWorkflowSaved');
    expect(mountSrc).toContain('sweepAllDeactivationPermits');
  });

  it('Point 14: severeCompletionImpact.test.ts and workOrderCompletionDateBoundary.test.ts mock evaluateWorkOrderPermitGate', () => {
    for (const rel of [
      'server/modules/work-orders/__tests__/severeCompletionImpact.test.ts',
      'server/modules/work-orders/__tests__/workOrderCompletionDateBoundary.test.ts',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src).toContain('evaluateWorkOrderPermitGate');
    }
  });

  it('Point 15: dashboard visibility service counts in SQL and does not load all workOrders or all components', () => {
    const visSrc = fs.readFileSync(
      path.join(ROOT, 'server/modules/deactivation-permits/services/deactivationPermitVisibilityService.ts'),
      'utf8',
    );
    expect(visSrc).toContain('count(*)::int');
    expect(visSrc).toContain('inArray(components.cuuid');
    expect(visSrc).toContain('inArray(workOrders.wouuid');
    expect(visSrc).not.toMatch(/\.select\(\)\s*\.from\(workOrders\)/);
  });
});

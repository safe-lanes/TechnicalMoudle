import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { evaluateDeactivationPermitOverdue } from '../../alerts/evaluators/deactivationPermitEvaluators';
import { appendPartPToWorkOrderPdf } from '../../../../client/src/lib/deactivationPermitPdf';
import { resolvePostgres } from '../../../postgresClient';
import {
  components,
  deactivationPermitOfficeActions,
  deactivationPermits,
  deactivationPermitSubmissions,
  deactivationPermitWaivers,
  deactivationPermitWorkOrders,
  vessels,
  workOrders,
} from '@shared/schema';
import * as settingsService from '../services/deactivationPermitSettingsService';
import * as visibilityService from '../services/deactivationPermitVisibilityService';

describe('Step F — Overdue deactivation alert (Section 10)', () => {
  const fakePolicy = { priority: 'high' } as any;
  const now = new Date('2026-12-17T12:00:00Z');
  const pastEnd = new Date('2026-12-17T10:00:00Z');
  const futureEnd = new Date('2026-12-17T18:00:00Z');
  const shutdown = new Date('2026-12-17T06:00:00Z');

  it('fires ONCE per permit and end time, uses distinct vessel vs office text, does not fire while extension waits, and closes after reactivation or approved extension', () => {
    const existing = new Set<string>();
    const baseCandidate = {
      permitUuid: 'dp-1',
      permitNo: 'V1-26-001',
      vesselId: 'v-1',
      vesselName: 'MV Alpha',
      equipmentName: 'Main Engine Pump',
      shutdownAt: shutdown,
      reactivatedAt: null,
      approvedEndTime: pastEnd,
      hasWaitingExtension: false,
      lastSyncAt: '2026-12-17T09:50:00Z',
    };

    // 1. Vessel text
    const shipRun = evaluateDeactivationPermitOverdue([baseCandidate], fakePolicy, existing, { isShip: true, now });
    expect(shipRun.alerts).toHaveLength(1);
    expect(shipRun.alerts[0].payload.message).toBe(
      'Approved time has ended. Report reactivation or request an extension.',
    );

    // 2. Dedupe: second run with same end time fires 0 alerts
    existing.add(shipRun.alerts[0].dedupeKey);
    const secondRun = evaluateDeactivationPermitOverdue([baseCandidate], fakePolicy, existing, { isShip: true, now });
    expect(secondRun.alerts).toHaveLength(0);

    // 3. Office text NEVER claims overdue as a fact and includes Last sync
    const officeRun = evaluateDeactivationPermitOverdue([baseCandidate], fakePolicy, new Set(), { isShip: false, now });
    expect(officeRun.alerts).toHaveLength(1);
    const officeMsg = String(officeRun.alerts[0].payload.message);
    expect(officeMsg).toContain('No reactivation received yet. Last sync:');
    expect(officeMsg.toLowerCase()).not.toContain('overdue');

    // 4. Does NOT fire while an extension is waiting
    const waitingExtRun = evaluateDeactivationPermitOverdue(
      [{ ...baseCandidate, hasWaitingExtension: true }],
      fakePolicy,
      new Set(),
      { isShip: true, now },
    );
    expect(waitingExtRun.alerts).toHaveLength(0);

    // 5. Closes by itself after reactivation OR after approved extension moves end time into the future
    const afterReactivation = evaluateDeactivationPermitOverdue(
      [{ ...baseCandidate, reactivatedAt: new Date('2026-12-17T11:00:00Z') }],
      fakePolicy,
      new Set(),
      { isShip: true, now },
    );
    expect(afterReactivation.alerts).toHaveLength(0);
    expect(afterReactivation.resolvedPermitUuids).toContain('dp-1');

    const afterExtApproved = evaluateDeactivationPermitOverdue(
      [{ ...baseCandidate, approvedEndTime: futureEnd }],
      fakePolicy,
      new Set(),
      { isShip: true, now },
    );
    expect(afterExtApproved.alerts).toHaveLength(0);
    expect(afterExtApproved.resolvedPermitUuids).toContain('dp-1');
  });
});

describe('Step F — Work Order PDF Part P (Section 10)', () => {
  it('leaves a Work Order without a permit or waiver 100% unchanged', () => {
    let pagesAdded = 0;
    const mockDoc = {
      addPage: () => { pagesAdded++; },
      setFontSize: () => {},
      setTextColor: () => {},
      text: () => {},
    };
    const mockAutoTable = () => {};

    expect(appendPartPToWorkOrderPdf(mockDoc, mockAutoTable, null)).toBe(false);
    expect(appendPartPToWorkOrderPdf(mockDoc, mockAutoTable, { permit: null, waiver: null, waiverHistory: [] })).toBe(false);
    expect(pagesAdded).toBe(0);

    // With a permit -> appends Part P page
    const added = appendPartPToWorkOrderPdf(mockDoc, mockAutoTable, {
      permit: { permitNo: 'V1-26-001', status: 'Reactivated' },
      equipment: { componentName: 'Main Engine Pump', componentCode: '601.01' },
      submissions: [],
      officeActions: [],
      extensions: [],
    });
    expect(added).toBe(true);
    expect(pagesAdded).toBe(1);
  });
});

describe('Step F — Dashboard counts for two vessels & vessel isolation (DB integration)', () => {
  const ts = Date.now();
  const v1 = `test-dp-stepf-v1-${ts}`;
  const v2 = `test-dp-stepf-v2-${ts}`;
  const c1 = `test-dp-stepf-c1-${ts}`;
  const c2 = `test-dp-stepf-c2-${ts}`;
  const wo1 = `test-dp-stepf-wo1-${ts}`;
  const wo2 = `test-dp-stepf-wo2-${ts}`;
  let orig = { enabled: false, thresholdEnabled: false, thresholdHours: null as number | null };

  beforeAll(async () => {
    const pg = await resolvePostgres();
    const cur = await settingsService.getSettings();
    orig = { enabled: cur.enabled, thresholdEnabled: cur.thresholdEnabled, thresholdHours: cur.thresholdHours };
    await settingsService.updateSettings({ enabled: true, thresholdEnabled: cur.thresholdEnabled, thresholdHours: cur.thresholdHours }, 'test-stepf');

    for (const [vid, code, name, cid, ccode, woid] of [
      [v1, `F1${String(ts).slice(-3)}`, `Vessel F1 ${ts}`, c1, `CF1-${ts}`, wo1],
      [v2, `F2${String(ts).slice(-3)}`, `Vessel F2 ${ts}`, c2, `CF2-${ts}`, wo2],
    ]) {
      await pg.db.insert(vessels).values({ id: vid, vuuid: vid, code, vCode: code, name } as any);
      await pg.db.insert(components).values({ id: cid, cuuid: cid, vesselId: vid, componentCode: ccode, name: 'Critical Pump', critical: true } as any);
      await pg.db.insert(workOrders).values({
        id: woid,
        wouuid: woid,
        vesselId: vid,
        workOrderNo: `WO-${code}`,
        jobTitle: 'Unplanned Critical Repair',
        component: 'Critical Pump',
        componentCode: ccode,
        assignedTo: 'Chief Engineer',
        status: 'Active',
        workOrderType: 'Unplanned',
        takesOutOfService: 'already',
      } as any);
    }

    // Add one waiting waiver on v1 and one approved waiver on v2
    await pg.db.insert(deactivationPermitWaivers).values({
      workOrderId: wo1,
      vesselId: v1,
      reason: 'Waiting waiver v1',
      documents: [],
    });
    const [w2] = await pg.db.insert(deactivationPermitWaivers).values({
      workOrderId: wo2,
      vesselId: v2,
      reason: 'Approved waiver v2',
      documents: [],
    }).returning();
    await pg.db.insert(deactivationPermitOfficeActions).values({
      waiverUuid: w2.dpwvuuid,
      vesselId: v2,
      action: 'approved',
      actorName: 'Tech Supt',
    });
  });

  afterAll(async () => {
    await settingsService.updateSettings(orig, 'test-stepf');
    const pg = await resolvePostgres();
    for (const vid of [v1, v2]) {
      await pg.db.delete(deactivationPermitWorkOrders).where(eq(deactivationPermitWorkOrders.vesselId, vid)).catch(() => {});
      await pg.db.delete(deactivationPermits).where(eq(deactivationPermits.vesselId, vid)).catch(() => {});
      await pg.db.delete(workOrders).where(eq(workOrders.vesselId, vid)).catch(() => {});
      await pg.db.delete(components).where(eq(components.vesselId, vid)).catch(() => {});
      await pg.db.delete(vessels).where(eq(vessels.id, vid)).catch(() => {});
    }
  });

  it('computes accurate counts across vessels and enforces strict vessel isolation for ship users', async () => {
    const officeSummary = await visibilityService.getDeactivationDashboardSummary({
      userUuid: 'u-office',
      name: 'Office',
      position: 'Superintendent',
      role: 'Office',
      userType: 'Office',
    });
    expect(officeSummary.enabled).toBe(true);
    expect(officeSummary.counts.alreadyOutOfServiceUnplannedCritical).toBeGreaterThanOrEqual(2);
    expect(officeSummary.counts.waiversApproved).toBeGreaterThanOrEqual(1);
    expect(officeSummary.counts.waiversWaiting).toBeGreaterThanOrEqual(1);

    // Vessel 1 user sees ONLY Vessel 1 (1 already-OOS, 1 waiting waiver, 0 approved waivers)
    const shipV1 = await visibilityService.getDeactivationDashboardSummary({
      userUuid: 'u-ship1',
      name: 'Master V1',
      position: 'Master',
      role: 'Ship',
      userType: 'Ship',
      vesselId: v1,
    });
    expect(shipV1.counts.alreadyOutOfServiceUnplannedCritical).toBe(1);
    expect(shipV1.counts.waiversWaiting).toBe(1);
    expect(shipV1.counts.waiversApproved).toBe(0);

    // Vessel 2 user sees ONLY Vessel 2 (1 already-OOS, 0 waiting waivers, 1 approved waiver)
    const shipV2 = await visibilityService.getDeactivationDashboardSummary({
      userUuid: 'u-ship2',
      name: 'Master V2',
      position: 'Master',
      role: 'Ship',
      userType: 'Ship',
      vesselId: v2,
    });
    expect(shipV2.counts.alreadyOutOfServiceUnplannedCritical).toBe(1);
    expect(shipV2.counts.waiversWaiting).toBe(0);
    expect(shipV2.counts.waiversApproved).toBe(1);
  });
});

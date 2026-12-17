import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { getPostgresClient, resolvePostgres } from '../../../postgresClient';
import { initStorage } from '../../../storage';
import {
  permitSeriesPrefix,
  highestPermitInSeries,
  formatPermitNumber,
} from '../../../utils/permitNumberSeries';
import * as permitService from '../services/deactivationPermitService';
import * as settingsService from '../services/deactivationPermitSettingsService';
import * as permitRepo from '../repositories/deactivationPermitRepository';
import { deleteDocument } from '../../work-orders/services/woDocumentService';
import { linkWorkOrders } from '../../work-orders/services/workOrderBatchService';

const masterActor: permitService.PermitActor = {
  userUuid: 'test-master-uuid',
  name: 'Capt. Test Master',
  position: 'Master',
  role: 'Vessel',
};

const chiefEngActor: permitService.PermitActor = {
  userUuid: 'test-ce-uuid',
  name: 'Ch. Eng. Test',
  position: 'Chief Engineer',
  role: 'Vessel',
};

function makeFakePdfMulterFile(name = 'ra-test.pdf'): Express.Multer.File {
  const buf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype: 'application/pdf',
    size: buf.length,
    buffer: buf,
    destination: '',
    filename: name,
    path: '',
    stream: null as unknown as NodeJS.ReadableStream,
  };
}

describe('Step B — Section 9: Permit numbering pure helpers', () => {
  it('vessel and office series never clash and fallback avoids vessels.code UUID', () => {
    const shipPrefix = permitSeriesPrefix({ vCode: '0123', id: 1 }, 2026, 'ship');
    const officePrefix = permitSeriesPrefix({ vCode: '0123', id: 1 }, 2026, 'shore');
    expect(shipPrefix).toBe('0123-DP-26-');
    expect(officePrefix).toBe('0123-DP-26-O');

    const used = ['0123-DP-26-0001', '0123-DP-26-0002', '0123-DP-26-O0001'];
    expect(formatPermitNumber(shipPrefix, highestPermitInSeries(used, shipPrefix) + 1)).toBe('0123-DP-26-0003');
    expect(formatPermitNumber(officePrefix, highestPermitInSeries(used, officePrefix) + 1)).toBe('0123-DP-26-O0002');

    // No usable vCode -> fallback D{vessel}-DP-{yy}-...
    const fallbackShip = permitSeriesPrefix({ vCode: null, id: 48 }, 2026, 'ship');
    const fallbackOffice = permitSeriesPrefix({ vCode: 'bad-uuid-with-dashes', id: 48 }, 2026, 'shore');
    expect(fallbackShip).toBe('D048-DP-26-');
    expect(fallbackOffice).toBe('D048-DP-26-O');
  });
});

describe('Step B — Sections 8–14: End-to-end permit lifecycle, triggers, locking, waivers, batching', () => {
  let vesselId = '';
  let critCompCode = '';
  let critCompId = '';
  let origEnabled = false;
  let origSyncMode: string | undefined;
  const createdWoIds: string[] = [];
  const createdPermitIds: string[] = [];
  const createdDocIds: string[] = [];

  beforeAll(async () => {
    await resolvePostgres();
    await initStorage();
    const client = getPostgresClient();

    // Ensure migration 205 is applied and idempotent (run twice!)
    const migPath = path.resolve(process.cwd(), 'migrations/205_deactivation_permits.sql');
    const rawSql = fs.readFileSync(migPath, 'utf8');
    const statements = rawSql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    for (let run = 0; run < 2; run++) {
      for (const stmt of statements) {
        await client.db.execute(sql.raw(stmt));
      }
    }

    // Remember original switch state
    const sRes = await client.db.execute(sql`SELECT deactivation_permit_enabled FROM company_approval_settings LIMIT 1`);
    origEnabled = sRes.rows[0] ? Boolean((sRes.rows[0] as any).deactivation_permit_enabled) : false;

    // Self-contained test vessel + critical component (no ship sync_instances row, so formsAreEditableHere is always true)
    const ts = Date.now();
    vesselId = `test-dp-vessel-${ts}`;
    critCompId = `test-dp-comp-${ts}`;
    critCompCode = `999.001`;
    await client.db.execute(sql`
      INSERT INTO vessels (vuuid, id, name, code, v_code, is_deleted)
      VALUES (${vesselId}, ${vesselId}, ${'Test DP Vessel'}, ${vesselId}, ${'TDP1'}, false)
      ON CONFLICT (vuuid) DO NOTHING
    `);
    await client.db.execute(sql`
      INSERT INTO components (cuuid, id, vessel_id, component_code, name, critical, is_deleted)
      VALUES (${critCompId}, ${critCompId}, ${vesselId}, ${critCompCode}, ${'Critical Test Pump'}, true, false)
      ON CONFLICT (cuuid) DO NOTHING
    `);

    origSyncMode = process.env.SYNC_ROLE;
  }, 30_000);

  afterAll(async () => {
    const client = getPostgresClient();
    for (const dId of createdDocIds) {
      await client.db.execute(sql`DELETE FROM work_order_documents WHERE id = ${dId}`).catch(() => {});
    }
    for (const woId of createdWoIds) {
      await client.db.execute(sql`DELETE FROM deactivation_permit_waivers WHERE work_order_id = ${woId}`).catch(() => {});
      await client.db.execute(sql`DELETE FROM deactivation_permit_work_orders WHERE work_order_id = ${woId}`).catch(() => {});
      await client.db.execute(sql`DELETE FROM work_orders WHERE wouuid = ${woId}`).catch(() => {});
    }
    for (const pId of createdPermitIds) {
      await client.db.execute(sql`DELETE FROM deactivation_permit_work_orders WHERE permit_uuid = ${pId}`).catch(() => {});
      await client.db.execute(sql`DELETE FROM deactivation_permits WHERE dpuuid = ${pId}`).catch(() => {});
    }
    await client.db.execute(sql`DELETE FROM components WHERE cuuid = ${critCompId}`).catch(() => {});
    await client.db.execute(sql`DELETE FROM vessels WHERE vuuid = ${vesselId}`).catch(() => {});
    await client.db.execute(
      sql`UPDATE company_approval_settings SET deactivation_permit_enabled = ${origEnabled}`,
    );
    if (origSyncMode !== undefined) process.env.SYNC_ROLE = origSyncMode;
  });

  async function createTestWo(opts: { jobSetting?: 'yes' | 'no' | 'blank'; department?: string } = {}) {
    const { PostgresStorage } = await import('../../../postgresStorage');
    const storage = new PostgresStorage();
    const ts = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const client = getPostgresClient();
    await client.db.execute(sql`UPDATE company_approval_settings SET deactivation_permit_enabled = true`);
    const wo = await storage.createWorkOrder({
      vesselId,
      workOrderNo: `TEST-DP-B-${ts}`,
      component: 'Critical Test Pump',
      componentCode: critCompCode,
      jobTitle: 'Critical Pump Overhaul',
      workOrderType: 'Planned',
      department: opts.department ?? 'Engine',
      assignedTo: 'Chief Engineer',
      status: 'Active',
    } as any);
    createdWoIds.push(wo.wouuid);
    if (opts.jobSetting) {
      await client.db.execute(
        sql`UPDATE work_orders SET deactivation_permit_config = ${JSON.stringify({ critical: true, jobSetting: opts.jobSetting })}::jsonb WHERE wouuid = ${wo.wouuid}`,
      );
    }
    return wo;
  }

  it('Switch OFF: every permit route is refused', async () => {
    const wo = await createTestWo({ jobSetting: 'yes' });
    const client = getPostgresClient();
    await client.db.execute(sql`UPDATE company_approval_settings SET deactivation_permit_enabled = false`);

    await expect(permitService.getWorkOrderPermitContext(wo.wouuid, masterActor)).rejects.toThrow(/switched off/i);
    await expect(permitService.raisePermit(wo.wouuid, masterActor)).rejects.toThrow(/switched off/i);
    await expect(permitService.requestWaiver(wo.wouuid, { reason: 'Not needed' }, masterActor)).rejects.toThrow(/switched off/i);

    await client.db.execute(sql`UPDATE company_approval_settings SET deactivation_permit_enabled = true`);
  });

  it('Concurrent permit creation gets distinct numbers, and deleting a draft does not reuse its number', async () => {
    const wo1 = await createTestWo({ jobSetting: 'yes' });
    const wo2 = await createTestWo({ jobSetting: 'yes' });

    const [p1, p2] = await Promise.all([
      permitService.raisePermit(wo1.wouuid, masterActor),
      permitService.raisePermit(wo2.wouuid, masterActor),
    ]);
    createdPermitIds.push(p1.dpuuid, p2.dpuuid);

    expect(p1.permitNo).not.toBe(p2.permitNo);

    // Second permit on wo1 while one is open -> refused
    await expect(permitService.raisePermit(wo1.wouuid, masterActor)).rejects.toThrow(/already exists/i);

    // Delete p2 draft -> next permit on wo2 gets a HIGHER number (never reuses p2.permitNo)
    await permitService.deletePermitDraft(p2.dpuuid, masterActor);
    const p3 = await permitService.raisePermit(wo2.wouuid, masterActor);
    createdPermitIds.push(p3.dpuuid);
    expect(p3.permitNo).not.toBe(p2.permitNo);
    expect(p3.permitNo).not.toBe(p1.permitNo);
  }, 20_000);

  it('Full submit lifecycle: validation, Chief Eng refused, "No" warning accepted, concurrent submit once, locked after submit, DB immutability trigger, file delete refused, checklist edit does not alter snapshot, unlink refused after submit', async () => {
    const wo1 = await createTestWo({ jobSetting: 'yes' });
    const wo2 = await createTestWo({ jobSetting: 'no' });
    const wo3 = await createTestWo({ jobSetting: 'no' });

    const permit = await permitService.raisePermit(wo1.wouuid, masterActor);
    createdPermitIds.push(permit.dpuuid);

    // Link wo2 & wo3 in draft -> both see the same permit number; unlink wo3 works in draft
    await permitService.linkWorkOrderToPermit(permit.dpuuid, wo2.wouuid, masterActor);
    await permitService.linkWorkOrderToPermit(permit.dpuuid, wo3.wouuid, masterActor);
    const ctxWo2 = await permitService.getWorkOrderPermitContext(wo2.wouuid, masterActor);
    expect(ctxWo2.permit?.permitNo).toBe(permit.permitNo);

    await permitService.unlinkWorkOrderFromPermit(permit.dpuuid, wo3.wouuid, masterActor);
    // Unlinking origin WO is refused
    await expect(permitService.unlinkWorkOrderFromPermit(permit.dpuuid, wo1.wouuid, masterActor)).rejects.toThrow(/origin/i);

    // Chief Engineer cannot submit
    await expect(permitService.submitPermit(permit.dpuuid, { expectedSubmissionNo: 0 }, chiefEngActor)).rejects.toThrow(/Only the Master/i);

    // Missing mandatory fields & missing RA file -> refused
    await expect(permitService.submitPermit(permit.dpuuid, { expectedSubmissionNo: 0 }, masterActor)).rejects.toThrow(/Risk Assessment/i);

    // Upload RA file
    const raDoc = await permitService.uploadPermitDocument(permit.dpuuid, 'permitRiskAssessment', makeFakePdfMulterFile(), masterActor);
    createdDocIds.push(raDoc.id);

    // Fill draft with To BEFORE From -> refused
    const currentPermit = await permitRepo.findPermitByUuid(permit.dpuuid);
    const checklist = ((currentPermit?.contents as any)?.checklist ?? []).map((c: any, idx: number) => ({
      ...c,
      answer: idx === 0 ? 'no' : 'yes',
    }));

    await permitService.savePermitDraft(
      permit.dpuuid,
      {
        contents: {
          place: 'Fujairah Anchorage',
          vesselLocation: 'in_port',
          checklist,
          reasonForShutdown: 'Overhaul pump seal',
          worstCaseScenario: 'Loss of cooling flow',
          alternativeBackupEquipment: 'Standby Pump #2 running',
          recoveryAndMitigatingActions: 'Immediate switchover to Pump #2',
          requiredSparesAndToolsOnBoard: 'All seals and gaskets on board',
        },
        windowFrom: '2026-09-16T12:00:00.000Z',
        windowTo: '2026-09-16T10:00:00.000Z', // To before From!
      },
      chiefEngActor, // Anyone editing WO can save draft
    );
    await expect(permitService.submitPermit(permit.dpuuid, { expectedSubmissionNo: 0 }, masterActor)).rejects.toThrow(/later than From/i);

    // Fix windowTo > windowFrom
    await permitService.savePermitDraft(
      permit.dpuuid,
      {
        windowFrom: '2026-09-16T10:00:00.000Z',
        windowTo: '2026-09-16T16:00:00.000Z',
      },
      masterActor,
    );

    // Submit TWICE at the same moment -> exactly ONE succeeds, one fails with ConflictError!
    const [r1, r2] = await Promise.allSettled([
      permitService.submitPermit(permit.dpuuid, { expectedSubmissionNo: 0 }, masterActor),
      permitService.submitPermit(permit.dpuuid, { expectedSubmissionNo: 0 }, masterActor),
    ]);
    const fulfilled = [r1, r2].filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    const submitted = fulfilled[0].value;
    expect(submitted.warnings.length).toBe(1); // The one "No" answer returned as warning
    const subUuid = submitted.submission.dpsuuid;
    const sentFirstItemText = (submitted.submission.snapshot as any).contents.checklist[0].itemText;
    const sentFirstItemUuid = (submitted.submission.snapshot as any).contents.checklist[0].itemUuid;
    expect((submitted.submission.snapshot as any).contents.checklist[0].answer).toBe('no');

    // Unlink & Link after submission -> refused with "Available after the next update"
    await expect(permitService.unlinkWorkOrderFromPermit(permit.dpuuid, wo2.wouuid, masterActor)).rejects.toThrow('Available after the next update');
    await expect(permitService.linkWorkOrderToPermit(permit.dpuuid, wo3.wouuid, masterActor)).rejects.toThrow('Available after the next update');

    // Deleting a sent file is refused by the server!
    await expect(deleteDocument(raDoc.id)).rejects.toThrow(/cannot be deleted/i);

    // DB immutability trigger refuses UPDATE and DELETE on deactivation_permit_submissions with "immutable"
    const client = getPostgresClient();
    await expect(
      client.db.execute(sql`UPDATE deactivation_permit_submissions SET kind = 'tampered' WHERE dpsuuid = ${subUuid}`),
    ).rejects.toThrow(/immutable/i);
    await expect(
      client.db.execute(sql`DELETE FROM deactivation_permit_submissions WHERE dpsuuid = ${subUuid}`),
    ).rejects.toThrow(/immutable/i);

    // Editing checklist item in Admin later does NOT change the sent snapshot text!
    try {
      await settingsService.editChecklistItem(sentFirstItemUuid, { itemText: 'Edited Admin Text After Submit' }, 'test-admin');
      const subsAfter = await permitRepo.findSubmissionsForPermit(permit.dpuuid);
      expect((subsAfter[0].snapshot as any).contents.checklist[0].itemText).toBe(sentFirstItemText);
    } finally {
      await settingsService.editChecklistItem(sentFirstItemUuid, { itemText: sentFirstItemText }, 'test-admin');
    }

    // Batching a Work Order with a permit -> refused
    await expect(linkWorkOrders(wo1.wouuid, [wo3.wouuid], 'wo_form', { uuid: 'u1', name: 'Test' })).rejects.toThrow(/deactivation permit/i);

    // Duplicate clean-up: hasAnyPermitOrWaiverForWorkOrder returns true (counts as touched)
    expect(await permitRepo.hasAnyPermitOrWaiverForWorkOrder(wo1.wouuid)).toBe(true);
  }, 30_000);

  it('Waiver rules: refused when no reason, not required, or open permit; succeeds for Master when required', async () => {
    const woNotReq = await createTestWo({ jobSetting: 'no' });
    await expect(permitService.requestWaiver(woNotReq.wouuid, { reason: 'Not needed' }, masterActor)).rejects.toThrow(/only be requested when a deactivation permit is required/i);

    const woReq = await createTestWo({ jobSetting: 'yes' });
    await expect(permitService.requestWaiver(woReq.wouuid, { reason: '   ' }, masterActor)).rejects.toThrow(/Reason is required/i);
    await expect(permitService.requestWaiver(woReq.wouuid, { reason: 'Valid reason' }, chiefEngActor)).rejects.toThrow(/Only the Master/i);

    const waiver = await permitService.requestWaiver(woReq.wouuid, { reason: 'Redundant system online' }, masterActor);
    expect(waiver.dpwvuuid).toBeTruthy();
    expect(waiver.reason).toBe('Redundant system online');

    // Duplicate clean-up: WO with waiver counts as touched
    expect(await permitRepo.hasAnyPermitOrWaiverForWorkOrder(woReq.wouuid)).toBe(true);

    // Open permit blocks waiver on another WO
    const woWithPermit = await createTestWo({ jobSetting: 'yes' });
    const p = await permitService.raisePermit(woWithPermit.wouuid, masterActor);
    createdPermitIds.push(p.dpuuid);
    await expect(permitService.requestWaiver(woWithPermit.wouuid, { reason: 'Try waiver' }, masterActor)).rejects.toThrow(/open deactivation permit exists/i);
  }, 20_000);
});

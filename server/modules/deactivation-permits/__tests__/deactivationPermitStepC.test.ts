import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { getPostgresClient, resolvePostgres } from '../../../postgresClient';
import { initStorage } from '../../../storage';
import { calculatePermitStatus, calculateWaiverStatus } from '@shared/deactivationPermit';
import * as permitService from '../services/deactivationPermitService';
import * as permitRepo from '../repositories/deactivationPermitRepository';
import { isPermitDocumentType } from '../../work-orders/services/woDocumentService';
import { updateWorkOrder } from '../../work-orders/services/workOrderService';

const masterActor: permitService.PermitActor = {
  userUuid: 'test-master-c',
  name: 'Capt. Step C',
  position: 'Master',
  role: 'Vessel',
};

function makeFakePdfMulterFile(name = 'ra-c.pdf'): Express.Multer.File {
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

describe('Step C — Corrections 1 to 14', () => {
  let vesselId = '';
  let critCompId = '';
  const critCompCode = '998.001';
  let origEnabled = false;
  const createdWoIds: string[] = [];
  const createdPermitIds: string[] = [];
  const createdDocIds: string[] = [];

  beforeAll(async () => {
    await resolvePostgres();
    await initStorage();
    const client = getPostgresClient();
    const sRes = await client.db.execute(sql`SELECT deactivation_permit_enabled FROM company_approval_settings LIMIT 1`);
    origEnabled = sRes.rows[0] ? Boolean((sRes.rows[0] as any).deactivation_permit_enabled) : false;

    const ts = Date.now();
    vesselId = `test-dpc-vessel-${ts}`;
    critCompId = `test-dpc-comp-${ts}`;
    await client.db.execute(sql`
      INSERT INTO vessels (vuuid, id, name, code, v_code, is_deleted)
      VALUES (${vesselId}, ${vesselId}, ${'Test Step C Vessel'}, ${vesselId}, ${'TDPC'}, false)
      ON CONFLICT (vuuid) DO NOTHING
    `);
    await client.db.execute(sql`
      INSERT INTO components (cuuid, id, vessel_id, component_code, name, critical, is_deleted)
      VALUES (${critCompId}, ${critCompId}, ${vesselId}, ${critCompCode}, ${'Critical Step C Pump'}, true, false)
      ON CONFLICT (cuuid) DO NOTHING
    `);
    await client.db.execute(sql`UPDATE company_approval_settings SET deactivation_permit_enabled = true`);
  }, 20_000);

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
  });

  async function createWo(opts: { workOrderType?: 'Planned' | 'Unplanned'; jobSetting?: 'yes' | 'no' | 'blank' } = {}) {
    const { PostgresStorage } = await import('../../../postgresStorage');
    const storage = new PostgresStorage();
    const ts = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const wo = await storage.createWorkOrder({
      vesselId,
      workOrderNo: `TEST-DPC-${ts}`,
      component: 'Critical Step C Pump',
      componentCode: critCompCode,
      jobTitle: 'Step C Test Job',
      workOrderType: opts.workOrderType ?? 'Planned',
      department: 'Engine',
      assignedTo: 'Chief Engineer',
      status: 'Active',
    } as any);
    createdWoIds.push(wo.wouuid);
    if (opts.jobSetting) {
      const client = getPostgresClient();
      await client.db.execute(
        sql`UPDATE work_orders SET deactivation_permit_config = ${JSON.stringify({ critical: true, jobSetting: opts.jobSetting })}::jsonb WHERE wouuid = ${wo.wouuid}`,
      );
    }
    return wo;
  }

  it('#1, #6, #7, #10: static route & client checks (DocumentPreviewModal URL, virus scan middleware, permit types refused on WO upload, permit query invalidation)', () => {
    const partP = fs.readFileSync(path.resolve(process.cwd(), 'client/src/components/DeactivationPermitSection.tsx'), 'utf8');
    expect(partP).toContain('/technical/api/work-order-documents/');
    expect(partP).not.toContain('/technical/api/work-orders/documents/');
    expect(partP).toContain('DocumentPreviewModal');

    const routes = fs.readFileSync(path.resolve(process.cwd(), 'server/modules/deactivation-permits/routes.ts'), 'utf8');
    expect(routes.match(/userUploadScan\('work-order-documents'\)/g)?.length).toBe(3);

    const woDocCtrl = fs.readFileSync(path.resolve(process.cwd(), 'server/modules/work-orders/controllers/woDocumentController.ts'), 'utf8');
    expect(woDocCtrl).toContain('isPermitDocumentType');
    expect(isPermitDocumentType('permitRiskAssessment')).toBe(true);
    expect(isPermitDocumentType('permitEmailEvidence')).toBe(true);
    expect(isPermitDocumentType('permitWaiverDocument')).toBe(true);
    expect(isPermitDocumentType('riskAssessment')).toBe(false);

    const oos = fs.readFileSync(path.resolve(process.cwd(), 'client/src/components/WorkOrderOutOfServiceQuestion.tsx'), 'utf8');
    expect(oos).toContain('/technical/api/deactivation-permits/work-order');
  });

  it('#2: status uses office action received, never is_sync', () => {
    expect(calculatePermitStatus({ lastSubmissionNo: 1 }, { isShip: true, hasReceivedAction: false })).toBe('Sent, waiting to sync');
    expect(calculatePermitStatus({ lastSubmissionNo: 1 }, { isShip: true, hasReceivedAction: true })).toBe('Waiting for office approval');
    expect(calculateWaiverStatus({ isShip: true, hasReceivedAction: false })).toBe('Sent, waiting to sync');
    expect(calculateWaiverStatus({ isShip: true, hasReceivedAction: true })).toBe('Waiting for office approval');
  });

  it('#3: new permit does NOT inherit risk assessment from a deleted permit on the same Work Order', async () => {
    const wo = await createWo({ jobSetting: 'yes' });
    const p1 = await permitService.raisePermit(wo.wouuid, masterActor);
    createdPermitIds.push(p1.dpuuid);

    const ra1 = await permitService.uploadPermitDocument(p1.dpuuid, 'permitRiskAssessment', makeFakePdfMulterFile('old-ra.pdf'), masterActor);
    createdDocIds.push(ra1.id);

    await permitService.deletePermitDraft(p1.dpuuid, masterActor);

    const p2 = await permitService.raisePermit(wo.wouuid, masterActor);
    createdPermitIds.push(p2.dpuuid);

    const ctx2 = await permitService.getWorkOrderPermitContext(wo.wouuid, masterActor);
    expect(ctx2.documents.length).toBe(0);
    expect((p2.contents as any).documentIds).toEqual([]);
  }, 15_000);

  it('#4: server ignores invented checklist lines & unknown keys and enforces authoritative checklist', async () => {
    const wo = await createWo({ jobSetting: 'yes' });
    const p = await permitService.raisePermit(wo.wouuid, masterActor);
    createdPermitIds.push(p.dpuuid);

    const saved = await permitService.savePermitDraft(
      p.dpuuid,
      {
        contents: {
          place: 'Singapore',
          inventedSecretField: 'should-be-dropped',
          documentIds: ['forged-doc-id'],
          checklist: [{ itemUuid: 'invented-uuid', itemText: 'Fake Item', answer: 'yes' }],
        },
      },
      masterActor,
    );
    const savedContents = saved.contents as Record<string, any>;
    expect(savedContents.inventedSecretField).toBeUndefined();
    expect(savedContents.documentIds).toEqual([]);
    expect(savedContents.checklist.length).toBe(15);
    expect(savedContents.checklist.some((c: any) => c.itemUuid === 'invented-uuid')).toBe(false);
    expect(savedContents.checklist.every((c: any) => c.answer === null)).toBe(true);
  }, 15_000);

  it('#5: three concurrent Raise requests on the same Work Order create strictly ONE permit', async () => {
    const wo = await createWo({ jobSetting: 'yes' });
    const results = await Promise.allSettled([
      permitService.raisePermit(wo.wouuid, masterActor),
      permitService.raisePermit(wo.wouuid, masterActor),
      permitService.raisePermit(wo.wouuid, masterActor),
    ]);
    const ok = results.filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    const fail = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    for (const r of ok) createdPermitIds.push(r.value.dpuuid);
    expect(ok.length).toBe(1);
    expect(fail.length).toBe(2);
  }, 15_000);

  it('#8: vessel user from another vessel is refused on permit routes', async () => {
    const wo = await createWo({ jobSetting: 'yes' });
    const otherVesselActor: permitService.PermitActor = {
      userUuid: 'other-ship-user',
      name: 'Other Master',
      position: 'Master',
      role: 'Vessel',
      userType: 'Ship',
      vesselId: 'some-other-vessel-id',
    };
    await expect(permitService.getWorkOrderPermitContext(wo.wouuid, otherVesselActor)).rejects.toThrow(/another vessel/i);
    await expect(permitService.raisePermit(wo.wouuid, otherVesselActor)).rejects.toThrow(/another vessel/i);
  });

  it('#11: direct updateWorkOrder cannot override criticality of an Unplanned Work Order', async () => {
    const wo = await createWo({ workOrderType: 'Unplanned' });
    const res = await updateWorkOrder(wo.wouuid, { criticality: 'No' });
    const row = (res as any).workOrder ?? res;
    expect(row.criticality).toBe('Yes');
  });

  it('#12: Fleet Job import rejects an invalid Deactivation Permit Required value as a row error', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'server/modules/bulk-upload/services/validationService.ts'), 'utf8');
    // Both jobs and fleet-jobs branches now validate Deactivation Permit Required
    const matches = src.match(/Deactivation Permit Required must be "Yes", "No", or empty/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it('#13: submitPermit refuses when a linked Work Order has already been submitted or completed', async () => {
    const wo1 = await createWo({ jobSetting: 'yes' });
    const wo2 = await createWo({ jobSetting: 'no' });
    const p = await permitService.raisePermit(wo1.wouuid, masterActor);
    createdPermitIds.push(p.dpuuid);

    await permitService.linkWorkOrderToPermit(p.dpuuid, wo2.wouuid, masterActor);
    const ra = await permitService.uploadPermitDocument(p.dpuuid, 'permitRiskAssessment', makeFakePdfMulterFile('ra13.pdf'), masterActor);
    createdDocIds.push(ra.id);

    const fresh = await permitRepo.findPermitByUuid(p.dpuuid);
    const checklist = ((fresh?.contents as any)?.checklist ?? []).map((c: any) => ({ itemUuid: c.itemUuid, answer: 'yes' }));
    await permitService.savePermitDraft(
      p.dpuuid,
      {
        contents: {
          vesselLocation: 'in_port',
          checklist,
          reasonForShutdown: 'Test',
          worstCaseScenario: 'Test',
          alternativeBackupEquipment: 'Test',
          recoveryAndMitigatingActions: 'Test',
          requiredSparesAndToolsOnBoard: 'Test',
        },
        windowFrom: '2026-09-16T10:00:00.000Z',
        windowTo: '2026-09-16T14:00:00.000Z',
      },
      masterActor,
    );

    // Mark linked wo2 as Completed
    const client = getPostgresClient();
    await client.db.execute(sql`UPDATE work_orders SET status = 'Completed' WHERE wouuid = ${wo2.wouuid}`);

    await expect(permitService.submitPermit(p.dpuuid, { expectedSubmissionNo: 0 }, masterActor)).rejects.toThrow(/already Completed/i);
  }, 15_000);
});

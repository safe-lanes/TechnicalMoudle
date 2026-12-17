import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  permitRequirement,
  parseJobDeactivationPermitRequired,
  isWorkOrderSubmittedForPermitQuestions,
  type DeactivationPermitConfig,
} from '@shared/deactivationPermit';
import { getPostgresClient, resolvePostgres } from '../../../postgresClient';
import { sql } from 'drizzle-orm';

describe('Step A — Section 2: permitRequirement pure rule (all 11 rows)', () => {
  const critYes: DeactivationPermitConfig = { critical: true, jobSetting: 'yes' };
  const critNo: DeactivationPermitConfig = { critical: true, jobSetting: 'no' };
  const critBlank: DeactivationPermitConfig = { critical: true, jobSetting: 'blank' };
  const nonCritYes: DeactivationPermitConfig = { critical: false, jobSetting: 'yes' };

  const thresholdOff = { enabled: false, hours: null };
  const threshold2h = { enabled: true, hours: 2 };

  it('Row 1: config is null -> not_required', () => {
    expect(permitRequirement({ deactivationPermitConfig: null, workOrderType: 'Planned', takesOutOfService: null, estimatedOutOfServiceHours: null }, thresholdOff)).toBe('not_required');
  });

  it('Row 2: config critical: false -> never', () => {
    expect(permitRequirement({ deactivationPermitConfig: nonCritYes, workOrderType: 'Planned', takesOutOfService: null, estimatedOutOfServiceHours: null }, thresholdOff)).toBe('never');
  });

  it('Row 3: Planned, jobSetting yes -> required', () => {
    expect(permitRequirement({ deactivationPermitConfig: critYes, workOrderType: 'Planned', takesOutOfService: null, estimatedOutOfServiceHours: null }, threshold2h)).toBe('required');
  });

  it('Row 4: Planned, jobSetting no -> not_required', () => {
    expect(permitRequirement({ deactivationPermitConfig: critNo, workOrderType: 'Planned', takesOutOfService: null, estimatedOutOfServiceHours: null }, thresholdOff)).toBe('not_required');
  });

  it('Row 5: Planned with blank, or Unplanned, not answered yet -> ask_crew', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: null, estimatedOutOfServiceHours: null }, thresholdOff)).toBe('ask_crew');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: null, estimatedOutOfServiceHours: null }, thresholdOff)).toBe('ask_crew');
  });

  it('Row 6: same, answer no -> not_required', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: 'no', estimatedOutOfServiceHours: null }, thresholdOff)).toBe('not_required');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: 'no', estimatedOutOfServiceHours: null }, threshold2h)).toBe('not_required');
  });

  it('Row 7: same, answer already -> never', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: 'already', estimatedOutOfServiceHours: null }, thresholdOff)).toBe('never');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: 'already', estimatedOutOfServiceHours: null }, threshold2h)).toBe('never');
  });

  it('Row 8: same, answer yes, threshold off -> required', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: 'yes', estimatedOutOfServiceHours: null }, thresholdOff)).toBe('required');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: 'yes', estimatedOutOfServiceHours: null }, thresholdOff)).toBe('required');
  });

  it('Row 9: same, answer yes, threshold on, hours missing -> ask_crew', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: 'yes', estimatedOutOfServiceHours: null }, threshold2h)).toBe('ask_crew');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: 'yes', estimatedOutOfServiceHours: '' }, threshold2h)).toBe('ask_crew');
  });

  it('Row 10: same, answer yes, threshold on, hours greater than threshold -> required', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: 'yes', estimatedOutOfServiceHours: 2.5 }, threshold2h)).toBe('required');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: 'yes', estimatedOutOfServiceHours: '4' }, threshold2h)).toBe('required');
  });

  it('Row 11: same, answer yes, threshold on, hours equal or less -> not_required', () => {
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Planned', takesOutOfService: 'yes', estimatedOutOfServiceHours: 2 }, threshold2h)).toBe('not_required');
    expect(permitRequirement({ deactivationPermitConfig: critBlank, workOrderType: 'Unplanned', takesOutOfService: 'yes', estimatedOutOfServiceHours: '1.5' }, threshold2h)).toBe('not_required');
  });
});

describe('Step A — Section 4: Job API validation & submitted-WO lock', () => {
  it('accepts yes, no, null, undefined, and empty string; rejects any other value', () => {
    expect(parseJobDeactivationPermitRequired('yes')).toBe('yes');
    expect(parseJobDeactivationPermitRequired('no')).toBe('no');
    expect(parseJobDeactivationPermitRequired(null)).toBeNull();
    expect(parseJobDeactivationPermitRequired(undefined)).toBeNull();
    expect(parseJobDeactivationPermitRequired('')).toBeNull();
    expect(() => parseJobDeactivationPermitRequired('Yes')).toThrow();
    expect(() => parseJobDeactivationPermitRequired('maybe')).toThrow();
    expect(() => parseJobDeactivationPermitRequired(true)).toThrow();
  });

  it('marks Pending Approval, Pending Office Review, Completed, and Approved as submitted (read-only)', () => {
    expect(isWorkOrderSubmittedForPermitQuestions('Active')).toBe(false);
    expect(isWorkOrderSubmittedForPermitQuestions('Due')).toBe(false);
    expect(isWorkOrderSubmittedForPermitQuestions('Draft')).toBe(false);
    expect(isWorkOrderSubmittedForPermitQuestions('Pending Approval')).toBe(true);
    expect(isWorkOrderSubmittedForPermitQuestions('Pending Office Review')).toBe(true);
    expect(isWorkOrderSubmittedForPermitQuestions('Completed')).toBe(true);
    expect(isWorkOrderSubmittedForPermitQuestions('Approved')).toBe(true);
  });
});

describe('Step A — Section 4: Bulk Job Import column handling', () => {
  it('header normalization maps Deactivation Permit Required aliases for jobs and fleet-jobs', async () => {
    const { normalizeColumnNames } = await import('../../bulk-upload/services/helpers');
    const [row1] = normalizeColumnNames([{ 'deactivation_permit_required': 'Yes' }], 'jobs');
    expect(row1['Deactivation Permit Required']).toBe('Yes');
    const [row2] = normalizeColumnNames([{ 'Deactivation Permit Required': 'No' }], 'jobs');
    expect(row2['Deactivation Permit Required']).toBe('No');
    const [row3] = normalizeColumnNames([{ 'deactivation permit required': '' }], 'fleet-jobs');
    expect(row3['Deactivation Permit Required']).toBe('');
    const [oldFileRow] = normalizeColumnNames([{ 'Job Code': 'J1' }], 'jobs');
    expect('Deactivation Permit Required' in oldFileRow).toBe(false);
  });
});

describe('Step A — Section 1 & 3: Migration 204 idempotency and Work Order copy on live DB', () => {
  beforeAll(async () => {
    await resolvePostgres();
  });

  it('migration 204 runs cleanly twice, keeps 15 seeded rows, and does not overwrite an edited line', async () => {
    const client = getPostgresClient();
    const migPath = path.resolve(process.cwd(), 'migrations/204_deactivation_permit_settings.sql');
    const rawSql = fs.readFileSync(migPath, 'utf8');
    const statements = rawSql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);

    // First run
    for (const stmt of statements) {
      await client.db.execute(sql.raw(stmt));
    }

    const firstCount = await client.db.execute(
      sql`SELECT COUNT(*)::int AS cnt FROM deactivation_permit_checklist_items WHERE is_deleted = false`
    );
    expect((firstCount.rows[0] as { cnt: number }).cnt).toBe(15);

    // Edit line 1, re-run migration, verify edited line is NOT overwritten, then restore original text
    const testUuid = 'dpc-00000000-0000-4000-8000-000000000001';
    const originalRes = await client.db.execute(
      sql`SELECT item_text FROM deactivation_permit_checklist_items WHERE dpcuuid = ${testUuid}`
    );
    const originalText = (originalRes.rows[0] as { item_text: string }).item_text;

    try {
      await client.db.execute(
        sql`UPDATE deactivation_permit_checklist_items SET item_text = 'Office informed (custom)' WHERE dpcuuid = ${testUuid}`
      );

      // Second run
      for (const stmt of statements) {
        await client.db.execute(sql.raw(stmt));
      }

      const secondCount = await client.db.execute(
        sql`SELECT COUNT(*)::int AS cnt FROM deactivation_permit_checklist_items WHERE is_deleted = false`
      );
      expect((secondCount.rows[0] as { cnt: number }).cnt).toBe(15);

      const afterRes = await client.db.execute(
        sql`SELECT item_text FROM deactivation_permit_checklist_items WHERE dpcuuid = ${testUuid}`
      );
      expect((afterRes.rows[0] as { item_text: string }).item_text).toBe('Office informed (custom)');
    } finally {
      await client.db.execute(
        sql`UPDATE deactivation_permit_checklist_items SET item_text = ${originalText} WHERE dpcuuid = ${testUuid}`
      );
    }
  });

  it('Work Order creation snapshot: switch off -> null, switch on -> component critical + jobSetting, request value ignored, update does not alter copy', async () => {
    const { PostgresStorage } = await import('../../../postgresStorage');
    const storage = new PostgresStorage();
    const client = getPostgresClient();

    // Find an existing vessel with at least one critical and one non-critical component
    const compRes = await client.db.execute(sql`
      SELECT c1.vessel_id, c1.component_code AS crit_code, c2.component_code AS noncrit_code
      FROM components c1
      JOIN components c2 ON c2.vessel_id = c1.vessel_id
      WHERE c1.critical = true AND (c2.critical = false OR c2.critical IS NULL)
        AND c1.component_code IS NOT NULL AND c2.component_code IS NOT NULL
      LIMIT 1
    `);
    if (compRes.rows.length === 0) return;
    const { vessel_id: vesselId, crit_code: critCode, noncrit_code: nonCritCode } = compRes.rows[0] as {
      vessel_id: string;
      crit_code: string;
      noncrit_code: string;
    };

    // Remember current switch state so we always restore it
    const origSettings = await client.db.execute(
      sql`SELECT id, deactivation_permit_enabled FROM company_approval_settings LIMIT 1`
    );
    const origEnabled = origSettings.rows[0] ? Boolean((origSettings.rows[0] as any).deactivation_permit_enabled) : false;

    const createdWoIds: string[] = [];
    let createdJobId: string | null = null;

    try {
      // Create a temporary Job with deactivationPermitRequired = 'yes'
      const job = await storage.createJob({
        vesselId,
        componentCode: critCode,
        componentName: 'Test Critical Comp',
        jobNo: `TEST-DP-${Date.now()}`,
        jobTitle: 'Test Deactivation Permit Job',
        maintenanceType: 'Inspection',
        maintenanceBasis: 'Calendar',
        frequencyValue: '1',
        frequencyUnit: 'Months',
        assignedTo: 'Chief Engineer',
        deactivationPermitRequired: 'yes',
      } as any);
      createdJobId = job.juuid;

      // 1. Switch OFF -> null even if payload tries to forge config
      await client.db.execute(sql`UPDATE company_approval_settings SET deactivation_permit_enabled = false`);
      const ts = Date.now();
      const woOff = await storage.createWorkOrder({
        vesselId,
        workOrderNo: `TEST-DP-WO-OFF-${ts}`,
        component: 'Test Critical Comp',
        componentCode: critCode,
        jobId: job.juuid,
        jobTitle: job.jobTitle,
        workOrderType: 'Planned',
        assignedTo: 'Chief Engineer',
        status: 'Active',
        deactivationPermitConfig: { critical: true, jobSetting: 'yes' },
      } as any);
      createdWoIds.push(woOff.wouuid);
      expect(woOff.deactivationPermitConfig).toBeNull();

      // 2. Switch ON -> same Job on critical vs non-critical component via bulkCreateWorkOrders
      await client.db.execute(sql`UPDATE company_approval_settings SET deactivation_permit_enabled = true`);
      const bulkWos = await storage.bulkCreateWorkOrders([
        {
          vesselId,
          workOrderNo: `TEST-DP-WO-CRIT-${ts}`,
          component: 'Test Critical Comp',
          componentCode: critCode,
          jobId: job.juuid,
          jobTitle: job.jobTitle,
          workOrderType: 'Planned',
          assignedTo: 'Chief Engineer',
          status: 'Active',
        } as any,
        {
          vesselId,
          workOrderNo: `TEST-DP-WO-NONCRIT-${ts}`,
          component: 'Test Non-Critical Comp',
          componentCode: nonCritCode,
          jobId: job.juuid,
          jobTitle: job.jobTitle,
          workOrderType: 'Planned',
          assignedTo: 'Chief Engineer',
          status: 'Active',
        } as any,
      ]);
      for (const w of bulkWos) createdWoIds.push(w.wouuid);

      expect(bulkWos[0].deactivationPermitConfig).toEqual({ critical: true, jobSetting: 'yes' });
      expect(bulkWos[1].deactivationPermitConfig).toEqual({ critical: false, jobSetting: 'yes' });

      // 3. Changing Job later does NOT change existing WO's copy, and updateWorkOrder ignores config
      await storage.updateJob(job.juuid, { deactivationPermitRequired: 'no' } as any);
      const updatedWo = await storage.updateWorkOrder(bulkWos[0].wouuid, {
        remarks: 'Updated',
        deactivationPermitConfig: { critical: false, jobSetting: 'no' },
      } as any);
      expect(updatedWo.deactivationPermitConfig).toEqual({ critical: true, jobSetting: 'yes' });
    } finally {
      // Clean up temporary rows and restore switch state
      for (const wId of createdWoIds) {
        await client.db.execute(sql`DELETE FROM work_orders WHERE wouuid = ${wId}`);
      }
      if (createdJobId) {
        await client.db.execute(sql`DELETE FROM jobs WHERE juuid = ${createdJobId}`);
      }
      await client.db.execute(
        sql`UPDATE company_approval_settings SET deactivation_permit_enabled = ${origEnabled}`
      );
    }
  }, 20_000);
});

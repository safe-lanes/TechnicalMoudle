import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import { PgDialect } from 'drizzle-orm/pg-core';
import { computeDefectStatus, COMPUTED_STATUS } from '@shared/defectStatus';
import {
  logEligibility,
  logTableFields,
  needsLogMatching,
} from '../paging/defectLogReader';

vi.mock('../../../db', () => ({ getDb: vi.fn() }));

describe('Defect Log slim projection, single-vessel SQL pushdown, and modal refetch guard', () => {
  const baseMatch = {
    timeZone: 'Asia/Kolkata',
    locale: 'en-US',
    now: '2026-10-29T12:00:00Z',
  };

  it('selects only verified lightweight columns in logTableFields and excludes heavy JSON/attachment blobs', () => {
    const fields = logTableFields();
    const keys = Object.keys(fields).sort();
    expect(keys).toEqual([
      'actionTakenRequested',
      'category',
      'componentHardwareLevel3',
      'dateCompleted',
      'description',
      'duuid',
      'hasActions',
      'id',
      'isDeferred',
      'is_coc',
      'issueDate',
      'linkedDefects',
      'priority',
      'status',
      'targetCloseDate',
      'verified',
      'vesselId',
      'vesselName',
    ]);
    for (const forbidden of [
      'attachments',
      'partAAttachments',
      'partCAttachments',
      'closureFiles',
      'notes',
      'auditTrail',
      'actions',
      'targetDateExtensions',
      'descriptionHtml',
      'immediateCause',
      'rootCause',
    ]) {
      expect(forbidden in fields).toBe(false);
    }
  });

  it('keeps single-vessel selection on the fast SQL path (needsLogMatching = false) and pushes vessel predicate into SQL', () => {
    expect(needsLogMatching({ page: 1, pageSize: 10, match: { ...baseMatch, selectedVessel: 'all' } })).toBe(false);
    expect(needsLogMatching({
      page: 1,
      pageSize: 10,
      match: { ...baseMatch, selectedVessel: 'vessel-1', selectedVesselName: 'alpha vessel' },
    })).toBe(false);

    // Non-SQL filters still engage the bounded server-side matcher
    expect(needsLogMatching({ page: 1, pageSize: 10, match: { ...baseMatch, selectedVessel: 'vessel-1', search: 'pump' } })).toBe(true);
    expect(needsLogMatching({ page: 1, pageSize: 10, match: { ...baseMatch, selectedVesselNames: ['Alpha'] } })).toBe(true);
    expect(needsLogMatching({ page: 1, pageSize: 10, match: { ...baseMatch, dueOverdue: 'overdue' } })).toBe(true);

    const compiledWithName = new PgDialect().sqlToQuery(logEligibility({
      page: 1,
      pageSize: 10,
      match: { ...baseMatch, selectedVessel: 'vessel-1', selectedVesselName: 'Alpha Vessel ' },
    }));
    expect(compiledWithName.sql).toContain('"vessel_id"');
    expect(compiledWithName.sql).toContain('"vessel_name"');
    expect(compiledWithName.params).toContain('vessel-1');
    expect(compiledWithName.params).toContain('alpha vessel');

    const compiledIdOnly = new PgDialect().sqlToQuery(logEligibility({
      page: 1,
      pageSize: 10,
      match: { ...baseMatch, selectedVessel: 'vessel-1' },
    }));
    expect(compiledIdOnly.sql).toContain('"vessel_id"');
    expect(compiledIdOnly.sql).not.toContain('"vessel_name"');
    expect(compiledIdOnly.params).toContain('vessel-1');
  });

  it('computes identical defect status from hasActions without requiring the full actions array', () => {
    const now = new Date('2026-10-29T12:00:00Z');
    const base = {
      verified: false,
      dateCompleted: null,
      targetCloseDate: '2026-12-01',
      isDeferred: false,
    };
    expect(computeDefectStatus({ ...base, hasActions: true }, now)).toBe(COMPUTED_STATUS.IN_PROGRESS);
    expect(computeDefectStatus({ ...base, hasActions: false }, now)).toBe(COMPUTED_STATUS.REPORTED);
    expect(computeDefectStatus({ ...base, actions: [{ actionDescription: 'A' }] }, now)).toBe(COMPUTED_STATUS.IN_PROGRESS);
    expect(computeDefectStatus({ ...base, actions: [] }, now)).toBe(COMPUTED_STATUS.REPORTED);
  });

  it('does not unconditionally invalidate Defect Log queries on modal close, while preserving save-time invalidation', async () => {
    const logWithTabs = await fs.readFile('client/src/pages/defects/DefectsLogWithTabs.tsx', 'utf8');
    const linkModal = await fs.readFile('client/src/pages/defects/LinkDefectsModal.tsx', 'utf8');
    const defectModal = await fs.readFile('client/src/pages/defects/DefectModal.tsx', 'utf8');

    // Modal onClose handlers in DefectsLogWithTabs must not blindly invalidate Defect Log queries
    const linkSection = logWithTabs.slice(logWithTabs.indexOf('<LinkDefectsModal'), logWithTabs.indexOf('<DefectModal'));
    expect(linkSection).not.toContain('invalidateByUrlPrefix');

    const modalTail = logWithTabs.slice(logWithTabs.indexOf('<DefectModal'), logWithTabs.indexOf('<AlertDialog'));
    expect(modalTail).not.toContain('invalidateByUrlPrefix');

    // Actual saves in both modals still invalidate the paginated Defect Log query key ['defects']
    expect(linkModal).toContain("queryClient.invalidateQueries({ queryKey: ['defects'] })");
    expect(defectModal).toContain("key[0] === 'defects'");
  });

  it('keeps migration 203 idempotent and restricted to verified public.defects columns', async () => {
    const sqlText = await fs.readFile('migrations/203_defect_log_composite_indexes.sql', 'utf8');
    expect(sqlText).toContain('CREATE INDEX IF NOT EXISTS idx_defects_active_log_order');
    expect(sqlText).toContain('CREATE INDEX IF NOT EXISTS idx_defects_vessel_active_log_order');
    expect(sqlText).toContain('issue_date DESC, duuid ASC');
    expect(sqlText).toContain('vessel_id, issue_date DESC, duuid ASC');
  });
});

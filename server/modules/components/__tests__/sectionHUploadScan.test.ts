import { EventEmitter } from 'node:events';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { componentClassRegulatory as entries, componentClassRegulatoryAttachments as files, masterUsers } from '@shared/schema';

const fake = vi.hoisted(() => ({
  db: null as any, row: null as any, concurrent: null as any, quotaRace: false, lookups: 0,
  inTransaction: false, events: [] as string[], scan: vi.fn(), parent: vi.fn(), ship: vi.fn(),
  write: vi.fn(), read: vi.fn(), discard: vi.fn(), inserts: [] as unknown[],
}));
vi.mock('../../../db', () => ({ getDb: async () => fake.db }));
vi.mock('../../../utils/tenantConnectionManager', () => ({ captureTenantFromReq: () => async (fn: any) => fn() }));
vi.mock('../../sync/syncRole', () => ({ isShipInstance: fake.ship, getEffectiveInstanceId: async () => 'SHORE-FIXTURE' }));
vi.mock('../services/classRegulatoryAccess', () => ({ sectionHOfficeCanManage: () => true, sectionHCanEdit: async () => true }));
vi.mock('../services/classRegulatoryService', () => ({
  parent: fake.parent, ClassRegulatoryValidationError: class extends Error {},
}));
vi.mock('../services/sectionHAttachmentStorage', () => ({
  sectionHStorageBackend: () => 'local', writeSectionHFile: fake.write,
  readSectionHFile: fake.read, discardSectionHFile: fake.discard, sectionHFileAvailable: async () => true,
}));
vi.mock('../../../services/fileScanService', async importOriginal => ({
  ...await importOriginal<typeof import('../../../services/fileScanService')>(), assertCleanUserUpload: fake.scan,
}));
import { upload } from '../services/sectionHAttachmentService';
import { upload as controller } from '../controllers/sectionHAttachmentController';
import { FileScanError } from '../../../services/fileScanService';
import { ForbiddenError } from '../../shared/errors';

const entryId = '11111111-1111-4111-8111-111111111111';
const fileId = '22222222-2222-4222-8222-222222222222';
const vesselId = '33333333-3333-4333-8333-333333333333';
const componentId = '44444444-4444-4444-8444-444444444444';
const actor = { userId: fileId, role: 'Sail Admin', userType: 'Office' as const, canEdit: true, identityMode: 'replit-default' as const };
const bytes = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const file = () => ({ originalname: 'fixture.pdf', mimetype: 'application/pdf', buffer: bytes, size: bytes.length } as Express.Multer.File);
const row = () => ({ ccrauuid: fileId, classRegulatoryUuid: entryId, componentId, vesselId,
  originalFilename: 'fixture.pdf', fileSize: bytes.length, isDeleted: false, fileKey: 'fixture-key', storageBackend: 'local' });

beforeEach(() => {
  vi.clearAllMocks(); fake.row = null; fake.concurrent = null; fake.lookups = 0;
  fake.quotaRace = false; fake.inTransaction = false; fake.events = []; fake.inserts = [];
  fake.ship.mockResolvedValue(false);
  fake.parent.mockResolvedValue({ component: { cuuid: componentId }, vessel: { vuuid: vesselId } });
  fake.read.mockResolvedValue(bytes);
  fake.write.mockImplementation(async () => { fake.events.push('write'); });
  fake.scan.mockImplementation(async input => {
    expect(fake.inTransaction).toBe(false); expect(fake.inserts).toHaveLength(0);
    expect(fake.write).not.toHaveBeenCalled(); expect(input.buffer).toBe(bytes);
    fake.events.push('scan'); return { result: 'clean', scanRef: 'scn_fixture', durationMs: 12 };
  });
  fake.db = {
    select(fields?: any) {
      let table: any;
      const q: any = {
        from(value: any) { table = value; return q; }, where() { return q; }, limit() { return q; },
        for() { expect(fake.inTransaction).toBe(true); fake.events.push('lock'); return q; },
        then(resolve: any, reject: any) {
          let rows: any[] = [];
          if (table === entries) rows = [{ ccruuid: entryId, componentId, isDeleted: false }];
          if (table === masterUsers) rows = [{ fullName: 'Fixture' }];
          if (table === files && fields?.size) {
            if (fake.quotaRace && fake.inTransaction) rows = Array.from({ length: 5 }, () => ({ size: 1 }));
            else rows = fake.row ? [{ size: fake.row.fileSize }] : [];
          } else if (table === files) {
            fake.lookups++;
            rows = fake.row ? [fake.row] : fake.inTransaction && fake.concurrent ? [fake.concurrent] : [];
          }
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return q;
    },
    insert(table: any) {
      fake.inserts.push(table);
      return { values(data: any) {
        return { returning: async () => { fake.row = { ...data, uploadedAt: new Date() }; return [fake.row]; } };
      } };
    },
    transaction: vi.fn(async (run: any) => {
      fake.events.push('transaction'); fake.inTransaction = true;
      try { return await run(fake.db); } finally { fake.inTransaction = false; }
    }),
  };
});
afterEach(() => vi.restoreAllMocks());

async function request() {
  const headers = new Map<string, string>([['access-control-expose-headers', 'Existing-Header']]);
  const req = Object.assign(new EventEmitter(), {
    params: { entryUuid: entryId }, body: { attachmentUuid: fileId }, file: file(), sectionHActor: { ...actor },
  });
  let body: any;
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, destroyed: false, writableEnded: false,
    setHeader: (key: string, value: string) => headers.set(key.toLowerCase(), value),
    getHeader: (key: string) => headers.get(key.toLowerCase()),
    status(code: number) { this.statusCode = code; return this; },
    json(value: any) { body = value; return this; },
  });
  await controller(req as any, res as any, vi.fn());
  return { res, body, headers };
}

describe('Section H scan ordering and committed retries (no database or storage IO)', () => {
  it('scans once outside the transaction, then retains normal attachment/audit/queue writes', async () => {
    const { res, body, headers } = await request();
    expect(res.statusCode).toBe(201);
    expect(fake.events.indexOf('scan')).toBeLessThan(fake.events.indexOf('transaction'));
    expect(fake.events.indexOf('transaction')).toBeLessThan(fake.events.indexOf('write'));
    expect(fake.scan).toHaveBeenCalledOnce(); expect(fake.write).toHaveBeenCalledOnce();
    expect(fake.inserts).toHaveLength(3);
    expect(headers.get('x-file-scan')).toBe('clean');
    expect(headers.get('x-file-scan-ref')).toBe('scn_fixture');
    expect(headers.get('access-control-expose-headers')).toContain('Existing-Header');
    expect(body.ccrauuid).toBe(fileId);
    expect(JSON.stringify(body)).not.toMatch(/scanRef|durationMs|"scan"/);
  });
  it.each(['INFECTED', 'SCANNER_UNAVAILABLE', 'SCANNER_TIMEOUT', 'SCANNER_ERROR'] as const)(
    'returns safe scan headers/error for %s before transaction or writes', async reason => {
      const summary = { result: reason === 'INFECTED' ? 'rejected' : 'unavailable', scanRef: 'scn_failure', durationMs: 9 } as const;
      fake.scan.mockRejectedValueOnce(new FileScanError(reason, summary));
      const { res, body, headers } = await request();
      expect(res.statusCode).toBe(reason === 'INFECTED' ? 422 : 503);
      expect(body.scanRef).toBe('scn_failure'); expect(headers.get('x-file-scan')).toBe(summary.result);
      expect(headers.get('x-file-scan-ms')).toBe('9');
      expect(fake.db.transaction).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
      expect(fake.inserts).toHaveLength(0);
    });
  it('returns a verified committed retry without scanning, locking or writing', async () => {
    fake.row = row();
    const { res, body, headers } = await request();
    expect(res.statusCode).toBe(201); expect(body.ccrauuid).toBe(fileId);
    expect(headers.get('x-file-upload-replayed')).toBe('true');
    expect(headers.has('x-file-scan')).toBe(false);
    expect(headers.get('access-control-expose-headers')).toContain('X-File-Upload-Replayed');
    expect(fake.read).toHaveBeenCalledOnce(); expect(fake.scan).not.toHaveBeenCalled();
    expect(fake.db.transaction).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
    expect(fake.inserts).toHaveLength(0);
  });
  it.each(['content', 'vessel', 'removed'])('rejects a mismatched %s retry before scan or writes', async mismatch => {
    fake.row = row();
    if (mismatch === 'content') fake.read.mockResolvedValueOnce(Buffer.from('different'));
    if (mismatch === 'vessel') fake.row.vesselId = 'other';
    if (mismatch === 'removed') fake.row.isDeleted = true;
    await expect(upload(entryId, fileId, file(), actor)).rejects.toMatchObject({ statusCode: 409 });
    expect(fake.scan).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
  });
  it('rechecks ownership and quota after a clean scan', async () => {
    fake.parent.mockResolvedValueOnce({ component: { cuuid: componentId }, vessel: { vuuid: vesselId } })
      .mockRejectedValueOnce(new ForbiddenError('Access changed'));
    await expect(upload(entryId, fileId, file(), actor)).rejects.toMatchObject({ statusCode: 403 });
    expect(fake.scan).toHaveBeenCalledOnce(); expect(fake.write).not.toHaveBeenCalled();
  });
  it('rejects quota consumed during the scanner wait without writing a file', async () => {
    fake.quotaRace = true;
    await expect(upload(entryId, fileId, file(), actor)).rejects.toMatchObject({ statusCode: 409 });
    expect(fake.scan).toHaveBeenCalledOnce(); expect(fake.write).not.toHaveBeenCalled();
  });
  it('handles a concurrent exact commit without duplicate writes or a second scan', async () => {
    fake.concurrent = row();
    const { headers, body } = await request();
    expect(body.ccrauuid).toBe(fileId); expect(headers.get('x-file-scan')).toBe('clean');
    expect(headers.get('x-file-upload-replayed')).toBe('true');
    expect(fake.scan).toHaveBeenCalledOnce(); expect(fake.write).not.toHaveBeenCalled();
    expect(fake.inserts).toHaveLength(0);
  });
  it('retains the ship prohibition and performs no scan', async () => {
    fake.ship.mockResolvedValueOnce(true);
    await expect(upload(entryId, fileId, file(), actor)).rejects.toMatchObject({ statusCode: 403 });
    expect(fake.scan).not.toHaveBeenCalled(); expect(fake.inserts).toHaveLength(0);
  });
  it('retains rollback cleanup after a clean file write fails', async () => {
    fake.write.mockRejectedValueOnce(new Error('storage failed'));
    await expect(upload(entryId, fileId, file(), actor)).rejects.toThrow('storage failed');
    expect(fake.scan).toHaveBeenCalledOnce(); expect(fake.inserts).toHaveLength(0);
  });
});

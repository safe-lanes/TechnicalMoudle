import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestHandler } from 'express';

const fake = vi.hoisted(() => ({
  ship: vi.fn(), fetch: vi.fn(), mkdir: vi.fn(), write: vi.fn(), unlink: vi.fn(),
  objectSave: vi.fn(), objectDelete: vi.fn(), bucket: vi.fn(), queue: vi.fn(),
  findComponent: vi.fn(), createDocument: vi.fn(),
  findJob: vi.fn(), findFileByName: vi.fn(), createFile: vi.fn(),
  findFile: vi.fn(), findActiveLink: vi.fn(), createLink: vi.fn(),
}));
vi.mock('fs', async importOriginal => ({
  ...await importOriginal<typeof import('fs')>(),
  mkdirSync: fake.mkdir, writeFileSync: fake.write, unlinkSync: fake.unlink,
}));
vi.mock('../../objectStorage', () => ({
  objectStorageClient: { bucket: fake.bucket }, ObjectNotFoundError: class extends Error {},
}));
vi.mock('../../modules/sync/syncRole', () => ({ isShipInstance: fake.ship }));
vi.mock('../../modules/sync/fileSyncProcessor', () => ({
  FileSyncProcessor: { queueFileForSync: fake.queue },
}));
vi.mock('../../modules/components/repositories/componentRepository', () => ({
  findById: fake.findComponent, createDocument: fake.createDocument,
}));
vi.mock('../../modules/components/services/subEntityService', () => ({}));
vi.mock('../../utils/tenantConnectionManager', () => ({
  captureTenantFromReq: () => (work: () => unknown) => work(),
}));
vi.mock('../../utils/asyncLocalStorage', () => ({
  getCurrentTenantContext: () => undefined, tenantStorage: {},
}));
vi.mock('../../modules/jobs/repositories/jobWorkInstructionRepository', () => ({
  findJob: fake.findJob, findFileByName: fake.findFileByName, createFile: fake.createFile,
  findFile: fake.findFile, findActiveLink: fake.findActiveLink, createLink: fake.createLink,
}));
vi.mock('../../modules/work-orders/repositories/workOrderRepository', () => ({}));

import { assertCleanUserUpload } from '../fileScanService';
import { attachmentFakes, pdf } from '../../modules/cert-surveys/__tests__/fixtures/privateAttachmentFakes';
import { productionDependencies, uploadAttachment } from '../../modules/cert-surveys/services/attachmentService';
import * as certController from '../../modules/cert-surveys/controllers/attachmentController';
import * as componentController from '../../modules/components/controllers/subEntityController';
import * as jobController from '../../modules/jobs/controllers/jobWorkInstructionController';
import * as jobService from '../../modules/jobs/services/jobWorkInstructionService';
import { asyncHandler } from '../../modules/shared/middleware';

const vessel = '11111111-1111-4111-8111-111111111111';
const componentId = '22222222-2222-4222-8222-222222222222';
const jobId = '33333333-3333-4333-8333-333333333333';
const fileId = '44444444-4444-4444-8444-444444444444';
const actor = { userUuid: '55555555-5555-4555-8555-555555555555',
  username: 'test-office', role: 'Sail Admin', userType: 'Office' };
const documentBody = { componentId, componentCode: '401.010', vesselCode: vessel,
  fileName: 'proof.pdf', fileType: 'Manual' };
const job = { juuid: jobId, vesselId: vessel, dataScope: 'vessel' };
const multerFile = () => ({ ...pdf, size: pdf.buffer.length, fieldname: 'file' } as Express.Multer.File);
const cleanBody = () => ({ status: true, message: 'Virus Scan Completed!',
  data: { infectedFile: [], nonInfectedFiles: [pdf.originalname] } });
let cert: ReturnType<typeof attachmentFakes>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fake.fetch);
  vi.stubEnv('SCAN_API_URL', 'https://scanner.example/scan');
  vi.stubEnv('SCAN_API_KEY', '');
  vi.stubEnv('SCAN_TIMEOUT_MS', '30000');
  vi.stubEnv('DEFAULT_OBJECT_STORAGE_BUCKET_ID', '');
  vi.stubEnv('REPL_ID', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  fake.ship.mockResolvedValue(false);
  fake.fetch.mockImplementation(async () => new Response(JSON.stringify(cleanBody()),
    { headers: { 'content-type': 'application/json' } }));
  fake.objectSave.mockResolvedValue(undefined); fake.objectDelete.mockResolvedValue(undefined);
  fake.bucket.mockReturnValue({ file: () => ({ save: fake.objectSave, delete: fake.objectDelete }) });
  fake.findComponent.mockResolvedValue({ cuuid: componentId, componentCode: '401.010', vesselCode: vessel });
  fake.createDocument.mockImplementation(async data => ({ ...data, id: 1, cduuid: fileId }));
  fake.queue.mockResolvedValue(undefined);
  fake.findJob.mockResolvedValue(job); fake.findFileByName.mockResolvedValue(undefined);
  fake.createFile.mockImplementation(async data => ({ ...data, jwfuuid: fileId }));
  fake.findFile.mockResolvedValue({ jwfuuid: fileId, vesselId: vessel, isDeleted: false });
  fake.findActiveLink.mockResolvedValue(undefined);
  fake.createLink.mockImplementation(async data => ({ ...data, jwluuid: 'link-fixture' }));
  cert = attachmentFakes('certificate');
  cert.deps.scan = assertCleanUserUpload;
  Object.assign(productionDependencies, cert.deps);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function invoke(handler: RequestHandler, request: Record<string, unknown>) {
  return new Promise<{ status: number; body: any; res: any }>((resolve, reject) => {
    const headers = new Map<string, string>();
    const res: any = { statusCode: 200,
      setHeader: vi.fn((name: string, value: string) => headers.set(name.toLowerCase(), value)),
      getHeader: (name: string) => headers.get(name.toLowerCase()),
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { resolve({ status: this.statusCode, body, res: this }); return this; } };
    Promise.resolve(handler({ user: actor, rbac: actor, params: {}, body: {}, ...request } as any,
      res, reject as any)).catch(reject);
  });
}
const routes = [
  { name: 'certificate', status: 201, run: (file = multerFile()) => invoke(certController.upload('certificate'),
    { params: { id: `${cert.identity.vesselId}::${cert.identity.masterId}` }, file }) },
  { name: 'survey', status: 201, run: (file = multerFile()) => {
    cert = attachmentFakes('survey'); cert.deps.scan = assertCleanUserUpload;
    Object.assign(productionDependencies, cert.deps);
    return invoke(certController.upload('survey'),
      { params: { id: `${cert.identity.vesselId}::${cert.identity.masterId}` }, file });
  } },
  { name: 'component document', status: 200, run: (file = multerFile()) => invoke(
    asyncHandler(componentController.createDocument), { body: documentBody, file }) },
  { name: 'single Job PDF', status: 201, run: (file = multerFile()) => invoke(
    asyncHandler(jobController.upload), { params: { id: jobId }, file, body: { revisionRemarks: 'test revision' } }) },
];
function expectNoWrites() {
  expect(fake.write).not.toHaveBeenCalled(); expect(fake.mkdir).not.toHaveBeenCalled();
  expect(fake.objectSave).not.toHaveBeenCalled(); expect(fake.unlink).not.toHaveBeenCalled();
  expect(fake.createDocument).not.toHaveBeenCalled(); expect(fake.createFile).not.toHaveBeenCalled();
  expect(fake.createLink).not.toHaveBeenCalled(); expect(fake.queue).not.toHaveBeenCalled();
  expect(cert.deps.transaction).not.toHaveBeenCalled();
  expect(cert.deps.store.write).not.toHaveBeenCalled();
  expect(cert.deps.store.putReceipt).not.toHaveBeenCalled();
}
function expectNoMetadata(body: any) {
  for (const key of ['scan', 'scanRef', 'durationMs']) expect(body).not.toHaveProperty(key);
}

describe.each(routes)('$name UI upload scan integration (all side effects isolated)', route => {
  it.each(['local', 'object'])('scans exact bytes once before %s storage and preserves the response', async backend => {
    if (backend === 'object') {
      vi.stubEnv('DEFAULT_OBJECT_STORAGE_BUCKET_ID', 'fixture-bucket');
      vi.stubEnv('REPL_ID', 'fixture-repl');
    }
    fake.fetch.mockImplementation(async (_url, options) => {
      expectNoWrites();
      const form = options.body as FormData;
      expect([...form.keys()]).toEqual(['files']);
      const sent = form.get('files') as File;
      expect(sent.name).toBe(pdf.originalname);
      expect(sent.type).toBe('application/pdf');
      expect(Buffer.from(await sent.arrayBuffer())).toEqual(pdf.buffer);
      return new Response(JSON.stringify(cleanBody()), { headers: { 'content-type': 'application/json' } });
    });
    const result = await route.run();
    expect(result.status).toBe(route.status);
    expect(fake.fetch).toHaveBeenCalledOnce();
    expectNoMetadata(result.body);
    expect(result.res.getHeader('X-File-Scan')).toBe('clean');
    expect(result.res.getHeader('X-File-Scan-Ref')).toMatch(/^scn_/);
    expect(result.res.getHeader('X-File-Scan-Ms')).toMatch(/^\d+$/);
    expect(result.res.getHeader('Access-Control-Expose-Headers')).toContain('X-File-Scan');
    if (route.name === 'certificate' || route.name === 'survey') {
      expect(result.body).toMatchObject({ storageVersion: 1, name: pdf.originalname,
        sha256: createHash('sha256').update(pdf.buffer).digest('hex'), uploadReceipt: expect.any(String) });
      expect(cert.deps.transaction).toHaveBeenCalledOnce();
      expect(cert.deps.store.write).toHaveBeenCalledWith(cert.identity.kind, result.body.fileKey, pdf.buffer);
      expectNoMetadata(result.body);
    } else {
      expect(fake.queue).toHaveBeenCalledOnce();
      if (backend === 'object') expect(fake.objectSave).toHaveBeenCalledWith(pdf.buffer,
        { metadata: { contentType: 'application/pdf' } });
      else expect(fake.write).toHaveBeenCalledWith(expect.any(String), pdf.buffer);
      if (route.name === 'single Job PDF') {
        expect(result.body).toMatchObject({ file: { jwfuuid: fileId }, link: { jobId, fileUuid: fileId } });
        expectNoMetadata(result.body.file); expectNoMetadata(result.body.link);
      } else expect(result.body).toMatchObject({ fileName: 'proof.pdf', componentId });
    }
  });
  it.each(['infected', 'not-clean', 'network', 'malformed', 'config', 'timeout', 'role'])(
    '%s rejects before file, receipt, row, queue or transaction and shows the safe error', async failure => {
      if (failure === 'infected' || failure === 'not-clean') {
        fake.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...cleanBody(), data: {
          infectedFile: failure === 'infected' ? ['private-malware-sentinel'] : [],
          nonInfectedFiles: [],
        } }), { headers: { 'content-type': 'application/json' } }));
      }
      if (failure === 'network') fake.fetch.mockRejectedValueOnce(new Error('private-network-sentinel'));
      if (failure === 'malformed') fake.fetch.mockResolvedValueOnce(new Response('{"secret":"private-reply-sentinel"}',
        { headers: { 'content-type': 'application/json' } }));
      if (failure === 'config') vi.stubEnv('SCAN_API_URL', '');
      if (failure === 'role') {
        if (route.name === 'single Job PDF') fake.ship.mockResolvedValueOnce(false);
        fake.ship.mockRejectedValueOnce(new Error('private-role-sentinel'));
      }
      if (failure === 'timeout') {
        vi.stubEnv('SCAN_TIMEOUT_MS', '10');
        fake.fetch.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }));
      }
      const { status, body, res } = await route.run();
      const rejected = failure === 'infected' || failure === 'not-clean';
      expect(status).toBe(rejected ? 422 : 503);
      expect(body).toEqual(rejected
        ? { error: 'This file could not be verified as safe and was not saved.', code: 'FILE_REJECTED_BY_SCAN',
          scanRef: expect.stringMatching(/^scn_/) }
        : { error: 'File safety check is temporarily unavailable. Please try again later.', code: 'FILE_SCAN_UNAVAILABLE',
          scanRef: expect.stringMatching(/^scn_/) });
      expectNoWrites();
      expect(fake.fetch.mock.calls.length).toBeLessThanOrEqual(1);
      expect(res.getHeader('X-File-Scan')).toBe(rejected ? 'rejected' : 'unavailable');
      expect(res.getHeader('X-File-Scan-Ref')).toBe(body.scanRef);
      expect(res.getHeader('X-File-Scan-Ms')).toMatch(/^\d+$/);
      const log = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
        .find(event => event.scanRef === body.scanRef);
      expect(log).toMatchObject({ scanRef: body.scanRef, result: rejected ? 'rejected' : 'unavailable',
        durationMs: Number(res.getHeader('X-File-Scan-Ms')) });
      expect(JSON.stringify(body)).not.toMatch(/private-|scanner\.example/);
    });
});

describe('existing checks, ship behavior and excluded writers', () => {
  it.each(['certificate', 'survey'] as const)('%s validates and checks applicability before scanning', async kind => {
    const f = attachmentFakes(kind); f.deps.scan = assertCleanUserUpload;
    await expect(uploadAttachment(f.identity, { ...pdf, buffer: Buffer.from('invalid') }, f.deps))
      .rejects.toThrow('Invalid file type');
    vi.mocked(f.deps.record).mockRejectedValueOnce(new Error('Not applicable'));
    await expect(uploadAttachment(f.identity, pdf, f.deps)).rejects.toThrow('Not applicable');
    expect(fake.fetch).not.toHaveBeenCalled(); expect(f.deps.transaction).not.toHaveBeenCalled();
  });
  it('keeps existing component/vessel checks before the scan', async () => {
    fake.findComponent.mockResolvedValueOnce(undefined);
    expect((await routes[2].run()).status).toBe(400);
    const result = await invoke(asyncHandler(componentController.createDocument), {
      body: { ...documentBody, vesselCode: 'another-vessel' }, file: multerFile(),
    });
    expect(result.status).toBe(400);
    expect(fake.fetch).not.toHaveBeenCalled(); expectNoWrites();
  });
  it('keeps Job existence, PDF and duplicate-name checks before the scan', async () => {
    fake.findJob.mockResolvedValueOnce(undefined);
    expect((await routes[3].run()).status).toBe(404);
    expect((await routes[3].run({ ...multerFile(), mimetype: 'text/plain' })).status).toBe(400);
    fake.findFileByName.mockResolvedValueOnce({ jwfuuid: fileId });
    expect((await routes[3].run()).status).toBe(409);
    expect(fake.fetch).not.toHaveBeenCalled(); expectNoWrites();
  });
  it.each(routes.slice(0, 3))('$name skips on a confirmed ship without needing scanner config', async route => {
    fake.ship.mockResolvedValue(true); vi.stubEnv('SCAN_API_URL', '');
    const { status, res } = await route.run();
    expect(status).toBe(route.status);
    expect(res.getHeader('X-File-Scan')).toBe('skipped');
    expect(fake.fetch).not.toHaveBeenCalled();
  });
  it('preserves the existing ship prohibition on single Job PDF writes', async () => {
    fake.ship.mockResolvedValue(true);
    expect((await routes[3].run()).status).toBe(403);
    expect(fake.fetch).not.toHaveBeenCalled(); expectNoWrites();
  });
  it('now scans the separately approved bulk Job PDFs without changing existing result arrays', async () => {
    const out = await jobService.uploadVesselFiles(vessel, [multerFile()], actor);
    expect(out).toMatchObject({ uploaded: [{ fileName: pdf.originalname, jwfuuid: fileId, fileSize: pdf.buffer.length }],
      skipped: [], refused: [] });
    expect(out.fileScanResults).toEqual([{ index: 0, fileName: pdf.originalname,
      result: 'clean', scanRef: expect.stringMatching(/^scn_/), durationMs: expect.any(Number) }]);
    expect(fake.fetch).toHaveBeenCalledOnce();
    expect(fake.createFile).toHaveBeenCalledOnce(); expect(fake.createLink).not.toHaveBeenCalled();
  });
  it('does not rescan when attaching an already stored Job file', async () => {
    await jobService.attach(jobId, fileId, actor);
    expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
    expect(fake.createFile).not.toHaveBeenCalled(); expect(fake.createLink).toHaveBeenCalledOnce();
  });
});

describe('Phase 2B bulk Job scan results (isolated storage/repository/queue)', () => {
  it('preserves clean success across rejected, unavailable, duplicate and invalid files', async () => {
    const files = ['clean.pdf', 'rejected.pdf', 'outage.pdf', 'duplicate.pdf', 'invalid.txt']
      .map(originalname => ({ ...multerFile(), originalname }));
    fake.findFileByName.mockImplementation(async (_v, name) => name === 'duplicate.pdf' ? { jwfuuid: fileId } : undefined);
    fake.fetch.mockImplementation(async (_url, options) => {
      const name = (options.body as FormData).get('files') as File;
      if (name.name === 'outage.pdf') throw new Error('private scanner failure');
      return new Response(JSON.stringify({ status: true, message: 'Virus Scan Completed!',
        data: { infectedFile: name.name === 'rejected.pdf' ? ['private-malware'] : [],
          nonInfectedFiles: name.name === 'clean.pdf' ? ['clean.pdf'] : [] } }),
      { headers: { 'content-type': 'application/json' } });
    });
    const out = await jobService.uploadVesselFiles(vessel, files, actor);
    expect(out.uploaded).toHaveLength(1); expect(out.skipped).toHaveLength(1); expect(out.refused).toHaveLength(3);
    expect(out.fileScanResults.map(s => s.result)).toEqual(['clean', 'rejected', 'unavailable', 'not_scanned', 'not_scanned']);
    expect(fake.fetch).toHaveBeenCalledTimes(3);
    expect(fake.createFile).toHaveBeenCalledOnce(); expect(fake.queue).toHaveBeenCalledOnce();
    expect(JSON.stringify(out)).not.toMatch(/private-|scanner\.example/);
    for (const scan of out.fileScanResults.filter(s => s.scanRef)) {
      const log = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
        .find(value => value.scanRef === scan.scanRef);
      expect(log).toMatchObject({ result: scan.result, durationMs: scan.durationMs });
    }
  });
  it('returns no writes and per-file unavailable results when scanner configuration is missing', async () => {
    vi.stubEnv('SCAN_API_URL', '');
    const out = await jobService.uploadVesselFiles(vessel, [multerFile(), multerFile()], actor);
    expect(out.refused).toHaveLength(2); expect(out.uploaded).toHaveLength(0);
    expect(out.fileScanResults.every(s => s.result === 'unavailable')).toBe(true);
    expectNoWrites(); expect(fake.fetch).not.toHaveBeenCalled();
  });
  it('retains earlier success and reports unprocessed files after a non-scan save failure', async () => {
    fake.fetch.mockImplementation(async (_url, options) => new Response(JSON.stringify({
      status: true, message: 'Virus Scan Completed!',
      data: { infectedFile: [], nonInfectedFiles: [((options.body as FormData).get('files') as File).name] },
    }), { headers: { 'content-type': 'application/json' } }));
    fake.createFile.mockImplementationOnce(async data => ({ ...data, jwfuuid: fileId }))
      .mockRejectedValueOnce(new Error('private DB failure'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await jobService.uploadVesselFiles(vessel,
      ['first.pdf', 'second.pdf', 'third.pdf'].map(originalname => ({ ...multerFile(), originalname })), actor);
    expect(out.uploaded.map(f => f.fileName)).toEqual(['first.pdf']);
    expect(out.refused).toHaveLength(2);
    expect(out.fileScanResults.map(s => s.result)).toEqual(['clean', 'clean', 'not_scanned']);
    expect(fake.fetch).toHaveBeenCalledTimes(2); expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(out)).not.toContain('private DB');
  });
  it('does not scan or write after batch cancellation', async () => {
    const controller = new AbortController(); controller.abort();
    const out = await jobService.uploadVesselFiles(vessel, [multerFile()], actor, null, controller.signal);
    expect(out.refused).toHaveLength(1); expect(out.fileScanResults[0].result).toBe('not_scanned');
    expectNoWrites(); expect(fake.fetch).not.toHaveBeenCalled();
  });
});

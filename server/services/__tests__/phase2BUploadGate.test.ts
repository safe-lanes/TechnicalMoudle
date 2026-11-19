import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import multer from 'multer';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';

const fake = vi.hoisted(() => ({ fetch: vi.fn(), ship: vi.fn(), context: vi.fn() }));
vi.mock('../../modules/sync/syncRole', () => ({ isShipInstance: fake.ship }));
vi.mock('../../utils/tenantConnectionManager', () => ({
  captureTenantFromReq: () => async (run: () => unknown) => { fake.context(); return run(); },
}));
import { userUploadScan } from '../uploadScanGate';
import { BULK_PDF_BYTES, createBoundedPdfUpload } from '../../modules/jobs/services/boundedPdfUpload';

const realFetch = globalThis.fetch;
let server: Server, base: string, writes = 0, releaseHeld: (() => void) | undefined;
const upload = multer({ storage: multer.memoryStorage() }).single('file');
const gates = ['/bulk/sheets', '/bulk/dry-run', '/bulk/locations/import-stream', '/bulk/rotational-items/import-stream',
  '/upload-document', '/work-orders/:workOrderId/documents'];
function form(name = 'fixture.xlsx', field = 'file', bytes = Buffer.from('fixture bytes')) {
  const body = new FormData(); body.append(field, new Blob([new Uint8Array(bytes)]), name); return body;
}
beforeAll(async () => {
  const app = express();
  for (const path of gates) app.post(path, upload, userUploadScan('fixture-import', /\.(xlsx|xls|csv)$/i), (_req, res) => {
    writes++; res.setHeader('Content-Type', 'application/json'); res.json({ sheets: ['Sheet1'] });
  });
  app.post('/bounded', createBoundedPdfUpload(128, 100), (req, res) => { writes++; res.json({ count: (req.files as any[]).length }); });
  app.post('/held', createBoundedPdfUpload(128, 100), async (_req, res) => {
    await new Promise<void>(resolve => { releaseHeld = resolve; }); res.json({ ok: true });
  });
  app.use((error: any, _req: any, res: any, _next: any) => res.status(500).json({ error: error.message }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { releaseHeld?.(); await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => {
  writes = 0; vi.clearAllMocks(); fake.ship.mockResolvedValue(false);
  vi.stubEnv('SCAN_API_URL', 'https://scanner.example/scan'); vi.stubEnv('SCAN_API_KEY', '');
  vi.stubEnv('SCAN_TIMEOUT_MS', '100');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  fake.fetch.mockImplementation(async (_url, options) => new Response(JSON.stringify({
    status: true, message: 'Virus Scan Completed!', data: {
      infectedFile: [], nonInfectedFiles: [((options.body as FormData).get('files') as File).name],
    },
  }), { headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fake.fetch);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe.each(gates)('UI upload gate: %s', path => {
  it('sends the exact bytes once, then permits existing parsing/cache/write work', async () => {
    fake.fetch.mockImplementationOnce(async (_url, options) => {
      expect(writes).toBe(0);
      const part = (options.body as FormData).get('files') as File;
      expect(Buffer.from(await part.arrayBuffer()).toString()).toBe('fixture bytes');
      return new Response(JSON.stringify({ status: true, message: 'Virus Scan Completed!',
        data: { infectedFile: [], nonInfectedFiles: ['fixture.xlsx'] } }),
      { headers: { 'content-type': 'application/json' } });
    });
    const res = await realFetch(base + path, { method: 'POST', body: form() });
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ sheets: ['Sheet1'] });
    expect(res.headers.get('X-File-Scan')).toBe('clean');
    expect(res.headers.get('X-File-Scan-Ref')).toMatch(/^scn_/);
    expect(res.headers.get('Access-Control-Expose-Headers')).toContain('X-File-Scan-Ms');
    expect(writes).toBe(1); expect(fake.fetch).toHaveBeenCalledOnce(); expect(fake.context).toHaveBeenCalledOnce();
  });
  it.each(['infected', 'network', 'malformed', 'http-error', 'unconfigured', 'role-error', 'timeout'])(
    'blocks %s before any parser/cache/write or stream headers', async outcome => {
      if (outcome === 'infected') fake.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
        status: true, message: 'Virus Scan Completed!',
        data: { infectedFile: ['private-malware'], nonInfectedFiles: [] },
      }), { headers: { 'content-type': 'application/json' } }));
      if (outcome === 'network') fake.fetch.mockRejectedValueOnce(new Error('private upstream error'));
      if (outcome === 'malformed') fake.fetch.mockResolvedValueOnce(new Response('{}', { headers: { 'content-type': 'application/json' } }));
      if (outcome === 'http-error') fake.fetch.mockResolvedValueOnce(new Response('private upstream error', { status: 500 }));
      if (outcome === 'unconfigured') vi.stubEnv('SCAN_API_URL', '');
      if (outcome === 'role-error') fake.ship.mockRejectedValueOnce(new Error('private role error'));
      if (outcome === 'timeout') fake.fetch.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('private timeout')));
      }));
      const res = await realFetch(base + path, { method: 'POST', body: form() });
      expect(res.status).toBe(outcome === 'infected' ? 422 : 503);
      const body = await res.json();
      expect(body.scanRef).toBe(res.headers.get('X-File-Scan-Ref'));
      expect(res.headers.get('X-File-Scan')).toBe(outcome === 'infected' ? 'rejected' : 'unavailable');
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(JSON.stringify(body)).not.toMatch(/private|scanner\.example|infectedFile/);
      const log = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
        .find(value => value.scanRef === body.scanRef);
      expect(log).toMatchObject({ result: res.headers.get('X-File-Scan'), durationMs: Number(res.headers.get('X-File-Scan-Ms')) });
      expect(writes).toBe(0);
    });
  it('skips only on a confirmed ship without contacting the scanner', async () => {
    fake.ship.mockResolvedValueOnce(true); vi.stubEnv('SCAN_API_URL', '');
    const res = await realFetch(base + path, { method: 'POST', body: form() });
    expect(res.headers.get('X-File-Scan')).toBe('skipped');
    expect(writes).toBe(1); expect(fake.fetch).not.toHaveBeenCalled();
  });
});
describe('approved bounded bulk intake', () => {
  it('uses the approved 100 MiB production budget', () => expect(BULK_PDF_BYTES).toBe(100 * 1024 * 1024));
  it('accepts a valid small multi-file body', async () => {
    const body = form('a.pdf', 'files', Buffer.alloc(60));
    body.append('files', new Blob([Buffer.alloc(60)]), 'b.pdf');
    const res = await realFetch(base + '/bounded', { method: 'POST', body });
    expect(res.status).toBe(200); expect(await res.json()).toEqual({ count: 2 }); expect(writes).toBe(1);
  });
  it('accepts equality at the advertised individual and combined limits', async () => {
    const body = form('a.pdf', 'files', Buffer.alloc(100));
    body.append('files', new Blob([Buffer.alloc(28)]), 'b.pdf');
    const res = await realFetch(base + '/bounded', { method: 'POST', body });
    expect(res.status).toBe(200); expect(writes).toBe(1);
  });
  it('rejects combined bytes while consuming a chunked multipart request, before the handler', async () => {
    const boundary = 'test-boundary';
    async function* chunks() {
      for (const name of ['a.pdf', 'b.pdf']) {
        yield Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`);
        yield Buffer.alloc(70); yield Buffer.from('\r\n');
      }
      yield Buffer.from(`--${boundary}--\r\n`);
    }
    const res = await realFetch(base + '/bounded', { method: 'POST', body: chunks(),
      duplex: 'half', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } } as any);
    expect(res.status).toBe(413); expect(writes).toBe(0);
  });
  it('keeps the one-request slot until the first response finishes, then releases it', async () => {
    const first = realFetch(base + '/held', { method: 'POST', body: form('a.pdf', 'files', Buffer.alloc(5)) });
    await vi.waitFor(() => expect(releaseHeld).toBeTypeOf('function'));
    const second = await realFetch(base + '/held', { method: 'POST', body: form('b.pdf', 'files', Buffer.alloc(5)) });
    expect(second.status).toBe(429); expect(second.headers.get('retry-after')).toBe('2');
    releaseHeld!(); expect((await first).status).toBe(200); releaseHeld = undefined;
  });
  it('rejects an oversize individual file and releases admission for the next request', async () => {
    const res = await realFetch(base + '/bounded', { method: 'POST', body: form('a.pdf', 'files', Buffer.alloc(110)) });
    expect(res.status).toBe(400); expect(writes).toBe(0);
    expect((await realFetch(base + '/bounded', { method: 'POST', body: form('a.pdf', 'files', Buffer.alloc(1)) })).status).toBe(200);
  });
});
it('mounts the gate only on the approved standard UI routes', () => {
  const source = readFileSync('server/modules/bulk-upload/routes.ts', 'utf8');
  expect(source.match(/userUploadScan\('/g)).toHaveLength(4);
  for (const name of ['makers/import', 'sfi-details/import', "locations/import'"]) {
    expect(source.split('\n').find(line => line.includes(name))).not.toContain('userUploadScan');
  }
});
it('gates both newly approved document routes after multipart intake and before their save handlers', () => {
  for (const [file, path, module] of [
    ['misc', '/upload-document', 'general-documents'],
    ['work-orders', '/work-orders/:workOrderId/documents', 'work-order-documents'],
  ]) {
    const source = readFileSync(`server/modules/${file}/routes.ts`, 'utf8');
    const route = source.split('\n').find(line => line.startsWith(`router.post('${path}'`));
    expect(route).toContain(`upload.single('file'), userUploadScan('${module}'), asyncHandler(`);
  }
});

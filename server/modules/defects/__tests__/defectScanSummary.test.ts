import express from 'express';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFECT_SECTIONS } from '@shared/defectAttachments';

// Real multipart/controller/staging/scanner code; no database, disk or upstream calls.
const fake = vi.hoisted(() => ({
  ship: vi.fn(), actor: vi.fn(), access: vi.fn(), ready: vi.fn(), fetch: vi.fn(),
  write: vi.fn(), remove: vi.fn(), getDefect: vi.fn(),
}));
vi.mock('../../sync/syncRole', () => ({ isShipInstance: fake.ship }));
vi.mock('../../../utils/asyncLocalStorage', () => ({
  tenantStorage: {}, getCurrentTenantContext: () => undefined,
}));
vi.mock('../services/defectFileAccess', () => ({
  defectFileActor: fake.actor, assertDefectFileAccess: fake.access,
  fileError: (message: string, statusCode = 400, code = 'DEFECT_FILE_ERROR') =>
    Object.assign(new Error(message), { statusCode, code }),
}));
vi.mock('../services/defectFileReadiness', () => ({
  assertLocalC1UploadAvailable: fake.ready, getDefectFileReadiness: async () => ({}),
}));
vi.mock('../services/defectFileStorage', () => ({
  defectFileStore: { write: fake.write, remove: fake.remove, backend: () => 'local' },
  fileHash: (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex'),
}));
vi.mock('../services/defectFileDownload', () => ({}));
vi.mock('../repositories/defectsRepository', () => ({ getDefect: fake.getDefect }));
vi.mock('../services/defectPeerReports', () => ({}));
vi.mock('../services/defectFileCommit', () => ({ hasExternalDefectFiles: () => false }));
vi.mock('../../../middleware/permissions', () => ({
  requirePermission: () => (_req: any, _res: any, next: () => void) => next(),
}));
import * as files from '../controllers/defectFileController';
import { FileScanError } from '../../../services/fileScanService';

const clientFetch = globalThis.fetch;
const vesselUuid = '11111111-1111-4111-a111-111111111111';
const sessionId = '22222222-2222-4222-a222-222222222222';
const defectId = '44444444-4444-4444-a444-444444444444';
const actor = { tenant: 'synthetic-test', userUuid: '33333333-3333-4333-a333-333333333333',
  role: 'Sail Admin', rank: 'Master', name: 'Synthetic', userType: 'Office' };
const pdf = Buffer.from('%PDF-1.4\nsynthetic-summary-fixture');
const filename = 'summary-fixture.pdf';
const scanBody = { status: true, message: 'Virus Scan Completed!',
  data: { infectedFile: [], nonInfectedFiles: [filename] } };
const scanHeaderNames = ['X-File-Scan', 'X-File-Scan-Ref', 'X-File-Scan-Ms'];
let server: Server, base: string;

beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => {
    if (req.headers['x-fixture-expose']) {
      res.setHeader('Access-Control-Expose-Headers', String(req.headers['x-fixture-expose']));
    }
    next();
  });
  // Same middleware order as the two production route registrations.
  for (const path of ['/defects/file-staging/:section', '/defects/:defectId/file-staging/:section']) {
    app.post(path, files.authorizeMutation, files.uploadBody, files.stage);
  }
  app.get('/unrelated', files.fileHandler(async () => {
    throw new FileScanError('SCANNER_UNAVAILABLE', {
      result: 'unavailable', scanRef: 'scn_not-for-this-route', durationMs: 1,
    });
  }));
  server = await new Promise<Server>(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fake.fetch);
  vi.stubEnv('SCAN_API_URL', 'https://private-scanner-sentinel.example/scan');
  vi.stubEnv('SCAN_API_KEY', '');
  vi.stubEnv('SCAN_TIMEOUT_MS', '30000');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  fake.actor.mockResolvedValue(actor);
  fake.ship.mockResolvedValue(false);
  fake.access.mockResolvedValue(undefined); fake.ready.mockResolvedValue(undefined);
  fake.write.mockResolvedValue(undefined);
  fake.getDefect.mockResolvedValue({ duuid: defectId, vesselId: vesselUuid });
  fake.fetch.mockImplementation(async () => new Response(JSON.stringify(scanBody),
    { headers: { 'content-type': 'application/json' } }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function upload(path: string, expose?: string, bytes = pdf, fileName = filename) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), fileName);
  form.append('vesselUuid', vesselUuid); form.append('sessionId', sessionId);
  const response = await clientFetch(`${base}${path}`, {
    method: 'POST', body: form,
    headers: { Origin: 'https://permitted-client.example', ...(expose ? { 'x-fixture-expose': expose } : {}) },
  });
  return { response, body: await response.json() };
}
function logEvents() {
  return vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
    .filter(event => event.event === 'file-scan');
}
function checkDiagnostics(response: Response, result: string) {
  expect(response.headers.get('X-File-Scan')).toBe(result);
  const scanRef = response.headers.get('X-File-Scan-Ref');
  const duration = response.headers.get('X-File-Scan-Ms');
  expect(scanRef).toMatch(/^scn_[0-9a-f-]{36}$/);
  expect(duration).toMatch(/^\d+$/);
  expect(Number.isSafeInteger(Number(duration))).toBe(true);
  const exposed = response.headers.get('Access-Control-Expose-Headers')!.toLowerCase().split(/,\s*/);
  for (const name of scanHeaderNames) expect(exposed).toContain(name.toLowerCase());
  expect(logEvents()).toEqual([expect.objectContaining({
    scanRef, durationMs: Number(duration), result, module: 'defects', size: pdf.length,
  })]);
  return scanRef;
}

describe.each([
  ['new', '/defects/file-staging/'],
  ['existing', `/defects/${defectId}/file-staging/`],
])('%s Defect scan diagnostics over HTTP', (_label, prefix) => {
  it.each(DEFECT_SECTIONS)('%s clean: headers only; attachment body and manifest unchanged', async section => {
    const { response, body } = await upload(`${prefix}${section}`);
    expect(response.status).toBe(201);
    checkDiagnostics(response, 'clean');
    const manifest = JSON.parse(fake.write.mock.calls[1][1].toString());
    expect(body).toEqual({ ...manifest.attachment, stagedRef: manifest.token });
    for (const data of [body, manifest, manifest.attachment]) {
      for (const key of ['scan', 'scanRef', 'durationMs', 'scanContext', 'onScanResult']) {
        expect(data).not.toHaveProperty(key);
      }
    }
    expect(fake.fetch).toHaveBeenCalledOnce();
    expect(fake.write).toHaveBeenCalledTimes(2);
    expect(fake.write.mock.calls[0][1]).toEqual(pdf);
  });
  it.each(DEFECT_SECTIONS)('%s rejected: error reference and headers match the log', async section => {
    fake.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...scanBody,
      internalScanId: 'private-id-sentinel', malwareName: 'private-malware-sentinel',
      data: { infectedFile: ['private-malware-sentinel'], nonInfectedFiles: [] } }),
    { headers: { 'content-type': 'application/json' } }));
    const { response, body } = await upload(`${prefix}${section}`);
    expect(response.status).toBe(422);
    const scanRef = checkDiagnostics(response, 'rejected');
    expect(body).toEqual({ error: 'This file could not be verified as safe and was not saved.',
      code: 'FILE_REJECTED_BY_SCAN', scanRef });
    expect(fake.write).not.toHaveBeenCalled(); expect(fake.remove).not.toHaveBeenCalled();
    expect(fake.fetch).toHaveBeenCalledOnce();
    const visible = JSON.stringify({ body, headers: [...response.headers], logs: logEvents() });
    for (const forbidden of ['private-id-sentinel', 'private-malware-sentinel',
      'private-scanner-sentinel', 'infectedFile', 'nonInfectedFiles', filename, pdf.toString()]) {
      expect(visible).not.toContain(forbidden);
    }
  });
  it.each(DEFECT_SECTIONS)('%s unavailable: no storage, no retry, safe error', async section => {
    fake.fetch.mockRejectedValueOnce(new Error('private-network-sentinel'));
    const { response, body } = await upload(`${prefix}${section}`);
    expect(response.status).toBe(503);
    const scanRef = checkDiagnostics(response, 'unavailable');
    expect(body).toEqual({ error: 'File safety check is temporarily unavailable. Please try again later.',
      code: 'FILE_SCAN_UNAVAILABLE', scanRef });
    expect(fake.write).not.toHaveBeenCalled(); expect(fake.fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify({ body, logs: logEvents() })).not.toContain('private-network-sentinel');
  });
  it.each(DEFECT_SECTIONS)('%s confirmed ship: skipped headers, unchanged success body, no scan call', async section => {
    fake.ship.mockResolvedValueOnce(true);
    const { response, body } = await upload(`${prefix}${section}`);
    expect(response.status).toBe(201);
    checkDiagnostics(response, 'skipped');
    const manifest = JSON.parse(fake.write.mock.calls[1][1].toString());
    expect(body).toEqual({ ...manifest.attachment, stagedRef: manifest.token });
    expect(fake.fetch).not.toHaveBeenCalled();
  });
});

describe('scan correlation, isolation and fail-closed cases', () => {
  it.each(['Content-Disposition, x-file-scan', '*', 'X-Existing-Header'])('merges exposed headers without duplicates: %s', async existing => {
    const { response } = await upload('/defects/file-staging/part-b', existing);
    const names = response.headers.get('Access-Control-Expose-Headers')!.toLowerCase().split(/,\s*/);
    for (const name of existing.toLowerCase().split(/,\s*/)) expect(names).toContain(name);
    for (const name of scanHeaderNames) expect(names.filter(n => n === name.toLowerCase())).toHaveLength(1);
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect(response.headers.has('Access-Control-Allow-Credentials')).toBe(false);
  });
  it('merges exposed headers on scan errors too', async () => {
    fake.ship.mockRejectedValueOnce(new Error('private-role-sentinel'));
    const { response, body } = await upload('/defects/file-staging/part-b', 'X-Existing');
    expect(response.status).toBe(503);
    expect(body.scanRef).toBe(checkDiagnostics(response, 'unavailable'));
    expect(response.headers.get('Access-Control-Expose-Headers')).toContain('X-Existing');
    expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
    expect(JSON.stringify(logEvents())).not.toContain('private-role-sentinel');
  });
  it.each([undefined, null, 'SHIP-fake'])('does not treat an invalid role result %s as a ship', async value => {
    fake.ship.mockResolvedValueOnce(value);
    const { response, body } = await upload('/defects/file-staging/part-b');
    expect(response.status).toBe(503);
    expect(body.scanRef).toBe(checkDiagnostics(response, 'unavailable'));
    expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
  });
  it('includes installation-role lookup time in the duration', async () => {
    fake.ship.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(false), 20)));
    const { response } = await upload('/defects/file-staging/part-b');
    checkDiagnostics(response, 'clean');
    expect(Number(response.headers.get('X-File-Scan-Ms'))).toBeGreaterThanOrEqual(15);
  });
  it.each(['config', 'key', 'malformed', 'timeout', 'not-clean'])('returns correlated diagnostics for %s', async failure => {
    if (failure === 'config') vi.stubEnv('SCAN_API_URL', '');
    if (failure === 'key') vi.stubEnv('SCAN_API_KEY', 'private-key-sentinel');
    if (failure === 'malformed') fake.fetch.mockResolvedValueOnce(new Response('{"raw":"private-raw-sentinel"}',
      { headers: { 'content-type': 'application/json' } }));
    if (failure === 'not-clean') fake.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...scanBody,
      data: { infectedFile: [], nonInfectedFiles: [] } }), { headers: { 'content-type': 'application/json' } }));
    if (failure === 'timeout') {
      vi.stubEnv('SCAN_TIMEOUT_MS', '10');
      fake.fetch.mockImplementationOnce((_url: unknown, options: RequestInit) => new Promise((_resolve, reject) => {
        options.signal!.addEventListener('abort', () => reject(new Error('private-timeout-sentinel')), { once: true });
      }));
    }
    const { response, body } = await upload('/defects/file-staging/part-b');
    expect(response.status).toBe(failure === 'not-clean' ? 422 : 503);
    expect(body.scanRef).toBe(checkDiagnostics(response, failure === 'not-clean' ? 'rejected' : 'unavailable'));
    expect(fake.write).not.toHaveBeenCalled();
    const visible = JSON.stringify({ body, headers: [...response.headers], logs: logEvents() });
    for (const forbidden of ['private-key-sentinel', 'private-raw-sentinel', 'private-timeout-sentinel',
      'private-scanner-sentinel', filename, pdf.toString()]) expect(visible).not.toContain(forbidden);
    expect(fake.fetch.mock.calls.length).toBeLessThanOrEqual(1);
  });
  it('leaves pre-scan validation errors unchanged, without fake scan diagnostics', async () => {
    const { response, body } = await upload('/defects/file-staging/part-b', undefined, Buffer.from('not-a-pdf'));
    expect(response.status).toBe(400);
    expect(body).toEqual({ error: 'The file content does not match a supported PDF, JPG or PNG file.',
      code: 'DEFECT_FILE_ERROR' });
    for (const header of [...scanHeaderNames, 'Access-Control-Expose-Headers']) expect(response.headers.has(header)).toBe(false);
    expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
    expect(logEvents()).toEqual([]);
  });
  it('leaves non-scan storage errors distinct from the clean scan decision', async () => {
    fake.write.mockRejectedValueOnce(new Error('private-storage-sentinel'));
    const { response, body } = await upload('/defects/file-staging/part-b');
    expect(response.status).toBe(500);
    checkDiagnostics(response, 'clean');
    expect(body).toEqual({ error: 'The file operation failed. Please retry.', code: 'DEFECT_FILE_ERROR' });
  });
  it('does not expose scan diagnostics through the shared handler on other routes', async () => {
    const response = await clientFetch(`${base}/unrelated`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'File safety check is temporarily unavailable. Please try again later.', code: 'FILE_SCAN_UNAVAILABLE',
    });
    for (const header of [...scanHeaderNames, 'Access-Control-Expose-Headers']) expect(response.headers.has(header)).toBe(false);
  });
  it('keeps concurrent requests on separate references and logs once per request', async () => {
    const uploads = await Promise.all(DEFECT_SECTIONS.map(section => upload(`/defects/file-staging/${section}`)));
    const refs = uploads.map(({ response, body }) => {
      expect(response.status).toBe(201); expect(body).not.toHaveProperty('scan');
      return response.headers.get('X-File-Scan-Ref');
    });
    expect(new Set(refs).size).toBe(3);
    expect(logEvents().map(event => event.scanRef).sort()).toEqual(refs.sort());
    expect(fake.fetch).toHaveBeenCalledTimes(3);
  });
});

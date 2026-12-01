import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
const fake = vi.hoisted(() => ({
  fetch: vi.fn(), ship: vi.fn(), parse: vi.fn(), preview: vi.fn(), vessel: vi.fn(), events: [] as string[],
}));
vi.mock('xlsx', () => ({ read: fake.parse }));
vi.mock('../../../db', () => ({ getDb: async () => ({}) }));
vi.mock('../../../utils/tenantConnectionManager', () => ({ captureTenantFromReq: () => async (fn: any) => fn() }));
vi.mock('../../sync/syncRole', () => ({ isShipInstance: fake.ship }));
vi.mock('../../components/services/classRegulatoryAccess', () => ({
  requireSectionHIdentity: (req: any, res: any, next: any) => {
    if (req.headers['x-fixture-deny']) return res.status(403).json({ error: 'Access denied' });
    req.sectionHActor = { userId: 'fixture-user', userType: 'Office', role: 'Sail Admin' }; next();
  },
  requireSectionHOffice: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../controllers/bulkController', () => ({ storeUploadedFile: vi.fn() }));
vi.mock('../services/classRegulatoryTemplate', () => ({
  classRegulatoryErrorWorkbook: vi.fn(), classRegulatoryTemplate: vi.fn(),
}));
vi.mock('../services/classRegulatoryImport', () => ({
  importVessel: fake.vessel, importMode: (mode: string) => mode, previewSectionHImport: fake.preview,
  commitSectionHImport: vi.fn(), previewErrorRows: vi.fn(), sectionHPreview: vi.fn(), selectedSectionHRows: vi.fn(),
}));
import router from '../classRegulatoryRoutes';
const realFetch = globalThis.fetch;
let server: Server, base: string;
function form(name = 'fixture.xlsx') {
  const body = new FormData();
  body.append('file', new Blob(['fixture workbook bytes']), name);
  body.append('vesselId', 'fixture-vessel'); body.append('type', 'class-regulatory'); body.append('mode', 'upsert');
  return body;
}
beforeAll(async () => {
  const app = express();
  app.use((_req, res, next) => { res.setHeader('Access-Control-Expose-Headers', 'Existing-Header'); next(); });
  app.use(router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.statusCode || 500).json({ error: error.message }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as any).port}/bulk/class-regulatory`;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => {
  vi.clearAllMocks(); fake.events = [];
  fake.ship.mockResolvedValue(false); fake.vessel.mockResolvedValue({ vuuid: 'fixture-vessel' });
  fake.parse.mockImplementation(() => { fake.events.push('parse'); return { SheetNames: ['Import'] }; });
  fake.preview.mockImplementation(async () => { fake.events.push('preview-cache'); return { fileToken: 'fixture-token', summary: { errors: 0 } }; });
  vi.stubEnv('SCAN_API_URL', 'https://scanner.example/scan'); vi.stubEnv('SCAN_API_KEY', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  fake.fetch.mockImplementation(async () => {
    fake.events.push('scan');
    return new Response(JSON.stringify({ status: true, message: 'Virus Scan Completed!',
      data: { infectedFile: [], nonInfectedFiles: ['fixture.xlsx'] } }),
    { headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fake.fetch);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe.each(['sheets', 'dry-run'])('Classification & Regulatory %s', endpoint => {
  it('checks the vessel, scans once, then parses/caches without changing successful JSON', async () => {
    const res = await realFetch(`${base}/${endpoint}`, { method: 'POST', body: form() });
    expect(res.status).toBe(200);
    expect(fake.vessel).toHaveBeenCalledOnce(); expect(fake.fetch).toHaveBeenCalledOnce();
    expect(fake.events).toEqual(['scan', endpoint === 'sheets' ? 'parse' : 'preview-cache']);
    expect(await res.json()).toEqual(endpoint === 'sheets' ? { sheets: ['Import'] } : { fileToken: 'fixture-token', summary: { errors: 0 } });
    expect(res.headers.get('X-File-Scan')).toBe('clean');
    expect(res.headers.get('Access-Control-Expose-Headers')).toContain('Existing-Header');
  });
  it.each(['rejected', 'unavailable', 'skipped'])('returns truthful %s diagnostics with no extra call', async outcome => {
    if (outcome === 'skipped') fake.ship.mockResolvedValueOnce(true);
    else if (outcome === 'unavailable') fake.fetch.mockRejectedValueOnce(new Error('private scanner failure'));
    else fake.fetch.mockResolvedValueOnce(new Response(JSON.stringify({
      status: true, message: 'Virus Scan Completed!', data: { infectedFile: ['private-malware'], nonInfectedFiles: [] },
    }), { headers: { 'content-type': 'application/json' } }));
    const res = await realFetch(`${base}/${endpoint}`, { method: 'POST', body: form() });
    const body = await res.json();
    expect(res.status).toBe(outcome === 'rejected' ? 422 : outcome === 'unavailable' ? 503 : 200);
    expect(res.headers.get('X-File-Scan')).toBe(outcome);
    const ref = res.headers.get('X-File-Scan-Ref');
    expect(ref).toMatch(/^scn_/);
    const log = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line))).find(value => value.scanRef === ref);
    expect(log).toMatchObject({ result: outcome, durationMs: Number(res.headers.get('X-File-Scan-Ms')) });
    if (outcome !== 'skipped') {
      expect(body.scanRef).toBe(ref); expect(fake.parse).not.toHaveBeenCalled(); expect(fake.preview).not.toHaveBeenCalled();
    }
    expect(JSON.stringify(body)).not.toMatch(/private|scanner\.example|infectedFile/);
    expect(fake.fetch.mock.calls.length).toBe(outcome === 'skipped' ? 0 : 1);
  });
  it('keeps access denial before scanning', async () => {
    const res = await realFetch(`${base}/${endpoint}`, { method: 'POST', body: form(), headers: { 'x-fixture-deny': '1' } });
    expect(res.status).toBe(403); expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.preview).not.toHaveBeenCalled();
  });
  it('does not scan invalid file types', async () => {
    const res = await realFetch(`${base}/${endpoint}`, { method: 'POST', body: form('fixture.txt') });
    expect(res.status).toBe(400); expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.parse).not.toHaveBeenCalled();
  });
});

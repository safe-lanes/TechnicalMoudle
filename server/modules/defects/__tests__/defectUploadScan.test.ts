import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { DEFECT_SECTIONS } from '@shared/defectAttachments';
const fake = vi.hoisted(() => ({
  ship: vi.fn(), access: vi.fn(), ready: vi.fn(), fetch: vi.fn(),
  write: vi.fn(), remove: vi.fn(), backend: vi.fn(() => 'local'),
}));
vi.mock('../../sync/syncRole', () => ({ isShipInstance: fake.ship }));
vi.mock('../services/defectFileAccess', () => ({
  assertDefectFileAccess: fake.access,
  fileError: (message: string, statusCode = 400, code = 'DEFECT_FILE_ERROR') =>
    Object.assign(new Error(message), { statusCode, code }),
}));
vi.mock('../services/defectFileReadiness', () => ({ assertLocalC1UploadAvailable: fake.ready }));
vi.mock('../services/defectFileStorage', () => ({
  defectFileStore: { write: fake.write, remove: fake.remove, backend: fake.backend },
  fileHash: (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex'),
}));
import { stageDefectFile } from '../services/defectFileStaging';
const actor = { tenant: 'synthetic-test', userUuid: '33333333-3333-4333-a333-333333333333',
  role: 'Sail Admin', rank: 'Master', name: 'Synthetic', userType: 'Office' as const };
const input = { vesselUuid: '11111111-1111-4111-a111-111111111111',
  sessionId: '22222222-2222-4222-a222-222222222222', section: 'part-b' as const };
const pdf = { originalname: 'proof.pdf', buffer: Buffer.from('%PDF-1.4\nsynthetic fixture'), mimetype: 'application/pdf' };
const body = { status: true, message: 'Virus Scan Completed!',
  data: { infectedFile: [], nonInfectedFiles: [pdf.originalname] } };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fake.fetch);
  vi.stubEnv('SCAN_API_URL', 'https://scanner.example/scan');
  vi.stubEnv('SCAN_TIMEOUT_MS', '30000');
  vi.stubEnv('SCAN_API_KEY', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  fake.ship.mockResolvedValue(false);
  fake.access.mockResolvedValue(undefined); fake.ready.mockResolvedValue(undefined);
  fake.write.mockResolvedValue(undefined);
  fake.fetch.mockImplementation(async () => new Response(JSON.stringify(body),
    { headers: { 'content-type': 'application/json' } }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Defects shore upload scan before staging (no DB or real storage)', () => {
  it.each(DEFECT_SECTIONS)('%s rejects infected files before binary or manifest writes', async section => {
    fake.fetch.mockResolvedValue(new Response(JSON.stringify({ ...body,
      data: { infectedFile: [pdf.originalname], nonInfectedFiles: [] } }),
    { headers: { 'content-type': 'application/json' } }));
    await expect(stageDefectFile(actor, { ...input, section }, pdf))
      .rejects.toMatchObject({ statusCode: 422, code: 'FILE_REJECTED_BY_SCAN' });
    expect(fake.write).not.toHaveBeenCalled();
    expect(fake.remove).not.toHaveBeenCalled();
    expect(fake.backend).not.toHaveBeenCalled();
  });
  it.each(DEFECT_SECTIONS)('%s saves the same bytes and manifest only after a clean result', async section => {
    fake.fetch.mockImplementation(async () => {
      expect(fake.access).toHaveBeenCalled();
      expect(fake.ready).toHaveBeenCalled();
      expect(fake.write).not.toHaveBeenCalled();
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    });
    const staged = await stageDefectFile(actor, { ...input, section }, pdf);
    expect(fake.fetch).toHaveBeenCalledOnce();
    expect(fake.write).toHaveBeenCalledTimes(2);
    expect(fake.write.mock.calls[0][0]).toMatch(/\.bin$/);
    expect(fake.write.mock.calls[0][1]).toEqual(pdf.buffer);
    expect(fake.write.mock.calls[0].slice(2)).toEqual(['local', true]);
    const manifest = JSON.parse(fake.write.mock.calls[1][1].toString());
    expect(manifest).toMatchObject({ tenant: actor.tenant, sessionId: input.sessionId,
      vesselUuid: input.vesselUuid, section, attachment: { sha256: staged.sha256 } });
    expect(staged).not.toHaveProperty('data');
    expect(manifest).not.toHaveProperty('signal');
  });
  it('covers existing-defect staging through the same gate', async () => {
    const duuid = '44444444-4444-4444-a444-444444444444';
    const staged = await stageDefectFile(actor, input, pdf, { duuid, vesselId: input.vesselUuid });
    expect(fake.fetch).toHaveBeenCalledOnce();
    expect(staged.fileKey).toContain(duuid);
  });
  it('reports scan status outside the attachment metadata and does not claim ship files were scanned', async () => {
    const report = vi.fn();
    const staged = await stageDefectFile(actor, { ...input, onScanResult: report }, pdf);
    expect(report).toHaveBeenLastCalledWith({
      result: 'clean', scanRef: expect.stringMatching(/^scn_/), durationMs: expect.any(Number),
    });
    expect(staged).not.toHaveProperty('scanResult');
    const manifest = JSON.parse(fake.write.mock.calls[1][1].toString());
    expect(manifest).not.toHaveProperty('onScanResult');
    fake.ship.mockResolvedValue(true);
    await stageDefectFile(actor, { ...input, onScanResult: report }, pdf);
    expect(report).toHaveBeenLastCalledWith({
      result: 'skipped', scanRef: expect.stringMatching(/^scn_/), durationMs: expect.any(Number),
    });
  });
  it('keeps new staging empty on missing config, malformed responses and network failure', async () => {
    vi.stubEnv('SCAN_API_URL', '');
    await expect(stageDefectFile(actor, input, pdf)).rejects.toMatchObject({ statusCode: 503 });
    expect(fake.fetch).not.toHaveBeenCalled();
    vi.stubEnv('SCAN_API_URL', 'https://scanner.example/scan');
    fake.fetch.mockResolvedValueOnce(new Response('{}', { headers: { 'content-type': 'application/json' } }));
    await expect(stageDefectFile(actor, input, pdf)).rejects.toMatchObject({ code: 'FILE_SCAN_UNAVAILABLE' });
    fake.fetch.mockRejectedValueOnce(new Error('synthetic outage'));
    await expect(stageDefectFile(actor, input, pdf)).rejects.toMatchObject({ code: 'FILE_SCAN_UNAVAILABLE' });
    expect(fake.write).not.toHaveBeenCalled();
  });
  it('keeps staging empty on timeout', async () => {
    vi.stubEnv('SCAN_TIMEOUT_MS', '10');
    fake.fetch.mockImplementation((_url: unknown, opts: RequestInit) => new Promise((_resolve, reject) => {
      opts.signal!.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }));
    await expect(stageDefectFile(actor, input, pdf))
      .rejects.toMatchObject({ statusCode: 503, code: 'FILE_SCAN_UNAVAILABLE', reason: 'SCANNER_TIMEOUT' });
    expect(fake.write).not.toHaveBeenCalled();
  });
  it('keeps existing access, vessel, signature and readiness checks ahead of scanning', async () => {
    fake.access.mockRejectedValueOnce(new Error('denied'));
    await expect(stageDefectFile(actor, input, pdf)).rejects.toThrow('denied');
    await expect(stageDefectFile(actor, input, pdf, { vesselId: 'other' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(stageDefectFile(actor, input, { ...pdf, buffer: Buffer.from('invalid') })).rejects.toThrow('content');
    fake.ready.mockRejectedValueOnce(new Error('not ready'));
    await expect(stageDefectFile(actor, input, pdf)).rejects.toThrow('not ready');
    expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.write).not.toHaveBeenCalled();
  });
  it('leaves ship uploads unchanged even without scanner configuration (installation, not user type)', async () => {
    fake.ship.mockResolvedValue(true);
    vi.stubEnv('SCAN_API_URL', '');
    await stageDefectFile(actor, input, pdf);
    expect(fake.fetch).not.toHaveBeenCalled(); expect(fake.write).toHaveBeenCalledTimes(2);
    fake.write.mockClear(); fake.ship.mockResolvedValue(false);
    await expect(stageDefectFile({ ...actor, userType: 'Ship' }, input, pdf)).rejects.toMatchObject({ statusCode: 503 });
    expect(fake.write).not.toHaveBeenCalled();
  });
  it('unknown or failed installation lookup never silently skips the scan', async () => {
    fake.ship.mockRejectedValueOnce(new Error('lookup failed'));
    await expect(stageDefectFile(actor, input, pdf)).rejects.toMatchObject({ statusCode: 503 });
    expect(fake.write).not.toHaveBeenCalled(); expect(fake.fetch).not.toHaveBeenCalled();
    fake.ship.mockResolvedValue(false); // syncRole maps UNKNOWN to false.
    await stageDefectFile(actor, input, pdf);
    expect(fake.fetch).toHaveBeenCalledOnce();
  });
});

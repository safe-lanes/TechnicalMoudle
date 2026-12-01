import { describe, expect, it, vi } from 'vitest';
import { createFileScanner, FileScanError, interpretScanResponse } from '../fileScanService';

const input = { buffer: Buffer.from('%PDF-1.4\nsynthetic fixture'), fileName: 'fixture.pdf',
  mimeType: 'application/pdf', context: { route: 'fixture-upload', module: 'fixture' } };
const clean = () => ({ status: true, message: 'Virus Scan Completed!',
  data: { infectedFile: [], nonInfectedFiles: [input.fileName] } });
const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json; charset=utf-8' },
});
const fixture = (fetcher = vi.fn<typeof fetch>(async () => json(clean())),
  env: Record<string, string | undefined> = { SCAN_API_URL: 'https://scanner.example/scan' }) => {
  const log = vi.fn();
  return { scan: createFileScanner({ env: () => env, fetch: fetcher, log }), fetcher, log };
};

describe('strict scanner response interpretation', () => {
  it('accepts the observed explicit complete single-file response', () => {
    expect(interpretScanResponse(clean(), input.fileName)).toEqual({ result: 'clean' });
  });
  it.each([
    null, {}, { clean: true }, { status: true }, { ...clean(), status: 'true' },
    { ...clean(), status: false }, { ...clean(), message: 'pending' },
    { ...clean(), data: { nonInfectedFiles: [input.fileName] } },
    { ...clean(), data: { infectedFile: 'none', nonInfectedFiles: [input.fileName] } },
  ])('rejects an unknown, malformed, non-final or unsuccessful response: %j', body => {
    expect(interpretScanResponse(body, input.fileName)).toMatchObject({ result: 'rejected', reason: 'SCANNER_ERROR' });
  });
  it.each([{ files: [] }, { files: ['another.pdf'] }, { files: [input.fileName, 'another.pdf'] }])('rejects unmatched/partial file results: %j', ({ files }) => {
    expect(interpretScanResponse({ ...clean(), data: { infectedFile: [], nonInfectedFiles: files } }, input.fileName))
      .toEqual({ result: 'rejected', reason: 'NOT_CLEAN' });
  });
  it('does not let a clean list override an infected result', () => {
    expect(interpretScanResponse({ ...clean(), data: { infectedFile: [input.fileName],
      nonInfectedFiles: [input.fileName] } }, input.fileName)).toEqual({ result: 'rejected', reason: 'INFECTED' });
  });
});

describe('server scanner transport without external calls', () => {
  it('sends exact bytes once as files, prevents redirects and logs no content or filename', async () => {
    const f = fixture();
    expect(await f.scan(input)).toMatchObject({ result: 'clean', durationMs: expect.any(Number) });
    expect(f.fetcher).toHaveBeenCalledOnce();
    const [url, options] = f.fetcher.mock.calls[0];
    expect(url).toBe('https://scanner.example/scan');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
    const form = options!.body as FormData;
    expect([...form.keys()]).toEqual(['files']);
    const sent = form.get('files') as File;
    expect(sent.name).toBe(input.fileName);
    expect(sent.type).toBe(input.mimeType);
    expect(Buffer.from(await sent.arrayBuffer())).toEqual(input.buffer);
    expect(f.log).toHaveBeenCalledOnce();
    const event = JSON.stringify(f.log.mock.calls);
    expect(event).not.toContain(input.fileName);
    expect(event).not.toContain(input.buffer.toString());
  });
  it.each([
    {}, { SCAN_API_URL: 'bad' }, { SCAN_API_URL: 'http://scanner.example/scan' },
    { SCAN_API_URL: 'https://user:password@scanner.example/scan' },
    { SCAN_API_URL: 'https://scanner.example/scan', SCAN_TIMEOUT_MS: 'NaN' },
    { SCAN_API_URL: 'https://scanner.example/scan', SCAN_TIMEOUT_MS: '0' },
    { SCAN_API_URL: 'https://scanner.example/scan', SCAN_TIMEOUT_MS: '120001' },
    { SCAN_API_URL: 'https://scanner.example/scan', SCAN_API_KEY: 'synthetic-test-key' },
  ])('fails closed without a network call for invalid config %j', async env => {
    const f = fixture(undefined, env);
    expect(await f.scan(input)).toMatchObject({ result: 'rejected', reason: 'SCANNER_NOT_CONFIGURED' });
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it.each([301, 400, 429, 500, 503])('rejects HTTP %s without retry', async status => {
    const f = fixture(vi.fn(async () => new Response('{}', { status })));
    expect(await f.scan(input)).toMatchObject({ result: 'rejected', reason: 'SCANNER_ERROR' });
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it.each([
    () => new Response('welcome To file scanner'),
    () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    () => new Response('x'.repeat(16 * 1024 + 1), { headers: { 'content-type': 'application/json' } }),
  ])('rejects non-JSON, malformed and oversized responses', async response => {
    const f = fixture(vi.fn(async () => response()));
    expect(await f.scan(input)).toMatchObject({ result: 'rejected', reason: 'SCANNER_ERROR' });
  });
  it('rejects network errors once without exposing the underlying error', async () => {
    const f = fixture(vi.fn(async () => { throw new Error('private network details'); }));
    expect(await f.scan(input)).toMatchObject({ result: 'rejected', reason: 'SCANNER_UNAVAILABLE' });
    expect(f.fetcher).toHaveBeenCalledOnce();
    expect(JSON.stringify(f.log.mock.calls)).not.toContain('private network details');
  });
  it('aborts timeout without retry', async () => {
    const f = fixture(vi.fn((_url, options) => new Promise<Response>((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    })), { SCAN_API_URL: 'https://scanner.example/scan', SCAN_TIMEOUT_MS: '10' });
    expect(await f.scan(input)).toMatchObject({ result: 'rejected', reason: 'SCANNER_TIMEOUT' });
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it('does not send a request for an already disconnected client', async () => {
    const c = new AbortController(); c.abort();
    const f = fixture();
    expect(await f.scan({ ...input, signal: c.signal })).toMatchObject({ result: 'rejected' });
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('cancels an in-flight request when the client disconnects', async () => {
    const c = new AbortController();
    const fetcher = vi.fn((_url: any, options: any) => new Promise<Response>((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const f = fixture(fetcher);
    const result = f.scan({ ...input, signal: c.signal });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    c.abort();
    expect(await result).toMatchObject({ result: 'rejected', reason: 'SCANNER_UNAVAILABLE' });
  });
  it('bounds scans at three and rejects overflow instead of creating an unbounded queue', async () => {
    const finish: Array<() => void> = [];
    let active = 0, peak = 0;
    const f = fixture(vi.fn(() => new Promise<Response>(resolve => {
      active++; peak = Math.max(peak, active);
      finish.push(() => { active--; resolve(json(clean())); });
    })));
    const scans = Array.from({ length: 16 }, () => f.scan(input));
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(3));
    expect(await scans[15]).toMatchObject({ result: 'rejected', reason: 'SCANNER_UNAVAILABLE' });
    for (let count = 0; count < 15; count++) {
      await vi.waitFor(() => expect(finish.length).toBeGreaterThan(0));
      finish.shift()!();
    }
    expect((await Promise.all(scans)).filter(r => r.result === 'clean')).toHaveLength(15);
    expect(peak).toBe(3);
  });
  it('logging failure cannot turn a rejection into success', async () => {
    const scan = createFileScanner({ env: () => ({}), fetch: vi.fn(),
      log: () => { throw new Error('logger unavailable'); } });
    expect(await scan(input)).toMatchObject({ result: 'rejected' });
  });
  it.each(['INFECTED', 'NOT_CLEAN', 'SCANNER_ERROR', 'SCANNER_TIMEOUT',
    'SCANNER_UNAVAILABLE', 'SCANNER_NOT_CONFIGURED'] as const)('maps %s to the agreed public error', reason => {
    const error = new FileScanError(reason);
    const rejected = ['INFECTED', 'NOT_CLEAN'].includes(reason);
    expect(error.statusCode).toBe(rejected ? 422 : 503);
    expect(error.code).toBe(rejected ? 'FILE_REJECTED_BY_SCAN' : 'FILE_SCAN_UNAVAILABLE');
    expect(error.message).not.toContain(reason);
  });
});

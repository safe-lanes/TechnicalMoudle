import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFECT_LOG_PAGE_SIZES, fetchDefectLog } from '../../../../client/src/pages/defects/useDefectLogPage';

const scope = { selectedVessel: 'a', selectedVesselName: 'alpha', selectedVesselNames: [], search: 'pump' };
const data = { items: [], total: 0, page: 1, pageSize: 100, totalPages: 1 };
afterEach(() => vi.unstubAllGlobals());

describe('ordinary Defect Log fetch errors', () => {
  it.each(DEFECT_LOG_PAGE_SIZES)('sends selected size %i outside the frozen matching scope, with cancellation intact', async size => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ...data, pageSize: size }));
    vi.stubGlobal('fetch', fetcher);
    const signal = new AbortController().signal;
    await fetchDefectLog(scope, 1, false, signal, size);
    const [url, options] = fetcher.mock.calls[0];
    const params = new URL(String(url), 'https://example.test').searchParams;
    expect(params.get('pageSize')).toBe(String(size));
    expect(params.get('page')).toBe('1');
    expect(JSON.parse(params.get('match')!)).toMatchObject(scope);
    expect(JSON.parse(params.get('match')!)).not.toHaveProperty('pageSize');
    expect(options.signal).toBe(signal);
  });
  it('leaves old ordinary callers unchanged and never sends a table size for exports', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json(data)));
    vi.stubGlobal('fetch', fetcher);
    await fetchDefectLog(scope, 1);
    for (const size of DEFECT_LOG_PAGE_SIZES) await fetchDefectLog(scope, 1, true, undefined, size);
    expect(fetcher.mock.calls.every(([url]) => !new URL(String(url), 'https://example.test').searchParams.has('pageSize'))).toBe(true);
  });
  it.each([
    { pageSize: 100 }, { pageSize: 0 }, { pageSize: 10.5 }, { total: -1 },
    { page: 0 }, { totalPages: 0 }, { totalPages: 2 },
    { total: 11, totalPages: 2 }, { items: [{}] },
  ])('rejects mismatched or inconsistent ordinary response metadata %j', async invalid => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...data, pageSize: 10, ...invalid })));
    await expect(fetchDefectLog(scope, 1, false, undefined, 10)).rejects.toThrow('Invalid Defect Log response');
  });
  it.each([400, 401, 403, 500])('reports safe HTTP %i context without reading the error body', async status => {
    const response = new Response('secret token SQL internal details', { status, statusText: 'Private server details' });
    const read = vi.spyOn(response, 'text');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(fetchDefectLog(scope, 1)).rejects.toThrow(`Failed to fetch defects (HTTP ${status})`);
    expect(response.bodyUsed).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('distinguishes connection failure and retries the same scope successfully', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('sensitive connection detail'))
      .mockResolvedValueOnce(Response.json(data));
    vi.stubGlobal('fetch', fetcher);
    await expect(fetchDefectLog(scope, 2)).rejects.toThrow('Could not connect to load Defect Log records');
    await expect(fetchDefectLog(scope, 2)).resolves.toEqual(data);
    for (const [url] of fetcher.mock.calls) {
      const params = new URL(String(url), 'https://example.test').searchParams;
      expect(params.get('page')).toBe('2');
      expect(JSON.parse(params.get('match')!)).toMatchObject(scope);
      expect(params.has('export')).toBe(false);
    }
  });

  it('preserves abort rejection rather than displaying it as a connection failure', async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = new DOMException('Cancelled', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abort));
    await expect(fetchDefectLog(scope, 1, false, controller.signal)).rejects.toBe(abort);
  });

  it.each(['not JSON: private details', 'null', '{}', '{"items":null,"total":0,"page":1}'])(
    'fails safely for an invalid ordinary response %s', async body => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
      await expect(fetchDefectLog(scope, 1)).rejects.toThrow('Invalid Defect Log response');
    },
  );

  it('preserves export HTTP and connection error behaviour and export request parameters', async () => {
    const failure = new TypeError('Original export connection error');
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockRejectedValueOnce(failure);
    vi.stubGlobal('fetch', fetcher);
    await expect(fetchDefectLog(scope, 1, true)).rejects.toThrow('Failed to fetch complete Defect Log export');
    await expect(fetchDefectLog(scope, 1, true)).rejects.toBe(failure);
    expect(fetcher.mock.calls.every(([url]) => new URL(String(url), 'https://example.test')
      .searchParams.get('export') === 'true')).toBe(true);
  });
});

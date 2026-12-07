import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchDefectLog } from '../../../../client/src/pages/defects/useDefectLogPage';

const scope = { selectedVessel: 'a', selectedVesselName: 'alpha', selectedVesselNames: [], search: 'pump' };
const data = { items: [], total: 0, page: 1, pageSize: 100, totalPages: 1 };
afterEach(() => vi.unstubAllGlobals());

describe('ordinary Defect Log fetch errors', () => {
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

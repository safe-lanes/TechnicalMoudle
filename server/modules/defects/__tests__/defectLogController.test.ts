import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
vi.mock('../paging/defectLogReader', () => ({ readDefectLog: vi.fn() }));
import { readDefectLog } from '../paging/defectLogReader';
import { getDefectLogPage } from '../paging/defectLogController';

const match = { locale: 'en-US', timeZone: 'Asia/Kolkata', now: '2026-10-29T12:00:00Z' };
const response = () => {
  const res = { status: vi.fn(), json: vi.fn(), once: vi.fn(), off: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
};
beforeEach(() => vi.resetAllMocks());

describe('Defect Log opt-in controller', () => {
  it('defaults omitted size to 100 and forwards browser/vessel scope, not ignored filters', async () => {
    const res = response();
    vi.mocked(readDefectLog).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100, totalPages: 1 });
    await getDefectLogPage({ query: {
      page: '2', vesselId: 'a', vesselIds: 'b,c,',
      match: JSON.stringify({ ...match, search: 'valve', type: 'ignored', fleet: 'ignored' }),
    } } as any, res as any);
    expect(readDefectLog).toHaveBeenCalledWith({
      page: 2, pageSize: 100, vesselId: 'a', vesselIds: ['b', 'c'], match: { ...match, search: 'valve' },
      signal: expect.any(AbortSignal),
    }, false);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ total: 0 }));
  });
  it.each(['10', '25', '50', '100'])('forwards explicit ordinary size %s separately from matching', async pageSize => {
    await getDefectLogPage({ query: { page: '3', pageSize, match: JSON.stringify(match) } } as any, response() as any);
    expect(readDefectLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      page: 3, pageSize: Number(pageSize), match,
    }), false);
  });
  it.each(['0', '-10', '10.5', '101', '20', '1', '999999', 'NaN', '', ' 10 ', '10.0', '010', '1e1',
    ['10'], ['10', '25'], { size: '10' }, null])('rejects invalid ordinary size %j before reading', async pageSize => {
    const res = response();
    await getDefectLogPage({ query: { pageSize, match: JSON.stringify(match) } } as any, res as any);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid Defect Log paging request' });
    expect(readDefectLog).not.toHaveBeenCalled();
  });
  it.each(['10', '25', '50', '100', '', 'invalid', ['10', '25']])('ignores supplied export size %j and keeps metadata at 100', async pageSize => {
    await getDefectLogPage({ query: { pageSize, export: 'true', match: JSON.stringify(match) } } as any, response() as any);
    expect(readDefectLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pageSize: 100 }), true);
  });
  it('requires explicit export=true and defaults ordinary navigation to page 1', async () => {
    for (const flag of [undefined, 'false', '1', 'true']) {
      await getDefectLogPage({ query: { export: flag, match: JSON.stringify(match) } } as any, response() as any);
      expect(vi.mocked(readDefectLog).mock.calls.at(-1))
        .toEqual([expect.objectContaining({ page: 1, pageSize: 100 }), flag === 'true']);
    }
  });
  it.each(['0', '-1', '1.5', 'NaN', '1000001'])('rejects invalid page %s before a read', async page => {
    const res = response();
    await getDefectLogPage({ query: { page, match: JSON.stringify(match) } } as any, res as any);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(readDefectLog).not.toHaveBeenCalled();
  });
  it.each([
    '{broken', '{}', JSON.stringify({ ...match, now: 'invalid' }),
    JSON.stringify({ ...match, timeZone: 'Not/AZone' }),
    JSON.stringify({ ...match, locale: '?' }),
  ])('rejects invalid browser context without defaults: %s', async invalid => {
    const res = response();
    await getDefectLogPage({ query: { match: invalid } } as any, res as any);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(readDefectLog).not.toHaveBeenCalled();
  });
  it('returns an explicit error, not an empty or partial export, when a batch read fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.mocked(readDefectLog).mockRejectedValue(new Error('Fixture batch failure'));
      const res = response();
      await getDefectLogPage({ query: { export: 'true', match: JSON.stringify(match) } } as any, res as any);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledExactlyOnceWith({ error: 'Failed to fetch Defect Log records' });
    } finally { log.mockRestore(); }
  });
  it('keeps an ordinary database failure explicit and allows a later successful read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.mocked(readDefectLog).mockRejectedValueOnce(new Error('Private SQL failure'))
        .mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 100, totalPages: 1 });
      const failed = response();
      const query = { match: JSON.stringify(match), vesselId: 'a' };
      await getDefectLogPage({ query } as unknown as Request, failed as unknown as Response);
      expect(failed.status).toHaveBeenCalledWith(500);
      expect(failed.json).toHaveBeenCalledExactlyOnceWith({ error: 'Failed to fetch Defect Log records' });
      const retried = response();
      await getDefectLogPage({ query } as unknown as Request, retried as unknown as Response);
      expect(retried.json).toHaveBeenCalledWith(expect.objectContaining({ total: 0, items: [] }));
    } finally { log.mockRestore(); }
  });
  it('cancels disconnected reads and removes the close listener without sending partial data', async () => {
    const res = response();
    vi.mocked(readDefectLog).mockImplementation(async input => {
      expect(res.once).toHaveBeenCalledWith('close', expect.any(Function));
      res.once.mock.calls[0][1]();
      input.signal!.throwIfAborted();
      throw new Error('unreachable');
    });
    await getDefectLogPage({ query: { match: JSON.stringify(match) } } as any, res as any);
    expect(res.json).not.toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.off).toHaveBeenCalledWith('close', res.once.mock.calls[0][1]);
  });
});

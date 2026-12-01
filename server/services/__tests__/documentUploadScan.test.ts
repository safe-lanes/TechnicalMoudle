import { afterEach, describe, expect, it, vi } from 'vitest';
const feedback = vi.hoisted(() => ({ toast: vi.fn(() => ({ dismiss: vi.fn() })) }));
vi.mock('@/hooks/use-toast', () => ({ toast: feedback.toast }));
import { documentScanSuccess, uploadDocumentWithScanFeedback } from '@/lib/documentUploadScan';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
function body() {
  const form = new FormData();
  form.append('file', new File(['fixture'], 'document.pdf', { type: 'application/pdf' }));
  return form;
}
describe('document upload scan feedback', () => {
  it.each(['clean', 'skipped'])('keeps the %s response and success body unchanged', async result => {
    const response = new Response('{"id":"original"}', { status: 201, headers: { 'X-File-Scan': result } });
    const fetch = vi.fn().mockResolvedValue(response); vi.stubGlobal('fetch', fetch);
    const form = body();
    const actual = await uploadDocumentWithScanFeedback('/fixture', { method: 'POST', body: form });
    expect(actual).toBe(response);
    expect(fetch).toHaveBeenCalledWith('/fixture', { method: 'POST', body: form });
    expect(await actual.json()).toEqual({ id: 'original' });
    expect(feedback.toast.mock.calls[0][0]).toMatchObject({ title: 'Checking file / virus scan…' });
    expect(feedback.toast.mock.results[0].value.dismiss).toHaveBeenCalledOnce();
    expect(documentScanSuccess(response)).toEqual(result === 'clean'
      ? { title: 'Scan successful', className: 'border-green-600 bg-green-600 text-white' } : {});
  });
  it.each([
    [422, 'FILE_REJECTED_BY_SCAN', 'This file could not be verified as safe and was not saved.'],
    [503, 'FILE_SCAN_UNAVAILABLE', 'File safety check is temporarily unavailable. Please try again later.'],
  ])('shows a safe message for HTTP %s', async (status, code, message) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code, error: 'private detail' }), { status: Number(status) })));
    await expect(uploadDocumentWithScanFeedback('/fixture', { method: 'POST', body: body() })).rejects.toThrow(String(message));
    expect(feedback.toast.mock.results[0].value.dismiss).toHaveBeenCalledOnce();
  });
  it('preserves unrelated validation errors for existing handlers', async () => {
    const response = new Response('{"error":"documentType is required"}', { status: 400 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    expect(await uploadDocumentWithScanFeedback('/fixture', { method: 'POST', body: body() })).toBe(response);
    expect(await response.json()).toEqual({ error: 'documentType is required' });
    expect(documentScanSuccess(response)).toEqual({});
  });
  it('dismisses progress when the network fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network unavailable')));
    await expect(uploadDocumentWithScanFeedback('/fixture', { method: 'POST', body: body() })).rejects.toThrow('Network unavailable');
    expect(feedback.toast.mock.results[0].value.dismiss).toHaveBeenCalledOnce();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { beginUploadScanFeedback, hasCleanFileScan, uploadScanErrorMessage } from '@/lib/uploadScanFeedback';
import { dialogModule, elements, legacy } from '../../modules/cert-surveys/__tests__/fixtures/privateAttachmentFakes';

function fixture() {
  const dismiss = vi.fn();
  const toast = vi.fn(() => ({ dismiss })) as any;
  return { dismiss, toast };
}
const response = (result?: string, status = 201) => new Response('{}', {
  status, headers: result ? { 'X-File-Scan': result } : {},
});

describe('per-file scan feedback', () => {
  it.each([
    [422, 'FILE_REJECTED_BY_SCAN', 'This file could not be verified as safe and was not saved.'],
    [503, 'FILE_SCAN_UNAVAILABLE', 'File safety check is temporarily unavailable. Please try again later.'],
  ])('shows the safe scan error from Section H HTTP %s without exposing JSON', (status, code, message) => {
    expect(uploadScanErrorMessage(new Error(`${status}: ${JSON.stringify({ code, error: 'private response', scanRef: 'scn_fixture' })}`))).toBe(message);
  });
  it('leaves unrelated errors with their existing handlers', () => {
    expect(uploadScanErrorMessage(new Error('503: {"error":"private DB failure"}'))).toBeUndefined();
    expect(uploadScanErrorMessage(new Error('503: invalid JSON'))).toBeUndefined();
  });
  it('shows progress, then a solid green success toast only after server confirmation', () => {
    const { toast, dismiss } = fixture();
    const feedback = beginUploadScanFeedback(toast, false, 'one.pdf');
    expect(toast.mock.calls).toEqual([[{
      title: 'Virus scanning…', description: 'one.pdf', duration: Infinity,
    }]]);
    expect(dismiss).not.toHaveBeenCalled();
    expect(feedback.complete(response('clean'))).toBe(true);
    expect(toast.mock.calls[1][0]).toEqual({
      title: 'Scan successful', description: 'one.pdf',
      className: 'border-green-600 bg-green-600 text-white', duration: 5000,
    });
    feedback.dismiss();
    expect(dismiss).toHaveBeenCalledOnce();
  });
  it.each(['rejected', 'unavailable', 'skipped', undefined])('never claims success for %s', result => {
    const { toast } = fixture();
    const feedback = beginUploadScanFeedback(toast, false, 'one.pdf');
    expect(feedback.complete(response(result))).toBe(false);
    expect(toast).toHaveBeenCalledOnce();
  });
  it('never claims success for a rejected upload even with a clean scan header', () => {
    const { toast } = fixture();
    expect(beginUploadScanFeedback(toast, false, 'one.pdf').complete(response('clean', 503))).toBe(false);
    expect(toast).toHaveBeenCalledOnce();
  });
  it('labels confirmed ship progress as uploading, not scanning', () => {
    const { toast } = fixture();
    const feedback = beginUploadScanFeedback(toast, true, 'one.pdf');
    expect(toast.mock.calls[0][0].title).toBe('Uploading…');
    feedback.complete(response('skipped'));
    expect(toast.mock.calls.map(([call]: any[]) => call.title)).toEqual(['Uploading…']);
  });
});

describe('Certificate/Survey actual transport and upload queue', () => {
  it.each(['certificates', 'surveys'])('%s forwards headers without polluting the attachment and displays scan toasts', async module => {
    let finish!: (value: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    const { createPrivateAttachmentContext, createImmediateAttachmentQueue, FileAttachmentDialog, toast } = dialogModule(fetch);
    const descriptor = { id: 'new', name: 'proof.pdf', type: 'application/pdf',
      storageVersion: 1, fileKey: 'fixture-key', uploadReceipt: 'receipt', size: 8 };
    const save = vi.fn(async files => { toast({ title: 'Updated' }); return files; });
    const committed = vi.fn();
    const context = createPrivateAttachmentContext({
      url: `/technical/api/${module}/fixture`, attachments: [legacy], canEdit: true,
      headers: () => ({}), save, committed,
    });
    const tree = FileAttachmentDialog({ open: true, onOpenChange: vi.fn(), attachments: [legacy],
      onAttachmentsChange: vi.fn(), privateFiles: context, privateQueue: createImmediateAttachmentQueue() });
    elements(tree).find((el: any) => el.type === 'input').props.onChange({
      target: { files: [new File(['%PDF-1.4'], 'proof.pdf', { type: 'application/pdf' })], value: 'chosen' },
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(toast.mock.calls[0][0].title).toBe('Virus scanning…');
    expect(save).not.toHaveBeenCalled();
    finish(new Response(JSON.stringify(descriptor), { status: 201, headers: { 'X-File-Scan': 'clean' } }));
    await vi.waitFor(() => expect(committed).toHaveBeenCalledOnce());
    expect(toast.mock.calls.map(([call]: any[]) => call.title)).toEqual(['Virus scanning…', 'Updated', 'Scan successful']);
    expect(save).toHaveBeenCalledWith([legacy, descriptor]);
    expect(committed).toHaveBeenCalledWith([legacy, descriptor]);
  });
  it('shows a scan failure without success or saving when the request is rejected', async () => {
    const { createPrivateAttachmentContext, createImmediateAttachmentQueue, FileAttachmentDialog, toast } = dialogModule(
      vi.fn(async () => new Response(JSON.stringify({ error: 'This file could not be verified as safe and was not saved.' }),
        { status: 422, headers: { 'X-File-Scan': 'rejected' } })));
    const save = vi.fn();
    const tree = FileAttachmentDialog({ open: true, onOpenChange: vi.fn(), attachments: [legacy],
      onAttachmentsChange: vi.fn(), privateQueue: createImmediateAttachmentQueue(),
      privateFiles: createPrivateAttachmentContext({ url: '/technical/api/certificates/fixture',
        attachments: [legacy], canEdit: true, headers: () => ({}), save, committed: vi.fn() }) });
    elements(tree).find((el: any) => el.type === 'input').props.onChange({
      target: { files: [new File(['%PDF-1.4'], 'proof.pdf', { type: 'application/pdf' })], value: 'chosen' },
    });
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(toast.mock.calls.map(([call]: any[]) => call.title)).toEqual(['Virus scanning…', 'Upload Error']);
    expect(save).not.toHaveBeenCalled();
  });
  it('requires a successful HTTP response as well as the clean header', () => {
    expect(hasCleanFileScan(response('clean', 500))).toBe(false);
    expect(hasCleanFileScan(response('skipped'))).toBe(false);
  });
});

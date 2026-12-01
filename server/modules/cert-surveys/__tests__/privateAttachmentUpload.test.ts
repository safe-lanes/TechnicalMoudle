import { describe, it, expect, vi } from 'vitest';
import { uploadAttachment, validateUpload } from '../services/attachmentService';
import { ATTACHMENT_BYTES } from '../../../../shared/certSurveyAttachments';
import { attachmentFakes, pdf, legacy, dialogModule, elements, existingUuid } from './fixtures/privateAttachmentFakes';

describe('isolated private attachment upload', () => {
  it.each([
    [pdf, 'application/pdf'],
    [{ buffer: Buffer.from([255, 216, 255, 0]), originalname: 'x.jpeg', mimetype: 'image/jpg' }, 'image/jpeg'],
    [{ buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), originalname: 'x.png', mimetype: 'image/png' }, 'image/png'],
  ])('validates bytes, extension and MIME', (file, expected) => {
    expect(validateUpload(file).type).toBe(expected);
  });
  it('rejects empty, oversized, mismatched and disguised files; accepts the exact limit', () => {
    for (const file of [
      { ...pdf, buffer: Buffer.alloc(0) }, { ...pdf, buffer: Buffer.alloc(ATTACHMENT_BYTES + 1) },
      { ...pdf, originalname: 'x.png' }, { ...pdf, mimetype: 'image/png' },
      { ...pdf, buffer: Buffer.from('not a pdf') }, { ...pdf, originalname: 'x.exe' },
    ]) expect(() => validateUpload(file)).toThrow();
    const buffer = Buffer.alloc(ATTACHMENT_BYTES); pdf.buffer.copy(buffer);
    expect(validateUpload({ ...pdf, buffer }).type).toBe('application/pdf');
    const name = validateUpload({ ...pdf, originalname: '../\u0000' + 'x'.repeat(220) + '.pdf' }).name;
    expect(name.length).toBe(200); expect(name).not.toMatch(/[/\\\u0000]/);
  });
  it.each(['certificate', 'survey'] as const)('writes %s file and owned receipt, not a business row or Base64', async kind => {
    const f = attachmentFakes(kind);
    const descriptor = await uploadAttachment(f.identity, pdf, f.deps);
    expect(descriptor.fileKey).toContain(`/${existingUuid}/`);
    expect(descriptor).not.toHaveProperty('data');
    expect(f.state.row?.attachments).toEqual([legacy]);
    expect(f.state.queued).toEqual([]);
    expect(f.state.receipts.get(descriptor.uploadReceipt)?.descriptor).not.toHaveProperty('uploadReceipt');
    expect(f.state.files.get(descriptor.fileKey)).toEqual(pdf.buffer);
  });
  it('does not create an empty row; uses a receipt-bound candidate', async () => {
    const f = attachmentFakes('certificate', false);
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    expect(f.state.row).toBeUndefined();
    expect(f.state.receipts.get(file.uploadReceipt)?.descriptor.fileKey).toBe(file.fileKey);
  });
  it('retains ownership metadata for possible partial bytes when a file write fails', async () => {
    const f = attachmentFakes();
    vi.mocked(f.store.write).mockRejectedValueOnce(new Error('disk failure'));
    await expect(uploadAttachment(f.identity, pdf, f.deps)).rejects.toThrow('disk failure');
    expect(f.state.receipts.size).toBe(1);
  });
});

describe('actual dialog multi-file selection with capturing transports', () => {
  it.each(['certificates', 'surveys'])('%s saves every valid selected file sequentially with the latest confirmed array', async kind => {
    const module = dialogModule();
    const queue = module.createImmediateAttachmentQueue();
    let finishFirst!: () => void;
    const first = new Promise<void>(resolve => { finishFirst = resolve; });
    let saved: any[] = [legacy];
    let rowCreated = false;
    const calls: string[] = [];
    const context = {
      recordKey: `/technical/api/${kind}/fixture`, attachments: [legacy], canEdit: true,
      upload: vi.fn(async (file: File) => {
        calls.push(`upload:${file.name}`);
        if (file.name === 'C.pdf') expect(rowCreated).toBe(true);
        return { id: file.name, name: file.name, type: file.type, size: file.size,
          storageVersion: 1, fileKey: `row/${file.name}`, uploadedAt: '', backend: 'local', sha256: 'fake' };
      }),
      save: vi.fn(async (files: any[]) => {
        calls.push(`save:${files.at(-1).name}`);
        if (files.at(-1).name === 'A.pdf') await first;
        saved = structuredClone(files); rowCreated = true; return saved;
      }),
      committed: vi.fn(), content: vi.fn(),
    };
    const tree = module.FileAttachmentDialog({ open: true, attachments: [legacy], onOpenChange: vi.fn(),
      onAttachmentsChange: vi.fn(), privateFiles: context, privateQueue: queue });
    const input = elements(tree).find(el => el.type === 'input');
    const event = { target: { files: [
      new File(['%PDF-A'], 'A.pdf', { type: 'application/pdf' }),
      new File(['bad'], 'B.exe', { type: 'application/octet-stream' }),
      new File(['%PDF-C'], 'C.pdf', { type: 'application/pdf' }),
    ], value: 'chosen' } };
    input.props.onChange(event);
    await vi.waitFor(() => expect(context.save).toHaveBeenCalledOnce());
    expect(calls).toEqual(['upload:A.pdf', 'save:A.pdf']);
    expect(event.target.value).toBe('');
    finishFirst();
    await vi.waitFor(() => expect(module.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload Error' })));
    expect(saved.map(file => file.id)).toEqual(['legacy', 'A.pdf', 'C.pdf']);
    expect(saved[0]).toEqual(legacy);
    expect(calls).toEqual(['upload:A.pdf', 'save:A.pdf', 'upload:C.pdf', 'save:C.pdf']);
    expect(module.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Upload Error', description: expect.stringContaining('B.exe'), variant: 'destructive',
    }));
  });
  it('orders overlapping selections/removal, binds the original record, and keeps going after an actual failure', async () => {
    const { createImmediateAttachmentQueue } = dialogModule();
    const queue = createImmediateAttachmentQueue();
    const persisted: Record<string, any[]> = { original: [legacy], other: [legacy] };
    const context = (recordKey: string) => ({
      recordKey, attachments: [legacy], canEdit: true,
      upload: vi.fn(async (file: File) => {
        if (file.name === 'bad.pdf') throw new Error('fixture upload failure');
        return { ...legacy, id: file.name, name: file.name };
      }),
      save: vi.fn(async (files: any[]) => { persisted[recordKey] = files; return files; }),
      committed: vi.fn(), content: vi.fn(),
    });
    const original = context('original'), other = context('other');
    const file = (name: string) => new File(['%PDF-'], name, { type: 'application/pdf' });
    const a = queue.upload(original, [file('A.pdf'), file('bad.pdf')], vi.fn());
    const b = queue.upload(original, [file('C.pdf')], vi.fn());
    const removal = queue.remove(original, 'legacy');
    const d = queue.upload(other, [file('D.pdf')], vi.fn());
    expect(await a).toEqual([expect.stringContaining('fixture upload failure')]);
    await Promise.all([b, removal, d]);
    expect(persisted.original.map(file => file.id)).toEqual(['A.pdf', 'C.pdf']);
    expect(persisted.other.map(file => file.id)).toEqual(['legacy', 'D.pdf']);
  });
});

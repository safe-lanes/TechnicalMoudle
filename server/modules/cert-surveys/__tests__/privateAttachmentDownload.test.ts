import { describe, it, expect } from 'vitest';
import { attachmentContent, saveAttachmentChanges, uploadAttachment } from '../services/attachmentService';
import { attachmentPath } from '../services/attachmentStorage';
import { attachmentFakes, pdf, legacy } from './fixtures/privateAttachmentFakes';

describe('private and legacy content with no real IO', () => {
  it.each(['certificate', 'survey'] as const)('opens legacy/new/mixed %s records through the operational lookup', async kind => {
    const f = attachmentFakes(kind);
    expect(await attachmentContent(f.identity, legacy.id, f.deps))
      .toEqual({ bytes: Buffer.from('old'), type: legacy.type, name: legacy.name });
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    await saveAttachmentChanges(f.identity, { attachments: [legacy, file] }, f.deps);
    expect(await attachmentContent(f.identity, file.id, f.deps))
      .toEqual({ bytes: pdf.buffer, type: file.type, name: file.name });
    expect(attachmentPath(kind, file.fileKey)).toContain(`/.private/${kind === 'certificate' ? 'certificate' : 'survey'}-files/${file.fileKey}`);
    expect(f.state.row?.attachments[0]).toEqual(legacy);
  });
  it('distinguishes known pending from missing, terminal, and corrupt files', async () => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    await saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps);
    f.state.files.delete(file.fileKey);
    await expect(attachmentContent(f.identity, file.id, f.deps))
      .rejects.toMatchObject({ message: 'Awaiting synchronization', statusCode: 409 });
    f.state.queued[0].status = 'completed';
    await expect(attachmentContent(f.identity, file.id, f.deps))
      .rejects.toMatchObject({ message: 'File unavailable', statusCode: 404 });
    f.state.queued[0].status = 'failed';
    await expect(attachmentContent(f.identity, file.id, f.deps)).rejects.toMatchObject({ message: 'File unavailable' });
    f.state.files.set(file.fileKey, Buffer.from('corrupt'));
    f.state.queued[0].status = 'pending';
    await expect(attachmentContent(f.identity, file.id, f.deps)).rejects.toMatchObject({ message: 'File unavailable' });
  });
  it('denies missing/duplicate identities, foreign keys, and file-before-record reads', async () => {
    const f = attachmentFakes();
    await expect(attachmentContent(f.identity, 'missing', f.deps)).rejects.toMatchObject({ statusCode: 404 });
    f.state.row!.attachments = [legacy, legacy];
    await expect(attachmentContent(f.identity, legacy.id, f.deps)).rejects.toMatchObject({ statusCode: 404 });
    const orphan = attachmentFakes('survey', false);
    const file = await uploadAttachment(orphan.identity, pdf, orphan.deps);
    await expect(attachmentContent(orphan.identity, file.id, orphan.deps)).rejects.toMatchObject({ statusCode: 404 });
    expect(() => attachmentPath('survey', '../escape')).toThrow();
  });
});

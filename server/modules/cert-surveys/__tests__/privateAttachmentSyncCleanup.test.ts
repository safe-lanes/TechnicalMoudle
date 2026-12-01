import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { transformSync } from 'esbuild';
import { describe, it, expect, vi } from 'vitest';
import { cleanupUnsavedAttachments } from '../services/attachmentCleanup';
import { uploadAttachment, saveAttachmentChanges } from '../services/attachmentService';
import { attachmentPath } from '../services/attachmentStorage';
import { attachmentFakes, pdf } from './fixtures/privateAttachmentFakes';

/** Execute unmodified processor methods with captured filesystem/repository/transport.
 * Each installation gets a separate in-memory disk; no real files or sync calls.
 */
function processorFixture(instanceId: string) {
  const files = new Map<string, Buffer>(), dirs = new Set<string>();
  const entries = new Map<string, any>();
  const fs = {
    existsSync: (key: string) => files.has(key) || dirs.has(key),
    mkdirSync: vi.fn((key: string) => { dirs.add(key); }),
    writeFileSync: vi.fn((key: string, bytes: Buffer) => { files.set(key, Buffer.from(bytes)); }),
    readFileSync: (key: string) => files.get(key)!,
    readdirSync: (dir: string) => [...files.keys()].filter(key => path.dirname(key) === dir).map(key => path.basename(key)),
    rmSync: (dir: string) => { for (const key of files.keys()) if (key.startsWith(dir + path.sep)) files.delete(key); },
    promises: {
      stat: async (key: string) => ({ size: files.get(key)!.length }),
      open: async (key: string) => ({
        read: async (buffer: Buffer, offset: number, length: number, position: number) =>
          ({ bytesRead: files.get(key)!.copy(buffer, offset, position, position + length) }),
        close: async () => {},
      }),
    },
  };
  const repo = {
    getPendingFiles: vi.fn(async (_vessel: string, direction: string) =>
      [...entries.values()].filter(entry => entry.direction === direction && entry.status === 'pending')),
    getPendingFileCountBySize: vi.fn(async () => 0),
    getFileQueueEntry: vi.fn(async (id: string) => entries.get(id)),
    queueFileWithUuid: vi.fn(async (entry: any) => { entries.set(entry.queueUuid, { ...entry, status: 'in_progress' }); }),
    updateFileStatus: vi.fn(async (id: string, status: string) => { if (entries.has(id)) entries.get(id).status = status; }),
    markFileCompleted: vi.fn(async (id: string) => { if (entries.has(id)) entries.get(id).status = 'completed'; }),
  };
  const code = transformSync(readFileSync('server/modules/sync/fileSyncProcessor.ts', 'utf8'),
    { loader: 'ts', format: 'cjs' }).code;
  const require = (name: string): any => {
    if (name === 'fs') return fs;
    if (name === 'path') return path;
    if (name === 'crypto') return crypto;
    if (name === './repository') return repo;
    if (name === './syncDiagLogger') return { syncDiag: () => {} };
    if (name === './syncRole') return { isShipInstanceId: (id: string) => id.startsWith('SHIP-') };
    if (name === './sectionHAttachmentFiles') return { SECTION_H_ATTACHMENT_TABLE: 'section_h_test_stub' };
    if (name.includes('sectionHAttachmentStorage')) return {};
    if (name === '@shared/sectionHAttachments') return {};
    throw new Error(`Unexpected processor import ${name}`);
  };
  const module = { exports: {} as any };
  const noFetch = () => { throw new Error('Real transport prohibited'); };
  new Function('require', 'module', 'exports', 'process', 'fetch', code)(
    require, module, module.exports, { cwd: process.cwd, env: {} }, noFetch);
  const processor = new module.exports.FileSyncProcessor('https://fixture.invalid', instanceId, 'fake-key');
  return { processor, files, dirs, fs, repo, entries };
}

describe('mapping-only processor paths in both directions', () => {
  it.each(['certificate', 'survey'] as const)('%s push and pull resolve, preserve nested keys and write the matching download path', async kind => {
    const f = attachmentFakes(kind);
    const descriptor = await uploadAttachment(f.identity, pdf, f.deps);
    const tableName = kind === 'certificate' ? 'vessel_certificate_data' : 'vessel_survey_data';
    const target = attachmentPath(kind, descriptor.fileKey);
    const ship = processorFixture('SHIP-FIXTURE'), shore = processorFixture('SHORE');
    const queueUuid = '44444444-4444-4444-8444-444444444444';
    const entry = { queueUuid, tableName, rowUuid: descriptor.fileKey.split('/')[1], fileKey: descriptor.fileKey,
      vesselId: f.identity.vesselId, fileSizeBytes: pdf.buffer.length, fileHash: descriptor.sha256,
      totalChunks: 1, chunkOffset: 0, status: 'pending', direction: 'ship_to_shore' };
    ship.files.set(target, pdf.buffer); ship.entries.set(queueUuid, { ...entry });
    expect(ship.processor.resolveLocalPath(descriptor.fileKey, tableName)).toBe(target);
    ship.processor.sendChunk = async (chunk: any) => { await shore.processor.receiveChunk(chunk); };
    const pushed = await ship.processor.processQueue(f.identity.vesselId, 'fake-batch');
    expect(pushed.filesProcessed).toBe(1);
    expect(shore.files.get(target)).toEqual(pdf.buffer);
    expect(shore.fs.mkdirSync).toHaveBeenCalledWith(path.dirname(target), { recursive: true });
    expect(ship.repo.getPendingFiles).toHaveBeenCalledWith(f.identity.vesselId, 'ship_to_shore', 50);

    const shoreSender = processorFixture('SHORE'), shipReceiver = processorFixture('SHIP-FIXTURE');
    shoreSender.files.set(target, pdf.buffer);
    shoreSender.entries.set(queueUuid, { ...entry, direction: 'shore_to_ship' });
    const listing = await shoreSender.processor.listPendingForPull(
      f.identity.vesselId, 10 * 1024 * 1024, ['section_h_attachments_v1']);
    expect(listing.files[0].fileKey).toBe(descriptor.fileKey);
    const bytes = await shoreSender.processor.readChunkForPull(queueUuid, 0);
    expect(Buffer.from(bytes.data, 'base64')).toEqual(pdf.buffer);
    await shipReceiver.processor.receiveChunk({ ...listing.files[0], vesselId: f.identity.vesselId,
      chunkIndex: 0, totalChunks: 1, data: bytes.data });
    expect(shipReceiver.files.get(target)).toEqual(pdf.buffer);
    expect(shipReceiver.fs.mkdirSync).toHaveBeenCalledWith(path.dirname(target), { recursive: true });
    expect(shoreSender.repo.getPendingFiles).toHaveBeenCalledWith(f.identity.vesselId, 'shore_to_ship', 50);
  });
});

describe('own unsaved receipt cleanup, never received-file scanning', () => {
  it('removes an expired own orphan only after locked reference checks', async () => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    f.state.receipts.get(file.uploadReceipt)!.expiresAt = 0;
    expect(await cleanupUnsavedAttachments(f.deps)).toBe(1);
    expect(f.state.locks).toContain(file.uploadReceipt);
    expect(f.state.files.has(file.fileKey)).toBe(false);
  });
  it.each(['record', 'pending', 'completed', 'failed', 'committed', 'active'])('retains %s references/states', async state => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    const receipt = f.state.receipts.get(file.uploadReceipt)!;
    receipt.expiresAt = state === 'active' ? Number.MAX_SAFE_INTEGER : 0;
    if (state === 'record') f.state.row!.attachments = [file];
    else if (state === 'committed') receipt.committed = true;
    else if (state !== 'active') f.state.queued.push({ file, status: state });
    expect(await cleanupUnsavedAttachments(f.deps)).toBe(0);
    expect(f.store.remove).not.toHaveBeenCalled();
  });
  it('excludes received file-before-record bytes and other installations/tenants', async () => {
    const f = attachmentFakes('survey', false);
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    const receipt = f.state.receipts.get(file.uploadReceipt)!;
    receipt.instanceId = 'OTHER-INSTALLATION'; receipt.expiresAt = 0;
    const receivedKey = file.fileKey.replace(file.id, '55555555-5555-4555-8555-555555555555');
    f.state.files.set(receivedKey, pdf.buffer); // generic receive issues no upload receipt
    expect(await cleanupUnsavedAttachments(f.deps)).toBe(0);
    expect(f.state.files.has(receivedKey)).toBe(true);
    expect(f.state.files.has(file.fileKey)).toBe(true);
    expect(f.store.remove).not.toHaveBeenCalled();
  });
  it('fails closed if reference checks fail or commitment changes after enumeration', async () => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    f.state.receipts.get(file.uploadReceipt)!.expiresAt = 0;
    const transaction = f.deps.transaction;
    f.deps.transaction = (identity, work) => transaction(identity, tx =>
      work({ ...tx, referenced: async () => { throw new Error('fake reference lookup failure'); } }));
    expect(await cleanupUnsavedAttachments(f.deps)).toBe(0);
    expect(f.store.remove).not.toHaveBeenCalled();
  });
  it('never reclaims a once-committed removed file if receipt removal failed and queue history was pruned', async () => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    vi.mocked(f.store.removeReceipt).mockRejectedValueOnce(new Error('fixture metadata removal failure'));
    await saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps);
    const receipt = f.state.receipts.get(file.uploadReceipt)!;
    expect(receipt.committed).toBe(true);
    receipt.expiresAt = 0;
    f.state.row!.attachments = []; f.state.queued = [];
    expect(await cleanupUnsavedAttachments(f.deps)).toBe(0);
    expect(f.store.remove).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi } from 'vitest';
const adapters = vi.hoisted(() => ({
  effectiveId: vi.fn(async () => 'SHIP-FROM-SETTINGS'), values: [] as any[],
  execute: vi.fn(async () => ({ rows: [] })),
}));
vi.mock('../../../postgresClient', () => ({
  getPostgresClient: () => ({ db: {
    transaction: async (work: any) => work({ execute: adapters.execute,
      insert: (table: any) => ({ values: async (values: any) => { adapters.values.push({ table, values }); } }) }),
  } }),
}));
vi.mock('../../sync/syncRole', () => ({
  getEffectiveInstanceId: adapters.effectiveId,
  isShipInstanceId: (id: string) => id.toUpperCase().startsWith('SHIP-'),
}));
vi.mock('../../sync/fieldLogger', () => ({ logFieldChanges: vi.fn() }));
vi.mock('../../../utils/asyncLocalStorage', () => ({ getCurrentTenantContext: () => ({ tuid: 'fixture' }) }));
import { saveAttachmentChanges, uploadAttachment, productionDependencies } from '../services/attachmentService';
import { attachmentFakes, pdf, legacy } from './fixtures/privateAttachmentFakes';

describe('attachment save integrity and atomic intent', () => {
  it.each(['certificate', 'survey'] as const)('commits %s descriptors, queue intent and field logs; retains legacy objects', async kind => {
    const f = attachmentFakes(kind);
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    const row = await saveAttachmentChanges(f.identity, { attachments: [legacy, file] }, f.deps);
    expect(row.attachments[0]).toEqual(legacy);
    expect(row.attachments[1]).not.toHaveProperty('data');
    expect(row.attachments[1]).not.toHaveProperty('uploadReceipt');
    expect(f.state.queued).toHaveLength(1);
    expect(f.state.queued[0]).toMatchObject({ uuid: row[kind === 'certificate' ? 'vcduuid' : 'vsduuid'],
      origin: f.origin, file: row.attachments[1] });
    expect(f.state.logged).toHaveLength(1);
    expect(f.state.receipts.size).toBe(0);
  });
  it('rejects new/changed inline data, metadata and foreign entries; preserves removal', async () => {
    const f = attachmentFakes();
    for (const file of [{ ...legacy, data: 'new' }, { ...legacy, name: 'changed.pdf' }, { ...legacy, id: 'other' }]) {
      await expect(saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps))
        .rejects.toMatchObject({ statusCode: 409, code: 'EXTERNAL_UPLOAD_REQUIRED' });
    }
    const row = await saveAttachmentChanges(f.identity, { attachments: [] }, f.deps);
    expect(row.attachments).toEqual([]);
    expect(f.store.remove).not.toHaveBeenCalled();
  });
  it('rejects tampered/foreign/expired receipts, duplicate IDs, altered saved descriptors and corrupt bytes', async () => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    for (const attachments of [[{ ...file, name: 'tampered' }], [file, file], [{ ...file, uploadReceipt: undefined }]]) {
      await expect(saveAttachmentChanges(f.identity, { attachments }, f.deps)).rejects.toMatchObject({ statusCode: 409 });
    }
    const receipt = f.state.receipts.get(file.uploadReceipt)!;
    receipt.masterId = 'another';
    await expect(saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps)).rejects.toMatchObject({ statusCode: 409 });
    receipt.masterId = 'master'; receipt.expiresAt = 0;
    await expect(saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps)).rejects.toMatchObject({ statusCode: 409 });
    receipt.expiresAt = Number.MAX_SAFE_INTEGER;
    f.state.files.set(file.fileKey, Buffer.from('wrong'));
    await expect(saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps)).rejects.toMatchObject({ statusCode: 409 });
    f.state.files.set(file.fileKey, pdf.buffer);
    const row = await saveAttachmentChanges(f.identity, { attachments: [file] }, f.deps);
    await expect(saveAttachmentChanges(f.identity, { attachments: [{ ...row.attachments[0], size: 1 }] }, f.deps))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(f.state.queued).toHaveLength(1);
  });
  it.each(['certificate', 'survey'] as const)('%s two-user first-row race returns 409 without overwrite', async kind => {
    const f = attachmentFakes(kind, false);
    const [a, b] = await Promise.all([uploadAttachment(f.identity, pdf, f.deps), uploadAttachment(f.identity, pdf, f.deps)]);
    expect(a.fileKey.split('/')[1]).not.toBe(b.fileKey.split('/')[1]);
    const results = await Promise.allSettled([
      saveAttachmentChanges(f.identity, { attachments: [a] }, f.deps),
      saveAttachmentChanges(f.identity, { attachments: [b] }, f.deps),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({ status: 'rejected', reason: { statusCode: 409, code: 'ATTACHMENT_ROW_CONFLICT' } });
    expect(f.state.row?.[kind === 'certificate' ? 'vcduuid' : 'vsduuid']).toBe(a.fileKey.split('/')[1]);
    expect(f.state.row?.attachments.map((file: any) => file.id)).toEqual([a.id]);
    expect(f.state.queued).toHaveLength(1);
    expect(f.state.receipts.has(b.uploadReceipt)).toBe(true);
  });
  it('rolls back business and queue intent if logging fails; unsaved bytes remain receipt-owned', async () => {
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    const transaction = f.deps.transaction;
    f.deps.transaction = (identity, work) => transaction(identity, tx =>
      work({ ...tx, log: async () => { throw new Error('fake log failure'); } }));
    await expect(saveAttachmentChanges(f.identity, { attachments: [legacy, file] }, f.deps)).rejects.toThrow('fake log failure');
    expect(f.state.row?.attachments).toEqual([legacy]);
    expect(f.state.queued).toEqual([]);
    expect(f.state.receipts.has(file.uploadReceipt)).toBe(true);
  });
  it.each(['SHIP-FROM-SETTINGS', 'SHORE-FROM-SETTINGS'])('production queue adapter uses effective identity %s', async instanceId => {
    adapters.values.length = 0; adapters.effectiveId.mockResolvedValueOnce(instanceId);
    const origin = await productionDependencies.origin();
    expect(adapters.effectiveId).toHaveBeenCalled();
    const f = attachmentFakes();
    const file = await uploadAttachment(f.identity, pdf, f.deps);
    const { uploadReceipt, ...descriptor } = file;
    await productionDependencies.transaction(f.identity, tx => tx.queue(descriptor, file.fileKey.split('/')[1], origin));
    expect(adapters.values.at(-1)?.values).toMatchObject({
      instanceId, direction: instanceId.startsWith('SHIP-') ? 'ship_to_shore' : 'shore_to_ship',
      vesselId: f.identity.vesselId, tableName: 'vessel_certificate_data', fileKey: file.fileKey,
    });
  });
});

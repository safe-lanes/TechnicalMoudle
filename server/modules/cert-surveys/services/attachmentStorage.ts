import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { attachmentFolder, parseAttachmentKey, UUID_PATTERN } from '../../../../shared/certSurveyAttachments';
import type { AttachmentKind, ExternalCertSurveyAttachment } from '../../../../shared/certSurveyAttachments';

export interface RecordIdentity { kind: AttachmentKind; vesselId: string; masterId: string }
export interface UploadOrigin { tenant: string; instanceId: string }
export interface UploadReceipt extends RecordIdentity, UploadOrigin {
  token: string;
  expiresAt: number;
  committed: boolean;
  descriptor: ExternalCertSurveyAttachment;
}
export interface AttachmentStore {
  read(kind: AttachmentKind, key: string): Promise<Buffer>;
  write(kind: AttachmentKind, key: string, bytes: Buffer): Promise<void>;
  remove(kind: AttachmentKind, key: string): Promise<void>;
  receipt(origin: UploadOrigin, token: string): Promise<UploadReceipt>;
  putReceipt(receipt: UploadReceipt): Promise<void>;
  markCommitted(origin: UploadOrigin, token: string): Promise<void>;
  receiptTokens(origin: UploadOrigin): Promise<string[]>;
  removeReceipt(origin: UploadOrigin, token: string): Promise<void>;
}
export function attachmentPath(kind: AttachmentKind, key: string) {
  parseAttachmentKey(key);
  // Exactly the same root + bare fileKey as FileSyncProcessor's mapping.
  return path.resolve(process.cwd(), '.private', attachmentFolder(kind), key);
}
function receiptDirectory(origin: UploadOrigin) {
  const namespace = createHash('sha256').update(JSON.stringify([origin.tenant, origin.instanceId])).digest('hex');
  return path.resolve(process.cwd(), '.private', 'cert-survey-upload-receipts', namespace);
}
function receiptPath(origin: UploadOrigin, token: string) {
  if (!UUID_PATTERN.test(token)) throw new Error('Invalid upload receipt');
  return path.join(receiptDirectory(origin), `${token}.json`);
}
async function missingAsEmpty<T>(read: () => Promise<T>, empty: T): Promise<T> {
  try { return await read(); } catch (error: any) { if (error.code === 'ENOENT') return empty; throw error; }
}
/** No directory reads or writes occur on import. Only own receipt metadata is enumerated. */
export const attachmentStore: AttachmentStore = {
  async read(kind, key) { return fs.readFile(attachmentPath(kind, key)); },
  async write(kind, key, bytes) {
    const target = attachmentPath(kind, key);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
  },
  async remove(kind, key) { await fs.rm(attachmentPath(kind, key), { force: true }); },
  async receipt(origin, token) {
    const receipt: UploadReceipt = JSON.parse(await fs.readFile(receiptPath(origin, token), 'utf8'));
    if (receipt.token !== token || receipt.tenant !== origin.tenant || receipt.instanceId !== origin.instanceId)
      throw new Error('Invalid upload receipt ownership');
    return receipt;
  },
  async putReceipt(receipt) {
    const target = receiptPath(receipt, receipt.token);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 });
  },
  async markCommitted(origin, token) {
    const receipt = await attachmentStore.receipt(origin, token);
    const target = receiptPath(origin, token);
    await fs.writeFile(`${target}.committing`, JSON.stringify({ ...receipt, committed: true }), { mode: 0o600 });
    await fs.rename(`${target}.committing`, target);
  },
  async receiptTokens(origin) {
    const names = await missingAsEmpty(() => fs.readdir(receiptDirectory(origin)), [] as string[]);
    return names.filter(name => name.endsWith('.json') && UUID_PATTERN.test(name.slice(0, -5)))
      .map(name => name.slice(0, -5));
  },
  async removeReceipt(origin, token) { await fs.rm(receiptPath(origin, token), { force: true }); },
};

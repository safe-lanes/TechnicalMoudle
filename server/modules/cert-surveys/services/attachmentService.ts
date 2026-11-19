import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  ATTACHMENT_BYTES, UPLOAD_TTL_MS, UUID_PATTERN, attachmentTable, isExternalAttachment, parseAttachmentKey,
} from '../../../../shared/certSurveyAttachments';
import type { CertSurveyAttachment, ExternalCertSurveyAttachment, AttachmentKind } from '../../../../shared/certSurveyAttachments';
import { attachmentStore } from './attachmentStorage';
import type { AttachmentStore, RecordIdentity, UploadOrigin, UploadReceipt } from './attachmentStorage';
import { assertCleanUserUpload, type ScanSummary } from '../../../services/fileScanService';

export const attachmentError = (message: string, statusCode = 400, code = 'ATTACHMENT_ERROR') =>
  Object.assign(new Error(message), { statusCode, code });
export type OperationalRow = Record<string, any>;
export interface AttachmentTransaction {
  row(): Promise<OperationalRow | undefined>;
  lockReceipt(token: string): Promise<void>;
  save(values: OperationalRow, uuid: string, existing?: OperationalRow): Promise<OperationalRow>;
  queue(file: ExternalCertSurveyAttachment, uuid: string, origin: UploadOrigin): Promise<void>;
  log(before: OperationalRow | undefined, after: OperationalRow): Promise<void>;
  referenced(fileKey: string): Promise<boolean>;
}
export interface AttachmentDependencies {
  store: AttachmentStore;
  scan: typeof assertCleanUserUpload;
  now(): number;
  uuid(): string;
  origin(): Promise<UploadOrigin>;
  record(identity: RecordIdentity): Promise<{ row?: OperationalRow; vesselName: string }>;
  transaction<T>(identity: RecordIdentity, work: (tx: AttachmentTransaction) => Promise<T>): Promise<T>;
  pending(identity: RecordIdentity, key: string): Promise<boolean>;
}
export function recordIdentity(kind: AttachmentKind, id: string): RecordIdentity {
  const parts = id.split('::');
  if (parts.length !== 2 || !UUID_PATTERN.test(parts[0]) || !parts[1])
    throw attachmentError('Invalid attachment record');
  return { kind, vesselId: parts[0], masterId: parts[1] };
}
const rowUuid = (kind: AttachmentKind, row?: OperationalRow): string | undefined =>
  kind === 'certificate' ? row?.vcduuid : row?.vsduuid;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function sameRecord(a: RecordIdentity, b: RecordIdentity) {
  return a.kind === b.kind && a.vesselId === b.vesselId && a.masterId === b.masterId;
}
export function validateUpload(file: { buffer: Buffer; originalname: string; mimetype: string }) {
  const { buffer, originalname, mimetype } = file;
  if (!buffer.length || buffer.length > ATTACHMENT_BYTES)
    throw attachmentError('Choose a non-empty file no larger than 5MB.');
  const extension = originalname.split('.').at(-1)?.toLowerCase();
  const actual = buffer.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf'
    : buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255 ? 'image/jpeg' : '';
  const declared = mimetype === 'image/jpg' ? 'image/jpeg' : mimetype;
  const expected = extension === 'pdf' ? 'application/pdf' : extension === 'png' ? 'image/png'
    : ['jpg', 'jpeg'].includes(extension ?? '') ? 'image/jpeg' : '';
  if (!actual || actual !== declared || actual !== expected)
    throw attachmentError('Invalid file type. Only matching PDF, JPG, and PNG files are allowed.');
  return { type: actual as ExternalCertSurveyAttachment['type'],
    extension: actual === 'application/pdf' ? 'pdf' : actual === 'image/png' ? 'png' : 'jpg',
    name: originalname.replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 200) || 'attachment' };
}
export async function uploadAttachment(identity: RecordIdentity,
  file: { buffer: Buffer; originalname: string; mimetype: string }, deps: AttachmentDependencies = productionDependencies,
  onScanResult?: (summary: ScanSummary) => void) {
  const checked = validateUpload(file);
  const [{ row }, origin] = await Promise.all([deps.record(identity), deps.origin()]);
  const scan = await deps.scan({
    buffer: file.buffer, fileName: checked.name, mimeType: checked.type,
    context: { module: 'cert-surveys', route: `${identity.kind}-file-upload` },
  });
  onScanResult?.(scan);
  const uuid = rowUuid(identity.kind, row) ?? deps.uuid();
  const id = deps.uuid(), token = deps.uuid();
  const descriptor: ExternalCertSurveyAttachment = {
    storageVersion: 1, id, name: checked.name, type: checked.type, size: file.buffer.length,
    uploadedAt: new Date(deps.now()).toISOString(), backend: 'local',
    fileKey: `${identity.vesselId}/${uuid}/${id}.${checked.extension}`, sha256: hash(file.buffer),
  };
  // Publish receipt FIRST. Save/cleanup use the record lock; do not expose a receipt until bytes exist.
  await deps.transaction(identity, async () => {
    await deps.store.putReceipt({ ...identity, ...origin, token, expiresAt: deps.now() + UPLOAD_TTL_MS,
      committed: false, descriptor });
    try { await deps.store.write(identity.kind, descriptor.fileKey, file.buffer); }
    catch (error) {
      // A failed write may leave partial bytes. Keep their ownership receipt so
      // later cleanup can remove them safely; never leave untracked orphan bytes.
      throw error;
    }
  });
  return { ...descriptor, uploadReceipt: token };
}
export async function saveAttachmentChanges(identity: RecordIdentity, patch: OperationalRow,
  deps: AttachmentDependencies = productionDependencies) {
  if (!Array.isArray(patch.attachments)) throw attachmentError('Attachments must be an array.');
  const origin = await deps.origin();
  const record = await deps.record(identity);
  const receipts: string[] = [];
  const result = await deps.transaction(identity, async tx => {
    const existing = await tx.row();
    const saved: CertSurveyAttachment[] = existing?.attachments ?? [];
    const ids = new Set<string>();
    const additions: ExternalCertSurveyAttachment[] = [];
    const clean: CertSurveyAttachment[] = [];
    let uuid = rowUuid(identity.kind, existing);
    for (const incoming of patch.attachments as CertSurveyAttachment[]) {
      if (!incoming || typeof incoming !== 'object' || typeof incoming.id !== 'string' || ids.has(incoming.id))
        throw attachmentError('Duplicate or invalid attachment identity.', 409);
      ids.add(incoming.id);
      if (!isExternalAttachment(incoming)) {
        if (!saved.some(old => isDeepStrictEqual(old, incoming)))
          throw attachmentError('New or changed inline attachments must be uploaded as files.', 409, 'EXTERNAL_UPLOAD_REQUIRED');
        clean.push(incoming);
        continue;
      }
      const { uploadReceipt: token, ...descriptor } = incoming;
      let key;
      try { key = parseAttachmentKey(descriptor.fileKey); } catch { throw attachmentError('Invalid file reference.', 409); }
      if (key.vesselId !== identity.vesselId || key.attachmentId !== descriptor.id || descriptor.backend !== 'local')
        throw attachmentError('This file belongs to another record.', 409);
      const old = saved.find(item => item.id === descriptor.id);
      if (old) {
        if (!isDeepStrictEqual(old, descriptor) || key.rowUuid !== uuid)
          throw attachmentError('A saved file reference cannot be changed.', 409);
      } else {
        if (!token || !UUID_PATTERN.test(token)) throw attachmentError('Upload this file first.', 409);
        await tx.lockReceipt(token);
        let receipt: UploadReceipt;
        try { receipt = await deps.store.receipt(origin, token); }
        catch { throw attachmentError('File upload receipt unavailable.', 409); }
        if (!sameRecord(receipt, identity) || receipt.committed || receipt.expiresAt <= deps.now() ||
            !isDeepStrictEqual(receipt.descriptor, descriptor))
          throw attachmentError('Invalid or expired file upload receipt.', 409);
        if (uuid && uuid !== key.rowUuid)
          throw attachmentError('This record was created by another save. Please attach the file again.', 409, 'ATTACHMENT_ROW_CONFLICT');
        uuid = uuid ?? key.rowUuid;
        const bytes = await deps.store.read(identity.kind, descriptor.fileKey);
        if (bytes.length !== descriptor.size || hash(bytes) !== descriptor.sha256)
          throw attachmentError('File upload integrity check failed.', 409);
        additions.push(descriptor);
        receipts.push(token);
      }
      clean.push(descriptor);
    }
    uuid = uuid ?? deps.uuid();
    const fields = identity.kind === 'certificate'
      ? ['certificateNumber', 'issueDate', 'expiryDate', 'lastAnnual', 'nextAnnual', 'lastInterm', 'nextInterm', 'endorsementDate', 'lastEditUpload']
      : ['surveyDate', 'dueDate', 'firstRangeDate', 'secondRangeDate', 'postponed', 'lastEditUpload'];
    const values: OperationalRow = { vesselId: identity.vesselId, vesselName: record.vesselName,
      masterId: identity.masterId, attachments: clean, updatedAt: new Date(deps.now()) };
    for (const field of fields) if (patch[field] !== undefined) values[field] = patch[field];
    const row = await tx.save(values, uuid, existing);
    for (const file of additions) await tx.queue(file, uuid, origin);
    await tx.log(existing, row);
    // Fence receipt cleanup BEFORE database commit. If commit outcome is uncertain,
    // retain bytes rather than ever reclaiming a possibly committed/removed file.
    for (const token of receipts) await deps.store.markCommitted(origin, token);
    return row;
  });
  // Remove only receipt metadata after commit, NEVER bytes. Crash/failure here is safe:
  // record/queue reference checks prevent orphan cleanup deleting committed content.
  for (const token of receipts) {
    try { await deps.store.removeReceipt(origin, token); }
    catch { /* retained receipt is protected by committed record/queue references */ }
  }
  return result;
}
export async function attachmentContent(identity: RecordIdentity, id: string,
  deps: AttachmentDependencies = productionDependencies) {
  const { row } = await deps.record(identity);
  const matches = (row?.attachments ?? []).filter((file: CertSurveyAttachment) => file.id === id);
  if (matches.length !== 1) throw attachmentError('File unavailable', 404, 'FILE_UNAVAILABLE');
  const file: CertSurveyAttachment = matches[0];
  if (!isExternalAttachment(file)) {
    const match = /^data:(application\/pdf|image\/(?:jpeg|jpg|png));base64,([a-z0-9+/=\s]+)$/i.exec(file.data ?? '');
    if (!match) throw attachmentError('File unavailable', 404, 'FILE_UNAVAILABLE');
    return { bytes: Buffer.from(match[2], 'base64'), type: match[1], name: file.name };
  }
  let key;
  try { key = parseAttachmentKey(file.fileKey); }
  catch { throw attachmentError('File unavailable', 404, 'FILE_UNAVAILABLE'); }
  if (key.vesselId !== identity.vesselId || key.rowUuid !== rowUuid(identity.kind, row) || key.attachmentId !== id)
    throw attachmentError('File unavailable', 404, 'FILE_UNAVAILABLE');
  try {
    const bytes = await deps.store.read(identity.kind, file.fileKey);
    if (bytes.length !== file.size || hash(bytes) !== file.sha256) throw new Error('Integrity mismatch');
    return { bytes, type: file.type, name: file.name };
  } catch (error: any) {
    if (error.code === 'ENOENT' && await deps.pending(identity, file.fileKey))
      throw attachmentError('Awaiting synchronization', 409, 'FILE_PENDING');
    throw attachmentError('File unavailable', 404, 'FILE_UNAVAILABLE');
  }
}

/** Lazy adapters: importing date/list services must not initialize attachment infrastructure. */
export const productionDependencies: AttachmentDependencies = {
  store: attachmentStore, scan: assertCleanUserUpload, now: Date.now, uuid: randomUUID,
  async origin() {
    const [{ getEffectiveInstanceId }, { getCurrentTenantContext }] = await Promise.all([
      import('../../sync/syncRole'), import('../../../utils/asyncLocalStorage'),
    ]);
    return { instanceId: await getEffectiveInstanceId(), tenant: getCurrentTenantContext()?.tuid ?? 'single-tenant' };
  },
  async record(identity) {
    if (identity.kind === 'certificate') {
      const repo = await import('../repositories/certificateRepository');
      const [apps, masters, rows] = await Promise.all([
        repo.getCertificateApplicability(identity.vesselId, identity.masterId),
        repo.getMasterCertificateById(identity.masterId),
        repo.getVesselCertificateDataByKey(identity.vesselId, identity.masterId),
      ]);
      if (!apps?.length || !masters?.length) throw attachmentError('Certificate not applicable.', 404);
      return { vesselName: apps[0].vesselName, row: rows?.[0] };
    }
    const repo = await import('../repositories/surveyRepository');
    const [apps, rows] = await Promise.all([repo.getSurveyApplicabilityByKey(identity.vesselId, identity.masterId),
      repo.getVesselSurveyDataByKey(identity.vesselId, identity.masterId)]);
    if (!apps?.length) throw attachmentError('Survey not applicable.', 404);
    return { vesselName: apps[0].vesselName, row: rows?.[0] };
  },
  async transaction(identity, work) {
    const [{ getPostgresClient }, schema, { and, eq, or, isNull, sql }, { logFieldChanges }, { isShipInstanceId }] = await Promise.all([
      import('../../../postgresClient'), import('../../../../shared/schema'), import('drizzle-orm'),
      import('../../sync/fieldLogger'), import('../../sync/syncRole'),
    ]);
    const db = getPostgresClient()?.db;
    if (!db) throw attachmentError('Database not available', 500);
    const table = identity.kind === 'certificate' ? schema.vesselCertificateData : schema.vesselSurveyData;
    // Preserve each existing repository's row visibility, including legacy null isDeleted.
    const where = and(eq(table.vesselId, identity.vesselId), eq(table.masterId, identity.masterId),
      identity.kind === 'certificate' ? or(eq(table.isDeleted, false), isNull(table.isDeleted)) : undefined);
    return db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${JSON.stringify(identity)}))`);
      return work({
        async row() { return (await tx.select().from(table).where(where).for('update'))[0]; },
        async lockReceipt(token) { await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`cert-survey:${token}`}))`); },
        async save(values, uuid, existing) {
          let rows;
          if (existing) {
            rows = await tx.update(table).set(values).where(where).returning();
          } else if (identity.kind === 'certificate') {
            rows = await tx.insert(schema.vesselCertificateData).values({ ...values,
              vesselId: identity.vesselId, masterId: identity.masterId, vesselName: values.vesselName, vcduuid: uuid })
              .onConflictDoNothing().returning();
          } else {
            rows = await tx.insert(schema.vesselSurveyData).values({ ...values,
              vesselId: identity.vesselId, masterId: identity.masterId, vesselName: values.vesselName, vsduuid: uuid })
              .onConflictDoNothing().returning();
          }
          if (!rows.length) throw attachmentError('This record was created by another save. Please attach the file again.',
            409, 'ATTACHMENT_ROW_CONFLICT');
          return rows[0];
        },
        async queue(file, uuid, origin) {
          await tx.insert(schema.syncFileQueue).values({ tableName: attachmentTable(identity.kind), rowUuid: uuid,
            fileKey: file.fileKey, fileName: file.name, fileSizeBytes: file.size, fileHash: file.sha256,
            direction: isShipInstanceId(origin.instanceId) ? 'ship_to_shore' : 'shore_to_ship',
            vesselId: identity.vesselId, instanceId: origin.instanceId, totalChunks: Math.ceil(file.size / (256 * 1024)) });
        },
        async log(before, after) {
          await logFieldChanges(attachmentTable(identity.kind), rowUuid(identity.kind, after)!, identity.vesselId,
            before ?? null, after, 'system', tx);
          // Field logger catches individual statement errors; force an aborted transaction
          // to surface before commit rather than reporting a rolled-back save as successful.
          await tx.execute(sql`SELECT 1`);
        },
        async referenced(key) {
          const refs = await tx.execute(sql`
            SELECT 1 FROM vessel_certificate_data d,
              LATERAL jsonb_array_elements(COALESCE(d.attachments, '[]'::jsonb)) a WHERE a->>'fileKey'=${key}
            UNION ALL SELECT 1 FROM vessel_survey_data d,
              LATERAL jsonb_array_elements(COALESCE(d.attachments, '[]'::jsonb)) a WHERE a->>'fileKey'=${key}
            UNION ALL SELECT 1 FROM sync_file_queue WHERE file_key=${key} LIMIT 1`);
          return refs.rows.length > 0;
        },
      });
    });
  },
  async pending(identity, key) {
    const [{ getPostgresClient }, { syncFileQueue }, { and, eq, inArray }] = await Promise.all([
      import('../../../postgresClient'), import('../../../../shared/schema'), import('drizzle-orm'),
    ]);
    const db = getPostgresClient()?.db;
    if (!db) return false;
    const rows = await db.select({ id: syncFileQueue.queueUuid }).from(syncFileQueue).where(and(
      eq(syncFileQueue.tableName, attachmentTable(identity.kind)), eq(syncFileQueue.fileKey, key),
      eq(syncFileQueue.vesselId, identity.vesselId), inArray(syncFileQueue.status, ['pending', 'in_progress']),
    )).limit(1);
    return rows.length > 0;
  },
};

import { Readable } from 'node:stream';
import type { Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTACHMENT_BYTES } from '../../../../shared/certSurveyAttachments';
import type { AttachmentKind } from '../../../../shared/certSurveyAttachments';

const capture = vi.hoisted(() => ({ accepted: [] as any[] }));
vi.mock('../../../utils/asyncLocalStorage', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const tenantStorage = new AsyncLocalStorage();
  return { tenantStorage, getCurrentTenantContext: () => tenantStorage.getStore() };
});
vi.mock('../services/attachmentService', async importOriginal => {
  const actual = await importOriginal<typeof import('../services/attachmentService')>();
  const { getCurrentTenantContext } = await import('../../../utils/asyncLocalStorage');
  return { ...actual, uploadAttachment: vi.fn(async (identity, file) => {
    // Keep the real byte/MIME/extension/size validation; replace only persistence.
    actual.validateUpload(file);
    capture.accepted.push({ identity, file, tenant: getCurrentTenantContext() });
    return { id: 'captured-descriptor', name: file.originalname, size: file.buffer.length, storageVersion: 1 };
  }) };
});
import { uploadBody, upload } from '../controllers/attachmentController';
import { uploadAttachment } from '../services/attachmentService';
import { tenantStorage } from '../../../utils/asyncLocalStorage';

const boundary = 'isolated-attachment-regression-boundary';
const vessel = '11111111-1111-4111-8111-111111111111';
const pdf = Buffer.from('%PDF-1.4 in-memory fixture');
type Part = { name: string; filename?: string; type?: string; bytes: Buffer };
const file = (overrides: Partial<Part> = {}): Part =>
  ({ name: 'file', filename: 'proof.pdf', type: 'application/pdf', bytes: pdf, ...overrides });
function multipart(parts: Part[], closed = true) {
  return Buffer.concat([
    ...parts.flatMap(part => [
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"` +
        (part.filename === undefined ? '' : `; filename="${part.filename}"`) +
        `\r\n${part.type ? `Content-Type: ${part.type}\r\n` : ''}\r\n`),
      part.bytes, Buffer.from('\r\n'),
    ]),
    Buffer.from(closed ? `--${boundary}--\r\n` : ''),
  ]);
}
/** Real parser + real controller, synthetic request/response; no HTTP listener or storage. */
function request(kind: AttachmentKind, body: Buffer, options: {
  contentType?: string; middleware?: RequestHandler; chunkSize?: number;
} = {}): Promise<{ status: number; body: any; nextCalls: number }> {
  const chunks: Buffer[] = [];
  for (let at = 0; at < body.length; at += options.chunkSize ?? 8192)
    chunks.push(body.subarray(at, at + (options.chunkSize ?? 8192)));
  const req = Object.assign(Readable.from(chunks), {
    method: 'POST', params: { id: `${vessel}::master` }, query: {},
    headers: { 'content-type': options.contentType ?? `multipart/form-data; boundary=${boundary}`,
      'content-length': String(body.length) },
  }) as unknown as Request;
  return new Promise((resolve, reject) => {
    let status = 200, nextCalls = 0;
    const res = {
      status(value: number) { status = value; return this; },
      json(value: any) { resolve({ status, body: value, nextCalls }); return this; },
    } as unknown as Response;
    try {
      (options.middleware ?? uploadBody)(req, res, error => {
        if (error) { reject(error); return; }
        nextCalls++;
        Promise.resolve(upload(kind)(req, res, reject)).catch(reject);
      });
    } catch (error) { reject(error); }
  });
}

beforeEach(() => { capture.accepted.length = 0; vi.clearAllMocks(); });

describe.each(['certificate', 'survey'] as const)('%s real multipart request path', kind => {
  it.each([
    ['proof.pdf', 'application/pdf', pdf],
    ['proof.jpg', 'image/jpeg', Buffer.from([255, 216, 255, 0])],
    ['proof.jpeg', 'image/jpeg', Buffer.from([255, 216, 255, 0])],
    ['proof.jpg', 'image/jpg', Buffer.from([255, 216, 255, 0])],
    ['proof.png', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
  ])('accepts a valid %s and reaches the downstream upload handler', async (filename, type, bytes) => {
    const result = await request(kind, multipart([file({ filename, type, bytes })]), { chunkSize: 7 });
    expect(result).toMatchObject({ status: 201, nextCalls: 1, body: { storageVersion: 1, size: bytes.length } });
    expect(capture.accepted).toHaveLength(1);
    expect(capture.accepted[0].identity).toEqual({ kind, vesselId: vessel, masterId: 'master' });
    expect(capture.accepted[0].file.buffer.equals(bytes)).toBe(true);
  });
  it('accepts exactly 5 MiB including when the request itself is larger due to multipart headers', async () => {
    const bytes = Buffer.alloc(ATTACHMENT_BYTES); pdf.copy(bytes);
    const body = multipart([file({ bytes })]);
    expect(body.length).toBeGreaterThan(ATTACHMENT_BYTES);
    expect(await request(kind, body)).toMatchObject({ status: 201, nextCalls: 1 });
    expect(capture.accepted[0].file.buffer.equals(bytes)).toBe(true);
  });
  it.each([1, 1000])('rejects files %i bytes above 5 MiB before downstream persistence', async extra => {
    const bytes = Buffer.alloc(ATTACHMENT_BYTES + extra); pdf.copy(bytes);
    expect(await request(kind, multipart([file({ bytes })]))).toMatchObject({ status: 400, nextCalls: 0 });
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(capture.accepted).toHaveLength(0);
  });
  it.each([
    ['no file', []],
    ['two files', [file(), file({ filename: 'second.pdf' })]],
    ['wrong file field', [file({ name: 'attachment' })]],
    ['field before file', [{ name: 'unexpected', bytes: Buffer.from('text') }, file()]],
    ['field after file', [file(), { name: 'unexpected', bytes: Buffer.from('text') }]],
  ] as [string, Part[]][])('rejects %s without invoking the upload handler', async (_label, parts) => {
    const result = await request(kind, multipart(parts));
    expect(result).toMatchObject({ status: 400, nextCalls: 0,
      body: { error: 'Choose one PDF, JPG or PNG file no larger than 5MB.' } });
    expect(uploadAttachment).not.toHaveBeenCalled();
  });
  it.each([
    ['missing boundary', multipart([file()]), 'multipart/form-data'],
    ['not multipart', Buffer.from('{}'), 'application/json'],
    ['unfinished multipart', multipart([file()], false), `multipart/form-data; boundary=${boundary}`],
    ['malformed headers', Buffer.from(`--${boundary}\r\nNot a header\r\n\r\nx\r\n--${boundary}--\r\n`),
      `multipart/form-data; boundary=${boundary}`],
  ])('rejects %s safely', async (_label, body, contentType) => {
    expect(await request(kind, body, { contentType })).toMatchObject({ status: 400, nextCalls: 0 });
    expect(uploadAttachment).not.toHaveBeenCalled();
  });
  it.each([
    ['empty', file({ bytes: Buffer.alloc(0) })],
    ['disguised', file({ bytes: Buffer.from('not a pdf') })],
    ['mismatched extension', file({ filename: 'proof.png' })],
    ['mismatched MIME', file({ type: 'image/png' })],
  ])('still rejects %s content through the real service validator', async (_label, part) => {
    expect(await request(kind, multipart([part]))).toMatchObject({ status: 400, nextCalls: 1 });
    expect(uploadAttachment).toHaveBeenCalledOnce();
    expect(capture.accepted).toHaveLength(0);
  });
  it('preserves tenant context into the downstream handler', async () => {
    const tenant = { tuid: 'isolated-fixture-tenant' } as any;
    await tenantStorage.run(tenant, async () => {
      expect(await request(kind, multipart([file()]))).toMatchObject({ status: 201 });
    });
    expect(capture.accepted[0].tenant).toBe(tenant);
    expect(tenantStorage.getStore()).toBeUndefined();
  });
});

it('demonstrates that the former parts:1 setting rejects a single valid file in the installed parser', async () => {
  const formerParser = multer({ storage: multer.memoryStorage(),
    limits: { fileSize: ATTACHMENT_BYTES, files: 1, fields: 0, parts: 1 } }).single('file');
  const body = multipart([file()]);
  // Capture the actual parser error without using any mock multipart implementation.
  const formerMiddleware: RequestHandler = (req, res, next) =>
    formerParser(req, res, error => {
      if (error) { res.status(400).json({ code: (error as any).code }); return; }
      next();
    });
  expect(await request('certificate', body, { middleware: formerMiddleware }))
    .toMatchObject({ status: 400, body: { code: 'LIMIT_PART_COUNT' }, nextCalls: 0 });
});

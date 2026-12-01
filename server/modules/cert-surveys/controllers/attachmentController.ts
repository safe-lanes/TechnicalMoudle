import type { Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { ATTACHMENT_BYTES } from '../../../../shared/certSurveyAttachments';
import type { AttachmentKind } from '../../../../shared/certSurveyAttachments';
import { getCurrentTenantContext, tenantStorage } from '../../../utils/asyncLocalStorage';
import { uploadAttachment, attachmentContent, recordIdentity } from '../services/attachmentService';
import { FileScanError } from '../../../services/fileScanService';
import { setFileScanHeaders } from '../../../services/fileScanHeaders';

// Busboy signals parts/file-size limits when reached, not only when exceeded.
// Allow one completed part and an inclusive 5 MiB file; files/fields stay strict.
const multipart = multer({ storage: multer.memoryStorage(),
  limits: { fileSize: ATTACHMENT_BYTES + 1, files: 1, fields: 0, parts: 2 } }).single('file');
export const uploadBody: RequestHandler = (req, res, next) => {
  const tenant = getCurrentTenantContext();
  multipart(req, res, error => {
    const resume = () => {
      if (error || !req.file) {
        res.status(400).json({ error: 'Choose one PDF, JPG or PNG file no larger than 5MB.' });
        return;
      }
      next();
    };
    if (tenant) tenantStorage.run(tenant, resume); else resume();
  });
};
function handle(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (error: any) {
      res.status(error.statusCode ?? 500).json({
        error: error.statusCode ? error.message : 'File unavailable', code: error.code ?? 'FILE_UNAVAILABLE',
      });
    }
  };
}
export const upload = (kind: AttachmentKind) => handle(async (req, res) => {
  try {
    const attachment = await uploadAttachment(recordIdentity(kind, req.params.id), req.file!, undefined,
      summary => setFileScanHeaders(res, summary));
    res.status(201).json(attachment);
  } catch (error) {
    if (!(error instanceof FileScanError) || !error.scan) throw error;
    setFileScanHeaders(res, error.scan);
    res.status(error.statusCode).json({ error: error.message, code: error.code, scanRef: error.scan.scanRef });
  }
});
export const content = (kind: AttachmentKind) => handle(async (req, res) => {
  const file = await attachmentContent(recordIdentity(kind, req.params.id), req.params.attachmentId);
  res.setHeader('Content-Type', file.type);
  const name = encodeURIComponent(file.name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
  res.setHeader('Content-Disposition', `${req.query.download === 'true' ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.bytes);
});

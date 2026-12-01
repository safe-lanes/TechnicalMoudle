import type { Request, Response, RequestHandler } from 'express';
import { assertCleanUserUpload, FileScanError, type ScanInput } from './fileScanService';
import { setFileScanHeaders } from './fileScanHeaders';
import { captureTenantFromReq } from '../utils/tenantConnectionManager';

/** Covers the scanner wait (or a whole batch), not a database transaction. */
export async function withUploadCancellation<T>(req: Request, res: Response,
  run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const close = () => { if (!res.writableEnded) abort(); };
  req.once('aborted', abort);
  res.once('close', close);
  if (req.aborted || res.destroyed) abort();
  try { return await run(controller.signal); }
  finally { req.off('aborted', abort); res.off('close', close); }
}

/** Safe route-local mapping; never let a broad import catch turn this into a 500. */
export function sendUploadScanError(res: Response, error: unknown): boolean {
  if (!(error instanceof FileScanError)) return false;
  if (error.scan) setFileScanHeaders(res, error.scan);
  res.status(error.statusCode).json({
    error: error.message, code: error.code,
    ...(error.scan ? { scanRef: error.scan.scanRef } : {}),
  });
  return true;
}

export async function scanMultipartFile(req: Request, res: Response,
  context: ScanInput['context']) {
  const file = req.file!;
  const summary = await withUploadCancellation(req, res, signal => assertCleanUserUpload({
    buffer: file.buffer, fileName: file.originalname, mimeType: file.mimetype, context, signal,
  }));
  setFileScanHeaders(res, summary);
  return summary;
}

/** Mount only on approved UI multipart routes, after their existing permission/parser middleware. */
export function userUploadScan(module: string, extensions?: RegExp): RequestHandler {
  return (req, res, next) => {
    captureTenantFromReq(req)(async () => {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      if (extensions && !extensions.test(req.file.originalname))
        return res.status(400).json({ error: 'Unsupported file format' });
      await scanMultipartFile(req, res, { module, route: req.route.path });
      if (!res.destroyed) next();
    }).catch(error => { if (!sendUploadScanError(res, error)) next(error); });
  };
}

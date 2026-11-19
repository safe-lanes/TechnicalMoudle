import multer from 'multer';
import type { Request, RequestHandler } from 'express';

export const BULK_PDF_BYTES = 100 * 1024 * 1024;
const PDF_BYTES = 25 * 1024 * 1024;

/** Aggregate accounting occurs on file-stream chunks, BEFORE Buffer.concat. No disk staging. */
export function createBoundedPdfUpload(maxBytes = BULK_PDF_BYTES, maxFileBytes = PDF_BYTES): RequestHandler {
  const budgets = new WeakMap<Request, { bytes: number }>();
  let active = false;
  const parser = multer({
    // Busboy emits its file limit at equality. Allow a sentinel byte so the advertised maximum is accepted.
    limits: { fileSize: maxFileBytes + 1, files: 100, fields: 1, fieldSize: 64 * 1024, parts: 102 },
    storage: {
      _handleFile(req, file, cb) {
        const budget = budgets.get(req)!;
        let chunks: Buffer[] = [];
        let size = 0, finished = false;
        const finish = (error?: Error) => {
          if (finished) return;
          finished = true;
          file.stream.off('data', data);
          req.off('aborted', aborted);
          if (error) { chunks = []; file.stream.resume(); cb(error); }
          else { const buffer = Buffer.concat(chunks, size); chunks = []; cb(null, { buffer, size }); }
        };
        const data = (chunk: Buffer) => {
          if (size + chunk.length > maxFileBytes)
            return finish(new multer.MulterError('LIMIT_FILE_SIZE', file.fieldname));
          budget.bytes += chunk.length;
          if (budget.bytes > maxBytes) {
            const error = Object.assign(new Error('Combined upload limit exceeded'), { code: 'LIMIT_BATCH_BYTES' });
            return finish(error);
          }
          chunks.push(chunk); size += chunk.length;
        };
        const aborted = () => finish(new Error('Upload cancelled'));
        req.once('aborted', aborted);
        file.stream.on('data', data);
        file.stream.once('limit', () => finish(new multer.MulterError('LIMIT_FILE_SIZE', file.fieldname)));
        file.stream.once('error', error => finish(error));
        file.stream.once('end', () => finish());
        if (req.aborted) aborted();
      },
      _removeFile(_req, file, cb) { delete (file as Partial<Express.Multer.File>).buffer; cb(null); },
    },
  }).array('files', 100);
  return (req, res, next) => {
    if (active) {
      res.setHeader('Retry-After', '2');
      res.status(429).json({ error: 'Another bulk PDF upload is running. Please try again shortly.' });
      return;
    }
    active = true; budgets.set(req, { bytes: 0 });
    let released = false;
    const release = () => {
      if (released) return;
      released = true; active = false; budgets.delete(req);
      res.off('finish', release); res.off('close', release);
    };
    // Keep the slot through scanning and saving, not merely through body parsing.
    res.once('finish', release); res.once('close', release);
    parser(req, res, error => {
      if (!error) return next();
      const code = (error as { code?: string }).code;
      if (code === 'LIMIT_BATCH_BYTES')
        return res.status(413).json({ error: `The selected files exceed ${maxBytes / 1024 / 1024} MiB combined. Upload smaller batches.` });
      if (code === 'LIMIT_FILE_SIZE')
        return res.status(400).json({ error: `One of the files is larger than ${maxFileBytes / 1024 / 1024} MB. Remove it and upload again.` });
      if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE')
        return res.status(400).json({ error: 'Too many files in one upload (maximum 100). Upload in batches.' });
      next(error);
    });
  };
}

export const boundedPdfUpload = createBoundedPdfUpload();

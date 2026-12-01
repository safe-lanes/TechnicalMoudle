import type { Response } from 'express';
import type { ScanSummary } from './fileScanService';

/** Call only from covered user-upload handlers, never global middleware. */
export function setFileScanHeaders(res: Response, summary: ScanSummary) {
  res.setHeader('X-File-Scan', summary.result);
  res.setHeader('X-File-Scan-Ref', summary.scanRef);
  res.setHeader('X-File-Scan-Ms', String(summary.durationMs));
  exposeUploadHeaders(res, ['X-File-Scan', 'X-File-Scan-Ref', 'X-File-Scan-Ms']);
}

export function exposeUploadHeaders(res: Response, headers: string[]) {
  const existing = res.getHeader('Access-Control-Expose-Headers');
  const names = (Array.isArray(existing) ? existing.join(',') : String(existing ?? ''))
    .split(',').map(name => name.trim()).filter(Boolean);
  for (const name of headers) {
    if (!names.some(value => value.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  res.setHeader('Access-Control-Expose-Headers', names.join(', '));
}

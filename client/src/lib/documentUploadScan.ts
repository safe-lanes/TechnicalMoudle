import { toast } from '@/hooks/use-toast';
import { beginUploadScanFeedback } from './uploadScanFeedback';

/** Response-only feedback for the two approved multipart document upload routes. */
export async function uploadDocumentWithScanFeedback(url: string, init: RequestInit): Promise<Response> {
  const file = init.body instanceof FormData ? init.body.get('file') : null;
  const name = file instanceof File ? file.name : 'Document';
  const feedback = beginUploadScanFeedback(toast, false, name, {
    // Ship uploads are exempt; do not claim a scan until the server confirms it.
    pendingTitle: 'Checking file / virus scan…',
  });
  try {
    const response = await fetch(url, init);
    if (!response.ok) {
      const body = await response.clone().json().catch(() => null);
      if (body?.code === 'FILE_REJECTED_BY_SCAN' || body?.code === 'FILE_SCAN_UNAVAILABLE') {
        throw new Error(body.code === 'FILE_REJECTED_BY_SCAN'
          ? 'This file could not be verified as safe and was not saved.'
          : 'File safety check is temporarily unavailable. Please try again later.');
      }
    }
    return response;
  } finally {
    feedback.dismiss();
  }
}

export function documentScanSuccess(response: Response) {
  return response.ok && response.headers.get('X-File-Scan') === 'clean'
    ? { title: 'Scan successful', className: 'border-green-600 bg-green-600 text-white' }
    : {};
}

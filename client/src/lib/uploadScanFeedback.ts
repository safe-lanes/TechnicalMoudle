import type { useToast } from '@/hooks/use-toast';

type Toast = ReturnType<typeof useToast>['toast'];

/** Section H's existing transport throws "HTTP status: JSON", not a parsed error. */
export function uploadScanErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof Error)) return;
  const match = /^(422|503):\s*([\s\S]*)$/.exec(error.message);
  if (!match) return;
  try {
    const body = JSON.parse(match[2]);
    if (match[1] === '422' && body.code === 'FILE_REJECTED_BY_SCAN')
      return 'This file could not be verified as safe and was not saved.';
    if (match[1] === '503' && body.code === 'FILE_SCAN_UNAVAILABLE')
      return 'File safety check is temporarily unavailable. Please try again later.';
  } catch { /* Leave unrelated transport errors to the existing module handler. */ }
}

/** Response-only feedback: never add scan fields to attachment metadata. */
export function hasCleanFileScan(response: Response) {
  return response.ok && response.headers.get('X-File-Scan') === 'clean';
}

export function beginUploadScanFeedback(toast: Toast, isShip: boolean, fileName: string,
  options?: { pendingTitle?: string }) {
  const pending = toast({
    title: isShip ? 'Uploading…' : options?.pendingTitle || 'Virus scanning…',
    description: fileName,
    duration: Infinity,
  });
  return {
    complete(response: Response): boolean {
      if (!hasCleanFileScan(response)) return false;
      toast({
        title: 'Scan successful', description: fileName,
        className: 'border-green-600 bg-green-600 text-white', duration: 5000,
      });
      return true;
    },
    dismiss() { pending?.dismiss(); },
  };
}

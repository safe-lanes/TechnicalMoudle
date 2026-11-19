import type { useToast } from '@/hooks/use-toast';

type Toast = ReturnType<typeof useToast>['toast'];

/** Response-only feedback: never add scan fields to attachment metadata. */
export function hasCleanFileScan(response: Response) {
  return response.ok && response.headers.get('X-File-Scan') === 'clean';
}

export function beginUploadScanFeedback(toast: Toast, isShip: boolean, fileName: string) {
  const pending = toast({
    title: isShip ? 'Uploading…' : 'Virus scanning…',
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

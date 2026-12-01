import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { RhSubmission } from './rhSubmissionQueue';

export function RhSubmissionResult({ id, operation, ready, busy, canEdit, retry, discard }: {
  id: string;
  operation?: RhSubmission;
  ready: boolean;
  busy: boolean;
  canEdit: boolean;
  retry: () => void;
  discard: () => void;
}) {
  return (
    <div className="text-gray-500">
      <span data-testid={`rh-result-${id}`}>{operation?.status || (ready ? 'Ready to update' : 'No change')}</span>
      {operation?.message && <p className="text-xs break-words">{operation.message}</p>}
      {(operation?.status === 'Unknown' || operation?.status === 'Failed') && (
        <div className="flex gap-1 mt-1">
          <Button type="button" size="sm" variant="outline" disabled={busy || !canEdit} onClick={retry}>Retry</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={discard}>Discard</Button>
        </div>
      )}
    </div>
  );
}

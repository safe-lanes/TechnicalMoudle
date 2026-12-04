import { v4 as uuidv4 } from 'uuid';

export type RhSubmissionStatus = 'Ready' | 'Saving' | 'Saved' | 'Failed' | 'Unknown';
export interface RhSubmission {
  requestId: string;
  payload: Record<string, unknown>;
  status: RhSubmissionStatus;
  message?: string;
}

export function operationForPayload(payload: Record<string, unknown>, previous?: RhSubmission): RhSubmission {
  if (previous?.status === 'Unknown') return previous;
  if (previous && previous.status !== 'Saved' && JSON.stringify(previous.payload) === JSON.stringify(payload)) return previous;
  return { requestId: uuidv4(), payload: structuredClone(payload), status: 'Ready' };
}

export function submissionFailure(error: unknown): Pick<RhSubmission, 'status' | 'message'> {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(/^(\d{3}):\s*([\s\S]*)$/);
  if (match) {
    const status = Number(match[1]);
    let body: { outcome?: string; error?: string } = {};
    try { body = JSON.parse(match[2]); } catch { /* proxy/non-JSON response: not a receipt */ }
    if (body.outcome === 'rejected' || [400, 401, 403, 404, 409, 422].includes(status)) {
      return { status: 'Failed', message: body.error || message };
    }
    return { status: 'Unknown', message: body.error || message };
  }
  return { status: 'Unknown', message };
}

export async function runRhSubmissionQueue(
  entries: Array<[string, RhSubmission]>,
  send: (payload: Record<string, unknown>) => Promise<unknown>,
  update: (id: string, operation: RhSubmission, index: number, total: number) => void,
) {
  for (let index = 0; index < entries.length; index++) {
    const [id, operation] = entries[index];
    if (operation.status === 'Saved') continue;
    update(id, { ...operation, status: 'Saving', message: undefined }, index + 1, entries.length);
    try {
      await send({ ...operation.payload, requestId: operation.requestId });
      update(id, { ...operation, status: 'Saved', message: undefined }, index + 1, entries.length);
    } catch (error) {
      update(id, { ...operation, ...submissionFailure(error) }, index + 1, entries.length);
    }
  }
}

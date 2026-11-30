/** Defence in depth at storage boundaries (including imports and change requests).
 * Sync applies directly through its existing receiver, not these business writers.
 */
export function withoutWorkOrderObservation<T extends object>(input: T): T {
  const clean = { ...input };
  for (const key of [
    'currentStatus', 'currentStatusAt', 'currentStatusBasis',
    'current_status', 'current_status_at', 'current_status_basis',
  ]) delete (clean as Record<string, unknown>)[key];
  return clean;
}

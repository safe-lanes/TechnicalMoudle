export const OBSERVATION_BANDS = ['Active', 'Due', 'Due (Grace P)', 'Overdue'] as const;
type Row = Record<string, any>;

/** Eligibility is the main-list effective band, with the explicit narrower
 * observation scope: no execution rows (including rejected executions).
 * Source projection already excludes soft-deleted and non-vessel rows.
 */
export function isObservable(row: Row): boolean {
  return row.data_scope === 'vessel' && row.is_deleted !== true
    && row.is_execution !== true && row.work_order_type !== 'Unplanned'
    && (OBSERVATION_BANDS as readonly string[]).includes(row._effective);
}

export type ComparisonLabel = 'same' | 'not observed yet' | 'no longer calculated'
  | 'cause not established';

/** Compare statuses only. No historical calculation inputs are retained, so
 * a difference cannot establish its cause or when the underlying inputs changed.
 */
export function compareObservation(row: Row): ComparisonLabel {
  if (!isObservable(row)) return 'no longer calculated';
  if (!row.current_status || !row.current_status_at) return 'not observed yet';
  return row.current_status === row._effective ? 'same' : 'cause not established';
}

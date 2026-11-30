import { buildCompanyGraceConfig } from '@shared/workOrders/status';
import { isDeepStrictEqual as equal } from 'node:util';

export const OBSERVATION_VERSION = 'wo-main-list-sql-1';
export const OBSERVATION_BANDS = ['Active', 'Due', 'Due (Grace P)', 'Overdue'] as const;
type Row = Record<string, any>;
const value = (v: any) => v ?? null;
const instant = (v: any): string | null => v == null ? null : new Date(v).toISOString();

/** Eligibility is the main-list effective band, with the explicit narrower
 * observation scope: no execution rows (including rejected executions).
 * Source projection already excludes soft-deleted and non-vessel rows.
 */
export function isObservable(row: Row): boolean {
  return row.data_scope === 'vessel' && row.is_deleted !== true
    && row.is_execution !== true && row.work_order_type !== 'Unplanned'
    && (OBSERVATION_BANDS as readonly string[]).includes(row._effective);
}

export function observationBasis(row: Row, reference: Date, company: Parameters<typeof buildCompanyGraceConfig>[0]) {
  return {
    ref: reference.toISOString(), calcVersion: OBSERVATION_VERSION,
    identity: {
      vessel: value(row.vessel_id), job: value(row._job_uuid),
      requestedJob: value(row.job_id), template: value(row.template_code),
      component: value(row._component_uuid), componentCode: value(row.component_code),
      jobComponent: value(row._job_component_id), jobComponentCode: value(row._job_component_code),
    },
    target: {
      basis: value(row._basis), storedBasis: value(row.maintenance_basis),
      jobBasis: value(row._j_basis), dueDate: value(row.due_date), dueAt: instant(row._due_at),
      jobNextDueDate: value(row._job_next_due_date),
      dueRh: value(row._due_rh), jobNextDueRh: value(row._j_next_due_rh),
      dueRhSource: value(row._due_rh_source),
      jobLastDoneRh: value(row._j_last_done_rh), jobInterval: value(row._j_interval),
      woNextDueReading: value(row.next_due_reading),
      dueRhPolicy: 'RH only: Job next_due_rh, else max-valid Job target / WO next_due_reading',
    },
    rh: {
      current: value(row._current_rh), componentCumulative: value(row._component_rh),
      woReading: value(row.current_reading),
      source: value(row._current_rh_source),
    },
    settings: {
      calendarLead: value(row._cal_lead), rhLead: value(row._rh_lead),
      rhGrace: value(row._rh_grace), calendarGraceMode: value(row._grace_mode),
      calendarGraceDays: value(row._grace_days),
      graceEnd: row._grace_end == null ? null
        : row._grace_end instanceof Date ? row._grace_end.toISOString().slice(0, 10) : String(row._grace_end),
      company: buildCompanyGraceConfig(company),
      vesselGraceConfigSupplied: false,
    },
    flags: {
      status: value(row.status), completed: value(row.date_completed),
      execution: value(row.is_execution), workOrderType: value(row.work_order_type),
      wasRejected: value(row.was_rejected), deleted: value(row.is_deleted),
      dataScope: value(row.data_scope), eligible: isObservable(row),
    },
  };
}
export type ObservationBasis = ReturnType<typeof observationBasis>;

export type ComparisonLabel = 'same' | 'not observed yet' | 'no longer calculated'
  | 'changed after the ship sample' | 'different RH input' | 'different Job target/date'
  | 'different settings' | 'different calculation version' | 'cause not established';

/** Labels describe evidence, not a proven root cause. Never use updated_at as
 * proof of a later business edit: the observation itself advances that field.
 */
export function compareObservation(row: Row, shore: ObservationBasis, shoreAtSample?: string): ComparisonLabel {
  if (!isObservable(row)) return 'no longer calculated';
  if (!row.current_status || !row.current_status_at) return 'not observed yet';
  const ship = row.current_status_basis as ObservationBasis | null;
  if (!ship || !ship.ref || !ship.calcVersion || !ship.identity || !ship.target || !ship.rh || !ship.settings || !ship.flags)
    return row.current_status === row._effective ? 'same' : 'cause not established';
  if (ship.calcVersion !== shore.calcVersion) return 'different calculation version';
  if (row.current_status === row._effective) return 'same';
  if (!equal(ship.identity, shore.identity) || !equal(ship.target, shore.target)) return 'different Job target/date';
  if (!equal(ship.rh, shore.rh)) return 'different RH input';
  if (!equal(ship.settings, shore.settings)) return 'different settings';
  if (equal(ship.flags, shore.flags) && shoreAtSample === row.current_status
    && new Date(shore.ref) > new Date(ship.ref)) return 'changed after the ship sample';
  return 'cause not established';
}

import { sql, type SQL } from 'drizzle-orm';
import type { WorkOrderPageQuery } from '@shared/workOrdersPagination';
import type { AuthenticatedRequest, RbacIdentity } from '../../../middleware/auth';

/** Null is authorized Office fleet scope; [] is an intentionally empty scope. */
export interface WorkOrderReadScope {
  readonly vesselIds: readonly string[] | null;
}

type ScopeQuery = Pick<WorkOrderPageQuery, 'vesselId' | 'vesselIds' | 'scope'>;

function forbidden(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 403 });
}

/** Resolve the requested vessel scope for paged/queue/export operations.
 * The selected vessel IDs come from the existing client vessel context; this
 * path does not verify them against master_user_vessels.
 */
export function intersectWorkOrderScope(
  identity: RbacIdentity | undefined,
  query: ScopeQuery,
): WorkOrderReadScope {
  const ship = identity?.userType === 'Ship';
  const office = identity?.userType === 'Office';
  if (!ship && !office) forbidden('A trusted Office or Ship identity is required');

  const requested = query.vesselIds === undefined
    ? undefined
    : Array.from(new Set(query.vesselIds.split(',').filter(Boolean)));
  const selectedVessel = query.vesselId === 'all' ? undefined : query.vesselId;
  if (requested !== undefined) {
    return { vesselIds: selectedVessel ? requested.filter(id => id === selectedVessel) : requested };
  }
  if (selectedVessel) return { vesselIds: [selectedVessel] };
  // My Vessels and Ship fleet requests without a client-selected vessel list
  // remain empty rather than widening to a fleet-wide read.
  if (ship || query.scope === 'my') return { vesselIds: [] };
  return { vesselIds: null };
}

export function resolveWorkOrderReadScope(
  req: Pick<AuthenticatedRequest, 'rbac'>,
  query: ScopeQuery,
): WorkOrderReadScope {
  const identity = req.rbac;
  if (!identity || !['Ship', 'Office'].includes(identity.userType ?? ''))
    forbidden('A trusted Office or Ship identity is required');
  return intersectWorkOrderScope(identity, query);
}

/** Fixed alias only. Never interpolate client column/alias names into SQL. */
export function workOrderScopePredicate(scope: WorkOrderReadScope): SQL {
  if (scope.vesselIds === null) return sql`TRUE`;
  if (scope.vesselIds.length === 0) return sql`FALSE`;
  return sql`w.vessel_id IN (${sql.join(scope.vesselIds.map(id => sql`${id}`), sql`,`)})`;
}

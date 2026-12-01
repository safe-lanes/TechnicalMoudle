import { createHash } from 'node:crypto';
import type { Component } from '@shared/schema';

export interface RhCascadeResult {
  updatedComponents: number;
  auditsCreated: number;
  workOrdersGenerated: number;
  workOrders: unknown[];
  noChange?: boolean;
  validation?: Record<string, unknown>;
}

export interface RhCascadeIdentity {
  requestId: string;
  vesselId: string | null;
  parentComponentId: string;
  payloadHash: string;
}

export interface RhCascadeExecution {
  requestIdentity?: RhCascadeIdentity;
  // Pure business validation, called only AFTER replay lookup under the lock.
  validateFreshParent?: (parent: Component) => Pick<RhCascadeResult, 'noChange' | 'validation'>;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)]));
  }
  return value;
}

export function rhPayloadHash(payload: Record<string, unknown>): string {
  // Attribution is resolved afresh by the server; it is not operation semantics.
  const { userId, userUuid, userRole, requestId, ...operation } = payload;
  return createHash('sha256').update(JSON.stringify(stable(operation))).digest('hex');
}

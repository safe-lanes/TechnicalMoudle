// Forms on the Work Order (mig 200) — thin pass-through to storage, like the other PMS repositories.
import { storage } from '../../../storage';
import type {
  InsertWorkOrderFormEvent, InsertWorkOrderFormRow, InsertWorkOrderFormSave, InsertWorkOrderFormSession, InsertWorkOrderFormVersion,
} from '@shared/schema';

export const getWorkOrder = (id: string) => storage.getWorkOrder(id);
export const listWorkOrderForms = (workOrderId: string) => storage.listWorkOrderForms(workOrderId);
export const listWorkOrderFormsByApproval = (statuses: string[]) => storage.listWorkOrderFormsByApproval(statuses);
export const getWorkOrderForm = (wofuuid: string) => storage.getWorkOrderForm(wofuuid);
export const createWorkOrderForm = (data: InsertWorkOrderFormRow) => storage.createWorkOrderForm(data);
export const updateWorkOrderForm = (wofuuid: string, patch: Partial<InsertWorkOrderFormRow>, actorUuid: string | null, expectStates?: string[]) =>
  storage.updateWorkOrderForm(wofuuid, patch, actorUuid, expectStates);
export const listWorkOrderFormVersions = (workOrderFormUuid: string) => storage.listWorkOrderFormVersions(workOrderFormUuid);
export const createWorkOrderFormVersion = (data: InsertWorkOrderFormVersion) => storage.createWorkOrderFormVersion(data);
export const listWorkOrderFormEvents = (workOrderId: string) => storage.listWorkOrderFormEvents(workOrderId);
export const createWorkOrderFormEvent = (data: InsertWorkOrderFormEvent) => storage.createWorkOrderFormEvent(data);
export const listWorkOrderFormSaves = (workOrderFormUuid: string) => storage.listWorkOrderFormSaves(workOrderFormUuid);
export const createWorkOrderFormSave = (data: InsertWorkOrderFormSave) => storage.createWorkOrderFormSave(data);
export const discardWorkOrderFormSaves = (workOrderFormUuid: string, reason: string) => storage.discardWorkOrderFormSaves(workOrderFormUuid, reason);
export const getOpenWorkOrderFormSession = (workOrderFormUuid: string) => storage.getOpenWorkOrderFormSession(workOrderFormUuid);
export const getWorkOrderFormSessionByTokenHash = (tokenHash: string) => storage.getWorkOrderFormSessionByTokenHash(tokenHash);
export const createWorkOrderFormSession = (data: InsertWorkOrderFormSession) => storage.createWorkOrderFormSession(data);
export const touchWorkOrderFormSession = (sessionUuid: string) => storage.touchWorkOrderFormSession(sessionUuid);
export const closeWorkOrderFormSessions = (workOrderFormUuid: string, reason: string, onlySessionUuid?: string) =>
  storage.closeWorkOrderFormSessions(workOrderFormUuid, reason, onlySessionUuid);

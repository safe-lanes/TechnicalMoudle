// Forms Master, reworked (mig 198) — thin pass-through to storage, like the other PMS repositories.
import { storage } from '../../../storage';
import type { InsertJobFormRequirement, InsertPmsFormLibraryForm, InsertPmsFormLibraryGroup, InsertPmsFormLibraryRevision } from '@shared/schema';

export const listGroups = (includeDeleted = false) => storage.listFormLibraryGroups(includeDeleted);
export const findGroup = (flguuid: string) => storage.getFormLibraryGroup(flguuid);
export const createGroup = (groupName: string, nextKey: (usedKeys: string[]) => string, actorUuid: string | null) =>
  storage.createFormLibraryGroup(groupName, nextKey, actorUuid);
export const updateGroup = (flguuid: string, patch: Partial<Pick<InsertPmsFormLibraryGroup, 'groupName' | 'isDeleted'>>, actorUuid: string | null) =>
  storage.updateFormLibraryGroup(flguuid, patch, actorUuid);
export const countFormsInGroup = (flguuid: string) => storage.countFormLibraryFormsInGroup(flguuid);

export const listForms = (filter: { search?: string; group?: string; category?: string; page: number; pageSize: number }) =>
  storage.listFormLibraryForms(filter);
export const findForm = (fluuid: string) => storage.getFormLibraryForm(fluuid);
export const findActiveFormByFormId = (formId: string) => storage.findActiveFormLibraryFormByFormId(formId);
export const createForm = (data: InsertPmsFormLibraryForm) => storage.createFormLibraryForm(data);
export const updateForm = (fluuid: string,
  patch: Partial<Pick<InsertPmsFormLibraryForm, 'formId' | 'formName' | 'groupUuid' | 'category' | 'isDeleted'>>, actorUuid: string | null) =>
  storage.updateFormLibraryForm(fluuid, patch, actorUuid);

export const listRevisions = (formUuid: string) => storage.listFormLibraryRevisions(formUuid);
export const findRevision = (flruuid: string) => storage.getFormLibraryRevision(flruuid);
export const addRevision = (formUuid: string,
  buildRow: (revisionNo: number) => Promise<Omit<InsertPmsFormLibraryRevision, 'formUuid' | 'revisionNo' | 'isCurrent'>>) =>
  storage.addFormLibraryRevision(formUuid, buildRow);

/** Names for the "Uploaded By" column (resolved at read time; an id without a master_users row shows no name). */
export const findUserNames = (ids: string[]) => storage.getMasterUserNamesByIds(ids);

// ── Forms on the Job (mig 199) ──
export const findJob = (id: string) => storage.getJob(id);
export const listJobForms = (jobId: string) => storage.listJobFormRequirements(jobId);
export const findJobForm = (jfruuid: string) => storage.getJobFormRequirement(jfruuid);
export const createJobForm = (data: InsertJobFormRequirement) => storage.createJobFormRequirement(data);
export const updateJobForm = (jfruuid: string, patch: Partial<InsertJobFormRequirement>, actorUuid: string | null) =>
  storage.updateJobFormRequirement(jfruuid, patch, actorUuid);
export const listJobFormsOfForm = (formUuid: string, vesselId?: string) => storage.listJobFormRequirementsOfForm(formUuid, vesselId);
export const countJobsUsingForms = (formUuids: string[]) => storage.countJobsUsingForms(formUuids);

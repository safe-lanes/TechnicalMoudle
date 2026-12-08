/**
 * Forms on the Job (Job form section A3, mig 199) — Stage 2 of Forms on Jobs and Work Orders.
 * Requirement: Jeevan's Form Integration plan v8, Stage 2 (spec B2.1 to B2.10); decisions of 2-Dec-2026.
 *
 * Rules enforced HERE (the only write path):
 *  - office only: forms are added to Jobs in the office and reach the vessel by sync; only Office users may change them;
 *  - vessel Jobs only (no forms on Fleet Jobs);
 *  - the form comes from the Forms Master and must have a file; the Job gets ITS OWN COPY of the current revision,
 *    named <Job ID>_<Form ID>; the section (A3.2 safety / A3.3 operational) follows the form's category;
 *  - the level ("When needed") must be chosen; Office Approval Before Starting Work needs at least one Office
 *    Reviewer role on the Job;
 *  - a form can be on a Job once; Remove takes it off this Job only (soft delete), and it can be added again;
 *  - a new Forms Master revision replaces the Job's copy with a copy of the new revision (the old file is kept).
 * Changes apply to Work Orders generated afterwards; Work Orders already generated keep their own form list.
 */
import {
  jobFormAddInput, jobFormConfigureInput, FORM_LEVEL_INFO,
  type FormLevel, type FormLibraryCategory, type FormLibraryJobLink, type JobFormRequirementList, type JobFormRequirementView,
} from '@shared/pmsFormLibraryContracts';
import type { Job, JobFormRequirement, PmsFormLibraryForm, PmsFormLibraryRevision } from '@shared/schema';
import * as repo from '../repositories/formLibraryRepository';
import { formFileIsHere, keySegment, readFormFile, removeFormFile, saveFormFile } from './formFileStore';
import { NotFoundError, ValidationError, ForbiddenError, ConflictError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';
import { FileSyncProcessor } from '../../sync/fileSyncProcessor';

export interface Actor { userUuid: string | null; role: string; userType?: string | null; vesselId?: string | null }
const TABLE = 'job_form_requirements';
const isShipUser = (actor: Actor) => actor.role === 'Ship' || actor.userType === 'Ship';

const OFFICE_APPROVAL_NEEDS_REVIEWER =
  'Office Approval Before Starting Work needs an Office Reviewer. Select at least one Office Reviewer on the Job first.';

const OFFICE_APPROVAL_NEEDS_WORKFLOW =
  'Office Approval Before Starting Work needs the form approval to be set up first (Admin > Approval Workflow > WO Form Approval).';
/** Office only: null when the company has set up and switched on WO Form Approval. A vessel does not judge this. */
async function formApprovalBlockedReason(): Promise<string | null> {
  if (await isShipInstance()) return null;
  const { formApprovalConfigured } = await import('./workOrderFormApprovalService');
  return (await formApprovalConfigured()) ? null : OFFICE_APPROVAL_NEEDS_WORKFLOW;
}
async function assertOfficeApprovalAllowed(job: Job): Promise<void> {
  if (officeReviewerRoles(job).length === 0) throw new ValidationError(OFFICE_APPROVAL_NEEDS_REVIEWER, { code: 'OFFICE_REVIEWER_REQUIRED' });
  const blocked = await formApprovalBlockedReason();
  if (blocked) throw new ValidationError(blocked, { code: 'FORM_APPROVAL_NOT_SET_UP' });
}

function officeReviewerRoles(job: Job): string[] {
  const value = job.officeReviewerRoleRuids as unknown;
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
}

/** A vessel user may only see their own vessel; office users any vessel (same rule as Job Work Instructions). */
function assertVesselAccess(actor: Actor, vesselId: string): void {
  if (isShipUser(actor) && actor.vesselId && actor.vesselId !== vesselId) {
    throw new ForbiddenError('Cannot access the forms of another vessel');
  }
}

async function loadVesselJob(jobId: string) {
  const job = await repo.findJob(jobId);
  if (!job) throw new NotFoundError('Job not found');
  if (!job.vesselId) throw new ValidationError('This Job has no vessel; forms apply to Vessel Jobs only.');
  if (job.dataScope && job.dataScope !== 'vessel') throw new ValidationError('Forms apply to Vessel Jobs only (not Fleet Jobs).');
  return job as Job & { vesselId: string };
}

async function assertOfficeWrite(actor: Actor): Promise<void> {
  if (await isShipInstance()) {
    throw new ForbiddenError('Forms are added to Jobs in the office. Changes reach this vessel by sync.', { code: 'JOB_FORMS_OFFICE_ONLY' });
  }
  if (isShipUser(actor)) throw new ForbiddenError('Only Office users can change the forms of a Job.', { code: 'JOB_FORMS_OFFICE_USERS_ONLY' });
}

function view(row: JobFormRequirement, position: number): JobFormRequirementView {
  const level = row.whenNeeded as FormLevel;
  return {
    jfruuid: row.jfruuid, jobId: row.jobId, formUuid: row.formUuid, formId: row.formId, formName: row.formName,
    section: row.section as FormLibraryCategory, whenNeeded: level, whenNeededLabel: FORM_LEVEL_INFO[level]?.label ?? row.whenNeeded,
    position, sourceRevisionNo: row.sourceRevisionNo, fileName: row.fileName, fileSize: row.fileSize,
    fileAvailable: formFileIsHere(row.fileKey, row.storageBackend),
  };
}

const extensionOf = (fileName: string) => { const dot = fileName.lastIndexOf('.'); return dot >= 0 ? fileName.slice(dot).toLowerCase() : ''; };

/** Copies one Forms Master revision into the Job's own place and returns the file fields of the copy. */
async function copyRevisionForJob(job: { juuid: string; jobNo: string; vesselId: string }, form: PmsFormLibraryForm,
  revision: PmsFormLibraryRevision, jfruuid: string) {
  const buffer = await readFormFile(revision.fileKey, revision.storageBackend);
  if (!buffer) throw new ConflictError(`The file of form "${form.formId}" is not available on this server.`, { code: 'FORM_FILE_MISSING' });
  // Jeevan, 8-Dec-2026: <Job ID>_<Form Name> (was <Job ID>_<Form ID>).
  const fileName = `${keySegment(job.jobNo)}_${keySegment(form.formName)}${extensionOf(revision.fileName)}`;
  const fileKey = `jobs/${keySegment(job.vesselId)}/${keySegment(job.juuid)}/${keySegment(jfruuid)}_rev${revision.revisionNo}_${Date.now()}_${fileName}`;
  const storageBackend = await saveFormFile(fileKey, buffer, revision.contentType);
  return {
    sourceRevisionNo: revision.revisionNo, fileName, fileKey, storageBackend, contentType: revision.contentType,
    fileSize: buffer.length, sha256: revision.sha256,
  };
}

/** The file reaches the vessel through the file sync queue (best effort: never blocks the change). */
async function queueForVessel(row: JobFormRequirement): Promise<void> {
  try { await FileSyncProcessor.queueFileForSync(TABLE, row.jfruuid, row.fileKey, row.fileName, row.fileSize, row.vesselId); }
  catch (e) { console.error('[JobForms] file sync queue failed (non-fatal):', e); }
}

// ── reads ──────────────────────────────────────────────────────────────────────────────────────

export async function listForJob(jobId: string, actor: Actor): Promise<JobFormRequirementList> {
  const job = await repo.findJob(jobId);
  if (!job) throw new NotFoundError('Job not found');
  const vesselJob = !!job.vesselId && (!job.dataScope || job.dataScope === 'vessel');
  if (job.vesselId) assertVesselAccess(actor, job.vesselId);
  const rows = vesselJob ? await repo.listJobForms(job.juuid) : [];
  const bySection = (section: FormLibraryCategory) => rows.filter((r) => r.section === section).map((r, i) => view(r, i + 1));
  return {
    safety: bySection('safety'), operational: bySection('operational'),
    canEdit: vesselJob && !(await isShipInstance()) && !isShipUser(actor),
    officeApprovalBlockedReason: officeReviewerRoles(job).length === 0 ? OFFICE_APPROVAL_NEEDS_REVIEWER : await formApprovalBlockedReason(),
  };
}

export async function download(jfruuid: string, actor: Actor): Promise<{ buffer: Buffer; fileName: string; contentType: string }> {
  const row = await repo.findJobForm(jfruuid);
  if (!row || row.isDeleted) throw new NotFoundError('Form not found on this Job');
  assertVesselAccess(actor, row.vesselId);
  const buffer = await readFormFile(row.fileKey, row.storageBackend);
  if (!buffer) throw new NotFoundError('The form file is not available on this server yet (it arrives by sync).');
  return { buffer, fileName: row.fileName, contentType: row.contentType };
}

/** Forms Master → Job link: the active Jobs of one vessel that use the form (reference only). */
export async function jobsUsingForm(formUuid: string, vesselId: string, actor: Actor): Promise<FormLibraryJobLink[]> {
  if (!vesselId) throw new ValidationError('Select a vessel.');
  assertVesselAccess(actor, vesselId);
  const rows = await repo.listJobFormsOfForm(formUuid, vesselId);
  return rows.filter((r) => r.job.isActive !== false).map(({ requirement, job }) => ({
    juuid: job.juuid, jobNo: job.jobNo, componentName: job.componentName ?? null, jobTitle: job.jobTitle,
    jobInterval: [job.frequencyValue, job.frequencyUnit].filter(Boolean).join(' ') || '—',
    whenNeededLabel: FORM_LEVEL_INFO[requirement.whenNeeded as FormLevel]?.label ?? requirement.whenNeeded,
  }));
}

// ── writes (office only) ───────────────────────────────────────────────────────────────────────

/** Add one or more Forms Master forms to the Job, each with its level. All are checked before any is written. */
export async function addForms(jobId: string, body: unknown, actor: Actor): Promise<JobFormRequirementList> {
  await assertOfficeWrite(actor);
  const input = jobFormAddInput.parse(body);
  const job = await loadVesselJob(jobId);
  const existing = await repo.listJobForms(job.juuid);
  const seen = new Set<string>();
  const prepared: Array<{ form: PmsFormLibraryForm; revision: PmsFormLibraryRevision; level: FormLevel }> = [];
  for (const item of input.items) {
    if (seen.has(item.formUuid)) throw new ValidationError('The same form was selected twice.');
    seen.add(item.formUuid);
    const found = await repo.findForm(item.formUuid);
    if (!found || found.form.isDeleted) throw new NotFoundError('A selected form does not exist in the Forms Master any more.');
    const form = found.form;
    if (existing.some((r) => r.formUuid === form.fluuid)) {
      throw new ConflictError(`Form "${form.formId}" is already on this Job.`, { code: 'JOB_FORM_ALREADY_ADDED' });
    }
    const revision = (await repo.listRevisions(form.fluuid)).find((r) => r.isCurrent);
    if (!revision) throw new ValidationError(`Form "${form.formId}" has no file yet. Attach its file in the Forms Master first.`, { code: 'FORM_HAS_NO_FILE' });
    if (item.whenNeeded === 'office_approval') await assertOfficeApprovalAllowed(job);
    prepared.push({ form, revision, level: item.whenNeeded });
  }
  const nextOrder = (section: string) => existing.filter((r) => r.section === section).reduce((max, r) => Math.max(max, r.displayOrder), 0) + 1;
  const order: Record<string, number> = { safety: nextOrder('safety'), operational: nextOrder('operational') };
  for (const { form, revision, level } of prepared) {
    const jfruuid = crypto.randomUUID();
    const copy = await copyRevisionForJob(job, form, revision, jfruuid);
    let row: JobFormRequirement;
    try {
      row = await repo.createJobForm({
        jfruuid, jobId: job.juuid, vesselId: job.vesselId, formUuid: form.fluuid, formId: form.formId, formName: form.formName,
        section: form.category, whenNeeded: level, displayOrder: order[form.category]++, ...copy,
        addedByUuid: actor.userUuid, createdByUuid: actor.userUuid, updatedByUuid: actor.userUuid,
      });
    } catch (e) {
      await removeFormFile(copy.fileKey, copy.storageBackend); // never leave a stored file without its row
      if ((e as { code?: string })?.code === '23505') throw new ConflictError(`Form "${form.formId}" is already on this Job.`, { code: 'JOB_FORM_ALREADY_ADDED' });
      throw e;
    }
    await queueForVessel(row);
  }
  return listForJob(job.juuid, actor);
}

async function loadJobForm(jobId: string, jfruuid: string) {
  const job = await loadVesselJob(jobId);
  const row = await repo.findJobForm(jfruuid);
  if (!row || row.isDeleted || row.jobId !== job.juuid) throw new NotFoundError('Form not found on this Job');
  return { job, row };
}

/** Configure: change the level of a form on the Job. */
export async function configure(jobId: string, jfruuid: string, body: unknown, actor: Actor): Promise<JobFormRequirementList> {
  await assertOfficeWrite(actor);
  const input = jobFormConfigureInput.parse(body);
  const { job, row } = await loadJobForm(jobId, jfruuid);
  if (input.whenNeeded === 'office_approval') await assertOfficeApprovalAllowed(job);
  if (row.whenNeeded !== input.whenNeeded) await repo.updateJobForm(jfruuid, { whenNeeded: input.whenNeeded }, actor.userUuid);
  return listForJob(job.juuid, actor);
}

/** Remove: take the form off this Job only. The Forms Master form and other Jobs are untouched. */
export async function remove(jobId: string, jfruuid: string, actor: Actor): Promise<JobFormRequirementList> {
  await assertOfficeWrite(actor);
  const { job } = await loadJobForm(jobId, jfruuid);
  await repo.updateJobForm(jfruuid, { isDeleted: true }, actor.userUuid);
  return listForJob(job.juuid, actor);
}

/**
 * A new Forms Master revision: every Job that uses the form gets a copy of the new revision in place of its
 * earlier copy (a new stored file; the earlier file is kept). Called by the Forms Master after the upload.
 * One Job failing does not stop the others; the number of Jobs updated and failed is returned.
 */
export async function refreshJobCopies(form: PmsFormLibraryForm, revision: PmsFormLibraryRevision, actorUuid: string | null) {
  const rows = await repo.listJobFormsOfForm(form.fluuid);
  let updated = 0; let failed = 0;
  for (const { requirement, job } of rows) {
    if (requirement.sourceRevisionNo === revision.revisionNo || !job.vesselId) continue;
    try {
      const copy = await copyRevisionForJob({ juuid: job.juuid, jobNo: job.jobNo, vesselId: job.vesselId }, form, revision, requirement.jfruuid);
      const row = await repo.updateJobForm(requirement.jfruuid, { ...copy, formId: form.formId, formName: form.formName }, actorUuid);
      await queueForVessel(row);
      updated++;
    } catch (e) {
      failed++;
      console.error(`[JobForms] could not give Job ${job.jobNo} the new revision of ${form.formId}:`, e);
    }
  }
  return { updated, failed };
}

/** How many Jobs use each form (for the Forms Master: Form ID lock and Delete block). */
export const jobCounts = (formUuids: string[]) => repo.countJobsUsingForms(formUuids);

/** For the Jobs module: the names of the Job's forms set to Office Approval Before Starting Work. */
export async function formsNeedingOfficeApproval(jobId: string): Promise<string[]> {
  return (await repo.listJobForms(jobId)).filter((r) => r.whenNeeded === 'office_approval').map((r) => r.formName);
}

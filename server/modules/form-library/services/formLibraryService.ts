/**
 * Forms Master, reworked (mig 198, 2-Dec-2026): the form library.
 * Requirement: Jeevan's Form Integration plan v8, Stage 1 (spec B1.1 to B1.9).
 *
 * Rules enforced HERE (the only write path):
 *  - office only: a vessel has no Forms Master (it receives a form only through a Job that uses it), and only
 *    Office users may add, edit or delete;
 *  - Form ID is typed by the user and is unique among the active forms; it is locked once a Job uses the form;
 *  - Category is one of the two fixed categories; Group is optional;
 *  - one Word or Excel file per form, without macros, at most 10 MB; each upload is the next revision
 *    (Rev 0, 1, 2 ...). Older revisions are kept and can be downloaded; they are never deleted or overwritten;
 *  - Delete is a soft delete and is refused while a Job uses the form.
 */
import {
  formLibraryFormInput, formLibraryGroupInput, formLibraryListInput,
  FORM_LIBRARY_CATEGORY_LABELS, type FormLibraryCategory, type FormLibraryFormDetails, type FormLibraryFormView,
  type FormLibraryGroupView, type FormLibraryList, type FormLibraryRevisionView,
} from '@shared/pmsFormLibraryContracts';
import type { PmsFormLibraryForm, PmsFormLibraryGroup, PmsFormLibraryRevision } from '@shared/schema';
import * as repo from '../repositories/formLibraryRepository';
import { checkFormFile } from './formFileCheck';
import { keySegment, readFormFile, removeFormFile, saveFormFile } from './formFileStore';
import { NotFoundError, ValidationError, ForbiddenError, ConflictError } from '../../shared/errors';
import { isShipInstance } from '../../sync/syncRole';
import { assertCleanUserUpload, type ScanSummary } from '../../../services/fileScanService';
import * as jobForms from './jobFormService';

export interface Actor { userUuid: string | null; role: string; userType?: string | null }
export interface UploadedFile { originalname: string; mimetype: string; buffer: Buffer }

const isShipUser = (actor: Actor) => actor.role === 'Ship' || actor.userType === 'Ship';

async function assertOfficeRead(): Promise<void> {
  if (await isShipInstance()) {
    throw new ForbiddenError('Forms Master is kept in the office. A vessel receives its forms through its Jobs.', { code: 'FORMS_MASTER_OFFICE_ONLY' });
  }
}
async function assertOfficeWrite(actor: Actor): Promise<void> {
  await assertOfficeRead();
  if (isShipUser(actor)) throw new ForbiddenError('Only Office users can add, edit or delete forms.', { code: 'FORMS_MASTER_OFFICE_USERS_ONLY' });
}

/** A, B, ... Z, AA, AB ... — the first key that was never used (a deleted group keeps its key). */
export function nextGroupKey(usedKeys: string[]): string {
  const used = new Set(usedKeys.map((k) => k.toUpperCase()));
  for (let n = 0; ; n++) {
    let key = ''; let v = n;
    do { key = String.fromCharCode(65 + (v % 26)) + key; v = Math.floor(v / 26) - 1; } while (v >= 0);
    if (!used.has(key)) return key;
  }
}

/** How many Jobs use each form (Job section A3). Form ID is locked and Delete is refused while it is above zero. */
const jobCounts = (fluuids: string[]) => jobForms.jobCounts(fluuids);

function revisionView(r: PmsFormLibraryRevision, names: Map<string, string>): FormLibraryRevisionView {
  return {
    flruuid: r.flruuid, revisionNo: r.revisionNo, revisionDate: new Date(r.revisionDate).toISOString(),
    fileName: r.fileName, fileSize: r.fileSize, isCurrent: r.isCurrent,
    uploadedByName: r.uploadedByUuid ? names.get(r.uploadedByUuid) ?? null : null,
  };
}
function formView(form: PmsFormLibraryForm, group: PmsFormLibraryGroup | null, current: PmsFormLibraryRevision | null,
  names: Map<string, string>, jobCount: number): FormLibraryFormView {
  const category = form.category as FormLibraryCategory;
  return {
    fluuid: form.fluuid, formId: form.formId, formName: form.formName, category,
    categoryLabel: FORM_LIBRARY_CATEGORY_LABELS[category] ?? form.category,
    groupUuid: group && !group.isDeleted ? group.flguuid : null,
    groupKey: group && !group.isDeleted ? group.groupKey : null,
    groupName: group && !group.isDeleted ? group.groupName : null,
    formType: form.formType,
    currentRevision: current ? revisionView(current, names) : null,
    jobCount,
  };
}
const groupView = (g: PmsFormLibraryGroup): FormLibraryGroupView =>
  ({ flguuid: g.flguuid, groupKey: g.groupKey, groupName: g.groupName, displayOrder: g.displayOrder });

// ── reads ──────────────────────────────────────────────────────────────────────────────────────

export async function listForms(query: unknown, actor: Actor): Promise<FormLibraryList> {
  await assertOfficeRead();
  const input = formLibraryListInput.parse(query);
  const { rows, total } = await repo.listForms(input);
  const names = await repo.findUserNames(rows.map((r) => r.revision?.uploadedByUuid).filter((x): x is string => !!x));
  const counts = await jobCounts(rows.map((r) => r.form.fluuid));
  const write = !isShipUser(actor);
  return {
    forms: rows.map((r) => formView(r.form, r.group, r.revision, names, counts.get(r.form.fluuid) ?? 0)),
    total, page: input.page, pageSize: input.pageSize,
    capabilities: { create: write, edit: write, delete: write },
  };
}

export async function formDetails(fluuid: string): Promise<FormLibraryFormDetails> {
  await assertOfficeRead();
  const found = await repo.findForm(fluuid);
  if (!found || found.form.isDeleted) throw new NotFoundError('Form not found');
  const revisions = await repo.listRevisions(fluuid);
  const names = await repo.findUserNames(revisions.map((r) => r.uploadedByUuid).filter((x): x is string => !!x));
  const counts = await jobCounts([fluuid]);
  return {
    ...formView(found.form, found.group, revisions.find((r) => r.isCurrent) ?? null, names, counts.get(fluuid) ?? 0),
    revisions: revisions.map((r) => revisionView(r, names)),
  };
}

export async function listGroups(): Promise<FormLibraryGroupView[]> {
  await assertOfficeRead();
  return (await repo.listGroups()).map(groupView);
}

export async function downloadRevision(flruuid: string): Promise<{ buffer: Buffer; fileName: string; contentType: string }> {
  await assertOfficeRead();
  const revision = await repo.findRevision(flruuid);
  if (!revision) throw new NotFoundError('Form file not found');
  const found = await repo.findForm(revision.formUuid);
  if (!found || found.form.isDeleted) throw new NotFoundError('Form not found');
  const buffer = await readFormFile(revision.fileKey, revision.storageBackend);
  if (!buffer) throw new NotFoundError('The form file is not available on this server.');
  return { buffer, fileName: revision.fileName, contentType: revision.contentType };
}

// ── writes (office only) ───────────────────────────────────────────────────────────────────────

async function assertActiveGroup(groupUuid: string | null | undefined): Promise<string | null> {
  if (!groupUuid) return null;
  const group = await repo.findGroup(groupUuid);
  if (!group || group.isDeleted) throw new ValidationError('The selected group does not exist any more. Choose another group.');
  return group.flguuid;
}

async function assertFormIdFree(formId: string, exceptFluuid?: string): Promise<void> {
  const existing = await repo.findActiveFormByFormId(formId);
  if (existing && existing.fluuid !== exceptFluuid) {
    throw new ConflictError(`Form ID "${existing.formId}" is already used by another form.`, { code: 'FORM_ID_EXISTS' });
  }
}

/** The database's unique index is the last word when two users save the same Form ID at the same moment. */
function translateUnique(e: unknown, message: string, code: string): never {
  if ((e as { code?: string })?.code === '23505') throw new ConflictError(message, { code });
  throw e;
}

/** Stores one checked and scanned file as the form's next revision. */
async function storeRevision(fluuid: string, file: UploadedFile, actor: Actor, route: string,
  onScanResult?: (summary: ScanSummary) => void): Promise<PmsFormLibraryRevision> {
  const checked = checkFormFile(file);
  const scan = await assertCleanUserUpload({
    buffer: file.buffer, fileName: checked.fileName, mimeType: checked.contentType,
    context: { module: 'form-library', route },
  });
  onScanResult?.(scan);
  let saved: { fileKey: string; backend: 'local' | 'object' } | null = null;
  try {
    return await repo.addRevision(fluuid, async (revisionNo) => {
      const fileKey = `library/${keySegment(fluuid)}/rev${revisionNo}_${Date.now()}_${keySegment(checked.fileName)}`;
      const backend = await saveFormFile(fileKey, file.buffer, checked.contentType);
      saved = { fileKey, backend };
      return {
        fileName: checked.fileName, fileKey, storageBackend: backend, contentType: checked.contentType,
        fileSize: checked.fileSize, sha256: checked.sha256, uploadedByUuid: actor.userUuid,
      };
    });
  } catch (e) {
    // never leave a stored file without its row
    const orphan = saved as { fileKey: string; backend: 'local' | 'object' } | null;
    if (orphan) await removeFormFile(orphan.fileKey, orphan.backend);
    throw e;
  }
}

export async function createForm(body: unknown, file: UploadedFile | undefined, actor: Actor,
  onScanResult?: (summary: ScanSummary) => void): Promise<FormLibraryFormDetails> {
  await assertOfficeWrite(actor);
  const input = formLibraryFormInput.parse(body);
  const groupUuid = await assertActiveGroup(input.groupUuid);
  await assertFormIdFree(input.formId);
  // Refuse a bad file before the form row is written, so a failed upload does not leave a form without its file.
  if (file) checkFormFile(file);
  let form: PmsFormLibraryForm;
  try {
    form = await repo.createForm({
      formId: input.formId, formName: input.formName, groupUuid, category: input.category,
      createdByUuid: actor.userUuid, updatedByUuid: actor.userUuid,
    });
  } catch (e) { translateUnique(e, `Form ID "${input.formId}" is already used by another form.`, 'FORM_ID_EXISTS'); }
  if (file) {
    try { await storeRevision(form.fluuid, file, actor, 'form-library-create', onScanResult); }
    catch (e) {
      // The form was only created to hold this file: take it back, so the user can simply try again.
      await repo.updateForm(form.fluuid, { isDeleted: true }, actor.userUuid);
      throw e;
    }
  }
  return formDetails(form.fluuid);
}

export async function updateForm(fluuid: string, body: unknown, actor: Actor): Promise<FormLibraryFormDetails> {
  await assertOfficeWrite(actor);
  const input = formLibraryFormInput.parse(body);
  const found = await repo.findForm(fluuid);
  if (!found || found.form.isDeleted) throw new NotFoundError('Form not found');
  if (input.formId !== found.form.formId) {
    const used = (await jobCounts([fluuid])).get(fluuid) ?? 0;
    if (used > 0) throw new ConflictError('The Form ID cannot be changed because the form is used in a Job.', { code: 'FORM_ID_LOCKED' });
    await assertFormIdFree(input.formId, fluuid);
  }
  const groupUuid = await assertActiveGroup(input.groupUuid);
  try {
    await repo.updateForm(fluuid, { formId: input.formId, formName: input.formName, groupUuid, category: input.category }, actor.userUuid);
  } catch (e) { translateUnique(e, `Form ID "${input.formId}" is already used by another form.`, 'FORM_ID_EXISTS'); }
  // The vessel has no Forms Master: the Job rows carry the name, so a renamed form is renamed there too.
  if (input.formName !== found.form.formName) {
    for (const { requirement } of await repo.listJobFormsOfForm(fluuid)) {
      await repo.updateJobForm(requirement.jfruuid, { formName: input.formName }, actor.userUuid);
    }
  }
  return formDetails(fluuid);
}

export async function deleteForm(fluuid: string, actor: Actor): Promise<{ deleted: true }> {
  await assertOfficeWrite(actor);
  const found = await repo.findForm(fluuid);
  if (!found || found.form.isDeleted) throw new NotFoundError('Form not found');
  const used = (await jobCounts([fluuid])).get(fluuid) ?? 0;
  if (used > 0) {
    throw new ConflictError(`The form is used in ${used} Job${used === 1 ? '' : 's'} and cannot be deleted. Remove it from the Jobs first.`, { code: 'FORM_IN_USE' });
  }
  await repo.updateForm(fluuid, { isDeleted: true }, actor.userUuid);
  return { deleted: true };
}

/** Attach: upload the form's file. The system makes it the next revision; the previous revision is kept. */
export async function addRevision(fluuid: string, file: UploadedFile | undefined, actor: Actor,
  onScanResult?: (summary: ScanSummary) => void): Promise<FormLibraryFormDetails & { jobCopies: { updated: number; failed: number } }> {
  await assertOfficeWrite(actor);
  if (!file) throw new ValidationError('No file received. Choose a Word or Excel file to upload.');
  const found = await repo.findForm(fluuid);
  if (!found || found.form.isDeleted) throw new NotFoundError('Form not found');
  const revision = await storeRevision(fluuid, file, actor, 'form-library-revision', onScanResult);
  // Jobs that use the form get a copy of the new revision in place of their earlier copy.
  const jobs = await jobForms.refreshJobCopies(found.form, revision, actor.userUuid);
  return { ...(await formDetails(fluuid)), jobCopies: jobs };
}

export async function createGroup(body: unknown, actor: Actor): Promise<FormLibraryGroupView> {
  await assertOfficeWrite(actor);
  const input = formLibraryGroupInput.parse(body);
  try { return groupView(await repo.createGroup(input.groupName, nextGroupKey, actor.userUuid)); }
  catch (e) { translateUnique(e, `A group named "${input.groupName}" already exists.`, 'FORM_GROUP_EXISTS'); }
}

export async function renameGroup(flguuid: string, body: unknown, actor: Actor): Promise<FormLibraryGroupView> {
  await assertOfficeWrite(actor);
  const input = formLibraryGroupInput.parse(body);
  const group = await repo.findGroup(flguuid);
  if (!group || group.isDeleted) throw new NotFoundError('Group not found');
  try {
    const row = await repo.updateGroup(flguuid, { groupName: input.groupName }, actor.userUuid);
    return groupView(row!);
  } catch (e) { translateUnique(e, `A group named "${input.groupName}" already exists.`, 'FORM_GROUP_EXISTS'); }
}

export async function deleteGroup(flguuid: string, actor: Actor): Promise<{ deleted: true }> {
  await assertOfficeWrite(actor);
  const group = await repo.findGroup(flguuid);
  if (!group || group.isDeleted) throw new NotFoundError('Group not found');
  const forms = await repo.countFormsInGroup(flguuid);
  if (forms > 0) {
    throw new ConflictError(`The group is used by ${forms} form${forms === 1 ? '' : 's'} and cannot be deleted. Move the forms to another group first.`, { code: 'FORM_GROUP_IN_USE' });
  }
  await repo.updateGroup(flguuid, { isDeleted: true }, actor.userUuid);
  return { deleted: true };
}

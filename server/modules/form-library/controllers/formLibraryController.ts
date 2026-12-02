// Forms Master, reworked (mig 198) — parse input, call the service, shape the response. Errors carrying a statusCode
// (NotFound / Validation / Conflict / Forbidden) and Zod errors are turned into responses by asyncHandler.
import type { Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../../middleware/auth';
import * as svc from '../services/formLibraryService';
import * as jobForms from '../services/jobFormService';
import * as woForms from '../services/workOrderFormService';
import { FileScanError } from '../../../services/fileScanService';
import { setFileScanHeaders } from '../../../services/fileScanHeaders';

function actor(req: Request): jobForms.Actor {
  const r = req as AuthenticatedRequest;
  return {
    userUuid: r.user?.userUuid ?? null,
    role: r.rbac?.role ?? r.user?.role ?? '',
    userType: r.rbac?.userType ?? r.user?.userType ?? null,
    vesselId: r.user?.vesselId ?? null,
  };
}
const uploaded = (req: Request) => (req as Request & { file?: Express.Multer.File }).file;

/** A file the scanner did not pass is answered with the scanner's status, code and reference. */
async function withScan(res: Response, run: (onScan: Parameters<typeof svc.addRevision>[3]) => Promise<unknown>, status: number) {
  try {
    res.status(status).json(await run((summary) => setFileScanHeaders(res, summary)));
  } catch (error) {
    if (!(error instanceof FileScanError)) throw error;
    if (error.scan) setFileScanHeaders(res, error.scan);
    res.status(error.statusCode).json({ error: error.message, code: error.code, ...(error.scan ? { scanRef: error.scan.scanRef } : {}) });
  }
}

// GET /form-library/forms?search=&group=&category=&page=&pageSize=
export async function listForms(req: Request, res: Response) {
  res.json(await svc.listForms(req.query, actor(req)));
}

// GET /form-library/forms/:fluuid — the form with its revision history, newest first
export async function formDetails(req: Request, res: Response) {
  res.json(await svc.formDetails(req.params.fluuid));
}

// POST /form-library/forms (multipart: formId, formName, category, groupUuid?, file?) — the file becomes Rev 0
export async function createForm(req: Request, res: Response) {
  const body = { formId: req.body?.formId, formName: req.body?.formName, category: req.body?.category,
    groupUuid: req.body?.groupUuid ? String(req.body.groupUuid) : null };
  await withScan(res, (onScan) => svc.createForm(body, uploaded(req), actor(req), onScan), 201);
}

// PUT /form-library/forms/:fluuid { formId, formName, category, groupUuid }
export async function updateForm(req: Request, res: Response) {
  res.json(await svc.updateForm(req.params.fluuid, req.body, actor(req)));
}

// DELETE /form-library/forms/:fluuid — soft delete; refused while a Job uses the form
export async function deleteForm(req: Request, res: Response) {
  res.json(await svc.deleteForm(req.params.fluuid, actor(req)));
}

// POST /form-library/forms/:fluuid/revisions (multipart: file) — Attach: the next revision
export async function addRevision(req: Request, res: Response) {
  await withScan(res, (onScan) => svc.addRevision(req.params.fluuid, uploaded(req), actor(req), onScan), 201);
}

// GET /form-library/revisions/:flruuid/download
export async function downloadRevision(req: Request, res: Response) {
  const { buffer, fileName, contentType } = await svc.downloadRevision(req.params.flruuid);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}

// GET /form-library/groups
export async function listGroups(_req: Request, res: Response) {
  res.json(await svc.listGroups());
}
// POST /form-library/groups { groupName } — the key (A, B, C ...) is assigned by the server
export async function createGroup(req: Request, res: Response) {
  res.status(201).json(await svc.createGroup(req.body, actor(req)));
}
// PUT /form-library/groups/:flguuid { groupName }
export async function renameGroup(req: Request, res: Response) {
  res.json(await svc.renameGroup(req.params.flguuid, req.body, actor(req)));
}
// DELETE /form-library/groups/:flguuid — refused while a form uses the group
export async function deleteGroup(req: Request, res: Response) {
  res.json(await svc.deleteGroup(req.params.flguuid, actor(req)));
}

// ── Forms on the Job (Job form section A3, mig 199) ──

// GET /jobs/:id/form-requirements — both sections, in the order added
export async function listJobForms(req: Request, res: Response) {
  res.json(await jobForms.listForJob(req.params.id, actor(req)));
}
// POST /jobs/:id/form-requirements { items: [{ formUuid, whenNeeded }] } — Add n forms, each with its level
export async function addJobForms(req: Request, res: Response) {
  res.status(201).json(await jobForms.addForms(req.params.id, req.body, actor(req)));
}
// PUT /jobs/:id/form-requirements/:jfruuid { whenNeeded } — Configure
export async function configureJobForm(req: Request, res: Response) {
  res.json(await jobForms.configure(req.params.id, req.params.jfruuid, req.body, actor(req)));
}
// DELETE /jobs/:id/form-requirements/:jfruuid — Remove from this Job only
export async function removeJobForm(req: Request, res: Response) {
  res.json(await jobForms.remove(req.params.id, req.params.jfruuid, actor(req)));
}
// GET /job-form-requirements/:jfruuid/download — the Job's own copy of the form file
export async function downloadJobForm(req: Request, res: Response) {
  const { buffer, fileName, contentType } = await jobForms.download(req.params.jfruuid, actor(req));
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}
// GET /form-library/forms/:fluuid/jobs?vesselId= — Job link: active Jobs of the vessel that use the form
export async function formJobLinks(req: Request, res: Response) {
  res.json(await jobForms.jobsUsingForm(req.params.fluuid, String(req.query.vesselId ?? ''), actor(req)));
}

// ── Forms on the Work Order (Work Order section B1, mig 200) ──

function woActor(req: Request): woForms.Actor {
  const r = req as AuthenticatedRequest;
  return {
    userUuid: r.user?.userUuid ?? null, name: r.user?.fullName ?? null,
    position: r.user?.rank_name ?? r.user?.crewDesignation ?? null,
    role: r.rbac?.role ?? r.user?.role ?? '', userType: r.rbac?.userType ?? r.user?.userType ?? null, vesselId: r.user?.vesselId ?? null,
  };
}
const formsOf = async (req: Request, workOrderId: string) => woForms.listForWorkOrder(workOrderId, woActor(req));

// GET /work-orders/:workOrderId/forms — both sections, each form with its state, what the user may do, and the locks
export async function listWorkOrderForms(req: Request, res: Response) {
  res.json(await formsOf(req, req.params.workOrderId));
}
// GET /work-order-forms/:wofuuid/download — the form's current file (the blank form while nothing was saved)
export async function downloadWorkOrderForm(req: Request, res: Response) {
  const { buffer, fileName, contentType } = await woForms.download(req.params.wofuuid, woActor(req));
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}
// POST /work-order-forms/:wofuuid/upload (multipart: file) — "Cannot open in Word?": the filled form becomes a Draft
export async function uploadWorkOrderForm(req: Request, res: Response) {
  try {
    const row = await woForms.saveFile(req.params.wofuuid, uploaded(req), woActor(req), 'upload');
    res.status(201).json(await formsOf(req, row.workOrderId));
  } catch (error) {
    if (!(error instanceof FileScanError)) throw error;
    res.status(error.statusCode).json({ error: error.message, code: error.code });
  }
}
// POST /work-order-forms/:wofuuid/complete — Mark form as completed
export async function completeWorkOrderForm(req: Request, res: Response) {
  res.json(await formsOf(req, (await woForms.complete(req.params.wofuuid, woActor(req))).workOrderId));
}
// POST /work-order-forms/:wofuuid/reopen — Reopen for editing
export async function reopenWorkOrderForm(req: Request, res: Response) {
  res.json(await formsOf(req, (await woForms.reopen(req.params.wofuuid, woActor(req))).workOrderId));
}
// POST /work-order-forms/:wofuuid/discard { reason } — Discard draft
export async function discardWorkOrderForm(req: Request, res: Response) {
  res.json(await formsOf(req, (await woForms.discard(req.params.wofuuid, req.body, woActor(req))).workOrderId));
}
// POST /work-order-forms/:wofuuid/copies — Save as new copy
export async function addWorkOrderFormCopy(req: Request, res: Response) {
  res.status(201).json(await formsOf(req, (await woForms.addCopy(req.params.wofuuid, woActor(req))).workOrderId));
}

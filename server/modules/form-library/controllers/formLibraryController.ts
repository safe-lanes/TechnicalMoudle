// Forms Master, reworked (mig 198) — parse input, call the service, shape the response. Errors carrying a statusCode
// (NotFound / Validation / Conflict / Forbidden) and Zod errors are turned into responses by asyncHandler.
import type { Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../../middleware/auth';
import * as svc from '../services/formLibraryService';
import * as jobForms from '../services/jobFormService';
import * as woForms from '../services/workOrderFormService';
import * as helperSessions from '../services/formHelperSessionService';
import * as helperViews from '../services/formHelperViewService';
import * as formApprovals from '../services/workOrderFormApprovalService';
import { captureTenantFromReq } from '../../../utils/tenantConnectionManager';
import { formHelperInstallerTemplate, formHelperScript } from '../helper/helperAssets.generated';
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
  await withScan(res, (onScan) => captureTenantFromReq(req)(() => svc.createForm(body, uploaded(req), actor(req), onScan)), 201);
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
  await withScan(res, (onScan) => captureTenantFromReq(req)(() => svc.addRevision(req.params.fluuid, uploaded(req), actor(req), onScan)), 201);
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
    const list = await captureTenantFromReq(req)(async () => {
      const row = await woForms.saveFile(req.params.wofuuid, uploaded(req), woActor(req), 'upload');
      return formsOf(req, row.workOrderId);
    });
    res.status(201).json(list);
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
// POST /work-order-forms/:wofuuid/remove-copy — remove a copy made by Save as new copy
export async function removeWorkOrderFormCopy(req: Request, res: Response) {
  res.json(await formsOf(req, (await woForms.removeCopy(req.params.wofuuid, woActor(req))).workOrderId));
}

// ── Form approval (Stage 5) ──

// POST /work-order-forms/:wofuuid/approve { remarks? } — one Office Reviewer role's approval
export async function approveWorkOrderForm(req: Request, res: Response) {
  const r = await formApprovals.decide(req.params.wofuuid, 'approve', req.body?.remarks, woActor(req));
  res.json({ ...r, forms: await formsOf(req, r.workOrderId) });
}
// POST /work-order-forms/:wofuuid/reject { remarks } — remarks mandatory
export async function rejectWorkOrderForm(req: Request, res: Response) {
  const r = await formApprovals.decide(req.params.wofuuid, 'reject', req.body?.remarks, woActor(req));
  res.json({ ...r, forms: await formsOf(req, r.workOrderId) });
}
// POST /work-order-forms/:wofuuid/revoke { reason } — the office approver revokes an approval
export async function revokeWorkOrderForm(req: Request, res: Response) {
  res.json(await formsOf(req, (await formApprovals.revoke(req.params.wofuuid, req.body, woActor(req))).workOrderId));
}
// POST /work-order-forms/:wofuuid/override { reason } — Master override on the vessel
export async function overrideWorkOrderForm(req: Request, res: Response) {
  res.json(await formsOf(req, (await formApprovals.override(req.params.wofuuid, req.body, woActor(req))).workOrderId));
}
// GET /form-approvals/running — Operation Dashboard: form approvals running, with whether this user can act
export async function runningFormApprovals(req: Request, res: Response) {
  res.json(await formApprovals.listRunning(woActor(req)));
}

// ── SAIL Form Helper (Stage 4): edit sessions ──

const ORIGIN = /^https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?$/;
/**
 * The address of THIS SAIL server as the user's browser reaches it. It is written into the installer and into the
 * Open / Edit link, and the helper will fetch and open files from it, so it must never come from a value a link can
 * carry (query string, request body): a crafted link could otherwise produce an installer or an edit link pointing
 * at somebody else's server. It is taken from the configured FORM_HELPER_PUBLIC_URL when set, otherwise from the
 * host the request itself was addressed to.
 */
function originOf(req: Request): string {
  const configured = (process.env.FORM_HELPER_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (configured) return ORIGIN.test(configured) ? configured : '';
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
  const fallback = `${proto}://${host}`;
  return ORIGIN.test(fallback) ? fallback : '';
}
const base64url = (text: string) => Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sessionToken = (req: Request) => { const v = req.headers['x-form-session']; return typeof v === 'string' ? v : undefined; };

// POST /work-order-forms/:wofuuid/sessions — Open / Edit: returns the link that starts the helper
export async function openWorkOrderFormSession(req: Request, res: Response) {
  const origin = originOf(req);
  if (!origin) return res.status(400).json({ error: 'The address of this SAIL server could not be worked out.' });
  const { token, fileName } = await helperSessions.openSession(req.params.wofuuid, woActor(req));
  const tenant = String((req as Request & { tenantDomain?: string }).tenantDomain || '');
  res.status(201).json({ launchUrl: `sailform://open?d=${base64url(`${origin}/technical/api|${token}|${tenant}`)}`, fileName });
}
// ── View (read-only) through the helper, 8-Dec-2026. The link carries a fourth part "view": the helper then fetches
// the file once with the ticket and opens it read-only. A helper older than 1.1.0 does not know this part and shows
// "The edit session is not valid": the user installs the helper again from SAIL.
const tenantOfUser = (req: Request) => String((req as Request & { tenantDomain?: string }).tenantDomain || '');
const tenantOfHelper = (req: Request) => { const v = req.headers['x-form-tenant']; return typeof v === 'string' ? v.trim() : ''; };
async function viewLink(req: Request, res: Response, load: () => Promise<{ buffer: Buffer; fileName: string; contentType: string }>) {
  const origin = originOf(req);
  if (!origin) return res.status(400).json({ error: 'The address of this SAIL server could not be worked out.' });
  const tenant = tenantOfUser(req);
  const { token, fileName } = await helperViews.openViewTicket(tenant, load);
  res.status(201).json({ launchUrl: `sailform://open?d=${base64url(`${origin}/technical/api|${token}|${tenant}|view`)}`, fileName });
}
// POST /work-order-forms/:wofuuid/view-sessions — View a Work Order form read-only
export async function viewWorkOrderForm(req: Request, res: Response) {
  const who = woActor(req); const id = req.params.wofuuid;
  await viewLink(req, res, () => woForms.download(id, who));
}
// POST /form-library/revisions/:flruuid/view-sessions — View a Forms Master file read-only (office)
export async function viewRevision(req: Request, res: Response) {
  const id = req.params.flruuid;
  await viewLink(req, res, () => svc.downloadRevision(id));
}
// POST /job-form-requirements/:jfruuid/view-sessions — View the Job's copy of a form read-only
export async function viewJobForm(req: Request, res: Response) {
  const who = actor(req); const id = req.params.jfruuid;
  await viewLink(req, res, () => jobForms.download(id, who));
}
// GET /form-helper/view — what the helper is about to show
export async function helperView(req: Request, res: Response) {
  res.json(helperViews.describeView(sessionToken(req), tenantOfHelper(req)));
}
// GET /form-helper/view-file — the file to show
export async function helperViewFile(req: Request, res: Response) {
  const { buffer, contentType } = await captureTenantFromReq(req)(() => helperViews.fetchViewFile(sessionToken(req), tenantOfHelper(req)));
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}
// GET /form-helper/session — what the helper is editing (also its sign of life)
export async function helperSession(req: Request, res: Response) {
  res.json(await captureTenantFromReq(req)(() => helperSessions.describe(sessionToken(req))));
}
// GET /form-helper/file — the file to open
export async function helperFile(req: Request, res: Response) {
  const { buffer, contentType } = await captureTenantFromReq(req)(() => helperSessions.fetchFile(sessionToken(req)));
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}
// POST /form-helper/save (raw body = the file, header X-Form-File-Name) — a Save in Word or Excel
export async function helperSave(req: Request, res: Response) {
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const name = typeof req.headers['x-form-file-name'] === 'string' ? req.headers['x-form-file-name'] : '';
  try {
    res.json(await captureTenantFromReq(req)(() => helperSessions.saveFromHelper(sessionToken(req), body, name)));
  } catch (error) {
    if (!(error instanceof FileScanError)) throw error;
    res.status(error.statusCode === 422 ? 422 : 503).json({ error: error.message, code: error.code });
  }
}
// POST /form-helper/finish — the editor was closed
export async function helperFinish(req: Request, res: Response) {
  res.json(await captureTenantFromReq(req)(() => helperSessions.finish(sessionToken(req))));
}
// GET /form-helper/script — the helper itself (the installer copies it to the PC)
export async function helperScript(_req: Request, res: Response) {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(formHelperScript().replace(/\r?\n/g, '\r\n'));
}
// GET /form-helper/installer — the installer, with this SAIL server's address written into it
export async function helperInstaller(req: Request, res: Response) {
  const origin = originOf(req);
  if (!origin) return res.status(400).json({ error: 'The address of this SAIL server could not be worked out.' });
  const template = formHelperInstallerTemplate();
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="Install-SAIL-Form-Helper.cmd"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(template.replace('{{SERVER}}', `${origin}/technical/api`).replace(/\r?\n/g, '\r\n'));
}

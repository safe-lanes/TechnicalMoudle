// Forms Master, reworked (mig 198, 2-Dec-2026): the form library. Office only (the service refuses on a vessel).
// All paths start with /form-library and carry distinct segments, so no :param shadows another route.
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { formHelperTenantGuard } from '../../middleware/formHelperTenantGuard';
import multer from 'multer';
import { asyncHandler } from '../shared/middleware';
import { requirePermission } from '../../middleware/permissions';
import * as ctrl from './controllers/formLibraryController';
import { FORM_LIBRARY_MAX_FILE_BYTES } from '@shared/pmsFormLibraryContracts';

const router = Router();

// requirePermission passes through unless enforcement is switched on (see middleware/permissions.ts). The real
// gate today is in the service: office installation and Office user. The resource name is the Forms Master menu id.
const canCreate = requirePermission('pms-forms-master', 'create');
const canEdit = requirePermission('pms-forms-master', 'edit');
const canDelete = requirePermission('pms-forms-master', 'delete');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: FORM_LIBRARY_MAX_FILE_BYTES, files: 1 } });
/** One optional file in the field "file"; an oversize file is answered in plain words instead of a 500. */
function formFile(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) return next();
    const code = (err as { code?: string })?.code;
    if (code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: `The file is larger than ${FORM_LIBRARY_MAX_FILE_BYTES / 1024 / 1024} MB.`, details: { code: 'FORM_FILE_TOO_LARGE' } });
    }
    return res.status(400).json({ error: 'The upload could not be read. Choose one Word or Excel file.', details: { code: 'FORM_FILE_UPLOAD' } });
  });
}

router.get('/form-library/groups', asyncHandler(ctrl.listGroups));
router.post('/form-library/groups', canCreate, asyncHandler(ctrl.createGroup));
router.put('/form-library/groups/:flguuid', canEdit, asyncHandler(ctrl.renameGroup));
router.delete('/form-library/groups/:flguuid', canDelete, asyncHandler(ctrl.deleteGroup));

router.get('/form-library/revisions/:flruuid/download', asyncHandler(ctrl.downloadRevision));
router.post('/form-library/revisions/:flruuid/view-sessions', asyncHandler(ctrl.viewRevision));

router.get('/form-library/forms', asyncHandler(ctrl.listForms));
router.post('/form-library/forms', canCreate, formFile, asyncHandler(ctrl.createForm));
router.post('/form-library/forms/:fluuid/revisions', canEdit, formFile, asyncHandler(ctrl.addRevision));
router.get('/form-library/forms/:fluuid/jobs', asyncHandler(ctrl.formJobLinks));
router.get('/form-library/forms/:fluuid', asyncHandler(ctrl.formDetails));
router.put('/form-library/forms/:fluuid', canEdit, asyncHandler(ctrl.updateForm));
router.delete('/form-library/forms/:fluuid', canDelete, asyncHandler(ctrl.deleteForm));

// ── Forms on the Job (Job form section A3, mig 199). Writes = office only (the service refuses on a vessel) plus the
// Job-edit permission, as for Work Instructions. The sub-paths cannot collide with GET /jobs/:id.
const jobFormWrite = requirePermission('pms-modify-pms', 'edit');
router.get('/jobs/:id/form-requirements', asyncHandler(ctrl.listJobForms));
router.post('/jobs/:id/form-requirements', jobFormWrite, asyncHandler(ctrl.addJobForms));
router.put('/jobs/:id/form-requirements/:jfruuid', jobFormWrite, asyncHandler(ctrl.configureJobForm));
router.delete('/jobs/:id/form-requirements/:jfruuid', jobFormWrite, asyncHandler(ctrl.removeJobForm));
router.get('/job-form-requirements/:jfruuid/download', asyncHandler(ctrl.downloadJobForm));
router.post('/job-form-requirements/:jfruuid/view-sessions', asyncHandler(ctrl.viewJobForm));

// ── Forms on the Work Order (Work Order section B1, mig 200). Who may write is decided in the service: the
// installation where the Work Order is worked, and not after submission or approval. Distinct path prefixes:
// /work-orders/:workOrderId/forms (list) and /work-order-forms/:wofuuid/... (one form), so nothing is shadowed.
router.get('/work-orders/:workOrderId/forms', asyncHandler(ctrl.listWorkOrderForms));
router.get('/work-order-forms/:wofuuid/download', asyncHandler(ctrl.downloadWorkOrderForm));
router.post('/work-order-forms/:wofuuid/view-sessions', asyncHandler(ctrl.viewWorkOrderForm));
router.post('/work-order-forms/:wofuuid/upload', formFile, asyncHandler(ctrl.uploadWorkOrderForm));
router.post('/work-order-forms/:wofuuid/complete', asyncHandler(ctrl.completeWorkOrderForm));
router.post('/work-order-forms/:wofuuid/reopen', asyncHandler(ctrl.reopenWorkOrderForm));
router.post('/work-order-forms/:wofuuid/discard', asyncHandler(ctrl.discardWorkOrderForm));
router.post('/work-order-forms/:wofuuid/copies', asyncHandler(ctrl.addWorkOrderFormCopy));
router.post('/work-order-forms/:wofuuid/remove-copy', asyncHandler(ctrl.removeWorkOrderFormCopy));
// Form approval (Stage 5): decisions in the office; revoke by an Office Reviewer of the work order; Master override
// on the vessel. Who may act is decided in the service.
router.post('/work-order-forms/:wofuuid/approve', asyncHandler(ctrl.approveWorkOrderForm));
router.post('/work-order-forms/:wofuuid/reject', asyncHandler(ctrl.rejectWorkOrderForm));
router.post('/work-order-forms/:wofuuid/revoke', asyncHandler(ctrl.revokeWorkOrderForm));
router.post('/work-order-forms/:wofuuid/override', asyncHandler(ctrl.overrideWorkOrderForm));
router.get('/form-approvals/running', asyncHandler(ctrl.runningFormApprovals));

// ── SAIL Form Helper (Stage 4). The session is opened by the signed-in user from the browser; the /form-helper
// routes are called by the helper program on the PC with the session code (no user login), and are routed to the
// right company by formHelperTenantGuard on a multi-company installation.
router.post('/work-order-forms/:wofuuid/sessions', asyncHandler(ctrl.openWorkOrderFormSession));
const helperBody = express.raw({ type: 'application/octet-stream', limit: FORM_LIBRARY_MAX_FILE_BYTES + 1024 });
router.get('/form-helper/installer', formHelperTenantGuard, asyncHandler(ctrl.helperInstaller));
router.get('/form-helper/script', formHelperTenantGuard, asyncHandler(ctrl.helperScript));
router.get('/form-helper/session', formHelperTenantGuard, asyncHandler(ctrl.helperSession));
router.get('/form-helper/view', formHelperTenantGuard, asyncHandler(ctrl.helperView));
router.get('/form-helper/view-file', formHelperTenantGuard, asyncHandler(ctrl.helperViewFile));
router.get('/form-helper/file', formHelperTenantGuard, asyncHandler(ctrl.helperFile));
router.post('/form-helper/save', formHelperTenantGuard, helperBody, asyncHandler(ctrl.helperSave));
router.post('/form-helper/finish', formHelperTenantGuard, asyncHandler(ctrl.helperFinish));

export default router;

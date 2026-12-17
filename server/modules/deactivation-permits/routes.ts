import { Router } from 'express';
import multer from 'multer';
import { asyncHandler } from '../shared/middleware';
import { requirePermission } from '../../middleware/permissions';
import { userUploadScan } from '../../services/uploadScanGate';
import * as settingsCtrl from './controllers/deactivationPermitSettingsController';
import * as permitCtrl from './controllers/deactivationPermitController';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

// Same permission model as Defect approval settings (Admin -> Approval Workflow).
const canEditSettings = requirePermission(
  ['approval-workflow-pms', 'approval-workflow-defects'],
  'edit',
  { enforce: true, unconfigured: 'deny' },
);

// Fixed paths registered before any :param paths.
router.get('/deactivation-permits/settings', asyncHandler(settingsCtrl.getSettings));
router.put('/deactivation-permits/settings', canEditSettings, asyncHandler(settingsCtrl.updateSettings));
router.post('/deactivation-permits/checklist-items', canEditSettings, asyncHandler(settingsCtrl.addChecklistItem));
router.put('/deactivation-permits/checklist-items/reorder', canEditSettings, asyncHandler(settingsCtrl.reorderChecklist));
router.put('/deactivation-permits/checklist-items/:dpcuuid', canEditSettings, asyncHandler(settingsCtrl.editChecklistItem));
router.get('/deactivation-permits/pending', asyncHandler(permitCtrl.listPendingApprovals));
router.get('/deactivation-permits/dashboard', asyncHandler(permitCtrl.getDashboardSummary));
router.post('/deactivation-permits/retry-sweep', asyncHandler(permitCtrl.retrySweep));
router.post('/deactivation-permits/withdraw', asyncHandler(permitCtrl.withdrawRequest));
router.post('/deactivation-permits/submissions/:dpsuuid/decide', asyncHandler(permitCtrl.decideSubmission));
router.post('/deactivation-permits/waivers/:dpwvuuid/decide', asyncHandler(permitCtrl.decideWaiver));

// Work Order scoped routes
router.get('/deactivation-permits/work-order/:workOrderId', asyncHandler(permitCtrl.getWorkOrderPermitContext));
router.post('/deactivation-permits/work-order/:workOrderId/raise', asyncHandler(permitCtrl.raisePermit));
router.post('/deactivation-permits/work-order/:workOrderId/waiver', asyncHandler(permitCtrl.requestWaiver));
router.post(
  '/deactivation-permits/work-order/:workOrderId/waiver-documents',
  upload.single('file'),
  userUploadScan('work-order-documents'),
  asyncHandler(permitCtrl.uploadWaiverDocument),
);

// Permit scoped routes
router.put('/deactivation-permits/:dpuuid/draft', asyncHandler(permitCtrl.savePermitDraft));
router.post('/deactivation-permits/:dpuuid/submit', asyncHandler(permitCtrl.submitPermit));
router.post('/deactivation-permits/:dpuuid/cancel-approval', asyncHandler(permitCtrl.cancelApproval));
router.post('/deactivation-permits/:dpuuid/shutdown', asyncHandler(permitCtrl.recordShutdown));
router.post('/deactivation-permits/:dpuuid/close-unused', asyncHandler(permitCtrl.closePermitUnused));
router.put('/deactivation-permits/:dpuuid/extension-draft', asyncHandler(permitCtrl.saveExtensionDraft));
router.post(
  '/deactivation-permits/:dpuuid/extension-documents',
  upload.single('file'),
  userUploadScan('work-order-documents'),
  asyncHandler(permitCtrl.uploadExtensionDocument),
);
router.post('/deactivation-permits/:dpuuid/extensions', asyncHandler(permitCtrl.submitExtension));
router.post('/deactivation-permits/:dpuuid/reactivate', asyncHandler(permitCtrl.recordReactivation));
router.delete('/deactivation-permits/:dpuuid', asyncHandler(permitCtrl.deletePermitDraft));
router.get('/deactivation-permits/:dpuuid/linkable-work-orders', asyncHandler(permitCtrl.listLinkableWorkOrders));
router.post('/deactivation-permits/:dpuuid/work-orders', asyncHandler(permitCtrl.linkWorkOrder));
router.delete('/deactivation-permits/:dpuuid/work-orders/:workOrderId', asyncHandler(permitCtrl.unlinkWorkOrder));
router.post(
  '/deactivation-permits/:dpuuid/documents',
  upload.single('file'),
  userUploadScan('work-order-documents'),
  asyncHandler(permitCtrl.uploadPermitDocument),
);
router.delete('/deactivation-permits/:dpuuid/documents/:documentId', asyncHandler(permitCtrl.removePermitDocument));

export default router;

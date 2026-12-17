import { Router } from 'express';
import { asyncHandler } from '../shared/middleware';
import { requirePermission } from '../../middleware/permissions';
import * as settingsCtrl from './controllers/deactivationPermitSettingsController';

const router = Router();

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

export default router;

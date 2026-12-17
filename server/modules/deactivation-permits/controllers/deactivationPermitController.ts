import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../../middleware/auth';
import { ValidationError } from '../../shared/errors';
import * as service from '../services/deactivationPermitService';
import * as approvalService from '../services/deactivationPermitApprovalService';
import * as visibilityService from '../services/deactivationPermitVisibilityService';
import { requestWithdrawal } from '../../approvals/approvalWithdrawalService';

function actorFromReq(req: AuthenticatedRequest): service.PermitActor {
  const user = req.user;
  const rankIsDefault = Boolean((user as { rankIsDefault?: boolean } | undefined)?.rankIsDefault);
  const rawRank = (user as { rank_name?: string } | undefined)?.rank_name ?? null;
  const position = rankIsDefault ? null : rawRank;
  return {
    userUuid: user?.userUuid ?? null,
    name: user?.fullName ?? user?.username ?? null,
    position,
    role: req.rbac?.role ?? user?.role ?? '',
    userType: req.rbac?.userType ?? (user as { userType?: string } | undefined)?.userType ?? null,
    vesselId: user?.vesselId ?? null,
  };
}

export async function getWorkOrderPermitContext(req: AuthenticatedRequest, res: Response) {
  res.json(await service.getWorkOrderPermitContext(req.params.workOrderId, actorFromReq(req)));
}

export async function raisePermit(req: AuthenticatedRequest, res: Response) {
  const permit = await service.raisePermit(req.params.workOrderId, actorFromReq(req));
  res.status(201).json(permit);
}

export async function savePermitDraft(req: AuthenticatedRequest, res: Response) {
  res.json(await service.savePermitDraft(req.params.dpuuid, req.body ?? {}, actorFromReq(req)));
}

export async function submitPermit(req: AuthenticatedRequest, res: Response) {
  res.json(await service.submitPermit(req.params.dpuuid, req.body ?? {}, actorFromReq(req)));
}

export async function deletePermitDraft(req: AuthenticatedRequest, res: Response) {
  res.json(await service.deletePermitDraft(req.params.dpuuid, actorFromReq(req)));
}

export async function linkWorkOrder(req: AuthenticatedRequest, res: Response) {
  const workOrderId = String(req.body?.workOrderId ?? '').trim();
  if (!workOrderId) throw new ValidationError('workOrderId is required.');
  const link = await service.linkWorkOrderToPermit(req.params.dpuuid, workOrderId, actorFromReq(req));
  res.status(201).json(link);
}

export async function unlinkWorkOrder(req: AuthenticatedRequest, res: Response) {
  res.json(await service.unlinkWorkOrderFromPermit(req.params.dpuuid, req.params.workOrderId, actorFromReq(req)));
}

export async function listLinkableWorkOrders(req: AuthenticatedRequest, res: Response) {
  res.json(await service.listLinkableWorkOrders(req.params.dpuuid, actorFromReq(req)));
}

export async function uploadPermitDocument(req: AuthenticatedRequest, res: Response) {
  const file = req.file;
  if (!file) throw new ValidationError('File is required.');
  const documentType = String(req.body?.documentType ?? 'permitRiskAssessment');
  const doc = await service.uploadPermitDocument(req.params.dpuuid, documentType, file, actorFromReq(req));
  res.status(201).json(doc);
}

export async function removePermitDocument(req: AuthenticatedRequest, res: Response) {
  res.json(await service.removePermitDocument(req.params.dpuuid, req.params.documentId, actorFromReq(req)));
}

export async function uploadWaiverDocument(req: AuthenticatedRequest, res: Response) {
  const file = req.file;
  if (!file) throw new ValidationError('File is required.');
  const doc = await service.uploadWaiverDocument(req.params.workOrderId, file, actorFromReq(req));
  res.status(201).json(doc);
}

export async function requestWaiver(req: AuthenticatedRequest, res: Response) {
  const waiver = await service.requestWaiver(req.params.workOrderId, req.body ?? {}, actorFromReq(req));
  res.status(201).json(waiver);
}

export async function listPendingApprovals(req: AuthenticatedRequest, res: Response) {
  const actor = actorFromReq(req);
  res.json(await approvalService.listPendingDeactivationApprovals({ userUuid: actor.userUuid, role: actor.role }));
}

export async function cancelApproval(req: AuthenticatedRequest, res: Response) {
  const actor = actorFromReq(req);
  const reason = String(req.body?.reason ?? '');
  res.json(await approvalService.cancelPermitApproval(req.params.dpuuid, reason, actor));
}

export async function decideSubmission(req: AuthenticatedRequest, res: Response) {
  const actor = actorFromReq(req);
  const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
  if (!decision) throw new ValidationError('decision must be "approve" or "reject".');
  const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks : null;
  res.json(await service.decideDeactivationSubject(req.params.dpsuuid, decision, remarks, actor));
}

export async function decideWaiver(req: AuthenticatedRequest, res: Response) {
  const actor = actorFromReq(req);
  const decision = req.body?.decision === 'approve' ? 'approve' : req.body?.decision === 'reject' ? 'reject' : null;
  if (!decision) throw new ValidationError('decision must be "approve" or "reject".');
  const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks : null;
  res.json(await service.decideDeactivationSubject(req.params.dpwvuuid, decision, remarks, actor));
}

export async function withdrawRequest(req: AuthenticatedRequest, res: Response) {
  const actor = actorFromReq(req);
  const subjectType = String(req.body?.subjectType ?? '');
  const subjectRef = String(req.body?.subjectRef ?? '');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : null;
  if (!actor.userUuid) throw new ValidationError('Authenticated user is required to withdraw.');
  res.json(
    await requestWithdrawal(
      { subjectType, subjectRef, reason },
      { userUuid: actor.userUuid, name: actor.name, position: actor.position },
    ),
  );
}

export async function recordShutdown(req: AuthenticatedRequest, res: Response) {
  res.json(await service.recordShutdown(req.params.dpuuid, req.body ?? {}, actorFromReq(req)));
}

export async function closePermitUnused(req: AuthenticatedRequest, res: Response) {
  res.json(await service.closePermitUnused(req.params.dpuuid, actorFromReq(req)));
}

export async function saveExtensionDraft(req: AuthenticatedRequest, res: Response) {
  res.json(await service.saveExtensionDraft(req.params.dpuuid, req.body ?? {}, actorFromReq(req)));
}

export async function uploadExtensionDocument(req: AuthenticatedRequest, res: Response) {
  const file = req.file;
  if (!file) throw new ValidationError('File is required.');
  res.status(201).json(await service.uploadExtensionDocument(req.params.dpuuid, file, actorFromReq(req)));
}

export async function submitExtension(req: AuthenticatedRequest, res: Response) {
  res.status(201).json(await service.submitExtension(req.params.dpuuid, req.body ?? {}, actorFromReq(req)));
}

export async function recordReactivation(req: AuthenticatedRequest, res: Response) {
  res.json(await service.recordReactivation(req.params.dpuuid, req.body ?? {}, actorFromReq(req)));
}

export async function getDashboardSummary(req: AuthenticatedRequest, res: Response) {
  res.json(await visibilityService.getDeactivationDashboardSummary(actorFromReq(req)));
}

export async function retrySweep(_req: AuthenticatedRequest, res: Response) {
  const started = await approvalService.sweepAllDeactivationPermits();
  res.json({ retried: true, started });
}

/**
 * Controller for the independent Technical menu-access API (GET /technical/api/access-control/my-menus).
 *
 * Resolves the caller's role from the verified JWT first (req.verifiedUser?.role populated
 * by tenantMiddleware when Authorization: Bearer <jwt> is present), falling back to the
 * forwarded x-user-role header (getRbacIdentity(req).role). Never falls back to the legacy
 * req.user.role mock.
 */
import type { Response } from 'express';
import { getRbacIdentity, type AuthenticatedRequest } from '../../../middleware/auth';
import type { VerifiedUser } from '../../../middleware/tenantMiddleware';
import { storage } from '../../../storage';
import {
  getTechnicalMenuAccess,
  getTechnicalMenuAccessForRole,
} from '../services/menuAccessService';

export type MenuAccessRequest = AuthenticatedRequest & {
  verifiedUser?: VerifiedUser;
};

/**
 * Resolve caller role strictly from verified JWT or forwarded RBAC identity.
 * Exported for direct unit testing.
 */
export function resolveCallerRole(req: MenuAccessRequest): string | null {
  const jwtRole = req.verifiedUser?.role;
  if (typeof jwtRole === 'string' && jwtRole.trim()) {
    return jwtRole.trim();
  }

  const forwardedRole = getRbacIdentity(req).role;
  if (typeof forwardedRole === 'string' && forwardedRole.trim()) {
    return forwardedRole.trim();
  }

  return null;
}

const ROLE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getMyTechnicalMenusHandler(req: MenuAccessRequest, res: Response) {
  const roleRuid = req.query.roleRuid;

  if (roleRuid !== undefined) {
    if (typeof roleRuid !== 'string' || !ROLE_UUID_RE.test(roleRuid)) {
      return res.status(400).json({
        error: 'Invalid roleRuid',
        message: 'roleRuid must be a valid UUID',
      });
    }

    try {
      const role = (await storage.getActiveRoles()).find((candidate) =>
        candidate.isActive === true
        && candidate.isDeleted !== true
        && candidate.ruid.toLowerCase() === roleRuid.toLowerCase(),
      );
      if (!role) {
        return res.status(404).json({
          error: 'Role not found',
          message: 'No active, non-deleted role exists for the supplied roleRuid',
        });
      }

      const payload = await getTechnicalMenuAccessForRole(role.ruid, role.assignedRole);
      return res.json(payload);
    } catch (error: any) {
      return res.status(500).json({
        error: 'Failed to fetch Technical menu access',
        details: error?.message ?? 'Unknown error',
      });
    }
  }

  try {
    const roleName = resolveCallerRole(req);
    const payload = await getTechnicalMenuAccess(roleName);
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({
      error: 'Failed to fetch Technical menu access',
      details: error?.message ?? 'Unknown error',
    });
  }
}

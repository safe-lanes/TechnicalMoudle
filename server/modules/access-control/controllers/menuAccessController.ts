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
import { getTechnicalMenuAccess } from '../services/menuAccessService';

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

export async function getMyTechnicalMenusHandler(req: MenuAccessRequest, res: Response) {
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

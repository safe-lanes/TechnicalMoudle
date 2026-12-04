import type { Request, Response, NextFunction } from "express";
import { tenantConnectionManager } from "../utils/tenantConnectionManager";

/**
 * Tenant routing for the SAIL Form Helper routes (/form-helper/*).
 *
 * The helper is a program on the user's PC, not the browser: it carries no SAILERP Bearer, so tenantMiddleware
 * cannot route it (these paths are exempt there). It carries two things it got from SAIL when the user pressed
 * Open / Edit: the edit-session code (X-Form-Session) and the company it belongs to (X-Form-Tenant).
 *
 *   - multi-tenant OFF (a vessel, or a single-company office): inert, next() at once;
 *   - multi-tenant ON: the company named in X-Form-Tenant is resolved from the master database and the request
 *     runs inside that company's database. Unknown company -> 403. The session code is then looked up IN that
 *     database by the handler, so a code is only ever valid for the company that issued it: naming another
 *     company gives "unknown session", never access to its data.
 *
 * The installer and the helper script (/form-helper/installer, /form-helper/script) are plain files with no
 * company data and pass without a company.
 */
const NO_TENANT_PATHS = new Set(["/form-helper/installer", "/form-helper/script"]);

export function formHelperTenantGuard(req: Request, res: Response, next: NextFunction): void {
  if (!tenantConnectionManager.isMultiTenantEnabled) return next();
  if (NO_TENANT_PATHS.has(req.path.replace(/\/+$/, ""))) return next();
  const raw = req.headers["x-form-tenant"];
  const domain = (Array.isArray(raw) ? raw[0] : raw || "").toString().trim();
  if (!domain || domain.length > 200) {
    res.status(403).json({ error: "The edit session is not valid.", code: "FORM_SESSION_CLOSED" });
    return;
  }
  tenantConnectionManager.resolveTenant(domain)
    .then((tenant) => tenantConnectionManager.runInTenantContext(tenant.tuid, () => new Promise<void>((resolve, reject) => {
      res.on("finish", resolve);
      res.on("close", resolve);
      res.on("error", reject);
      // A body parser can break the context chain; handlers re-enter it from this property (captureTenantFromReq).
      (req as any).tenantTuid = tenant.tuid;
      next();
    })))
    .catch(() => {
      if (!res.headersSent) res.status(403).json({ error: "The edit session is not valid.", code: "FORM_SESSION_CLOSED" });
    });
}

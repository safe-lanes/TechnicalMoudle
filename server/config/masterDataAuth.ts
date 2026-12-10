/**
 * AST-81738: calls to SAILERP's crew master data feed (/crewmasterdata).
 *
 * SAILERP no longer answers that feed anonymously. Every call Technical makes
 * runs for a signed-in user (Sync Masters, the master-data and approvers
 * pass-throughs), so the server passes that user's own SAILERP login on and
 * SAILERP returns only that user's client. Nothing to configure. A shared key
 * (MASTER_DATA_SERVICE_KEY, server env only) is sent only when there is no
 * login, for a future background job.
 *
 * The Technical routes that pass this data on also check the login and the
 * client themselves (requireSailerpDomain).
 */
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

/** Headers for a server-side call to /crewmasterdata on behalf of `req`'s user. */
export function masterDataHeaders(req?: Request): Record<string, string> {
  const headers: Record<string, string> = { accept: "*/*" };
  const token = req ? bearer(req) : null;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else if (process.env.MASTER_DATA_SERVICE_KEY) {
    headers["x-service-key"] = process.env.MASTER_DATA_SERVICE_KEY;
  }
  return headers;
}

function bearer(req: Request): string | null {
  const raw = req.headers?.["authorization"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const m = value.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * The client (domain) of the signed-in SAILERP user: from the tenant
 * middleware when it already verified the token (multi-tenant servers),
 * otherwise by verifying the Bearer token here (ships, single-tenant runs).
 * Null when there is no valid login.
 */
export function verifiedSailerpDomain(req: Request): string | null {
  const fromTenant = (req as any).tenantDomain;
  if (typeof fromTenant === "string" && fromTenant.trim()) return fromTenant.trim();
  const secret = process.env.JWT_SECRET;
  const token = bearer(req);
  if (!secret || !token) return null;
  try {
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
    const domain = typeof payload === "object" && typeof payload.domain === "string" ? payload.domain.trim() : "";
    return domain || null;
  } catch {
    return null;
  }
}

/**
 * Route guard for Technical routes that fetch master data with the service
 * key: 401 without a valid SAILERP login, 403 when the request names another
 * client than the user's own (in ?domain= or in the body's domain).
 */
export function requireSailerpDomain(source: "query" | "body") {
  return (req: Request, res: Response, next: NextFunction) => {
    const own = verifiedSailerpDomain(req);
    if (!own) return res.status(401).json({ error: "unauthorized", message: "Unauthorized" });
    const raw = source === "query" ? req.query?.domain : req.body?.domain;
    const asked = typeof raw === "string" ? raw.trim() : "";
    if (asked && asked.toLowerCase() !== own.toLowerCase()) {
      return res.status(403).json({ error: "forbidden", message: "Access denied" });
    }
    next();
  };
}

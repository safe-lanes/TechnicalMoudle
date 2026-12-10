/**
 * AST-81738: calls to SAILERP's crew master data feed (/crewmasterdata).
 *
 * SAILERP no longer answers that feed anonymously. Technical's server sends
 * the shared service key (setting MASTER_DATA_SERVICE_KEY, same value as on
 * SAILERP; never in git). Because the key opens every client's data, the
 * Technical routes that pass this data on must only serve a signed-in SAILERP
 * user, and only for that user's own client (requireSailerpDomain).
 */
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";

let warnedNoKey = false;

/** Headers for a server-side call to /crewmasterdata. */
export function masterDataHeaders(): Record<string, string> {
  const headers: Record<string, string> = { accept: "*/*" };
  const key = process.env.MASTER_DATA_SERVICE_KEY;
  if (key) {
    headers["x-service-key"] = key;
  } else if (!warnedNoKey) {
    warnedNoKey = true;
    console.warn("[MasterData] MASTER_DATA_SERVICE_KEY is not set: SAILERP will refuse master data calls (401).");
  }
  return headers;
}

function bearer(req: Request): string | null {
  const raw = req.headers["authorization"];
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

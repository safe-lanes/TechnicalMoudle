import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import jwt from "jsonwebtoken";
import { masterDataHeaders, requireSailerpDomain, verifiedSailerpDomain } from "../masterDataAuth";

// Test-only values generated per run, never real settings.
const SIGNING = `t-${Math.random()}`;
const KEY = `k-${Math.random()}`;
const login = (domain = "rsms") => `Bearer ${jwt.sign({ id: 33, domain }, SIGNING, { expiresIn: 60 })}`;

function run(source: "query" | "body", req: any) {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => ((res.statusCode = c), res);
  res.json = (b: unknown) => ((res.body = b), res);
  const next = vi.fn();
  requireSailerpDomain(source)({ headers: {}, query: {}, body: {}, ...req } as any, res, next);
  return { res, next };
}

describe("masterDataAuth (AST-81738)", () => {
  beforeEach(() => {
    process.env.JWT_SECRET = SIGNING;
    process.env.MASTER_DATA_SERVICE_KEY = KEY;
  });
  afterEach(() => {
    delete process.env.JWT_SECRET;
    delete process.env.MASTER_DATA_SERVICE_KEY;
  });

  it("passes the signed-in user's SAILERP login on (no key needed)", () => {
    const req: any = { headers: { authorization: login() } };
    const h = masterDataHeaders(req);
    expect(h.Authorization).toBe(req.headers.authorization);
    expect(h["x-service-key"]).toBeUndefined();
  });

  it("uses the key only when there is no login (background job)", () => {
    expect(masterDataHeaders({ headers: {} } as any)).toEqual({ accept: "*/*", "x-service-key": KEY });
    expect(masterDataHeaders()).toEqual({ accept: "*/*", "x-service-key": KEY });
  });

  it("sends neither when there is no login and no key", () => {
    delete process.env.MASTER_DATA_SERVICE_KEY;
    expect(masterDataHeaders({ headers: {} } as any)).toEqual({ accept: "*/*" });
  });

  it("no login -> 401", () => {
    const { res, next } = run("query", { query: { domain: "rsms" } });
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("forged or wrongly signed login -> 401", () => {
    const forged = `Bearer ${jwt.sign({ domain: "rsms" }, "other-secret")}`;
    expect(run("query", { headers: { authorization: forged } }).res.statusCode).toBe(401);
  });

  it("own client passes", () => {
    const { next } = run("query", { headers: { authorization: login() }, query: { domain: "rsms" } });
    expect(next).toHaveBeenCalled();
  });

  it("another client -> 403 (query and body)", () => {
    expect(run("query", { headers: { authorization: login() }, query: { domain: "kotc" } }).res.statusCode).toBe(403);
    expect(run("body", { headers: { authorization: login() }, body: { domain: "kotc" } }).res.statusCode).toBe(403);
  });

  it("uses the domain the tenant middleware already verified", () => {
    expect(verifiedSailerpDomain({ headers: {}, tenantDomain: "abc" } as any)).toBe("abc");
  });

  it("no JWT_SECRET -> no login accepted (fail closed)", () => {
    delete process.env.JWT_SECRET;
    expect(verifiedSailerpDomain({ headers: { authorization: login() } } as any)).toBeNull();
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import jwt from "jsonwebtoken";
import { createDefaultDevelopmentUser } from "@shared/developmentUser";

const service = vi.hoisted(() => ({
  createClassEntry: vi.fn(), mutateClassEntry: vi.fn(), listClassEntries: vi.fn(), componentClassAccess: vi.fn(),
}));
const permissions = vi.hoisted(() => ({
  getRoleByName: vi.fn(), getRoleMenuPermissions: vi.fn(), getActiveMenuItems: vi.fn(),
}));
const identity = vi.hoisted(() => ({ multiTenant: false, mapped: vi.fn() }));
vi.mock("../../../utils/tenantConnectionManager", () => ({
  tenantConnectionManager: { get isMultiTenantEnabled() { return identity.multiTenant; } },
}));
vi.mock("../../assistant-api/masterUserRepository", () => ({ findMasterUserById: identity.mapped }));
vi.mock("../../../storage", () => ({ storage: permissions }));
vi.mock("../services/classRegulatoryService", () => ({
  ...service, ClassRegulatoryValidationError: class extends Error {},
}));
const attachmentService = vi.hoisted(() => ({ list: vi.fn(), upload: vi.fn(), mutate: vi.fn(), download: vi.fn() }));
vi.mock("../services/sectionHAttachmentService", () => attachmentService);
vi.mock("../controllers/componentController", () => ({
  updateSortOrder: vi.fn(), listByVessel: vi.fn(), getDetails: vi.fn(), listAll: vi.fn(), create: vi.fn(),
  update: vi.fn(), remove: vi.fn(), inactivate: vi.fn(),
}));
vi.mock("../controllers/componentUploadController", () => ({ upload: vi.fn() }));
vi.mock("../controllers/subEntityController", () => ({
  listDocuments: vi.fn(), createDocument: vi.fn(), updateDocument: vi.fn(), deleteDocument: vi.fn(), downloadDocument: vi.fn(),
  listRequisitions: vi.fn(), listAllRequisitions: vi.fn(), getRequisition: vi.fn(), createRequisition: vi.fn(), updateRequisition: vi.fn(), deleteRequisition: vi.fn(),
  listAllMaintenanceHistory: vi.fn(), listVesselMaintenanceHistory: vi.fn(), listMaintenanceHistory: vi.fn(), getMaintenanceHistoryItem: vi.fn(),
  listEquipmentCategories: vi.fn(), createEquipmentCategory: vi.fn(), updateEquipmentCategory: vi.fn(), deleteEquipmentCategory: vi.fn(),
}));
import router from "../routes";

let server: Server, root: string, serverVerified: any, source = "forwarded", loggedIn = true;
const id = "8eb5b00d-55cb-4c0f-8b62-000000000194";
const actions = [["POST", ""], ["PUT", "/1"], ["DELETE", "/1"], ["POST", "/1/restore"]];
const headers = { "content-type": "application/json", "x-user-role": "Editor", "x-user-type": "Office" };

describe("Section H actual route authorization (no production database)", () => {
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      // This fixture stands in for already-run authentication middleware.
      if (loggedIn) req.user = { userUuid: id, role: "Sail Admin", vesselId: null };
      req.rbac = { role: req.header("x-user-role"), userType: req.header("x-user-type"), source };
      req.verifiedUser = serverVerified;
      next();
    });
    app.use("/technical/api", router);
    server = await new Promise<Server>(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    root = `http://127.0.0.1:${(server.address() as any).port}/technical/api/component-class-regulatory`;
  });
  afterAll(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  beforeEach(() => {
    vi.unstubAllEnvs();
    // Do not accidentally inherit the developer workspace's opt-in in tests.
    vi.stubEnv("VITE_APP_ENV", "");
    vi.clearAllMocks(); source = "forwarded"; loggedIn = true;
    identity.multiTenant = false;
    identity.mapped.mockResolvedValue({ role: "Editor", userType: "Office" });
    serverVerified = { userId: id, role: "Editor", userType: "Office", missing: [] };
    permissions.getRoleByName.mockResolvedValue({ ruid: "r" });
    permissions.getActiveMenuItems.mockResolvedValue([{ name: "pms-components", muid: "m" }]);
    permissions.getRoleMenuPermissions.mockResolvedValue([{ menuMuid: "m", canView: true, canEdit: true }]);
    service.createClassEntry.mockResolvedValue({ id: 1 });
    service.mutateClassEntry.mockResolvedValue({ id: 1 });
    service.listClassEntries.mockResolvedValue([]);
    service.componentClassAccess.mockResolvedValue({ canView: true, canEdit: false, identityMode: "verified" });
  });
  afterAll(() => vi.unstubAllEnvs());
  it("refuses every write when only browser headers are supplied", async () => {
    serverVerified = undefined;
    for (const [method, suffix] of actions) {
      const response = await fetch(root + suffix, { method, headers, body: JSON.stringify({ componentId: "c" }) });
      expect(response.status).toBe(403);
    }
    expect(service.createClassEntry).not.toHaveBeenCalled();
    expect(service.mutateClassEntry).not.toHaveBeenCalled();
  });
  it.each(["mock"])("refuses %s even when a trusted-looking verified object exists", async value => {
    source = value;
    expect((await fetch(root, { method: "POST", headers, body: JSON.stringify({ componentId: "c" }) })).status).toBe(403);
  });
  it("accepts verified claims without optional browser identity headers", async () => {
    source = "none";
    identity.mapped.mockResolvedValue(null);
    expect((await fetch(root + "/component")).status).toBe(200);
    expect((await fetch(root, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ componentId: "c" }) })).status).toBe(201);
    expect(service.createClassEntry.mock.calls[0][2]).toMatchObject({ userId: id, role: "Editor" });
    expect(identity.mapped).not.toHaveBeenCalled();
  });
  it("allows every verified Office user even when Component view/edit flags are false", async () => {
    permissions.getRoleMenuPermissions.mockResolvedValue([{ menuMuid: "m", canView: false, canEdit: false }]);
    expect((await fetch(root + "/component", { headers })).status).toBe(200);
    expect((await fetch(root + "/component/access", { headers })).status).toBe(200);
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(method === "POST" && suffix === "" ? 201 : 200);
    expect(permissions.getRoleByName).not.toHaveBeenCalled();
  });
  it("returns the explicit refusal when the development control is disabled", async () => {
    serverVerified = undefined; source = "none";
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("PMS_SECTION_H_DEV_READONLY", "false");
    const response = await fetch(root + "/component");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "SESSION_UNVERIFIED" });
  });
  it("uses only a server-owned read-only development profile and refuses every mutation", async () => {
    serverVerified = undefined; source = "none";
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("PMS_SECTION_H_DEV_READONLY", "true");
    expect((await fetch(root + "/component", { headers: { ...headers, "x-user-id": "forged", "x-user-role": "Sail Admin" } })).status).toBe(200);
    expect(service.listClassEntries.mock.calls[0][1]).toMatchObject({
      userId: "section-h-development-viewer", identityMode: "development-readonly", canEdit: false,
    });
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(403);
    expect(service.createClassEntry).not.toHaveBeenCalled();
    expect(service.mutateClassEntry).not.toHaveBeenCalled();
  });
  it.each(["production", "test"])("never enables development reads in %s", async environment => {
    serverVerified = undefined;
    vi.stubEnv("NODE_ENV", environment); vi.stubEnv("PMS_SECTION_H_DEV_READONLY", "true");
    expect((await fetch(root + "/component")).status).toBe(403);
  });
  it("never enables development reads in multitenant mode", async () => {
    serverVerified = undefined; identity.multiTenant = true;
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("PMS_SECTION_H_DEV_READONLY", "true");
    expect((await fetch(root + "/component")).status).toBe(403);
  });
  it("verifies standalone Bearer credentials without requiring a local user row", async () => {
    serverVerified = undefined; source = "none";
    identity.mapped.mockResolvedValue(null);
    vi.stubEnv("JWT_SECRET", "fixture-only-section-h-signing-key");
    const token = jwt.sign({ id, role: "Editor", userType: "Office" }, "fixture-only-section-h-signing-key", { algorithm: "HS256", expiresIn: "1m" });
    const response = await fetch(root + "/component", { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    expect((await fetch(root + "/component/access", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    for (const [method, suffix] of actions) {
      const write = await fetch(root + suffix, {
        method,
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ componentId: "c" }),
      });
      expect(write.status).toBe(method === "POST" && suffix === "" ? 201 : 200);
    }
    expect(identity.mapped).not.toHaveBeenCalled();
    expect(service.listClassEntries.mock.calls[0][1]).toMatchObject({
      userId: id, role: "Editor", userType: "Office", identityMode: "verified",
    });
    expect(service.componentClassAccess.mock.calls[0][1]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
    expect(service.createClassEntry.mock.calls[0][2]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
    for (const call of service.mutateClassEntry.mock.calls) {
      expect(call[3]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
    }
  });
  it("rejects incomplete or unsupported signed identity claims without database fallback", async () => {
    serverVerified = undefined; source = "none";
    vi.stubEnv("JWT_SECRET", "fixture-only-section-h-signing-key");
    const incompleteClaims = [
      { role: "Editor", userType: "Office" },
      { id, userType: "Office" },
      { id, role: "Editor" },
      { id, role: "Editor", userType: "External" },
    ];
    for (const claims of incompleteClaims) {
      const token = jwt.sign(claims, "fixture-only-section-h-signing-key", { algorithm: "HS256" });
      expect((await fetch(root + "/component", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(403);
    }
    expect(identity.mapped).not.toHaveBeenCalled();
    expect(service.listClassEntries).not.toHaveBeenCalled();
  });
  it("never falls back to development access after invalid, expired or incomplete credentials", async () => {
    serverVerified = undefined; source = "none";
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("PMS_SECTION_H_DEV_READONLY", "true");
    vi.stubEnv("JWT_SECRET", "fixture-only-section-h-signing-key");
    const tokens = [
      ["garbage", "INVALID_SESSION"],
      [jwt.sign({ id, role: "Editor", userType: "Office" }, "fixture-only-section-h-signing-key", { expiresIn: -1 }), "SESSION_EXPIRED"],
      [jwt.sign({ id, userType: "Office" }, "fixture-only-section-h-signing-key"), "SESSION_UNVERIFIED"],
    ];
    for (const [token, code] of tokens) {
      const response = await fetch(root + "/component", { headers: { authorization: `Bearer ${token}` } });
      expect(response.status).toBe(code === "SESSION_UNVERIFIED" ? 403 : 401);
      expect(await response.json()).toMatchObject({ code });
    }
    expect(service.listClassEntries).not.toHaveBeenCalled();
    expect(identity.mapped).not.toHaveBeenCalled();
  });
  it("no longer rejects a differing forwarded identity and keeps the verified actor", async () => {
    for (const overrides of [
      { "x-user-id": "someone-else" }, { "x-user-role": "Sail Admin" }, { "x-user-type": "Ship" },
    ]) {
      service.listClassEntries.mockClear(); service.componentClassAccess.mockClear();
      const response = await fetch(root + "/component", { headers: { ...headers, ...overrides } });
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain("does not match the verified session");
      expect(service.listClassEntries.mock.calls[0][1]).toMatchObject({ userId: id, role: "Editor", userType: "Office", identityMode: "verified" });
      expect((await fetch(root + "/component/access", { headers: { ...headers, ...overrides } })).status).toBe(200);
      expect(service.componentClassAccess.mock.calls[0][1]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
    }
  });
  it("attributes Office writes to the verified user, not conflicting headers", async () => {
    const conflicting = { ...headers, "x-user-id": "someone-else", "x-user-role": "Sail Admin", "x-user-type": "Ship" };
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers: conflicting, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(method === "POST" && suffix === "" ? 201 : 200);
    expect(service.createClassEntry.mock.calls[0][2]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
    for (const call of service.mutateClassEntry.mock.calls) expect(call[3]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
  });
  it("never lets Office-looking headers upgrade a verified Ship session", async () => {
    serverVerified = { userId: id, role: "Vessel User", userType: "Ship", missing: [] };
    const officeLooking = { ...headers, "x-user-role": "Sail Admin", "x-user-type": "Office" };
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers: officeLooking, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(403);
    expect(service.createClassEntry).not.toHaveBeenCalled();
    expect(service.mutateClassEntry).not.toHaveBeenCalled();
    // Ship reads still go through the existing enforcing Component view permission.
    permissions.getRoleMenuPermissions.mockResolvedValue([{ menuMuid: "m", canView: false, canEdit: false }]);
    expect((await fetch(root + "/component", { headers: officeLooking })).status).toBe(403);
    expect(service.listClassEntries).not.toHaveBeenCalled();
  });
  it("serves Section H attachments with conflicting headers using the verified actor", async () => {
    const entry = "22222222-2222-4222-8222-222222222222", file = "33333333-3333-4333-8333-333333333333";
    const base = root.replace("/component-class-regulatory", `/section-h-entries/${entry}/attachments`);
    const conflicting = { "x-user-id": "someone-else", "x-user-role": "Sail Admin", "x-user-type": "Ship" };
    attachmentService.list.mockResolvedValue({ files: [] });
    attachmentService.upload.mockResolvedValue({ ccrauuid: file });
    attachmentService.mutate.mockResolvedValue({ ccrauuid: file });
    attachmentService.download.mockResolvedValue({ bytes: Buffer.from("%PDF"), name: "a.pdf", type: "application/pdf" });
    expect((await fetch(base, { headers: conflicting })).status).toBe(200);
    const body = new FormData();
    body.append("attachmentUuid", file); body.append("file", new Blob(["%PDF"]), "a.pdf");
    expect((await fetch(base, { method: "POST", headers: conflicting, body })).status).toBe(201);
    expect((await fetch(`${base}/${file}/download`, { headers: conflicting })).status).toBe(200);
    expect((await fetch(`${base}/${file}`, { method: "DELETE", headers: conflicting })).status).toBe(200);
    expect((await fetch(`${base}/${file}/restore`, { method: "POST", headers: conflicting })).status).toBe(200);
    const verified = { userId: id, role: "Editor", userType: "Office", identityMode: "verified" };
    expect(attachmentService.list.mock.calls[0][1]).toMatchObject(verified);
    expect(attachmentService.upload.mock.calls[0][3]).toMatchObject(verified);
    expect(attachmentService.download.mock.calls[0][2]).toMatchObject(verified);
    for (const call of attachmentService.mutate.mock.calls) expect(call[3]).toMatchObject(verified);
  });
  it("still refuses Ship attachment writes when headers look like Office", async () => {
    serverVerified = { userId: id, role: "Vessel User", userType: "Ship", missing: [] };
    const base = root.replace("/component-class-regulatory", "/section-h-entries/22222222-2222-4222-8222-222222222222/attachments");
    const officeLooking = { "x-user-role": "Sail Admin", "x-user-type": "Office" };
    expect((await fetch(`${base}/33333333-3333-4333-8333-333333333333`, { method: "DELETE", headers: officeLooking })).status).toBe(403);
    expect(attachmentService.mutate).not.toHaveBeenCalled();
  });
  it("rejects incomplete upstream verified claims without a database fallback", async () => {
    serverVerified = { userId: id, role: null, userType: "Office", missing: ["role"] };
    identity.mapped.mockRejectedValue(new Error("database password must not be exposed"));
    const response = await fetch(root + "/component", { headers });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("password");
    expect(identity.mapped).not.toHaveBeenCalled();
    expect(service.listClassEntries).not.toHaveBeenCalled();
  });
  it("returns 401 without an authenticated request user", async () => {
    loggedIn = false;
    expect((await fetch(root, { method: "POST", headers, body: "{}" })).status).toBe(401);
  });
  it("permits all H lifecycle actions for an Office user with Component edit", async () => {
    for (const [method, suffix] of actions) {
      const response = await fetch(root + suffix, { method, headers, body: JSON.stringify({ componentId: "c" }) });
      expect(response.status).toBe(method === "POST" && suffix === "" ? 201 : 200);
    }
    expect(service.createClassEntry.mock.calls[0][2]).toMatchObject({ userId: id, userType: "Office", canEdit: true });
    expect(service.mutateClassEntry).toHaveBeenCalledTimes(3);
  });
  it("refuses a Ship identity even if its role has admin bypass", async () => {
    serverVerified = { userId: id, role: "Sail Admin", userType: "Ship", missing: [] };
    const shipHeaders = { ...headers, "x-user-role": "Sail Admin", "x-user-type": "Ship" };
    expect((await fetch(root + "/component", { headers: shipHeaders })).status).toBe(200);
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers: shipHeaders, body: "{}",
    })).status).toBe(403);
    expect(service.createClassEntry).not.toHaveBeenCalled();
    expect(service.mutateClassEntry).not.toHaveBeenCalled();
  });
  it.each(["Accounts Officer", "Unconfigured Office"])("allows %s through every lifecycle action without role permission lookups", async role => {
    serverVerified.role = role;
    permissions.getRoleByName.mockRejectedValue(new Error("Unrelated permissions unavailable"));
    const officeHeaders = { ...headers, "x-user-role": role };
    expect((await fetch(root + "/component?includeDeleted=true", { headers: officeHeaders })).status).toBe(200);
    expect(service.listClassEntries).toHaveBeenCalledWith("component", expect.objectContaining({
      role, userType: "Office", identityMode: "verified", canEdit: true,
    }), true);
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers: officeHeaders, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(method === "POST" && suffix === "" ? 201 : 200);
    expect(permissions.getRoleByName).not.toHaveBeenCalled();
  });
  it("names unavailable standalone verification rather than falling back to the development viewer", async () => {
    serverVerified = undefined; source = "none";
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("PMS_SECTION_H_DEV_READONLY", "true");
    const response = await fetch(root + "/component", { headers: { Authorization: "Bearer unavailable-session" } });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "IDENTITY_UNAVAILABLE" });
    expect(service.listClassEntries).not.toHaveBeenCalled();
  });
  it("permits unconfigured Office roles and never adopts a forged forwarded role", async () => {
    permissions.getRoleByName.mockResolvedValue(null);
    expect((await fetch(root + "/1/restore", { method: "POST", headers, body: "{}" })).status).toBe(200);
    service.mutateClassEntry.mockClear();
    expect((await fetch(root + "/1", { method: "DELETE", headers: { ...headers, "x-user-role": "Sail Admin" } })).status).toBe(200);
    expect(service.mutateClassEntry.mock.calls[0][3]).toMatchObject({ userId: id, role: "Editor", userType: "Office" });
  });
  const defaultUser = createDefaultDevelopmentUser();
  const developmentHeaders = {
    "content-type": "application/json", "x-section-h-development": "default-user",
    "x-user-id": defaultUser.userUuid!, "x-user-role": defaultUser.role, "x-user-type": defaultUser.userType!,
  };
  function enableWorkspace() {
    serverVerified = undefined; source = "none";
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("VITE_APP_ENV", "replit");
  }
  it("uses the server-owned default workspace user for every lifecycle operation", async () => {
    enableWorkspace();
    expect((await fetch(root + "/component?includeDeleted=true", { headers: developmentHeaders })).status).toBe(200);
    expect(service.listClassEntries).toHaveBeenCalledWith("component", expect.objectContaining({
      userId: defaultUser.userUuid, identityMode: "replit-default", userType: "Office", canEdit: true,
    }), true);
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers: developmentHeaders, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(method === "POST" && suffix === "" ? 201 : 200);
    expect(identity.mapped).toHaveBeenCalledWith(defaultUser.userUuid);
  });
  it.each(["production", "test"])("cannot activate default-user access in %s", async environment => {
    enableWorkspace(); vi.stubEnv("NODE_ENV", environment);
    for (const [method, suffix] of actions) expect((await fetch(root + suffix, {
      method, headers: developmentHeaders, body: "{}",
    })).status).toBe(403);
    expect(identity.mapped).not.toHaveBeenCalled();
  });
  it.each(["", "production", "Replit"])("does not use workspace access for server VITE_APP_ENV=%s", async value => {
    enableWorkspace(); vi.stubEnv("VITE_APP_ENV", value);
    expect((await fetch(root, { method: "POST", headers: developmentHeaders, body: "{}" })).status).toBe(403);
    expect(identity.mapped).not.toHaveBeenCalled();
  });
  it("never uses the development exception in multitenant mode", async () => {
    enableWorkspace(); identity.multiTenant = true;
    expect((await fetch(root, { method: "POST", headers: developmentHeaders, body: "{}" })).status).toBe(403);
    expect(identity.mapped).not.toHaveBeenCalled();
  });
  it("requires the explicit workspace request and matching default identity, not arbitrary user headers", async () => {
    enableWorkspace();
    expect((await fetch(root, { method: "POST", headers, body: "{}" })).status).toBe(403);
    for (const overrides of [
      { "x-user-id": id }, { "x-user-role": "Super Admin" }, { "x-user-type": "Ship" }, { "x-user-id": "" },
    ]) {
      expect((await fetch(root, { method: "POST", headers: { ...developmentHeaders, ...overrides }, body: "{}" })).status).toBe(403);
    }
    expect(service.createClassEntry).not.toHaveBeenCalled();
  });
  it("refuses unmapped or mismatched canonical workspace users without inserting anything", async () => {
    enableWorkspace();
    for (const mapping of [null, { role: "Sail Admin", userType: "Ship" }]) {
      identity.mapped.mockResolvedValue(mapping);
      const response = await fetch(root, { method: "POST", headers: developmentHeaders, body: "{}" });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "DEVELOPMENT_IDENTITY_UNMAPPED" });
    }
    identity.mapped.mockRejectedValue(new Error("sensitive lookup failure"));
    const unavailable = await fetch(root, { method: "POST", headers: developmentHeaders, body: "{}" });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain("sensitive");
    expect(service.createClassEntry).not.toHaveBeenCalled();
  });
  it("does not upgrade an already verified Ship session through a workspace marker", async () => {
    enableWorkspace();
    serverVerified = { userId: id, role: "Sail Admin", userType: "Ship", missing: [] };
    expect((await fetch(root, { method: "POST", headers: developmentHeaders, body: "{}" })).status).toBe(403);
    expect(identity.mapped).not.toHaveBeenCalled();
    expect(service.createClassEntry).not.toHaveBeenCalled();
  });
  it("selects the explicit Replit source even when stale production credentials remain in the browser", async () => {
    enableWorkspace();
    expect((await fetch(root, { method: "POST",
      headers: { ...developmentHeaders, authorization: "Bearer stale-profile-token" }, body: JSON.stringify({ componentId: "c" }),
    })).status).toBe(201);
    expect(service.createClassEntry.mock.calls[0][2].identityMode).toBe("replit-default");
  });
});

describe("Section H bulk-import identity chain with conflicting forwarded headers", () => {
  let bulkServer: Server, bulkRoot: string, verified: any;
  beforeAll(async () => {
    const { requireSectionHIdentity, requireSectionHOffice } = await import("../services/classRegulatoryAccess");
    const app = express();
    app.use((req: any, _res, next) => {
      req.user = { userUuid: id, role: "Sail Admin", vesselId: null };
      req.rbac = { role: req.header("x-user-role"), userType: req.header("x-user-type"), source: "forwarded" };
      req.verifiedUser = verified;
      next();
    });
    // Same middleware chain the Section H bulk router applies to its prefix.
    app.use("/bulk/class-regulatory", requireSectionHIdentity, requireSectionHOffice);
    app.get("/bulk/class-regulatory/probe", (req: any, res) => res.json(req.sectionHActor));
    bulkServer = await new Promise<Server>(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    bulkRoot = `http://127.0.0.1:${(bulkServer.address() as any).port}/bulk/class-regulatory/probe`;
  });
  afterAll(() => new Promise<void>((resolve, reject) => bulkServer.close(error => error ? reject(error) : resolve())));
  it("accepts a verified Office session and keeps its identity", async () => {
    verified = { userId: id, role: "Editor", userType: "Office", missing: [] };
    const response = await fetch(bulkRoot, { headers: { "x-user-id": "someone-else", "x-user-role": "Sail Admin", "x-user-type": "Ship" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ userId: id, role: "Editor", userType: "Office", identityMode: "verified" });
  });
  it("still refuses a verified Ship session with Office-looking headers", async () => {
    verified = { userId: id, role: "Vessel User", userType: "Ship", missing: [] };
    const response = await fetch(bulkRoot, { headers: { "x-user-role": "Sail Admin", "x-user-type": "Office" } });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "OFFICE_SESSION_REQUIRED" });
  });
});

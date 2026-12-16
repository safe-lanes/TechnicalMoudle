import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';

const mockStorage = vi.hoisted(() => ({
  getActiveMenuItems: vi.fn(),
  getRoleByName: vi.fn(),
  getActiveRoles: vi.fn(),
  getRoleMenuPermissions: vi.fn(),
}));

vi.mock('../../../storage', () => ({
  storage: mockStorage,
}));

import {
  buildTechnicalMenuAccessResponse,
  TECHNICAL_MODULE_META,
} from '../services/menuAccessService';
import { resolveCallerRole, type MenuAccessRequest } from '../controllers/menuAccessController';
import accessControlRoutes from '../routes';

const SAMPLE_MENUS = [
  { id: 1, muid: 'm-pms', name: 'pms', displayName: 'PMS', route: '/pms', parentMenu: null, sortOrder: 1, isActive: true, isDeleted: false },
  { id: 2, muid: 'm-defects', name: 'defects', displayName: 'Defects', route: '/defects', parentMenu: null, sortOrder: 2, isActive: true, isDeleted: false },
  { id: 3, muid: 'm-cert', name: 'cert-surveys', displayName: 'Cert. & Surveys', route: '/cert-surveys', parentMenu: null, sortOrder: 3, isActive: true, isDeleted: false },
  { id: 4, muid: 'm-admin', name: 'admin', displayName: 'Admin', route: '/admin', parentMenu: null, sortOrder: 4, isActive: true, isDeleted: false },
  // Orphan Admin sub-menus (parentMenu = null in DB)
  { id: 26, muid: 'm-admin-ranks', name: 'admin-ranks', displayName: 'Ranks', route: '/admin/ranks', parentMenu: null, sortOrder: 4, isActive: true, isDeleted: false },
  { id: 34, muid: 'm-admin-conflicts', name: 'admin-sync-conflicts', displayName: 'Conflict Review', route: '/admin/sync-conflicts', parentMenu: null, sortOrder: 30, isActive: true, isDeleted: false },
  // Disabled module
  { id: 38, muid: 'm-noon', name: 'noon-report', displayName: 'Noon Report', route: '/noon-report', parentMenu: null, sortOrder: 60, isActive: true, isDeleted: false },
  // View-only leaf top-level menus
  { id: 42, muid: 'm-purchasing', name: 'purchasing', displayName: 'Purchasing', route: '/purchasing', parentMenu: null, sortOrder: 70, isActive: true, isDeleted: false },
  { id: 43, muid: 'm-my-files', name: 'my-files', displayName: 'My Files', route: '/my-files', parentMenu: null, sortOrder: 80, isActive: true, isDeleted: false },
  // 2nd-level children
  { id: 5, muid: 'm-pms-dash', name: 'pms-dashboard', displayName: 'Dashboard', route: '/pms/dashboard', parentMenu: 'm-pms', sortOrder: 5, isActive: true, isDeleted: false },
  { id: 10, muid: 'm-pms-stores', name: 'pms-stores', displayName: 'Stores', route: '/stores', parentMenu: 'm-pms', sortOrder: 10, isActive: true, isDeleted: false },
  { id: 15, muid: 'm-defects-active', name: 'defects-active', displayName: 'Defect Log', route: '/defects/active', parentMenu: 'm-defects', sortOrder: 15, isActive: true, isDeleted: false },
  { id: 20, muid: 'm-cert-certs', name: 'cert-certificates', displayName: 'Certificates', route: '/cert-surveys/certificates', parentMenu: 'm-cert', sortOrder: 20, isActive: true, isDeleted: false },
  { id: 22, muid: 'm-admin-masters', name: 'admin-masters', displayName: 'Masters', route: '/admin/masters', parentMenu: 'm-admin', sortOrder: 22, isActive: true, isDeleted: false },
  // 3rd-level grandchildren under pms-stores
  { id: 27, muid: 'm-stores-stores', name: 'pms-stores-stores', displayName: 'Stores', route: '/stores?tab=stores', parentMenu: 'm-pms-stores', sortOrder: 101, isActive: true, isDeleted: false },
  { id: 28, muid: 'm-stores-lubes', name: 'pms-stores-lubes', displayName: 'Lubes', route: '/stores?tab=lubes', parentMenu: 'm-pms-stores', sortOrder: 102, isActive: true, isDeleted: false },
  // Inactive / soft-deleted menus (must be excluded)
  { id: 90, muid: 'm-inactive', name: 'pms-old', displayName: 'Old', route: '/pms/old', parentMenu: 'm-pms', sortOrder: 90, isActive: false, isDeleted: false },
  { id: 91, muid: 'm-deleted', name: 'pms-del', displayName: 'Deleted', route: '/pms/del', parentMenu: 'm-pms', sortOrder: 91, isActive: true, isDeleted: true },
];

function expectNoMenuModuleIds(menus: Array<{ moduleId?: number; children: any[] }>) {
  for (const menu of menus) {
    expect(menu).not.toHaveProperty('moduleId');
    expectNoMenuModuleIds(menu.children);
  }
}

describe('resolveCallerRole', () => {
  it('prefers verified JWT role over forwarded x-user-role header', () => {
    const req = {
      verifiedUser: { userId: 'u1', role: 'Vessel User', userType: 'Ship', missing: [] },
      rbac: { role: 'Admin', userType: 'Office', source: 'forwarded' },
      user: { role: 'Sail Admin' },
    } as unknown as MenuAccessRequest;

    expect(resolveCallerRole(req)).toBe('Vessel User');
  });

  it('falls back to forwarded x-user-role header when no verified JWT is present', () => {
    const req = {
      rbac: { role: 'External 10', userType: 'Office', source: 'forwarded' },
      user: { role: 'Sail Admin' },
    } as unknown as MenuAccessRequest;

    expect(resolveCallerRole(req)).toBe('External 10');
  });

  it('never falls back to legacy req.user.role mock when both JWT and header are absent', () => {
    const req = {
      rbac: { role: null, userType: null, source: 'none' },
      user: { role: 'Sail Admin' },
    } as unknown as MenuAccessRequest;

    expect(resolveCallerRole(req)).toBeNull();
  });
});

describe('buildTechnicalMenuAccessResponse', () => {
  it('returns modules as an object with full 3-level nesting, orphan Admin grouping, and Noon Report excluded', () => {
    const res = buildTechnicalMenuAccessResponse({
      roleName: 'External 10',
      menuItems: SAMPLE_MENUS,
      permissions: [
        // Parent PMS has canView=false, but child pms-stores-lubes (3rd level) has canView=true → parent rolls up view=1
        { menuMuid: 'm-pms', canView: false, canCreate: false, canEdit: false, canDelete: false, isDeleted: false },
        { menuMuid: 'm-stores-lubes', canView: true, canCreate: true, canEdit: false, canDelete: false, isDeleted: false },
        // Parent Defects has canView=true, but zero children have canView=true → parent rolls up view=0
        { menuMuid: 'm-defects', canView: true, canCreate: true, canEdit: true, canDelete: true, isDeleted: false },
        // View-only menus: even if raw flags had create/edit/delete true, they normalize to 0
        { menuMuid: 'm-purchasing', canView: true, canCreate: true, canEdit: true, canDelete: true, isDeleted: false },
        { menuMuid: 'm-my-files', canView: false, canCreate: true, canEdit: false, canDelete: false, isDeleted: false },
      ],
    });

    expect(res.scope).toBe('technical');
    expect(Array.isArray(res.modules)).toBe(false);
    expect(res.modules).not.toHaveProperty('id');
    expect(res.modules).toMatchObject({
      ...TECHNICAL_MODULE_META,
      hasAccess: true,
    });
    expectNoMenuModuleIds(res.modules.menus);

    const topNames = res.modules.menus.map((m) => m.menuName);
    expect(topNames).toEqual(['pms', 'defects', 'cert-surveys', 'admin', 'purchasing', 'my-files']);
    expect(topNames).not.toContain('noon-report');
    expect(topNames).not.toContain('admin-ranks');
    expect(topNames).not.toContain('admin-sync-conflicts');

    // PMS: default menu, rolls up view=1 from 3rd-level descendant, exact routes preserved
    const pms = res.modules.menus.find((m) => m.menuName === 'pms')!;
    expect(pms.isMain).toBe(1);
    expect(pms.route).toBe('/pms');
    expect(pms.iconName).toBe('Wrench');
    expect(pms.view).toBe(1);
    expect(pms.children.map((c) => c.menuName)).toEqual(['pms-dashboard', 'pms-stores']);

    const stores = pms.children.find((c) => c.menuName === 'pms-stores')!;
    expect(stores.route).toBe('/stores');
    expect(stores.children.map((c) => c.menuName)).toEqual(['pms-stores-stores', 'pms-stores-lubes']);
    expect(stores.children[1]).toMatchObject({
      route: '/stores?tab=lubes',
      view: 1,
      create: 1,
      edit: 0,
      delete: 0,
    });

    // Defects: unviewable menu is NOT dropped, and parent view=0 since no child is viewable
    const defects = res.modules.menus.find((m) => m.menuName === 'defects')!;
    expect(defects.isMain).toBe(0);
    expect(defects.view).toBe(0);
    expect(defects.children[0]).toMatchObject({
      menuName: 'defects-active',
      route: '/defects/active',
      view: 0,
    });

    // Admin: orphan sub-menus nested under admin
    const admin = res.modules.menus.find((m) => m.menuName === 'admin')!;
    expect(admin.children.map((c) => c.menuName)).toEqual([
      'admin-ranks',
      'admin-masters',
      'admin-sync-conflicts',
    ]);

    // Purchasing & My Files: view-only normalization
    const purchasing = res.modules.menus.find((m) => m.menuName === 'purchasing')!;
    expect(purchasing).toMatchObject({ view: 1, create: 0, edit: 0, delete: 0, route: '/purchasing' });
    const myFiles = res.modules.menus.find((m) => m.menuName === 'my-files')!;
    expect(myFiles).toMatchObject({ view: 0, create: 0, edit: 0, delete: 0, route: '/my-files' });
  });

  it('grants full access to unconfigured admin bypass roles (Sail Admin / PMS Admin) while keeping view-only menus normalized', () => {
    for (const bypassRole of ['Sail Admin', 'PMS Admin']) {
      const res = buildTechnicalMenuAccessResponse({
        roleName: bypassRole,
        menuItems: SAMPLE_MENUS,
        permissions: [],
      });

      expect(res.modules.hasAccess).toBe(true);
      const pms = res.modules.menus.find((m) => m.menuName === 'pms')!;
      expect(pms).toMatchObject({ view: 1, create: 1, edit: 1, delete: 1 });
      const purchasing = res.modules.menus.find((m) => m.menuName === 'purchasing')!;
      expect(purchasing).toMatchObject({ view: 1, create: 0, edit: 0, delete: 0 });
    }
  });

  it('evaluates configured rows normally for Sail Admin when rows exist', () => {
    const res = buildTechnicalMenuAccessResponse({
      roleName: 'Sail Admin',
      menuItems: SAMPLE_MENUS,
      permissions: [
        { menuMuid: 'm-purchasing', canView: true, canCreate: false, canEdit: false, canDelete: false, isDeleted: false },
      ],
    });

    expect(res.modules.hasAccess).toBe(true);
    expect(res.modules.menus.find((m) => m.menuName === 'purchasing')?.view).toBe(1);
    expect(res.modules.menus.find((m) => m.menuName === 'pms')?.view).toBe(0);
    expect(res.modules.menus.find((m) => m.menuName === 'defects')?.view).toBe(0);
  });

  it('fails closed for unconfigured non-admin roles and missing/unknown roles without dropping menus', () => {
    for (const role of ['Vessel User', 'Unknown Role', null]) {
      const res = buildTechnicalMenuAccessResponse({
        roleName: role,
        menuItems: SAMPLE_MENUS,
        permissions: [],
      });

      expect(res.modules.hasAccess).toBe(false);
      expect(res.modules.menus.length).toBe(6);
      for (const m of res.modules.menus) {
        expect({ view: m.view, create: m.create, edit: m.edit, delete: m.delete }).toEqual({
          view: 0,
          create: 0,
          edit: 0,
          delete: 0,
        });
      }
    }
  });
});

describe('GET /access-control/my-menus route integration', () => {
  const selectedRoleRuid = '7a55c5d8-7c83-47eb-b71d-88bb2542ca32';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStorage.getActiveRoles.mockResolvedValue([]);
  });

  it('serves the new endpoint independently without altering GET /admin/menu-items', async () => {
    mockStorage.getActiveMenuItems.mockResolvedValue(SAMPLE_MENUS as any);
    mockStorage.getRoleByName.mockResolvedValue({
      id: 12,
      ruid: 'role-ext-10',
      assignedRole: 'External 10',
      roletype: 'Office',
      isActive: true,
    } as any);
    mockStorage.getRoleMenuPermissions.mockResolvedValue([
      { id: 1, roleRuid: 'role-ext-10', menuMuid: 'm-pms-dash', canView: true, canCreate: false, canEdit: false, canDelete: false, isDeleted: false },
    ] as any);

    const app = express();
    app.use((req: any, _res, next) => {
      if (req.headers['x-test-jwt-role']) {
        req.verifiedUser = { userId: 'u-jwt', role: req.headers['x-test-jwt-role'], userType: 'Office', missing: [] };
      }
      if (req.headers['x-user-role']) {
        req.rbac = { role: req.headers['x-user-role'], userType: 'Office', source: 'forwarded' };
      } else {
        req.rbac = { role: null, userType: null, source: 'none' };
      }
      req.user = { role: 'Sail Admin' };
      next();
    });
    app.use('/technical/api', accessControlRoutes);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // 1. New endpoint via forwarded x-user-role header
      const resHeader = await fetch(`${baseUrl}/technical/api/access-control/my-menus`, {
        headers: { 'x-user-role': 'External 10' },
      });
      const bodyHeader = await resHeader.json();
      expect(resHeader.status).toBe(200);
      expect(bodyHeader.scope).toBe('technical');
      expect(bodyHeader.modules).not.toHaveProperty('id');
      expectNoMenuModuleIds(bodyHeader.modules.menus);
      expect(bodyHeader.modules).toMatchObject({
        amuuid: TECHNICAL_MODULE_META.amuuid,
        modulename: 'Technical',
        shortname: 'Technical',
        isActive: 1,
        isMain: 0,
        url: null,
        iconName: 'modTechnical',
        sortOrder: 6,
      });
      expect(bodyHeader.modules.hasAccess).toBe(true);
      expect(bodyHeader.modules.menus.find((m: any) => m.menuName === 'pms').view).toBe(1);
      expect(bodyHeader.modules.menus.find((m: any) => m.menuName === 'defects').view).toBe(0);

      // 2. New endpoint via verified JWT role (takes precedence over x-user-role)
      const resJwt = await fetch(`${baseUrl}/technical/api/access-control/my-menus`, {
        headers: { 'x-test-jwt-role': 'External 10', 'x-user-role': 'Sail Admin' },
      });
      expect(resJwt.status).toBe(200);
      expect(mockStorage.getRoleByName).toHaveBeenCalledWith('External 10');

      // 3. New endpoint with neither JWT nor header fails closed (does not use req.user.role mock)
      const resAnon = await fetch(`${baseUrl}/technical/api/access-control/my-menus`);
      const bodyAnon = await resAnon.json();
      expect(resAnon.status).toBe(200);
      expect(bodyAnon.modules.hasAccess).toBe(false);

      // 4. Existing /admin/menu-items endpoint remains untouched (still returns flat array)
      const resExisting = await fetch(`${baseUrl}/technical/api/admin/menu-items`);
      const bodyExisting = await resExisting.json();
      expect(resExisting.status).toBe(200);
      expect(Array.isArray(bodyExisting)).toBe(true);
      expect(bodyExisting.length).toBe(SAMPLE_MENUS.length);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('uses selected role grants only for verified Sail Admin or Super Admin callers', async () => {
    mockStorage.getActiveMenuItems.mockResolvedValue(SAMPLE_MENUS as any);
    mockStorage.getActiveRoles.mockResolvedValue([
      {
        ruid: selectedRoleRuid,
        assignedRole: 'Selected Role',
        isActive: true,
        isDeleted: false,
      },
    ] as any);
    mockStorage.getRoleMenuPermissions.mockResolvedValue([
      {
        id: 2,
        roleRuid: selectedRoleRuid,
        menuMuid: 'm-pms-dash',
        canView: true,
        canCreate: true,
        canEdit: false,
        canDelete: false,
        isDeleted: false,
      },
    ] as any);

    const app = express();
    app.use((req: any, _res, next) => {
      if (req.headers['x-test-jwt-role']) {
        req.verifiedUser = {
          userId: 'u-jwt',
          role: req.headers['x-test-jwt-role'],
          userType: 'Office',
          missing: [],
        };
      }
      req.rbac = {
        role: req.headers['x-user-role'] ?? null,
        userType: 'Office',
        source: 'forwarded',
      };
      req.user = { role: 'Sail Admin' };
      next();
    });
    app.use('/technical/api', accessControlRoutes);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const selectedResponse = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=${selectedRoleRuid}`,
        { headers: { 'x-test-jwt-role': 'Sail Admin', 'x-user-role': 'Vessel User' } },
      );
      const selectedBody = await selectedResponse.json();
      expect(selectedResponse.status).toBe(200);
      expect(selectedBody.scope).toBe('technical');
      const selectedPms = selectedBody.modules.menus.find((m: any) => m.menuName === 'pms');
      expect(selectedPms.children.find((m: any) => m.menuName === 'pms-dashboard'))
        .toMatchObject({ view: 1, create: 1, edit: 0, delete: 0 });
      expect(mockStorage.getRoleMenuPermissions).toHaveBeenCalledWith(selectedRoleRuid);
      expect(mockStorage.getRoleByName).not.toHaveBeenCalled();

      const superAdminResponse = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=${selectedRoleRuid}`,
        { headers: { 'x-user-role': 'Super Admin' } },
      );
      expect(superAdminResponse.status).toBe(200);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('allows role overrides without an authenticated or administrator identity', async () => {
    mockStorage.getActiveMenuItems.mockResolvedValue(SAMPLE_MENUS as any);
    mockStorage.getActiveRoles.mockResolvedValue([
      {
        ruid: selectedRoleRuid,
        assignedRole: 'Selected Role',
        isActive: true,
        isDeleted: false,
      },
    ] as any);
    mockStorage.getRoleMenuPermissions.mockResolvedValue([
      {
        id: 2,
        roleRuid: selectedRoleRuid,
        menuMuid: 'm-pms-dash',
        canView: true,
        canCreate: false,
        canEdit: false,
        canDelete: false,
        isDeleted: false,
      },
    ] as any);
    const app = express();
    app.use('/technical/api', accessControlRoutes);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const response = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=${selectedRoleRuid}`,
      );
      const payload = await response.json();
      expect(response.status).toBe(200);
      const pms = payload.modules.menus.find((m: any) => m.menuName === 'pms');
      expect(pms.children.find((m: any) => m.menuName === 'pms-dashboard').view).toBe(1);
      expect(mockStorage.getActiveRoles).toHaveBeenCalledOnce();
      expect(mockStorage.getRoleMenuPermissions).toHaveBeenCalledWith(selectedRoleRuid);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('rejects malformed, repeated, unknown, inactive, or deleted role UUIDs', async () => {
    mockStorage.getActiveRoles.mockResolvedValue([
      {
        ruid: selectedRoleRuid,
        assignedRole: 'Inactive Role',
        isActive: false,
        isDeleted: false,
      },
      {
        ruid: '3571c394-1a8a-45e2-b3ec-8b75d55ef110',
        assignedRole: 'Deleted Role',
        isActive: true,
        isDeleted: true,
      },
    ] as any);
    const app = express();
    app.use((req: any, _res, next) => {
      req.rbac = { role: 'Sail Admin', userType: 'Office', source: 'forwarded' };
      next();
    });
    app.use('/technical/api', accessControlRoutes);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const invalid = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=not-a-uuid`,
      );
      expect(invalid.status).toBe(400);
      expect((await invalid.json()).message).toContain('valid UUID');

      const repeated = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=${selectedRoleRuid}&roleRuid=${selectedRoleRuid}`,
      );
      expect(repeated.status).toBe(400);
      expect(mockStorage.getActiveRoles).not.toHaveBeenCalled();

      const unavailable = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=${selectedRoleRuid}`,
      );
      expect(unavailable.status).toBe(404);

      const unknown = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=ac99593e-2727-4e81-8314-246f55721115`,
      );
      expect(unknown.status).toBe(404);

      const deleted = await fetch(
        `${baseUrl}/technical/api/access-control/my-menus?roleRuid=3571c394-1a8a-45e2-b3ec-8b75d55ef110`,
      );
      expect(deleted.status).toBe(404);
      expect(mockStorage.getRoleMenuPermissions).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});

import express from 'express';
import type { Server } from 'node:http';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFECT_SECTIONS, DEFECT_SECTION_FIELDS } from '@shared/defectAttachments';

// Real production routes, normal identity middleware, multipart parsing, disk,
// actor, staging, commit and content handling. Business records/DB and scanner
// are controlled boundaries; real PostgreSQL atomicity is tested separately.
const fake = vi.hoisted(() => ({
  root: `/tmp/defect-http-${process.pid}`, rows: new Map<string, any>(), intents: [] as any[],
  current: undefined as any, create: vi.fn(), update: vi.fn(), mapped: vi.fn(), query: vi.fn(),
}));
vi.mock('../../../db', () => ({ getDb: async () => ({
  transaction: async (run: any) => {
    const rows = new Map(fake.rows), count = fake.intents.length;
    try {
      return await run({
        execute: async () => ({ rows: [] }),
        select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([]), {
          for: async () => fake.current ? [fake.current] : [],
        }) }) }),
        insert: (table: any) => ({ values: async (value: any) => { fake.intents.push({ table, value }); } }),
      });
    } catch (error) { fake.rows = rows; fake.intents.splice(count); throw error; }
  },
}) }));
vi.mock('../../assistant-api/masterUserRepository', () => ({ findMasterUserById: fake.mapped }));
vi.mock('../repositories/defectsRepository', () => ({
  getDefect: async (id: string) => fake.rows.get(id),
}));
vi.mock('../services/defectsService', () => ({
  createDefect: (...args: any[]) => fake.create(...args),
  updateDefect: (...args: any[]) => fake.update(...args),
  getDefect: async (id: string) => fake.rows.get(id),
}));
vi.mock('../services/defectsApprovalHooks', () => ({ assertDefectCloseoutAllowed: async () => {} }));
vi.mock('../../sync/syncRole', () => ({
  isShipInstance: async () => true, getEffectiveInstanceId: async () => 'SHIP-TEST',
}));
vi.mock('../../../services/fileScanService', async original => ({
  ...await original<any>(),
  assertCleanUserUpload: async () => ({ result: 'skipped', scanRef: 'fixture', durationMs: 0 }),
}));
vi.mock('../services/defectFileStorage', async original => {
  const actual = await original<any>();
  return { ...actual, defectFileStore: new actual.DefectFileStore(fake.root) };
});
vi.mock('../../sync/defectFileProtocol', () => ({
  readDefectTransferBytes: async (file: any) => {
    const { defectFileStore } = await import('../services/defectFileStorage');
    return defectFileStore.read(file.fileKey, file.backend);
  },
}));
import routes from '../routes';
import { mockAuthMiddleware } from '../../../middleware/auth';
import { withDefectFileSave } from '../services/defectFileCommit';
import { defectFileCommitContext } from '../services/defectFileContext';

const vessel = randomUUID(), session = randomUUID(), user = randomUUID();
const bytes = Buffer.from('%PDF-1.7\nhttp-fixture');
const clientFetch = globalThis.fetch;
let server: Server, base: string;
const headers = {
  'x-user-id': user, 'x-user-name': 'Synthetic', 'x-user-role': 'Sail Admin',
  'x-user-type': 'Office', 'x-rank': 'Master',
};
async function saveRow(body: any, existing?: any) {
  const context = defectFileCommitContext.getStore();
  const row = {
    ...existing, ...body, id: existing?.id ?? context?.duuid ?? randomUUID(),
    duuid: existing?.duuid ?? context?.duuid, updatedAt: new Date().toISOString(),
  };
  // Model normal field logs in the SAME transaction context.
  if (context) fake.intents.push({ fieldLog: true, rowUuid: row.duuid });
  fake.rows.set(row.id, row);
  return row;
}
beforeAll(async () => {
  const app = express();
  app.use(express.json(), mockAuthMiddleware);
  app.use((req, _res, next) => {
    // Sanitized reproduction: verified token has a different numeric identity.
    (req as any).verifiedUser = { userId: '364', role: 'Sail Admin', userType: 'Office' };
    next();
  });
  app.use('/technical/api', routes);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${(server.address() as any).port}/technical/api`;
});
beforeEach(async () => {
  fake.rows.clear(); fake.intents = []; fake.current = undefined; fake.mapped.mockClear();
  fake.mapped.mockRejectedValue(new Error('Attachment mapping lookup must not run'));
  await fs.rm(fake.root, { recursive: true, force: true });
  fake.create.mockImplementation(async (body, _actor, fileActor) =>
    withDefectFileSave(body, null, fileActor, normalized => saveRow(normalized), async () => {}));
  fake.update.mockImplementation(async (id, body, _actor, fileActor) => {
    const current = fake.rows.get(id); fake.current = current;
    const defect = await withDefectFileSave(body, current, fileActor, normalized => saveRow(normalized, current), async () => {});
    return { defect, approvalSubmissions: [] };
  });
});
afterAll(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  await fs.rm(fake.root, { recursive: true, force: true });
});
async function json(method: string, path: string, data: any) {
  return clientFetch(base + path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

describe.each([false, true])('Defect HTTP attachment lifecycle with is_coc=%s', is_coc => {
  it.each(DEFECT_SECTIONS)('%s stages, previews, saves, reloads and downloads without mapping/readiness', async section => {
    const field = DEFECT_SECTION_FIELDS[section];
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'application/pdf' }), 'proof.pdf');
    form.append('vesselUuid', vessel); form.append('sessionId', session);
    const upload = await clientFetch(`${base}/defects/file-staging/${section}`, { method: 'POST', headers, body: form });
    expect(upload.status).toBe(201);
    const descriptor = await upload.json();
    expect(descriptor).toMatchObject({ storageVersion: 1, backend: 'local', uploadedByUuid: user });
    expect(descriptor).not.toHaveProperty('data');
    const preview = await clientFetch(`${base}/defects/file-staging/${descriptor.stagedRef}?sessionId=${session}&backend=local`, { headers });
    expect(preview.status).toBe(200);
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(bytes);
    const response = await json('POST', '/defects', {
      vesselId: vessel, isCoc: is_coc, [field]: [descriptor], attachmentCommit: { sessionId: session },
    });
    expect(response.status).toBe(201);
    const saved = await response.json();
    expect(saved[field][0]).not.toHaveProperty('stagedRef');
    const reload = await clientFetch(`${base}/defects/${saved.id}`, { headers });
    expect((await reload.json())[field]).toEqual(saved[field]);
    const download = await clientFetch(`${base}/defects/${saved.id}/files/${section}/${descriptor.id}`, { headers });
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
    // Remove the last file with a session/version even though the new list is empty.
    const removalBody = {
      [field]: [], attachmentCommit: { sessionId: session, expectedUpdatedAt: saved.updatedAt },
    };
    if (section === 'part-a') {
      const locked = await json('PATCH', `/defects/${saved.id}`, removalBody);
      expect(locked.status).toBe(409);
      // Fixture representing a normal Part A unlock; the production lock
      // check must remain effective until the unlock exists.
      fake.rows.get(saved.id).auditTrail = [{ action: 'part-a-unlocked', userId: user }];
    }
    const removal = await json('PATCH', `/defects/${saved.id}`, removalBody);
    expect(removal.status).toBe(200);
    expect((await removal.json())[field]).toEqual([]);
    expect(fake.mapped).not.toHaveBeenCalled();
    expect(fake.intents.some(i => i.fieldLog)).toBe(true);
    const gone = await clientFetch(`${base}/defects/file-readiness?vesselUuid=${vessel}`, { headers });
    expect(gone.status).toBe(404);
  });
});

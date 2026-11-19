import { vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { transformSync } from 'esbuild';
import React from 'react';
import * as uploadScanFeedback from '@/lib/uploadScanFeedback';
import type { AttachmentDependencies, OperationalRow, AttachmentTransaction } from '../../services/attachmentService';
import type { AttachmentKind, CertSurveyAttachment } from '../../../../../shared/certSurveyAttachments';
import type { UploadReceipt, UploadOrigin } from '../../services/attachmentStorage';

export const vessel = '11111111-1111-4111-8111-111111111111';
export const existingUuid = '22222222-2222-4222-8222-222222222222';
export const legacy = { id: 'legacy', name: 'old.pdf', type: 'application/pdf', size: 3,
  uploadedAt: '2026-01-01', data: 'data:application/pdf;base64,b2xk' };
export const pdf = { buffer: Buffer.from('%PDF-1.4 fixture'), originalname: 'proof.pdf', mimetype: 'application/pdf' };
export function attachmentFakes(kind: AttachmentKind = 'certificate', existing = true) {
  let counter = 10;
  const identity = { kind, vesselId: vessel, masterId: 'master' };
  const origin: UploadOrigin = { tenant: 'fixture-tenant', instanceId: 'SHIP-FIXTURE' };
  const state = {
    row: (existing ? { vesselId: vessel, masterId: 'master', vesselName: 'Fixture',
      [kind === 'certificate' ? 'vcduuid' : 'vsduuid']: existingUuid, attachments: [structuredClone(legacy)] } : undefined) as OperationalRow | undefined,
    files: new Map<string, Buffer>(), receipts: new Map<string, UploadReceipt>(),
    queued: [] as any[], logged: [] as any[], referenced: new Set<string>(), locks: [] as string[],
  };
  let tail = Promise.resolve();
  const store: AttachmentDependencies['store'] = {
    read: vi.fn(async (_kind, key) => {
      const bytes = state.files.get(key);
      if (!bytes) throw Object.assign(new Error('Missing fixture'), { code: 'ENOENT' });
      return bytes;
    }),
    write: vi.fn(async (_kind, key, bytes) => { state.files.set(key, Buffer.from(bytes)); }),
    remove: vi.fn(async (_kind, key) => { state.files.delete(key); }),
    receipt: vi.fn(async (owner, token) => {
      const receipt = state.receipts.get(token);
      if (!receipt || receipt.tenant !== owner.tenant || receipt.instanceId !== owner.instanceId) throw new Error('Receipt missing');
      return structuredClone(receipt);
    }),
    putReceipt: vi.fn(async receipt => { state.receipts.set(receipt.token, structuredClone(receipt)); }),
    markCommitted: vi.fn(async (_owner, token) => { state.receipts.get(token)!.committed = true; }),
    receiptTokens: vi.fn(async owner => Array.from(state.receipts.values())
      .filter(receipt => receipt.tenant === owner.tenant && receipt.instanceId === owner.instanceId).map(receipt => receipt.token)),
    removeReceipt: vi.fn(async (_owner, token) => { state.receipts.delete(token); }),
  };
  const deps: AttachmentDependencies = {
    store, origin: vi.fn(async () => ({ ...origin })),
    scan: vi.fn(async () => ({ result: 'clean' as const, scanRef: 'scn_fixture', durationMs: 0 })),
    now: () => Date.UTC(2026, 10, 9),
    uuid: () => `33333333-3333-4333-8333-${String(counter++).padStart(12, '0')}`,
    record: vi.fn(async () => ({ row: structuredClone(state.row), vesselName: 'Fixture' })),
    pending: vi.fn(async (_identity, key) => state.queued.some(entry => entry.file.fileKey === key &&
      ['pending', 'in_progress'].includes(entry.status))),
    transaction: vi.fn(async (_identity, work) => {
      const run = tail.then(async () => {
        const before = structuredClone({ row: state.row, queued: state.queued, logged: state.logged });
        const tx: AttachmentTransaction = {
          row: async () => structuredClone(state.row),
          lockReceipt: vi.fn(async token => { state.locks.push(token); }),
          save: vi.fn(async (values, uuid, old) => {
            if (!old && state.row) throw Object.assign(new Error('First row conflict'), { statusCode: 409 });
            state.row = { ...old, ...values, [kind === 'certificate' ? 'vcduuid' : 'vsduuid']: uuid };
            return structuredClone(state.row!);
          }),
          queue: vi.fn(async (file, uuid, owner) => { state.queued.push({ file, uuid, origin: owner, status: 'pending' }); }),
          log: vi.fn(async (old, row) => { state.logged.push({ old, row }); }),
          referenced: vi.fn(async key => state.referenced.has(key) ||
            (state.row?.attachments as CertSurveyAttachment[] | undefined)?.some(file => file.fileKey === key) === true ||
            state.queued.some(entry => entry.file.fileKey === key)),
        };
        try { return await work(tx); }
        catch (error) { Object.assign(state, before); throw error; }
      });
      tail = run.then(() => {}, () => {});
      return run;
    }),
  };
  return { identity, origin, deps, state, store };
}

/** Execute the actual dialog module with fake UI hooks; never import app startup or queryClient. */
export function dialogModule(fetch = vi.fn(() => { throw new Error('Unexpected fetch'); })) {
  const nativeRequire = createRequire(import.meta.url);
  const toast = vi.fn();
  const source = readFileSync('client/src/components/FileAttachmentDialog.tsx', 'utf8');
  const code = transformSync(source, { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code;
  const primitive = (tag: string) => ({ children, ...props }: any) => React.createElement(tag, props, children);
  const require = (name: string): any => {
    if (name === 'react') return { ...React, useRef: (value: any) => ({ current: value }),
      useEffect: () => {}, useState: (value: any) => [value, vi.fn()] };
    if (name === '@/hooks/use-toast') return { useToast: () => ({ toast }) };
    if (name === '@/hooks/useSyncInstanceInfo') return { useSyncInstanceInfo: () => ({ isShip: false }) };
    if (name === '@/lib/uploadScanFeedback') return uploadScanFeedback;
    if (name === '@/components/ui/dialog') return Object.fromEntries(
      ['Dialog', 'DialogContent', 'DialogHeader', 'DialogTitle', 'DialogDescription', 'DialogFooter']
        .map(key => [key, primitive('section')]));
    if (name === '@/components/ui/button') return { Button: primitive('button') };
    return nativeRequire(name);
  };
  const module = { exports: {} as any };
  new Function('require', 'module', 'exports', 'fetch', code)(require, module, module.exports, fetch);
  return { ...module.exports, toast, fetch };
}
export function elements(tree: any): any[] {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(elements)];
}

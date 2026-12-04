/**
 * Mounted browser regression tests for defect form UUID compatibility.
 * Run: node scripts/verify-defect-offline-uuid.mjs
 * Bundles the actual forms; fixture authentication/data only. Every API request
 * is intercepted. Nothing reaches an application server or database.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const root = process.cwd();
const out = path.join(root, 'generated-artifacts/defect-offline-uuid');
await fs.mkdir(out, { recursive: true });
const wizardPath = 'client/src/pages/defects/DefectFormWizard.tsx';
const source = await fs.readFile(wizardPath, 'utf8');
const sessionDeclaration = 'const [attachmentSessionId] = useState(() => uuidv4());';
const reproduceOriginal = process.argv.includes('--reproduce-original');
assert.ok(source.includes(sessionDeclaration), 'Keep the UUID in lazy per-form React state');
assert.doesNotMatch(source, /=>\s*crypto\.randomUUID\s*\(/);
const technical = await fs.readFile('client/src/pages/TechnicalModule.tsx', 'utf8');
assert.match(technical, /selectedMenuItem === "defect-log"[\s\S]{0,70}<DefectsLogWithTabs/);
assert.match(technical, /selectedMenuItem === "coc"[\s\S]{0,70}<DefectsCoC/);
const routes = await fs.readFile('client/src/App.tsx', 'utf8');
for (const route of ['new', 'edit/:id', 'view/:id', 'close/:id']) {
  assert.ok(routes.includes(`/defects/${route}`));
}
for (const binding of [
  'sessionId: attachmentSessionId',
  'attachmentSessionId, defectFileHeaders',
  'sessionId={attachmentSessionId}',
]) assert.ok(source.includes(binding), `Preserve existing session consumer: ${binding}`);

await build({
  entryPoints: ['tests/defects/offline-uuid-harness.tsx'],
  outfile: path.join(out, 'harness.js'),
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
  loader: { '.png': 'dataurl', '.jpg': 'dataurl', '.csv': 'text' },
  define: {
    'process.env.NODE_ENV': '"development"',
    'import.meta.hot': 'undefined',
    'import.meta.env': JSON.stringify({ DEV: true, VITE_APP_ENV: 'test' }),
  },
  plugins: [{
    name: 'isolated-defect-uuid-fixtures',
    setup(b) {
      const mocks = {
        '@/contexts/AuthContext': `export const useAuth = () => ({currentUser: {
          id: 1, userUuid: '00000000-0000-4000-8000-000000000002',
          fullName: 'Fixture Master', rank: 'Master', userType: 'Office',
          role: 'Technical Superintendent', vesselId: '00000000-0000-4000-8000-000000000001'
        }});`,
        '@/contexts/PermissionsContext': `export const usePermissions = () => ({
          canEdit: () => true, canView: () => true, canCreate: () => true, canDelete: () => true
        });`,
        '@/contexts/UIRoleContext': `export const useUIRole = () => ({
          uiRole: 'Tech_Superintendent', isTechSuperintendent: true, isSailAdmin: false
        });`,
        '@/hooks/use-toast': `export const useToast = () => ({toast: (value) => {
          window.fixtureEvents.push(value); return {dismiss() {}};
        }});`,
        '@/lib/authToken': `export const getAccessToken = () => null;
          export const peekAccessToken = getAccessToken;`,
      };
      b.onResolve({ filter: /authToken$/ }, () => ({ path: '@/lib/authToken', namespace: 'fixture' }));
      b.onResolve({ filter: /^@\// }, args =>
        mocks[args.path] ? { path: args.path, namespace: 'fixture' } : undefined);
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, args =>
        ({ contents: mocks[args.path], loader: 'tsx', resolveDir: root }));
      // Observe the actual per-instance state and form, without changing production code.
      b.onLoad({ filter: /DefectFormWizard\.tsx$/ }, async () => ({
        contents: source.replace(sessionDeclaration, `${reproduceOriginal
          ? sessionDeclaration.replace('uuidv4()', 'crypto.randomUUID()')
          : sessionDeclaration}
          window.fixtureSessionId = attachmentSessionId;
          window.fixturePreparePdf = prepareDefectPdfAttachments;`).replace(
          'const form = useForm', 'const form = window.fixtureForm = useForm'),
        loader: 'tsx', resolveDir: path.join(root, 'client/src/pages/defects'),
      }));
    },
  }],
});

const fixture = {
  id: 'OFFLINE-UUID-FIXTURE', duuid: '00000000-0000-4000-8000-000000000003',
  vesselId: '00000000-0000-4000-8000-000000000001', vesselName: 'Fixture Vessel',
  description: 'Offline UUID regression fixture', descriptionText: 'Offline UUID regression fixture',
  issueDate: '2026-11-01', targetCloseDate: '2026-12-31', status: 'Open',
  category: 'Defect', is_coc: true, critical: false, confirmCompleted: false,
  componentHardwareLevel3: 'Fixture pump', componentId: 'fixture-component',
  attachments: [], partAAttachments: [], partCAttachments: [],
};
const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
  const bundle = req.url === '/harness.js';
  res.setHeader('Content-Type', bundle ? 'text/javascript' : 'text/html');
  res.end(bundle ? await fs.readFile(path.join(out, 'harness.js')) :
    '<!doctype html><html><body><div id="root"></div><script src="/harness.js"></script></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/repl/tools/bin/chromium',
  args: ['--no-sandbox'],
});
const results = [];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stagedFile = {
  storageVersion: 1, id: '00000000-0000-4000-8000-000000000004',
  stagedRef: 'fixture-receipt', name: 'fixture.pdf', size: 15, type: 'application/pdf',
  backend: 'local', sha256: 'a'.repeat(64), uploadedByUuid: fixture.duuid,
  uploadedAt: '2026-11-01T00:00:00Z',
  fileKey: `${fixture.vesselId}/${fixture.duuid}/part-a/00000000-0000-4000-8000-000000000004.pdf`,
};

async function open(screen, mode, offline) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addInitScript(({ fixture, offline }) => {
    window.fixtureDefect = fixture;
    if (offline) Object.defineProperty(Crypto.prototype, 'randomUUID', {
      configurable: true, value: undefined,
    });
  }, { fixture, offline });
  const errors = [];
  const writes = [];
  const reads = [];
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin && ['/', '/harness.js'].includes(url.pathname)) return route.continue();
    if (!url.pathname.startsWith('/technical/api/') && !url.pathname.startsWith('/api/')) {
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      throw new Error(`Unexpected fixture request: ${req.method()} ${url.pathname}`);
    }
    if (req.method() !== 'GET') {
      writes.push({ method: req.method(), path: url.pathname, body: req.postData() });
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify(url.pathname.includes('/file-staging/') ? stagedFile : fixture) });
    }
    reads.push(url.pathname + url.search);
    if (url.pathname.includes('/file-staging/fixture-receipt')) {
      return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\nfixture' });
    }
    let data = [];
    if (url.pathname.includes('vessels')) data = [{
      id: fixture.vesselId, vuuid: fixture.vesselId, vessel: 'Fixture Vessel', name: 'Fixture Vessel',
    }];
    else if (url.pathname.endsWith('/sync/instance-info')) data = {
      isShip: true, isShore: false, instanceId: 'SHIP-FIXTURE', instanceType: 'ship',
    };
    else if (url.pathname.endsWith('/file-readiness')) data = {
      c1LocalUpload: true, c1Upload: true, externalStorage: true,
    };
    else if (url.pathname.endsWith('/log-page')) data = {
      items: [fixture], total: 1, page: 1, pageSize: 25, totalPages: 1,
    };
    else if (url.pathname === '/technical/api/defects') data = [fixture];
    else if (url.pathname === `/technical/api/defects/${fixture.id}`) data = fixture;
    else if (url.pathname.includes('approval-process')) data = { history: [], chain: null };
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/?screen=${screen}&mode=${mode}`);
  return { context, page, writes, reads, errors };
}

try {
  if (reproduceOriginal) {
    const { context, page, errors, writes } = await open('log', 'new', true);
    try {
      const crashed = page.waitForEvent('pageerror', {
        predicate: error => /crypto.randomUUID is not a function/.test(error.message),
      });
      await page.getByTestId('button-new-defect').click();
      await crashed;
      assert.ok(errors.some(error => /crypto.randomUUID is not a function/.test(error)));
      assert.equal(await page.evaluate(() => window.fixtureSessionId), undefined);
      assert.deepEqual(writes, []);
      results.push('Original UUID call reproduces the exact New Defect crash from the active Log');
      console.log('PASS', results.at(-1));
    } finally { await context.close(); }
  }
  for (const offline of reproduceOriginal ? [] : [true, false]) {
    for (const screen of ['log', 'coc']) {
      const { context, page, writes, errors } = await open(screen, 'new', offline);
      try {
        await page.getByTestId(screen === 'log' ? 'button-new-defect' : 'button-new-coc-defect').click();
        await page.getByTestId('input-date-observed').waitFor();
        const id = await page.evaluate(() => window.fixtureSessionId);
        assert.match(id, uuidPattern);
        assert.equal(await page.evaluate(() => typeof crypto.getRandomValues), 'function');
        assert.equal(await page.evaluate(() => typeof crypto.randomUUID), offline ? 'undefined' : 'function');
        await page.getByTestId('input-date-observed').fill('2026-11-02');
        assert.equal(await page.evaluate(() => window.fixtureSessionId), id, 'Session stable after rerender');
        await page.getByTestId('button-close').click();
        await page.getByTestId(screen === 'log' ? 'button-new-defect' : 'button-new-coc-defect').click();
        await page.getByTestId('input-date-observed').waitFor();
        const next = await page.evaluate(() => window.fixtureSessionId);
        assert.match(next, uuidPattern);
        assert.notEqual(next, id, 'Fresh mounted wizard uses a new session');
        await page.getByTestId('button-close').click();
        // Use the actual row actions, not a mocked router or surrogate component.
        for (const action of ['edit', 'view']) {
          const testId = `button-${action}-${screen === 'coc' ? 'coc-' : ''}${fixture.id}`;
          await page.getByTestId(testId).click();
          await page.getByTestId('text-report-id').waitFor();
          assert.match(await page.evaluate(() => window.fixtureSessionId), uuidPattern);
          assert.equal(await page.getByTestId('button-save').count(), action === 'edit' ? 1 : 0);
          await page.getByTestId('button-close').click();
        }
        assert.deepEqual(writes, [], 'Opening and editing fields must not write');
        assert.deepEqual(errors, [], 'No uncaught browser errors');
        results.push(`${offline ? 'offline' : 'online'} ${screen} new/edit/view, rerender and remount`);
        console.log('PASS', results.at(-1));
      } finally { await context.close(); }
    }
    {
      const { context, page, writes, reads, errors } = await open('standalone', 'new', offline);
      try {
        await page.getByTestId('input-date-observed').waitFor();
        await page.evaluate(fixture => {
          for (const field of ['vesselId', 'issueDate', 'description', 'componentId']) {
            window.fixtureForm.setValue(field, fixture[field]);
          }
        }, fixture);
        const sessionId = await page.evaluate(() => window.fixtureSessionId);
        await page.getByTestId('button-part-a-attachments').click();
        await page.getByLabel('Choose defect photos and attachments', { exact: true }).setInputFiles({
          name: 'fixture.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nfixture'),
        });
        await page.waitForFunction(() =>
          window.fixtureEvents.some(event => event.title === 'Upload successful'));
        assert.equal(writes.length, 1);
        assert.equal(writes[0].path, '/technical/api/defects/file-staging/part-a');
        assert.ok(writes[0].body.includes(sessionId), 'Multipart staging retains the form session');
        await page.keyboard.press('Escape');
        const pdf = await page.evaluate(async ({ file, sessionId }) =>
          window.fixturePreparePdf([{ section: 'part-a', files: [file] }], undefined, sessionId, {}),
        { file: stagedFile, sessionId });
        assert.deepEqual(pdf.fileNotes, ['PART-A — fixture.pdf']);
        assert.ok(reads.some(url => url.includes(`sessionId=${sessionId}`)),
          'PDF staged-file fetch retains the same session');
        const saved = page.waitForResponse(response =>
          response.url().endsWith('/technical/api/defects') && response.request().method() === 'POST');
        await page.getByTestId('button-save').click();
        await saved;
        const save = writes.find(write => write.path === '/technical/api/defects');
        assert.ok(save, 'The existing defect save is called');
        const payload = JSON.parse(save.body);
        assert.equal(payload.attachmentCommit.sessionId, sessionId);
        assert.equal(payload.partAAttachments[0].stagedRef, stagedFile.stagedRef);
        assert.equal(await page.evaluate(() => window.fixtureSessionId), sessionId);
        assert.deepEqual(errors, []);
        results.push(`${offline ? 'offline' : 'online'} staged upload, PDF fetch and save use the same session`);
        console.log('PASS', results.at(-1));
      } finally { await context.close(); }
    }
    for (const mode of ['new', 'edit', 'view', 'close']) {
      const { context, page, writes, errors } = await open('standalone', mode, offline);
      try {
        await page.waitForFunction(() => !!window.fixtureSessionId);
        assert.match(await page.evaluate(() => window.fixtureSessionId), uuidPattern);
        assert.deepEqual(errors, []);
        assert.deepEqual(writes, []);
        results.push(`${offline ? 'offline' : 'online'} standalone ${mode}`);
        console.log('PASS', results.at(-1));
      } finally { await context.close(); }
    }
  }
  await fs.writeFile(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`PASS ${results.length} mounted browser cases; no API requests forwarded or database writes`);
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}

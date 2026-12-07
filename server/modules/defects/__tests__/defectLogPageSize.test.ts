import { expect, it } from 'vitest';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import * as XLSX from 'xlsx';
import fs from 'node:fs/promises';

// Isolated component regression, NOT a signed-in application test. The actual
// screen, hook, grid, controls, modal reader, cache and exporters run in Chromium.
// Identity/reference providers, identity transport and the form body are doubles.
// No app server, auth configuration, real profile or application record is used.
it('keeps page sizes, rows, loading, cache, exports and modal reads coherent in the real Defects Log component', async () => {
  const doubles: Record<string, string> = {
    '@/contexts/AuthContext': `export const useAuth = () => ({currentUser: null});`,
    '@/contexts/UIRoleContext': `export const useUIRole = () => ({isSailAdmin: true});`,
    '@/hooks/useVessels': `const data = [{id:'a',name:'Alpha'},{id:'b',name:'Beta'}]; export const useVessels = () => ({data});`,
    './DefectFormWizard': `import React from 'react'; export default function Form(props) {
      return <div data-testid="fixture-form"><pre>{JSON.stringify(props.defect)}</pre><button onClick={props.onBack}>Close fixture</button></div>;
    }`,
    './LinkDefectsModal': `export default () => null;`,
    './activeRank': `export const installRankFetchInterceptor = () => {}; export const isApiUrl = () => true;`,
    './authToken': `export const getAccessToken = () => null;`,
  };
  const bundle = await build({
    stdin: { contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {QueryClientProvider} from '@tanstack/react-query';
      import {queryClient} from './client/src/lib/queryClient';
      import Screen from './client/src/pages/defects/DefectsLogWithTabs';
      queryClient.setDefaultOptions({queries:{retry:false, staleTime:120000, refetchOnWindowFocus:false},mutations:{retry:false}});
      const root = createRoot(document.getElementById('root'));
      window.defectsFixture = {queryClient, mount:()=>root.render(<QueryClientProvider client={queryClient}><Screen/></QueryClientProvider>),
        reset:()=>{root.render(null);queryClient.clear();}};
      window.defectsFixture.mount();`,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env': '{}' },
    alias: { '@': `${process.cwd()}/client/src`, '@shared': `${process.cwd()}/shared` },
    plugins: [{
      name: 'isolated-defect-providers',
      setup(plugin) {
        plugin.onResolve({ filter: /AuthContext|UIRoleContext|useVessels|DefectFormWizard|LinkDefectsModal|activeRank|authToken/ }, args =>
          doubles[args.path] ? { path: args.path, namespace: 'fixture' } : undefined);
        plugin.onLoad({ filter: /.*/, namespace: 'fixture' }, args =>
          ({ contents: doubles[args.path], loader: 'tsx', resolveDir: process.cwd() }));
      },
    }],
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css'))?.text || '';
  const browser = await chromium.launch({ executablePath: '/repl/tools/bin/chromium', args: ['--no-sandbox'], headless: true });
  const page = await browser.newPage({ viewport: { width: 1800, height: 1200 } });
  const rows = Array.from({ length: 159 }, (_, i) => ({
    id: `SIZE-${String(i + 1).padStart(4, '0')}`, duuid: `size-${i}`, vesselId: 'a', vesselName: 'Alpha',
    issueDate: '2026-10-29', category: 'Defect', description: 'Pump', status: 'Open',
    targetCloseDate: '2027-12-01', priority: i % 2 ? 'High' : 'Medium', actions: [], linkedDefects: [],
  }));
  const requests: { page: number; size: number; search: string; vessel: string; exporting: boolean }[] = [];
  const detailReads: string[] = [];
  const writes: string[] = [];
  const browserErrors: string[] = [];
  page.on('pageerror', e => browserErrors.push(e.message));
  let failure: number | 'network' | undefined;
  let delay = 0;
  let holdInitialRead = true;
  let visibleTotal = 159;
  const waiters: (() => void)[] = [];
  await page.route('https://defects-unit.test/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<html><head><style>${css}
      .flex{display:flex}.flex-col{flex-direction:column}.flex-1{flex:1 1 0%}.min-h-0{min-height:0}
      .h-full{height:100%}.invisible{visibility:hidden}.relative{position:relative}.absolute{position:absolute}
      .inset-0{inset:0}.pointer-events-none{pointer-events:none}.flex-shrink-0{flex-shrink:0}
      .items-center{align-items:center}.justify-center{justify-content:center}.justify-between{justify-content:space-between}
      button{margin:2px} [role="option"]{background:white;padding:6px}
      </style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>` });
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: js });
    if (url.pathname.endsWith('/log-page')) {
      const params = url.searchParams;
      const match = JSON.parse(params.get('match')!);
      const exporting = params.get('export') === 'true';
      const size = exporting ? 100 : Number(params.get('pageSize'));
      requests.push({ page: Number(params.get('page')), size, search: match.search || '', vessel: match.selectedVessel, exporting });
      if (exporting) expect(params.has('pageSize')).toBe(false);
      const fail = failure;
      if (holdInitialRead) await new Promise<void>(resolve => waiters.push(resolve));
      if (delay || match.search === 'slow') await new Promise<void>(resolve => {
        waiters.push(resolve);
        setTimeout(resolve, match.search === 'slow' ? 600 : delay);
      });
      if (fail === 'network') return route.abort('failed');
      if (fail) return route.fulfill({ status: fail, body: 'Private failure details' });
      const filtered = match.search === 'none' || match.search === 'slow' || match.selectedVessel === 'b'
        ? [] : match.search === 'one' ? rows.slice(0, 1) : rows.slice(0, visibleTotal);
      const totalPages = Math.max(1, Math.ceil(filtered.length / size));
      const current = Math.min(Number(params.get('page')), totalPages);
      return route.fulfill({ json: { items: exporting ? filtered : filtered.slice((current - 1) * size, current * size),
        total: filtered.length, page: current, pageSize: size, totalPages } });
    }
    if (/\/defects\/SIZE-/.test(url.pathname)) {
      const id = url.pathname.split('/').at(-1)!;
      if (route.request().method() === 'GET') {
        detailReads.push(id);
        return route.fulfill({ json: { ...rows.find(row => row.id === id), actions: [{ actionDescription: 'Detail-only action' }],
          partAAttachments: [{ name: 'detail-only.txt' }] } });
      }
      writes.push(route.request().method());
      if (route.request().method() === 'PATCH') Object.assign(rows.find(row => row.id === id)!, route.request().postDataJSON());
      if (route.request().method() === 'DELETE') visibleTotal = 100;
      return route.fulfill({ json: rows.find(row => row.id === id) });
    }
    if (route.request().method() !== 'GET') throw new Error('Unexpected fixture write');
    return route.fulfill({ json: [] });
  });
  const selector = page.getByTestId('select-defects-page-size');
  const range = page.getByTestId('text-defects-pagination-info');
  const info = page.getByTestId('text-defects-page-info');
  const next = page.getByTestId('button-defects-next-page');
  const search = page.getByPlaceholder('Search Defect');
  const chooseSize = async (size: number) => {
    await selector.click();
    expect(await page.getByRole('option').allTextContents()).toEqual(['10', '25', '50', '100']);
    await page.getByRole('option', { name: String(size), exact: true }).click();
    await page.waitForFunction(size => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes(`1-${size} of 159`), size);
  };
  try {
    await page.goto('https://defects-unit.test/');
    await range.waitFor();
    expect(await range.textContent()).toBe('Loading defects...');
    expect(await selector.isDisabled()).toBe(true);
    expect(await selector.isVisible()).toBe(true);
    holdInitialRead = false;
    waiters.shift()?.();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-10 of 159'));
    expect(requests[0]).toMatchObject({ page: 1, size: 10, exporting: false });
    for (const size of [10, 25, 50, 100]) {
      if (size !== 10) await chooseSize(size);
      expect(await info.textContent()).toContain(`Page 1 of ${Math.ceil(159 / size)}`);
      // Every change starts on page 1, even after a prior later-page selection.
      expect(requests.filter(r => !r.exporting && r.size === size)[0].page).toBe(1);
      await next.click();
      await page.waitForFunction(size => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes(`${size + 1}-${Math.min(size * 2, 159)} of 159`), size);
      // Exports always read all matching rows, even from page 2 at every size.
      for (const format of ['CSV', 'Excel', 'PDF']) {
        const downloaded = page.waitForEvent('download');
        if (format === 'PDF') await page.getByTestId('button-export-defects-log').click();
        else await page.getByRole('button', { name: `Export ${format}`, exact: true }).click();
        const download = await downloaded;
        if (format === 'PDF') {
          const text = (await fs.readFile((await download.path())!)).toString('latin1');
          expect(text).toContain('Total: 159 defects');
          expect(text.match(/SIZE-\d{4}/g)).toHaveLength(159);
        } else {
          const book = XLSX.readFile((await download.path())!);
          expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])).toHaveLength(159);
        }
      }
    }
    // A delayed page/size transition hides old rows, labels and row interactions.
    await page.evaluate(() => (window as any).defectsFixture.queryClient.removeQueries({
      predicate: (query: any) => query.queryKey[1] === 'log-page' && query.queryKey[3] === 25,
    }));
    delay = 400;
    await selector.click();
    await page.getByRole('option', { name: '25', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent === 'Loading defects...');
    expect(await selector.isDisabled()).toBe(true);
    expect(await next.isDisabled()).toBe(true);
    expect(await page.getByTestId('button-view-SIZE-0101').isVisible()).toBe(false);
    expect(await info.textContent()).toBe('Loading...');
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-25 of 159'));
    delay = 0;
    // Cached refresh shows a matching range, not placeholder labels; invalidation
    // keeps the selected size and works with the existing broad defects prefix.
    delay = 350;
    await page.evaluate(() => { void (window as any).defectsFixture.queryClient.invalidateQueries({ queryKey: ['defects'] }); });
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('Refreshing...'));
    expect(await range.textContent()).toContain('1-25 of 159');
    expect(await selector.isDisabled()).toBe(true);
    await page.waitForFunction(() => !document.querySelector('[data-testid="select-defects-page-size"]')?.hasAttribute('disabled'));
    delay = 0;

    // Existing column filter/sort stays with the grid through size/page changes.
    const header = page.locator('.ag-header-cell[col-id="priority"]');
    await header.hover();
    await header.locator('.ag-header-cell-filter-button').click();
    await page.locator('.ag-popup').getByRole('checkbox', { name: 'High', exact: true }).uncheck();
    await page.keyboard.press('Escape');
    await page.locator('.ag-header-cell[col-id="id"] .ag-header-cell-text').click();
    await chooseSize(50);
    expect(await page.locator('.ag-header-cell[col-id="priority"].ag-header-cell-filtered').count()).toBe(1);
    expect(await page.locator('.ag-header-cell[col-id="id"]').getAttribute('aria-sort')).not.toBe('none');
    await page.getByRole('button', { name: 'Clear Filters', exact: true }).click();
    // One-page, empty and failure are distinct; selector never disappears.
    for (const term of ['one', 'none']) {
      await search.fill(term);
      await page.waitForFunction(term => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent === (term === 'one' ? 'Showing 1-1 of 1' : 'Rows: 0'), term);
      expect(await selector.isVisible()).toBe(true);
      expect(await selector.textContent()).toContain('50');
    }
    for (const failureMode of [500, 'network'] as const) {
      failure = failureMode;
      await search.fill(`failure-${failureMode}`);
      await page.getByRole('alert').waitFor();
      expect(await range.textContent()).toBe('Unable to load defects');
      expect(await page.locator('.ag-row .ag-cell[col-id="id"]').count()).toBe(0);
      failure = undefined;
      await page.getByRole('button', { name: 'Retry', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-50 of 159'));
      expect(requests.at(-1)).toMatchObject({ page: 1, size: 50, search: `failure-${failureMode}` });
    }
    // Search/Clear/vessel transitions retain size; obsolete slow responses do not win.
    await search.fill('slow');
    await search.fill('one');
    await page.waitForTimeout(700);
    expect(await range.textContent()).toBe('Showing 1-1 of 1');
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-50 of 159'));
    await page.getByTestId('select-vessel-log').click();
    await page.getByRole('option', { name: 'Beta', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent === 'Rows: 0');
    expect(requests.at(-1)).toMatchObject({ vessel: 'b', size: 50, page: 1 });
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-50 of 159'));

    await chooseSize(10);
    for (const mode of ['view', 'edit']) {
      const detailRead = page.waitForRequest(request => request.method() === 'GET' && request.url().endsWith('/technical/api/defects/SIZE-0001'));
      await page.getByTestId(`button-${mode}-SIZE-0001`).click();
      await detailRead;
      await page.getByTestId('fixture-form').getByText(/Detail-only action/).waitFor();
      expect(await page.getByTestId('fixture-form').textContent()).toContain('detail-only.txt');
      await page.getByRole('button', { name: 'Close fixture' }).click();
    }
    // The existing edit-close invalidation may also refresh its detail query.
    expect(detailReads.length).toBeGreaterThanOrEqual(2);
    expect(new Set(detailReads)).toEqual(new Set(['SIZE-0001']));
    // Mocked verification invalidation retains size; mocked last-page deletion clamps.
    await page.getByTestId('button-verified-SIZE-0001').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="select-defects-page-size"]')?.hasAttribute('disabled'));
    expect(requests.at(-1)).toMatchObject({ size: 10, page: 1 });
    await chooseSize(100);
    await next.click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('101-159 of 159'));
    const del = page.getByTestId('button-delete-SIZE-0101');
    const beforeDelete = requests.length;
    await del.focus();
    await del.press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-100 of 100'));
    expect(requests.slice(beforeDelete).filter(r => !r.exporting)).toEqual([
      { page: 2, size: 100, search: '', vessel: 'all', exporting: false },
    ]);
    expect(writes).toEqual(['PATCH', 'DELETE']);
    const cache = await page.evaluate(() => (window as any).defectsFixture.queryClient.getQueryCache().getAll()
      .filter((query: any) => query.queryKey[1] === 'log-page' && query.state.data)
      .map((query: any) => ({ size: query.queryKey[3], responseSize: query.state.data.pageSize, page: query.queryKey[4] })));
    expect(cache.every((entry: { size: number; responseSize: number }) => entry.size === entry.responseSize)).toBe(true);
    expect(cache.some((entry: { size: number; page: number }) => entry.size === 100 && entry.page === 1)).toBe(true);
    // A fresh mount has a fresh local size, not a persisted preference.
    await page.evaluate(() => (window as any).defectsFixture.reset());
    await page.waitForTimeout(50);
    await page.evaluate(() => (window as any).defectsFixture.mount());
    await page.waitForFunction(() => document.querySelector('[data-testid="text-defects-pagination-info"]')?.textContent?.includes('1-10 of 100'));
    expect(await selector.textContent()).toContain('10');
    expect(browserErrors).toEqual([]);
  } catch (error) {
    console.info('Isolated Defects fixture failure', JSON.stringify({
      url: page.url(), errors: browserErrors, requests: requests.slice(-5), body: (await page.locator('body').innerText()).slice(0, 2500),
    }));
    throw error;
  } finally {
    waiters.forEach(release => release());
    await browser.close();
  }
}, 120_000);

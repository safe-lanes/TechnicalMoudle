import { expect, it } from 'vitest';
import { chromium } from 'playwright';

// Exercise only reads; every non-GET API request is blocked in this browser.
it('renders malformed raw actions safely and retains vessel scope through HTTP/network errors and Retry', async () => {
  const browser = await chromium.launch({ executablePath: '/repl/tools/bin/chromium', args: ['--no-sandbox'], headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const writes: string[] = [];
  const errors: string[] = [];
  const reads: { vessel: string; page: number }[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const shapes = [null, [], [null], [false], [8], ['text'], {}, 'text',
    [{}], [{ actionDescription: null }], [{ actionDescription: {} }]];
  const all = shapes.map((actions, index) => ({
    id: `READ-${String(index + 1).padStart(2, '0')}`, duuid: `read-${index}`,
    vesselId: index === 0 ? 'b' : 'a', vesselName: index === 0 ? 'Beta' : 'Alpha',
    issueDate: '2026-10-29', targetCloseDate: null, category: 'Defect',
    description: 'Pump', actionTakenRequested: 'Saved description',
    actions, status: 'Open', priority: 'High', linkedDefects: [],
  }));
  let failure: number | 'network' | undefined;
  await page.route('**/technical/api/**', async route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().method());
      return route.fulfill({ status: 405, json: { error: 'Test blocks writes' } });
    }
    return route.fallback();
  });
  await page.route('**/technical/api/vessels', route => route.fulfill({ json: [
    { id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' },
  ] }));
  await page.route('**/technical/api/defects/log-page?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    const match = JSON.parse(params.get('match')!);
    const pageSize = Number(params.get('pageSize') || 100);
    reads.push({ vessel: match.selectedVessel, page: Number(params.get('page')) });
    if (failure === 'network') return route.abort('failed');
    if (failure) return route.fulfill({ status: failure, body: 'Private server SQL/token details' });
    const items = all.filter(row => match.selectedVessel === 'all' || match.selectedVessel === row.vesselId);
    return route.fulfill({ json: { items: items.slice(0, pageSize), total: items.length, page: 1, pageSize, totalPages: Math.max(1, Math.ceil(items.length / pageSize)) } });
  });
  const chooseVessel = async (name: string) => {
    await page.getByTestId('select-vessel-log').click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  try {
    await page.goto(`https://${process.env.REPLIT_DEV_DOMAIN}/defects/active`);
    await page.getByText('READ-01', { exact: true }).first().waitFor({ timeout: 45_000 });
    await chooseVessel('Alpha');
    await page.getByText('READ-02', { exact: true }).first().waitFor();
    await page.getByText('READ-01', { exact: true }).first().waitFor({ state: 'hidden' });
    expect(await page.locator('.ag-row .ag-cell[col-id="id"]').count()).toBe(10);
    await chooseVessel('Beta');
    await page.getByText('READ-01', { exact: true }).first().waitFor();
    expect(await page.locator('.ag-row .ag-cell[col-id="id"]').count()).toBe(1);

    for (const status of [400, 401, 403, 500, 'network'] as const) {
      failure = status;
      await page.getByPlaceholder('Search Defect').fill(String(status));
      const alert = page.getByRole('alert').filter({ hasText: status === 'network'
        ? 'Could not connect to load Defect Log records' : `Failed to fetch defects (HTTP ${status})` });
      await alert.waitFor();
      expect(await alert.textContent()).not.toContain('Private server');
      expect(await page.locator('.ag-row .ag-cell[col-id="id"]').count()).toBe(0);
      failure = undefined;
      await alert.getByRole('button', { name: 'Retry', exact: true }).click();
      await alert.waitFor({ state: 'hidden' });
      await page.getByText('READ-01', { exact: true }).first().waitFor();
      expect(reads.at(-1)).toEqual({ vessel: 'b', page: 1 });
    }
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 120_000);

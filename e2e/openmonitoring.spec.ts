import { test, expect, type Page } from '@playwright/test';
import type { ProductIssue } from '../shared/product-issues';

const now = Date.now();
const issue: ProductIssue = {
  id: 'editor-1',
  title: 'Editor crashes during export',
  category: 'bug',
  severity: 'high',
  status: 'reported',
  summary: 'Export fails after a new update.',
  products: [{ brand: 'Example', name: 'Editor', version: '2.0' }],
  locations: [{ label: 'London', lat: 51.5, lon: -0.1, countryCode: 'GB', scope: 'city' }],
  globalImpact: false,
  startedAt: now - 700_000,
  updatedAt: now - 500_000,
  verification: 'reported',
  workaround: '',
  evidence: [
    {
      title: 'Original report',
      publisher: 'Publisher',
      url: 'https://example.org/reports/1',
      publishedAt: now,
    },
  ],
  updates: [],
};
const issues = [
  issue,
  { ...issue, id: 'second', title: 'Another linked report', summary: 'Layout regression', severity: 'low' },
  {
    ...issue,
    id: 'third',
    summary: 'Chatbot issue',
    category: 'ai',
    title: 'Guardrail failure <img src=x>',
    locations: [],
    status: 'resolved',
  },
];
async function boot(page: Page, path = '/dashboard') {
  await page.addInitScript(() => {
    localStorage.setItem('worldmonitor-variant', 'finance');
    localStorage.setItem('worldmonitor-layers', '["flights"]');
  });
  await page.route('**/api/issues/v1/list-product-issues', (route) =>
    route.fulfill({
      json: {
        issues,
        generatedAt: now,
        sources: [{ name: 'Publisher', status: 'ok', checkedAt: now, lastSuccessAt: now, count: 3 }],
      },
    }),
  );
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-wm-initial-data-ready', 'true');
}
test('map and feed share filtering and retain unlocated reports', async ({ page }) => {
  const api: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/')) api.push(new URL(r.url()).pathname);
  });
  await boot(page, '/?layers=flights');
  await expect(page).toHaveTitle(/OpenMonitoring/);
  await expect(page.locator('.issue')).toHaveCount(3);
  await expect(page.locator('#mapped')).toHaveText('2 of 3 mapped');
  await page.locator('.marker').click();
  await expect(page.locator('.issue')).toHaveCount(2);
  await page.locator('#selection button').click();
  await page
    .locator('#categories')
    .getByRole('button', { name: /AI failures/ })
    .click();
  await expect(page.locator('.issue')).toHaveCount(1);
  await expect(page.locator('#mapped')).toHaveText('0 of 1 mapped');
  await expect(page.locator('.issue img')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show all' }).click();
  await page.locator('#search').fill('export');
  await expect(page.locator('.issue')).toHaveCount(1);
  await page.locator('.issue').click();
  await expect(page).toHaveURL(/issue=editor-1/);
  await expect(page.locator('#detail a')).toHaveAttribute('href', issue.evidence[0]!.url);
  await page.reload();
  await expect(page.locator('#detail')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#severity').selectOption({ label: 'Low' });
  await expect(page.locator('.issue')).toHaveCount(1);
  await expect(page.locator('.issue')).toContainText('Another linked report');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect([...new Set(api)]).toEqual(['/api/issues/v1/list-product-issues']);
  await expect(page.locator('body')).not.toContainText(/geopolitical|maritime|aviation/i);
});
test('track and retest a public issue without sending private data to the API', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET') writes.push(r.url());
  });
  await boot(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await page.locator('.issue').filter({ hasText: issue.title }).click();
  await click('Track & test');
  await expect(page.locator('[name=severity]')).toHaveValue('high');
  await click('Track issue');
  await click('Investigate');
  await click('Log test');
  const fill = (name: string, text: string) => page.locator('[name=' + name + ']').fill(text);
  await fill('environment', 'Desktop');
  await fill('steps', 'Click export');
  await fill('expected', 'Exported');
  await fill('actual', 'Crashed');
  await page.locator('[name=outcome]').selectOption('Reproduced');
  await click('Save test');
  await click('Awaiting fix');
  await click('Start retest');
  await click('Log test');
  await fill('version', '2.1');
  await fill('actual', 'Exported');
  await page.locator('[name=outcome]').selectOption('Verified fixed');
  await click('Save test');
  await click('Close issue');
  await page.reload();
  await click('My workspace');
  await expect(page.locator('.qa-dialog')).toContainText('Closed');
  await expect(page.locator('.qa-dialog')).toContainText(issue.title);
  await click('Close');
  await expect(page.locator('.issue').filter({ hasText: issue.title })).toContainText('Reported');
  expect(writes).toEqual([]);
});
test('explain a missing snapshot and recover with retry', async ({ page }) => {
  await page.route('**/api/issues/v1/list-product-issues', (route) =>
    route.fulfill({ status: 503, body: '{}' }),
  );
  await page.goto('/');
  await expect(page.locator('#notice')).toContainText('unavailable');
  await page.route('**/api/issues/v1/list-product-issues', (route) =>
    route.fulfill({ json: { issues, generatedAt: now, sources: [{ status: 'ok' }] } }),
  );
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.issue')).toHaveCount(3);
  await expect(page.locator('#notice')).toBeHidden();
});

test('regional filtering preserves full impact and an open report follows corrections', async ({ page }) => {
  const report = {
    ...issue,
    locations: [
      ...issue.locations,
      { label: 'Paris', lat: 48.85, lon: 2.35, countryCode: 'FR', scope: 'city' },
    ],
  };
  let reports = [report];
  await page.route('**/api/issues/v1/list-product-issues', (route) =>
    route.fulfill({
      json: {
        generatedAt: Date.now(),
        issues: reports,
        sources: [{ status: 'ok' }],
      },
    }),
  );
  await page.goto('/dashboard');
  await page.locator('#region').selectOption('London');
  await page.locator('.marker').click();
  await expect(page.locator('#detail')).toContainText('London, Paris');
  reports = [{ ...report, status: 'resolved', title: 'Corrected report' }];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#detail-title')).toHaveText('Corrected report');
  await expect(page.locator('#detail')).toContainText('Resolved');
  reports = [];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#detail')).toBeHidden();
  await expect(page.locator('#list')).toContainText('No reports in the current snapshot');
});

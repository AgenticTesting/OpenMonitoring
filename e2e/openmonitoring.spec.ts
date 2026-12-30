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
const searchPath = '**/api/issues/v1/search-findings*';
const noFindings = { issues: [], total: 0, runs: 0, generatedAt: now, complete: true, siteFound: false };
test.beforeEach(async ({ page }) => {
  await page.route(searchPath, (route) => route.fulfill({ json: noFindings }));
});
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
  expect([...new Set(api)].sort()).toEqual(['/api/issues/v1/list-product-issues', '/api/issues/v1/search-findings']);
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
  await click('QA workspace');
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

function finding(index: number, assessedAt: number, domain: string, runCount: number): ProductIssue {
  const url = 'https://www.openwright.ai/results/public/example-' + assessedAt;
  return {
    ...issue,
    id: 'ow-' + assessedAt + '-' + index,
    title: 'Public website finding ' + index,
    summary: 'A button has no accessible name.',
    status: 'reported',
    verification: 'reported',
    products: [{ brand: domain.split('.')[0]!, name: domain, version: '' }],
    locations: [],
    startedAt: assessedAt,
    updatedAt: assessedAt,
    assessedAt,
    runCount,
    runId: 'example-' + assessedAt,
    grade: 'B',
    score: 80,
    evidence: [{ publisher: 'OpenWright.AI', url, title: 'View public assessment', publishedAt: assessedAt }],
  };
}

test('website findings share the feed, group by assessment across pages and recheck public links', async ({ page }) => {
  const recent = finding(1, now - 1_000, 'example.net', 1);
  const boots = Array.from({ length: 51 }, (_, i) =>
    finding(i + 1, Date.UTC(2026, 8, 1, 23, 50), 'boots.com', 51),
  );
  const earlier = finding(52, Date.UTC(2026, 7, 1), 'boots.com', 1);
  let published = true;
  let current = boots[50]!;
  const lookups: string[] = [];
  await page.route(searchPath, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const q = params.get('q')?.toLowerCase() ?? '';
    const start = (Number(params.get('page')) - 1) * 50;
    if (q) {
      lookups.push(q);
      expect(Number(params.get('days'))).toBe(0);
    }
    const all = published ? [...boots, earlier] : [];
    const reports = q ? all : [recent, ...all];
    return route.fulfill({ json: {
      ...noFindings,
      issues: reports.slice(start, start + 50),
      total: reports.length,
      runs: new Set(reports.map((item) => item.runId)).size,
      siteFound: true,
    } });
  });
  await page.route('**/api/issues/v1/get-product-issue*', (route) =>
    route.fulfill({ json: { issue: published ? current : undefined } }),
  );
  await boot(page);
  await expect(page.locator('.issue').first()).toContainText('Example.net');
  await expect(page.locator('#metrics strong').first()).toHaveText('2');
  await expect(page.locator('#metrics strong').nth(1)).toHaveText('1');
  await page.locator('#sources').click();
  await expect(page.locator('#detail')).toContainText('WorldDigitalReport.com');
  await expect(page.locator('#detail')).toContainText('53 findings from 3 assessments');
  await expect(page.locator('#detail')).toContainText('Reported by OpenWright.AI');
  await page.keyboard.press('Escape');
  const search = page.locator('#search');
  await search.fill('Boots');
  const headings = page.locator('.assessment-heading');
  await expect(headings.first()).toContainText('Boots.com');
  await expect(headings.first()).toContainText('51 issues · Assessed 1 September 2026');
  await search.fill('boots.com');
  await expect(page.locator('.issue')).toHaveCount(50);
  await expect(page.locator('#total')).toHaveText('52');
  await expect(page.locator('#mapped')).toHaveText('0 of 52 mapped');
  await expect(page.locator('#metrics strong').first()).toHaveText('0');
  await page.getByRole('button', { name: 'Show more issues' }).click();
  await expect(page.locator('.issue')).toHaveCount(52);
  await expect(headings).toHaveCount(2);
  await expect(headings.last()).toContainText('1 issue · Assessed 1 August 2026');
  expect(lookups).toEqual(['boots', 'boots.com', 'boots.com']);
  await page.locator('.issue').nth(50).click();
  await expect(page.locator('#detail')).toContainText('Public website finding 51');
  await expect(page.locator('#detail')).toContainText('B · 80/100');
  await expect(page.locator('#detail a')).toHaveAttribute('href', boots[50]!.evidence[0]!.url);
  await page.reload();
  await expect(page.locator('#detail-title')).toHaveText('Public website finding 51');
  current = { ...current, title: 'Corrected finding 51' };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#detail-title')).toHaveText('Corrected finding 51');
  published = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#detail')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Site assessment opens the private form directly from the dashboard header', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(request.url());
  });
  await boot(page);
  const header = page.getByRole('banner');
  await expect(header.getByRole('button', { name: /workspace/i })).toHaveCount(0);
  await header.getByRole('button', { name: 'Site assessment' }).click();
  await expect(page.getByRole('dialog', { name: 'Free website assessment' })).toBeVisible();
  await expect(page.getByLabel('Website URL')).toBeFocused();
  await expect(page.getByLabel('Website URL')).toHaveValue('');
  await expect(page.locator('[name=publish]')).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.locator('#detail')).toBeHidden();
  expect(posts).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('only a confirmed missing site offers a search prompt for a private assessment', async ({ page }) => {
  const sends: unknown[] = [];
  await page.route('**/api/issues/v1/request-assessment', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(new URL(route.request().url()).search).toBe('');
    sends.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: sends.length === 1 ? 'rate_limited' : 'queued' } });
  });
  await page.route(searchPath, (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q === 'unavailable.example') return route.fulfill({ status: 503, body: '{}' });
    return route.fulfill({
      json: { ...noFindings, siteFound: q === 'assessed.example', complete: q !== 'partial.example' },
    });
  });
  await boot(page);
  const search = page.locator('#search');
  const offer = page.getByRole('button', { name: 'Get a free assessment' });
  for (const q of ['unavailable.example', 'partial.example']) {
    await search.fill(q);
    await expect(page.locator('#list')).toContainText('history is incomplete');
    await expect(offer).toHaveCount(0);
  }
  await search.fill('assessed.example');
  await expect(page.locator('#list')).toContainText('No issues match');
  await expect(offer).toHaveCount(0);
  await page.locator('#severity').selectOption({ label: 'High' });
  await search.fill('missing.example');
  await expect(page.locator('#list')).toContainText('No issues match');
  await expect(offer).toHaveCount(0);
  await page.locator('#severity').selectOption('');
  await offer.click();
  await expect(page.getByLabel('Website URL')).toHaveValue('https://missing.example');
  await page.getByLabel('Email for your report').fill('qa@example.org');
  const publish = page.locator('[name=publish]');
  await expect(publish).not.toBeChecked();
  const submit = page.getByRole('button', { name: 'Request free assessment' });
  await submit.click();
  expect(sends).toHaveLength(0);
  await page.locator('[name=permission]').check();
  await submit.click();
  await expect(page.locator('.assessment-error')).toContainText('Too many requests');
  expect(sends).toEqual([{ url: 'https://missing.example', email: 'qa@example.org', publish: false }]);
  await publish.check();
  await submit.click();
  await expect(page.locator('#detail')).toContainText('You chose to share the findings publicly.');
  expect(sends[1]).toEqual({ url: 'https://missing.example', email: 'qa@example.org', publish: true });
  expect(page.url()).not.toContain('qa@example.org');
  await page.keyboard.press('Escape');
  await offer.click();
  await expect(page.locator('[name=email]')).toHaveValue('');
  await expect(publish).not.toBeChecked();
  await page.getByLabel('Email for your report').fill('private@example.org');
  await page.locator('[name=permission]').check();
  await submit.click();
  await expect(page.locator('#detail')).toContainText('secure, temporary link by email now');
  await expect(page.locator('#detail')).toContainText('refreshes automatically when your private report is ready');
  expect(sends[2]).toEqual({ url: 'https://missing.example', email: 'private@example.org', publish: false });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a late negative lookup cannot replace a newer result or submit a private URL', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const requests: string[] = [];
  await page.route(searchPath, async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q) requests.push(q);
    if (q === 'old.example') await pending;
    const found = q === 'new.example';
    await route.fulfill({ json: {
      ...noFindings,
      issues: found ? [finding(1, now, 'new.example', 1)] : [],
      siteFound: found,
      total: found ? 1 : 0,
      runs: found ? 1 : 0,
    } });
  });
  await boot(page);
  const search = page.locator('#search');
  const delayed = page.waitForRequest((r) => r.url().includes('q=old.example'));
  await search.fill('https://old.example/path?token=secret');
  await delayed;
  await search.fill('new.example');
  await expect(page.locator('.assessment-heading')).toContainText('New.example');
  const response = page.waitForResponse((r) => r.url().includes('q=old.example'));
  release();
  await (await response).finished();
  expect(requests).toEqual(['old.example', 'new.example']);
  await expect(page.locator('.assessment-heading')).toContainText('New.example');
  await expect(page.locator('.assessment-offer')).toHaveCount(0);
});

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { installRedis } from './helpers/fake-upstash-redis.mts';
import rpc from '../api/issues/v1/[rpc].ts';
import bootstrap from '../api/bootstrap.js';
import { __testing__ as health } from '../api/health.js';
import { createDomainGateway } from '../server/gateway.ts';
import { BOOTSTRAP_CACHE_KEYS, BOOTSTRAP_TIERS } from '../shared/bootstrap-tier-keys.js';
import { __resetRevocationMemoForTest, REVOKED_URLS_KEY } from '../server/_shared/digest-revocations.ts';
import { getProductIssue, listProductIssues, searchFindings, requestAssessment } from '../src/services/issues/index.ts';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { issueApi } from '../scripts/openmonitoring-server.mjs';
import type { IssueSnapshot, ProductIssue } from '../shared/product-issues.ts';

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
const origin = 'https://issues.example';
const key = 'qa:product-issues:v1';
const at = 1_800_000_000_000;
const url = 'https://status.example/incidents/42';
const issue: ProductIssue = {
  id: 'provider/42?a=b&c', title: 'Delayed deployments', summary: 'Builds are queued',
  category: 'outage', severity: 'high', status: 'investigating', verification: 'acknowledged',
  startedAt: at, updatedAt: at + 1200, globalImpact: false, workaround: '',
  products: [{ brand: 'Test', name: 'Hosting', version: '' }],
  locations: [{ label: 'London', countryCode: 'GB', lat: 51.5, lon: -0.1, scope: 'city' }],
  evidence: [{ publisher: 'Test status', url, publishedAt: at, title: 'Delayed deployments' }],
  updates: [{ at: at + 1200, text: 'Investigating', url }],
};
const snapshot: IssueSnapshot = {
  issues: [issue],
  sources: [{ name: 'Test status', checkedAt: at, lastSuccessAt: at, status: 'ok', count: 1 }],
  generatedAt: at + 2000,
};

const finding = {
  ...issue, id: 'ow-123-1', runId: '123', runCount: 51, assessedAt: at,
  grade: 'C', score: 54, category: 'bug', status: 'reported', verification: 'reported',
  products: [{ brand: 'Boots', name: 'boots.com', version: '' }],
  evidence: [{ publisher: 'OpenWright.AI', url: 'https://www.openwright.ai/results/public/boots-com-demo/files/openwright-report.html', title: 'Assessment', publishedAt: at }],
  requester: 'private@example.test', config: { secret: 'not public' },
};
const page = { issues: [finding], total: 51, runs: 1, generatedAt: at, complete: true, siteFound: true };

test('published archive pages and details stay independent of the rolling snapshot and respect withdrawals', async () => {
  process.env.OPENMONITORING_TOKEN = 'fixture';
  install(null);
  const local = globalThis.fetch;
  let withdrawn = false;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://www.openwright.ai/')) return local(url, init);
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    const target = new URL(String(url));
    if (target.pathname.endsWith('/' + finding.id)) {
      return withdrawn ? new Response('', { status: 404 }) : Response.json({ issue: finding });
    }
    assert.equal(target.searchParams.get('q'), 'Boots');
    assert.equal(target.searchParams.get('days'), '0');
    return Response.json(page);
  };
  const found = await searchFindings({ q: 'Boots', page: 1, days: 0, severity: '' });
  assert.equal(found.total, 51);
  assert.equal(found.issues[0]?.runId, '123');
  assert.doesNotMatch(JSON.stringify(found), /requester|secret|private@/);
  assert.deepEqual(await getProductIssue(finding.id), found.issues[0]);
  withdrawn = true;
  assert.equal(await getProductIssue(finding.id), undefined);
  install(null, [finding.evidence[0]!.url]);
  const withRevocations = globalThis.fetch;
  globalThis.fetch = async (url, init) => String(url).startsWith('https://www.openwright.ai/')
    ? Response.json({ issue: finding }) : withRevocations(url, init);
  assert.equal(await getProductIssue(finding.id), undefined);
});

test('assessment RPC sends only confirmed fields to WDR and never forwards a private response', async () => {
  const redis = installRedis({});
  process.env.OPENMONITORING_TOKEN = 'fixture';
  const submissions: Record<string, unknown>[] = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('/api/issues/')) {
      const headers = new Headers(init?.headers);
      headers.set('Origin', origin);
      return rpc(new Request(origin + url, { ...init, headers }));
    }
    if (!String(url).startsWith('https://www.worlddigitalreport.com/')) return redis.fetchImpl(url, init);
    assert.equal(String(url), 'https://www.worlddigitalreport.com/api/openmonitoring/assess');
    submissions.push(JSON.parse(String(init?.body)));
    return Response.json({ status: 'queued', email: 'hidden@example.test', private_link: 'secret' });
  };
  for (const publish of [false, true]) {
    const result = await requestAssessment({ url: 'https://example.org/private?x=1', email: 'test@example.org', publish });
    assert.deepEqual(result, { status: 'queued' });
    const submitted = submissions.at(-1)!;
    assert.equal(submitted.publish, publish);
    assert.equal(submitted.url, 'https://example.org');
    assert.match(String(submitted.visitor), /^[a-f0-9]{64}$/);
  }
  assert.equal(submissions.length, 2);
});

test('Docker adapter rejects cross-site submissions, malformed pages, unexpected report hosts and upstream errors', async t => {
  const server = createServer(issueApi).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const host = 'http://127.0.0.1:' + address.port;
  const base = host + '/api/issues/v1/';
  process.env.OPENMONITORING_TOKEN = 'fixture';
  let mode = 'valid';
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    if (mode === 'error') return new Response('error', { status: 502 });
    if (mode === 'host') return Response.json({ ...page, issues: [{ ...finding, evidence: [{ url: 'https://other.example/' }] }] });
    if (init?.method === 'POST') {
      assert.equal(JSON.parse(String(init.body)).publish, false);
      return Response.json({ status: 'queued' });
    }
    return Response.json(page);
  };
  const post = (origin: string) => originalFetch(base + 'request-assessment', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.org', email: 'private@example.org' }),
  });
  assert.equal((await post('https://other.example')).status, 403);
  assert.equal((await originalFetch(base + 'search-findings?page=-1')).status, 400);
  assert.equal(calls, 0);
  assert.deepEqual(await (await post(host)).json(), { status: 'queued' });
  const response = await originalFetch(base + 'search-findings?q=boots.com&page=1');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).total, 51);
  for (mode of ['host', 'error']) {
    assert.equal((await originalFetch(base + 'search-findings')).status, 503);
  }
  delete process.env.OPENMONITORING_TOKEN;
  assert.equal((await originalFetch(base + 'search-findings')).status, 503);
  assert.deepEqual(await (await post(host)).json(), { status: 'unavailable' });
});

function install(data: unknown, revoked: string[] | null = []) {
  const db = installRedis(data === null ? {} : { [key]: { _seed: { fetchedAt: at }, data } });
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (path.startsWith('/api/issues/')) {
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.method, 'GET');
      return rpc(new Request(origin + path, init));
    }
    if (path.endsWith('/pipeline') && String(init?.body).includes('SMEMBERS')) {
      assert.deepEqual(JSON.parse(String(init?.body)), [['SMEMBERS', REVOKED_URLS_KEY]]);
      return Response.json([revoked ? { result: revoked } : { error: 'unavailable' }]);
    }
    return db.fetchImpl(input, init);
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name];
  Object.assign(process.env, originalEnv);
  __resetRevocationMemoForTest();
});

test('public clients use relative GET routes, preserve nested evidence and encode issue IDs', async () => {
  install(snapshot);
  assert.deepEqual(await listProductIssues(), snapshot);
  assert.deepEqual(await getProductIssue(issue.id), issue);
  assert.equal(await getProductIssue('missing'), undefined);
});

test('production issue routes accept anonymous same-origin GETs only and retain legacy restrictions', async () => {
  install(snapshot);
  process.env.VERCEL_ENV = 'production';
  delete process.env.WORLDMONITOR_VALID_KEYS;
  delete process.env.WM_SESSION_SECRET;
  for (const [path, expected] of [
    ['list-product-issues', snapshot],
    ['get-product-issue?id=' + encodeURIComponent(issue.id), { issue }],
  ] as const) {
    const endpoint = origin + '/api/issues/v1/' + path;
    assert.equal((await rpc(new Request(endpoint, { method: 'POST', body: '{}' }))).status, 405);
    for (const headers of [new Headers({ Origin: origin }), new Headers({ 'Sec-Fetch-Site': 'same-origin' })]) {
      const response = await rpc(new Request(endpoint, { headers, credentials: 'omit' }));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
      assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
      assert.doesNotMatch(response.headers.get('Link') ?? '', /worldmonitor/);
      assert.deepEqual(await response.json(), expected);
    }
    for (const headers of [
      new Headers({ Origin: 'https://other.example' }),
      new Headers({ Origin: 'https://www.worldmonitor.app' }),
      new Headers({ Origin: 'https://issues.example:8443' }),
      new Headers({ 'Sec-Fetch-Site': 'cross-site' }),
    ]) {
      const response = await rpc(new Request(endpoint, { headers }));
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
      assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
    }
  }
  const path = '/api/infrastructure/v1/list-service-statuses';
  const legacy = createDomainGateway([{ method: 'GET', path, handler: async () => Response.json({}) }]);
  assert.equal((await legacy(new Request(origin + path, { headers: { Origin: origin } }))).status, 403);
});

test('the gateway rejects missing and oversized issue identifiers', async () => {
  install(snapshot);
  for (const id of ['', 'a'.repeat(257)]) {
    const response = await rpc(new Request(origin + '/api/issues/v1/get-product-issue?id=' + id));
    assert.equal(response.status, 400);
  }
});

test('a fresh report with zero issues remains distinguishable from an unavailable snapshot', async () => {
  const quiet = { ...snapshot, issues: [] };
  install(quiet);
  assert.deepEqual(await listProductIssues(), quiet);
  for (const data of [null, { ...snapshot, generatedAt: 0 }, { ...snapshot, issues: [null] }]) {
    install(data);
    const response = await rpc(new Request(origin + '/api/issues/v1/list-product-issues'));
    assert.equal(response.status, 503);
    assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
  }
});

test('both issue RPCs and on-demand bootstrap withhold revoked reports', async () => {
  install(snapshot, [url]);
  assert.deepEqual(await listProductIssues(), { ...snapshot, issues: [] });
  assert.equal(await getProductIssue(issue.id), undefined);
  const response = await bootstrap(new Request(origin + '/api/bootstrap?keys=productIssues&public=1'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: { productIssues: { ...snapshot, issues: [] } }, missing: [] });
});

test('a failed suppression check cannot expose unverified reports', async () => {
  install(snapshot, null);
  for (const path of ['list-product-issues', 'get-product-issue?id=missing']) {
    const response = await rpc(new Request(origin + '/api/issues/v1/' + path));
    assert.equal(response.status, 503);
  }
});

test('issue data stays off the global bootstrap tiers and is monitored independently', () => {
  assert.equal(BOOTSTRAP_TIERS.productIssues, 'on-demand');
  assert.equal(BOOTSTRAP_CACHE_KEYS.productIssues, key);
  assert.equal(health.BOOTSTRAP_KEYS.productIssues, key);
  assert.equal(health.SEED_META.productIssues.key, 'seed-meta:qa:product-issues');
  assert.equal(health.SEED_META.productIssues.maxStaleMin, 15);
  assert.equal(health.ZERO_RECORD_DATA_OK_KEYS.has('productIssues'), true);
});

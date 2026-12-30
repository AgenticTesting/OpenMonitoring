import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectProductIssues } from '../scripts/seed-product-issues.mjs';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const MIN = 60_000;
const date = (minutes = -10) => new Date(NOW + minutes * MIN).toISOString();
const event = (changes = {}) => ({
  id: 'evt1', name: 'Connectivity disruption', created_at: date(-30),
  updated_at: date(), status: 'investigating', impact: 'major', ...changes,
});
const rss = (items, host) => '<rss><channel><title>News</title>' + items.map(([title, path, publisher]) =>
  '<item><title><![CDATA[' + title + ']]></title><link>https://' + host + '/' + path + '</link>'
  + '<pubDate>' + date() + '</pubDate>' + (publisher ? '<source url="https://example.org">' + publisher + '</source>' : '')
  + '</item>').join('') + '</channel></rss>';

function fixture(bodies, previous, options) {
  return collectProductIssues(previous, {
    now: NOW, radarToken: '',
    fetchImpl: async (url, init) => {
      const host = new URL(url).hostname;
      const body = typeof bodies === 'function' ? bodies(host, init) : bodies[host];
      if (body === undefined) return new Response(null, { status: 503 });
      return typeof body === 'string' ? new Response(body) : Response.json(body);
    },
    ...options,
  });
}

test('status pages use provider IDs, update times, explicit regions and global flags', async () => {
  const gcp = {
    id: 'g1', external_desc: 'Cloud storage issue', begin: date(-45), modified: date(),
    currently_affected_locations: [{ id: 'europe-west2', title: 'London (europe-west2)' }, { id: 'unmapped', title: 'Unknown' }],
    previously_affected_locations: [{ id: 'us-east1', title: 'South Carolina (us-east1)' }],
  };
  const snapshot = await fixture({
    'status.cloud.google.com': [gcp, { ...gcp, id: 'g2', end: date(-15), previously_affected_locations: [{ id: 'global' }] }],
    'www.cloudflarestatus.com': { incidents: [
      event({ name: 'Network Interconnect issues', components: [{ name: 'Phoenix, United States - (PHX)' }, { name: 'Mumbai, India - (BOM)' }] }),
      event({ id: 'evt2', name: 'Errors in London', components: [{ name: 'API' }] }),
    ] },
    'www.vercel-status.com': { incidents: [event({ name: 'Increased deployment failures' })] },
  });
  const issue = id => snapshot.issues.find(i => i.id === id);
  assert.equal(snapshot.generatedAt, NOW);
  assert.equal(issue('gcp-g1').locations.length, 1);
  assert.equal(issue('gcp-g1').locations[0].countryCode, 'GB');
  assert.equal(issue('gcp-g1').locations[0].scope, 'region');
  assert.equal(issue('gcp-g1').globalImpact, false);
  assert.equal(issue('gcp-g2').globalImpact, true);
  assert.equal(issue('gcp-g2').status, 'resolved');
  assert.deepEqual(issue('cloudflare-evt1').locations.map(loc => loc.countryCode), ['US', 'IN']);
  assert.equal(issue('cloudflare-evt1').locations[0].scope, 'city');
  assert.equal(issue('cloudflare-evt1').category, 'network');
  assert.equal(issue('cloudflare-evt1').severity, 'high');
  assert.deepEqual(issue('cloudflare-evt2').locations, []);
  assert.equal(issue('vercel-evt1').category, 'production');
  assert.equal(issue('vercel-evt1').verification, 'acknowledged');
  assert.equal(issue('vercel-evt1').evidence[0].url, 'https://www.vercel-status.com/incidents/evt1');
});

test('a stale, malformed, missing or older event never resolves an active incident', async () => {
  const api = 'www.githubstatus.com';
  const seed = await fixture({ [api]: { incidents: [event()] } });
  const outage = await fixture({ [api]: '<html>All systems operational</html>' }, seed, { now: NOW + 5 * MIN });
  const source = outage.sources.find(s => s.name === 'GitHub');
  assert.deepEqual(source, { name: 'GitHub', status: 'stale', lastSuccessAt: NOW, count: 1, checkedAt: NOW + 5 * MIN });
  assert.equal(outage.sources.find(s => s.name === 'Discord').status, 'unavailable');
  const missing = await fixture({ [api]: { incidents: [] } }, outage, { now: NOW + 10 * MIN });
  const old = await fixture({ [api]: { incidents: [event({ updated_at: date(-20), status: 'resolved' })] } }, missing, { now: NOW + 15 * MIN });
  assert.deepEqual(old.issues, seed.issues);
  const resolved = await fixture({ [api]: { incidents: [event({ status: 'resolved', updated_at: date(19) })] } }, old, { now: NOW + 20 * MIN });
  assert.equal(resolved.issues.length, 1);
  assert.equal(resolved.issues[0].status, 'resolved');
  assert.equal(resolved.issues[0].updates[0].at, NOW + 19 * MIN);
  const gone = await fixture({}, resolved, { now: NOW + 91 * 86400000 });
  assert.deepEqual(gone.issues, []);
});

test('providers retain independent polling clocks, failure states and bounded histories', async () => {
  const requests = [];
  const next = (host, init) => {
    requests.push({ host, init });
    if (host === 'www.githubstatus.com') return { incidents: [event({
      incident_updates: Array.from({ length: 12 }, (_, i) => ({ body: 'Message ' + i, created_at: date(-11 - i) })),
    })] };
  };
  const first = await fixture(next);
  assert.equal(first.issues[0].updates.length, 6);
  assert.ok(requests.every(({ init }) => init.headers['User-Agent'] && init.signal instanceof AbortSignal));
  assert.ok(!requests.some(({ host }) => host === 'api.cloudflare.com'));
  requests.length = 0;
  const same = await fixture(next, first, { now: NOW + MIN });
  assert.equal(requests.length, 0);
  const refresh = await fixture(next, same, { now: NOW + 5 * MIN });
  assert.equal(requests.length, 7);
  assert.equal(refresh.issues[0].updates.length, 6);
  assert.equal(refresh.sources.find(s => s.name === 'CISA KEV').checkedAt, NOW);
  await fixture(next, refresh, { now: NOW + 15 * MIN });
  assert.ok(requests.some(({ host }) => host === 'api.github.com'));
  assert.ok(!requests.some(({ host }) => host === 'www.cisa.gov'));
});

test('public bug reports remain unlocated, exclude PRs, test flakes and sensitive bodies, and do not treat duplicates as fixes', async () => {
  const issue = { number: 1, title: 'Crash after update', body: 'SECRET', state: 'open', labels: [{ name: 'bug' }], created_at: date(-20), updated_at: date() };
  const bug = { id: 2, summary: 'Tabs not restored', status: 'UNCONFIRMED', version: 'Firefox 161', creation_time: date(-45), last_change_time: date() };
  const { issues } = await fixture({
    'api.github.com': [issue, { ...issue, number: 2, pull_request: {} }, { ...issue, number: 3, state: 'closed', state_reason: 'duplicate' }],
    'bugzilla.mozilla.org': { bugs: [bug, { ...bug, id: 3, summary: 'Intermittent TEST-UNEXPECTED-FAIL' }] },
  });
  assert.equal(issues.length, 3);
  assert.equal(JSON.stringify(issues).includes('SECRET'), false);
  assert.equal(issues.find(i => i.id === 'vscode-3').status, 'withdrawn');
  assert.equal(issues.find(i => i.id === 'vscode-1').products[0].brand, 'Microsoft');
  assert.equal(issues.find(i => i.id === 'firefox-2').products[0].version, 'Firefox 161');
  assert.ok(issues.every(i => !i.locations.length && !i.globalImpact && i.verification === 'reported'));
});

test('Windows release health dates use Pacific time and the product version is explicit', async () => {
  const html = '<div id="5123msgdesc"></div><h4>Bluetooth fails after update</h4><table>'
    + '<td>Resolved</td><td>OS Build 26200.10248</td><td>Resolved: 2026-12-11, 14:00 PT<br>Opened: 2026-12-09, 21:20 PT</td></table>'
    + '<p class="font-size-sm">Audio endpoints disappear.</p><p class="font-size-sm"><b>Workaround:</b> Check vendor instructions.</p>';
  const { issues } = await fixture({ 'learn.microsoft.com': html });
  assert.equal(issues[0].products[0].version, '25H2 · 26200.10248');
  assert.equal(issues[0].updatedAt, Date.parse('2026-12-11T22:00:00Z'));
  assert.equal(issues[0].workaround, 'Check vendor instructions.');
  assert.equal(issues[0].status, 'resolved');
});

test('recall map scope follows the notice jurisdiction, never the manufacturing country', async () => {
  const recall = { RecallID: 1, RecallDate: date(), Title: 'Example Recalls Power Banks', URL: 'https://cpsc.gov/Recalls/example',
    Products: [{ Name: 'Power banks' }], ManufacturerCountries: [{ Country: 'China' }] };
  const uk = { title: 'Product Recall: Example Chromebook (2612-0208)', link: '/product-safety-alerts-reports-recalls/example', content_id: 'abc', public_timestamp: date() };
  const revised = { ...uk, content_id: 'xyz', link: uk.link + '-revised', public_timestamp: date(-5) };
  const { issues } = await fixture({
    'www.saferproducts.gov': [recall, { ...recall, RecallID: 2, Products: [{ Name: 'Table lamp' }] }],
    'www.gov.uk': { results: [revised, uk, { ...uk, content_id: 'def', title: 'Mountain bike' }] },
  });
  assert.equal(issues.length, 2);
  assert.equal(issues[0].id, 'opss-2612-0208');
  assert.equal(issues[0].evidence.length, 2);
  assert.equal(issues[0].startedAt, NOW - 10 * MIN);
  assert.equal(issues[0].updatedAt, NOW - 5 * MIN);
  assert.deepEqual(issues.map(i => i.locations[0].countryCode).sort(), ['GB', 'US']);
  assert.ok(issues.every(i => i.category === 'hardware' && i.locations[0].scope === 'country'));
});

test('advisories can be corroborated, withdrawn evidence is suppressed and an attack stays separate', async () => {
  const first = 'therecord.media';
  const second = 'www.bleepingcomputer.com';
  const news = {
    [first]: rss([['New vulnerability CVE-2026-12345', 'first'], ['Breach attributed to CVE-2026-12345', 'attack']], first),
    [second]: rss([['Security flaw CVE-2026-12345 confirmed', 'second']], second),
  };
  const start = await fixture(news);
  assert.equal(start.issues.length, 2);
  const advisory = snapshot => snapshot.issues.find(i => i.id === 'cve-2026-12345');
  assert.equal(advisory(start).verification, 'corroborated');
  const revoked = new Set(['https://therecord.media/first', 'https://therecord.media/attack']);
  const changed = await fixture(news, start, { revoked, now: NOW + 15 * MIN });
  assert.equal(changed.issues.length, 1);
  assert.equal(advisory(changed).verification, 'reported');
  const official = await fixture({ ...news, 'www.cisa.gov': { count: 1, vulnerabilities: [{
    cveID: 'CVE-2026-12345', vulnerabilityName: 'Example vulnerability', dateAdded: '2026-12-28', vendorProject: 'Example', product: 'Browser',
  }] } }, changed, { revoked, now: NOW + 60 * MIN });
  assert.equal(advisory(official).verification, 'acknowledged');
  assert.equal(advisory(official).evidence[0].publisher, 'CISA KEV');
  assert.equal(advisory(official).evidence.length, 2);
  assert.equal(advisory(official).severity, 'unknown');
});

test('direct articles replace identical syndicated copies without merging other newsrooms or dates', async () => {
  const title = 'Study finds chatbot bias';
  const google = rss([
    [title + ' - The Verge', 'mirror', 'The Verge'],
    [title, 'independent', 'Another newsroom'],
    [title, 'previous', 'The Verge'],
  ], 'news.google.com').replace('previous</link><pubDate>' + date(), 'previous</link><pubDate>' + date(-90));
  const cached = await fixture({ 'news.google.com': google });
  assert.equal(cached.issues.length, 3);
  const { issues } = await fixture({
    'news.google.com': google,
    'www.theverge.com': rss([[title, 'original']], 'www.theverge.com'),
  }, cached, { now: NOW + 15 * MIN });
  assert.deepEqual(issues.map(i => i.evidence[0].url).sort(), [
    'https://news.google.com/independent', 'https://news.google.com/previous', 'https://www.theverge.com/original',
  ]);
  assert.ok(issues.every(i => i.verification === 'reported'));
});

test('AI bias and guardrail failure reporting excludes product launches and rejects off-host URLs', async () => {
  const host = 'news.google.com';
  const feed = rss([['Anthropic AI bypassed safety controls - Publisher', 'one', 'Publisher'],
    ['Study finds ChatGPT bias', 'two', 'Journal'], ['Microsoft launches AI tools', 'three', 'Journal'],
    ['AI guardrails failed', 'unsafe', 'Journal']], host).replace('https://news.google.com/unsafe', 'https://evil.example/unsafe');
  const { issues } = await fixture({ [host]: feed });
  assert.equal(issues.length, 2);
  assert.ok(issues.every(i => i.category === 'ai' && i.verification === 'reported'));
  assert.equal(issues.find(i => i.title.startsWith('Anthropic')).evidence[0].publisher, 'Publisher');
});

test('Verge Atom, MIT and Krebs RSS keep incident evidence without pulling general commentary into the feed', async () => {
  const verge = '<feed xmlns="http://www.w3.org/2005/Atom"><title>The Verge</title><entry>'
    + '<title type="html">Anthropic removes Claude feature that silently scanned devices</title>'
    + '<link rel="self" href="https://www.theverge.com/feed"/><link rel="alternate" href="https://www.theverge.com/story"/>'
    + '<published>' + date(-30) + '</published><updated>' + date() + '</updated></entry></feed>';
  const { issues } = await fixture({
    'www.theverge.com': verge,
    'www.technologyreview.com': rss([['Study finds chatbot bias', 'study'], ['AI infrastructure gets an upgrade', 'news'],
      ['Factory shutdown due to floods', 'non-ai']], 'www.technologyreview.com'),
    'krebsonsecurity.com': rss([['Microsoft patches security vulnerabilities', 'update'],
      ['Who runs the ransomware group?', 'profile'], ['Happy birthday to our readers', 'misc']], 'krebsonsecurity.com'),
  });
  assert.equal(issues.length, 3);
  const entry = issues.find(i => i.evidence[0].publisher === 'The Verge AI');
  assert.equal(entry.evidence[0].url, 'https://www.theverge.com/story');
  assert.equal(entry.updatedAt, NOW - 10 * MIN);
  assert.deepEqual(issues.map(i => i.category).sort(), ['ai', 'ai', 'security']);
});

test('Radar is token-scoped, preserves multiple affected countries and rejects API errors returned as HTTP 200', async () => {
  const requested = [];
  const first = await fixture((host, init) => {
    if (init.headers.Authorization) requested.push(host);
    if (host !== 'api.cloudflare.com') return;
    return { success: true, result: { annotations: [{ id: 'test', startDate: date(), outage: {}, locations: ['GB', 'FR', 'ZZ'] }] } };
  }, undefined, { radarToken: 'fixture' });
  assert.deepEqual(requested, ['api.cloudflare.com']);
  assert.deepEqual(first.issues[0].locations.map(l => l.countryCode), ['GB', 'FR']);
  const second = await fixture({ 'api.cloudflare.com': { success: false, result: { annotations: [] } } }, first, { now: NOW + 15 * MIN, radarToken: 'fixture' });
  assert.equal(second.sources.find(s => s.name === 'Cloudflare Radar').status, 'stale');
  assert.deepEqual(second.issues, first.issues);
});

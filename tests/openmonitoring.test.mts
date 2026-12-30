import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  active,
  day,
  matches,
  evidenceUrl,
  compareBy,
  locationKey,
  type Filters,
} from '../src/openmonitoring/issues.ts';
import type { ProductIssue } from '../shared/product-issues.ts';

const now = 1_800_000_000_000;
const issue: ProductIssue = {
  id: 'vendor-1',
  title: 'Editor crash',
  category: 'bug',
  status: 'reported',
  severity: 'high',
  verification: 'reported',
  startedAt: now - day,
  updatedAt: now,
  summary: '',
  products: [{ brand: 'Example', name: 'Editor', version: '2.0' }],
  globalImpact: false,
  locations: [],
  evidence: [],
  updates: [],
  workaround: '',
};
const filters: Filters = { state: '', region: '', query: '', days: 30, severity: '', categories: new Set() };

test('attribution and impact remain distinct, and unknown locations stay visible', () => {
  assert.equal(locationKey(issue), 'Location unknown');
  assert.equal(locationKey({ ...issue, globalImpact: true }), 'Global');
  assert.ok(matches(issue, { ...filters, region: 'unknown' }, now));
  assert.ok(!matches(issue, { ...filters, region: 'global' }, now));
  assert.ok(!matches(issue, { ...filters, region: 'London' }, now));
  assert.ok(matches(issue, { ...filters, query: 'example 2.0 crash', state: 'active', severity: 'high' }, now));
  assert.ok(!matches(issue, { ...filters, query: 'example 1.0' }, now));
  assert.ok(!matches(issue, { ...filters, categories: new Set(['security']) }, now));
  assert.ok(!matches({ ...issue, status: 'withdrawn' }, filters, now));
  assert.ok(!active({ ...issue, status: 'resolved' }));
});
test('time filter uses update time and severity sorting is deterministic', () => {
  const old = { ...issue, id: '2', severity: 'critical', updatedAt: now - 40 * day };
  assert.ok(!matches(old, filters, now));
  assert.ok(matches(old, { ...filters, days: 0 }, now));
  assert.equal([issue, old].sort(compareBy('severity'))[0], old);
  assert.equal([old, issue].sort(compareBy('updated'))[0], issue);
});
test('evidence links reject unsafe schemes and credentials', () => {
  assert.equal(evidenceUrl('javascript:alert(1)'), undefined);
  assert.equal(evidenceUrl('https://name:secret@example.org'), undefined);
  assert.equal(evidenceUrl('https://example.org/details'), 'https://example.org/details');
});
test('only the fork dashboard and public issue gateway are published', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  assert.equal(config.buildCommand, 'npm run build');
  assert.deepEqual(config.rewrites, [{ source: '/dashboard', destination: '/index.html' }]);
  assert.doesNotMatch(JSON.stringify(config), /worldmonitor|pro-test|blog-site/i);
  const ignore = readFileSync('.vercelignore', 'utf8').split(/\r?\n/);
  for (const rule of ['middleware.ts', 'api/*', '!api/issues/**']) assert.ok(ignore.includes(rule));
});
test('the web image runs the public issue server without the legacy sidecar or relay', () => {
  const runtime = readFileSync('Dockerfile', 'utf8').split(/^FROM /m).at(-1)!;
  assert.match(runtime, /COPY --from=build \/app\/dist \.\/dist/);
  assert.match(runtime, /COPY --from=build \/app\/runtime \.\/scripts/);
  assert.match(runtime, /CMD \["node", "scripts\/openmonitoring-server\.mjs"\]/);
  assert.match(runtime, /^USER node$/m);
  assert.doesNotMatch(runtime, /sidecar|nginx|relay|LOCAL_API_RESOURCE_DIR|\/app\/shared|\/app\/api/);
});

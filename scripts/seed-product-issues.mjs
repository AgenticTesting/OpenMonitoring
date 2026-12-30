#!/usr/bin/env node
// Public evidence only. Private QA records never enter the shared snapshot.
import { isMainModule } from './lib/main-module.mjs';
import { issueSources } from './lib/product-issue-sources.mjs';
import { publisherFamilyFor } from './shared/publisher-families.js';

export const PRODUCT_ISSUES_KEY = 'qa:product-issues:v1';
const REVOKED_URLS_KEY = 'news:digest:revoked-urls:v1';
const USER_AGENT = 'OpenMonitoring/1.0 (+https://github.com/AgenticTesting/OpenMonitoring)';
const HISTORY_MS = 90 * 86_400_000;
const SOURCE_BYTES = 4 * 1024 * 1024;
const SNAPSHOT_BYTES = 3_800_000;

async function fetchRecords(source, now, fetchImpl) {
  const response = await fetchImpl(source.url, {
    headers: { 'User-Agent': USER_AGENT, Accept: source.format || 'application/json', ...source.headers },
    signal: AbortSignal.timeout(8_000), redirect: 'error',
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > SOURCE_BYTES) {
    await response.body?.cancel();
    throw new Error('Invalid response or content length (HTTP ' + response.status + ')');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > SOURCE_BYTES) throw new Error('Oversized body');
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  const records = source.parse(source.format ? body : JSON.parse(body), source, now);
  const accepted = records.filter(i => i && i.updatedAt <= now && i.updatedAt > 0 && i.id.length <= 256);
  if (records.length && !accepted.length && source.interval === 5) throw new Error('Unreadable incident format');
  return accepted;
}

function withoutRevoked(issue, revoked) {
  if (!issue.evidence?.[0] || revoked.has(issue.evidence[0].url)) return null;
  const evidence = issue.evidence.filter(item => !revoked.has(item.url));
  const updates = issue.updates.filter(item => !revoked.has(item.url));
  return { ...issue, evidence, updates, verification: verification(issue, evidence) };
}

function verification(issue, evidence) {
  if (issue.verification === 'acknowledged') return 'acknowledged';
  return new Set(evidence.map(e => publisherFamilyFor(e.publisher))).size > 1 ? 'corroborated' : 'reported';
}

// The structured authority owns state for a given ID. Chronologically older
// payloads may add evidence but can never roll back a fix or close a reopening.
function mergeIssue(prior, incoming) {
  const official = incoming.verification === 'acknowledged';
  const authorityChange = incoming.id.startsWith('cve-') && (prior?.verification === 'acknowledged') !== official;
  const latest = !prior || (authorityChange ? official : incoming.updatedAt >= prior.updatedAt) ? incoming : prior;
  const other = latest === incoming ? prior : incoming;
  const evidence = [...new Map([...(other?.evidence ?? []), ...latest.evidence].map(e => [e.url, e])).values()];
  evidence.sort((a, b) => Number(b.url === latest.evidence[0].url) - Number(a.url === latest.evidence[0].url)
    || b.publishedAt - a.publishedAt);
  const retained = evidence.slice(0, 5);
  const startedAt = prior && incoming.id.startsWith('opss-') ? Math.min(prior.startedAt, incoming.startedAt) : latest.startedAt;
  const updates = [...(other?.updates ?? []), ...latest.updates];
  if (prior && latest === incoming && prior.status !== incoming.status && !incoming.updates.length) {
    updates.push({ at: incoming.updatedAt, text: 'Status changed from ' + prior.status + ' to ' + incoming.status + '.', url: incoming.evidence[0].url });
  }
  const timeline = new Map(updates.map(update => [update.at + ':' + update.text, update]));
  return {
    ...latest, startedAt, evidence: retained, verification: verification(latest, retained),
    updates: [...timeline.values()].sort((a, b) => b.at - a.at).slice(0, 6),
  };
}

function compactIssues(byId, now, live, retainedSources) {
  // Never resolve an event because it disappeared from a paginated feed.
  // Preserve older ongoing issues only while the provider still lists them.
  const candidates = [...byId.values()].filter(issue => issue.updatedAt >= now - HISTORY_MS
    || (!['resolved', 'withdrawn'].includes(issue.status) && (live.has(issue.id)
      || (!issue.id.startsWith('report-') && retainedSources.has(issue.evidence[0].publisher)))));
  // A Google News redirect can mirror a publisher's own feed under a
  // different URL. Only match articles with the same newsroom, title and
  // publication instant. Provider incidents can legitimately reuse titles.
  const articleKey = issue => JSON.stringify([
    publisherFamilyFor(issue.evidence[0].publisher), issue.startedAt, issue.title,
  ]);
  const syndicated = issue => issue.evidence[0].url.startsWith('https://news.google.com/');
  const direct = new Set(candidates
    .filter(issue => issue.id.startsWith('report-') && !syndicated(issue))
    .map(articleKey));
  const priority = issue => Number(['monitoring', 'investigating'].includes(issue.status));
  candidates.sort((a, b) => priority(b) - priority(a) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const issues = [];
  let bytes = 0;
  for (const issue of candidates) {
    if (issue.id.startsWith('report-') && syndicated(issue) && direct.has(articleKey(issue))) continue;
    bytes += Buffer.byteLength(JSON.stringify(issue)) + 1;
    if (bytes > SNAPSHOT_BYTES) break;
    issues.push(issue);
  }
  return issues;
}

// Called by both the local server (no credentials or storage required) and
// the scheduled seed. Skipped providers retain their own observation times.
export async function collectProductIssues(previous, {
  now = Date.now(), fetchImpl = (...args) => globalThis.fetch(...args),
  revoked = new Set(), radarToken = process.env.CLOUDFLARE_API_TOKEN,
} = {}) {
  if (previous != null && (!Array.isArray(previous.issues) || !Array.isArray(previous.sources))) {
    throw new Error('Unreadable product issue snapshot');
  }
  const prior = new Map(previous?.sources.map(source => [source.name, source]));
  const sources = issueSources(now, radarToken);
  const byId = new Map();
  const live = new Set();
  for (const issue of previous?.issues ?? []) {
    const safe = withoutRevoked(issue, revoked);
    if (safe) byId.set(issue.id, safe);
  }
  // At most one request per configured provider. Process the settled values
  // in catalog order so completion timing cannot change evidence ordering.
  const results = await Promise.allSettled(sources.map(source => {
    const last = prior.get(source.name);
    const cadence = source.interval * 60_000;
    if (last && Math.floor(now / cadence) === Math.floor(last.checkedAt / cadence)) return null;
    return fetchRecords(source, now, fetchImpl);
  }));
  const health = sources.map((source, index) => {
    const result = results[index];
    const last = prior.get(source.name);
    if (result.status === 'rejected') {
      const lastSuccessAt = last?.lastSuccessAt ?? 0;
      return { name: source.name, checkedAt: now, lastSuccessAt, count: last?.count ?? 0, status: lastSuccessAt ? 'stale' : 'unavailable' };
    }
    if (result.value === null) return last;
    const contributed = new Set();
    for (const item of result.value) {
      const issue = withoutRevoked(item, revoked);
      if (!issue) continue;
      byId.set(issue.id, mergeIssue(byId.get(issue.id), issue));
      contributed.add(issue.id);
      live.add(issue.id);
    }
    return { name: source.name, checkedAt: now, lastSuccessAt: now, status: 'ok', count: contributed.size };
  });
  const retained = new Set(health.filter(s => s.lastSuccessAt && s.lastSuccessAt !== now).map(s => s.name));
  return { issues: compactIssues(byId, now, live, retained), sources: health, generatedAt: now };
}

async function main() {
  // Import the seeder kernel only for a worker run. Its Redis instrumentation
  // must not wrap the Vite server's global fetch when importing the collector.
  const { getRedisCredentials, loadEnvFile, readSeedSnapshot, redisCommand, runSeed } = await import('./_seed-utils.mjs');
  loadEnvFile(import.meta.url);
  if (process.argv.includes('--dry-run')) {
    const snapshot = await collectProductIssues();
    console.table(snapshot.sources.map(({ name, status, count }) => ({ name, status, count })));
    console.log(snapshot.issues.length + ' public issues, ' + Buffer.byteLength(JSON.stringify(snapshot)) + ' bytes. No writes.');
    return;
  }
  const { url, token } = getRedisCredentials();
  await runSeed('qa', 'product-issues', PRODUCT_ISSUES_KEY, async () => {
    const [previous, revocations] = await Promise.all([
      readSeedSnapshot(PRODUCT_ISSUES_KEY, { strict: true }),
      redisCommand(url, token, ['SMEMBERS', REVOKED_URLS_KEY]),
    ]);
    if (!Array.isArray(revocations.result)) throw new Error('Unreadable revocation list');
    const result = await collectProductIssues(previous, { revoked: new Set(revocations.result) });
    for (const source of result.sources) {
      if (source.status !== 'ok') console.warn('[product-issues] ' + source.name + ' ' + source.status);
    }
    if (!result.sources.some(source => source.status === 'ok' && source.checkedAt === result.generatedAt)) {
      throw new Error('No current product issue source could be read');
    }
    return result;
  }, {
    ttlSeconds: 90 * 86_400,
    maxStaleMin: 15, sourceVersion: 'public-product-evidence-v1', schemaVersion: 1,
    validateFn: data => Array.isArray(data.issues) && data.sources.length > 0,
    declareRecords: data => data.issues.length, zeroIsValid: true,
  });
}

if (isMainModule(import.meta.url, process.argv[1])) {
  main().catch(error => {
    console.error('[product-issues]', error.message);
    process.exitCode = 1;
  });
}

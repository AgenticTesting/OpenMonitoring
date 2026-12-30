// Shared by the Node dashboard and the Edge issues gateway. Publication is
// checked at the source on every read. Never serve withdrawn data from a cache.
const FINDINGS_URL = 'https://www.openwright.ai/api/v1/openmonitoring/findings';
const ASSESSMENT_URL = 'https://www.worlddigitalreport.com/api/openmonitoring/assess';
const severityLevels = new Set(['critical', 'high', 'medium', 'low', 'unknown']);
const positive = value => Number.isSafeInteger(value) && value > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const findingId = /^ow-[A-Za-z0-9_-]{1,250}$/;

function unavailable() {
  return Object.assign(new Error('Public findings unavailable'), { statusCode: 503 });
}

async function upstream(url, body) {
  const token = process.env.OPENMONITORING_TOKEN;
  if (!token) throw unavailable();
  try {
    return await globalThis.fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        'User-Agent': 'OpenMonitoring/1.0 (+https://github.com/AgenticTesting/OpenMonitoring)',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(body ? 30000 : 10000),
    });
  } catch {
    throw unavailable();
  }
}

// Deliberately rebuild the public shape. A future upstream diagnostic field
// must never expose a requester, an artifact, or the underlying run config.
function publicFinding(item) {
  const product = item?.products?.[0];
  const link = item?.evidence?.[0];
  if (!findingId.test(item?.id) || typeof item.runId !== 'string' || !item.runId
      || !positive(item.runCount) || !positive(item.assessedAt) || !positive(item.startedAt)
      || !positive(item.updatedAt) || !severityLevels.has(item.severity)
      || ![item.title, item.summary, item.workaround, product?.brand, product?.name, link?.url]
        .every(value => typeof value === 'string')
      || !item.title || !/^https:\/\/(?:www\.)?openwright\.ai\/results\/public\/[a-zA-Z0-9_-]+(?:\/files\/[a-zA-Z0-9._-]+\.html)?\/?$/.test(link.url)) {
    throw unavailable();
  }
  return {
    id: item.id, title: item.title, summary: item.summary, category: 'bug',
    severity: item.severity, status: 'reported', verification: 'reported',
    startedAt: item.startedAt, updatedAt: item.updatedAt, workaround: item.workaround,
    products: [{ brand: product.brand, name: product.name, version: '' }],
    locations: [], globalImpact: false, updates: [],
    evidence: [{ publisher: 'OpenWright.AI', url: link.url, title: 'OpenWright.AI assessment', publishedAt: item.assessedAt }],
    runId: item.runId, runCount: item.runCount, assessedAt: item.assessedAt,
    grade: typeof item.grade === 'string' ? item.grade : '', score: count(item.score) ? item.score : -1,
  };
}

export async function searchPublished({ q = '', page = 1, days = 0, severity = '', order = '' }) {
  if (typeof q !== 'string' || q.length > 256 || /[\x00-\x1f]/.test(q)
      || !positive(page) || page > 100000 || ![0, 1, 7, 30, 90].includes(days)
      || (severity && !severityLevels.has(severity))) {
    throw Object.assign(new Error('Invalid search'), { statusCode: 400 });
  }
  const url = new URL(FINDINGS_URL);
  url.search = new URLSearchParams({
    q: q.trim(), page: String(page), days: String(days), severity,
    order: !q && order === 'severity' ? 'severity' : 'updated',
  }).toString();
  const response = await upstream(url.toString());
  if (!response.ok) throw unavailable();
  const result = await response.json().catch(() => null);
  if (!positive(result?.generatedAt) || !count(result.total) || !count(result.runs)
      || !Array.isArray(result.issues) || result.issues.length > 50 || result.total < result.issues.length
      || typeof result.siteFound !== 'boolean' || typeof result.complete !== 'boolean') throw unavailable();
  return {
    issues: result.issues.map(publicFinding), total: result.total, runs: result.runs,
    generatedAt: result.generatedAt, siteFound: result.siteFound, complete: result.complete,
  };
}

export async function publishedDetail(id) {
  if (!findingId.test(id)) return {};
  const response = await upstream(FINDINGS_URL + '/' + encodeURIComponent(id));
  if (response.status === 404) return {};
  if (!response.ok) throw unavailable();
  const result = await response.json().catch(() => null);
  if (result?.issue?.id !== id) throw unavailable();
  return { issue: publicFinding(result.issue) };
}

// Use a non-reversible visitor identifier for shared rate limits. No client
// identity, arbitrary headers or raw visitor address pass to WDR.
async function visitorKey(ip) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(process.env.OPENMONITORING_TOKEN),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const tag = await crypto.subtle.sign('HMAC', key, encoder.encode('assessment:' + ip));
  return Array.from(new Uint8Array(tag), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function submitAssessment(request, ip) {
  const { url, email, publish = false } = request ?? {};
  if (typeof url !== 'string' || url.length > 2048 || typeof publish !== 'boolean'
      || typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { status: 'invalid' };
  }
  let site;
  try { site = new URL(url); } catch { return { status: 'invalid' }; }
  if (!['http:', 'https:'].includes(site.protocol) || site.username || site.password || site.port
      || !site.hostname.includes('.') || /^[\d.]+$/.test(site.hostname)) return { status: 'invalid' };
  if (!process.env.OPENMONITORING_TOKEN) return { status: 'unavailable' };
  try {
    const response = await upstream(ASSESSMENT_URL, {
      url: site.origin, email, publish, visitor: await visitorKey(ip || 'unknown'),
    });
    if (response.status === 429) return { status: 'rate_limited' };
    if (response.status === 422) return { status: 'invalid' };
    if (response.status === 409) return { status: 'in_progress' };
    if (response.ok && (await response.json())?.status === 'queued') return { status: 'queued' };
  } catch { /* No retry of a potentially accepted submission. */ }
  return { status: 'unavailable' };
}

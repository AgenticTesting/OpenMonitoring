// Provider adapters only. A successful status-page request is never a health
// observation. In particular, issue lifecycle is read from explicit records.
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { decodeHtmlEntities } from '../_html-entities.mjs';
import catalog from '../shared/news-catalog.json' with { type: 'json' };
import allowedDomains from '../shared/rss-allowed-domains.json' with { type: 'json' };
import places from '../data/outbreak-places.json' with { type: 'json' };
import { countryNameToIso2 } from '../shared/country-name-to-iso2.cjs';
import { countryCentroid } from './country-centroid.mjs';

const DAY = 86_400_000;
const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const xml = new XMLParser({ processEntities: false, parseTagValue: false, ignoreAttributes: false });
const time = value => typeof value === 'string' ? Date.parse(value) || 0 : 0;
const text = (value, limit = 250) => typeof value === 'string'
  ? decodeHtmlEntities(value.replace(/<[^>]{1,1000}>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, limit) : '';
const product = (brand, name, version = '') => ({ brand: text(brand, 80), name: text(name, 120), version: text(version, 80) });
const digestId = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const rows = (list, cap) => {
  if (!Array.isArray(list)) throw new Error('Expected an array of provider records');
  return list.slice(0, cap);
};

// Public links are supplied by a fixed set of providers. Avoid redirects to
// arbitrary external hosts, embedded credentials or article URLs as fetch inputs.
function sourceLink(value, origin) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.origin !== origin || url.href.length > 1024) return '';
    return url.href;
  } catch { return ''; }
}

function record({ id, title, summary, category, severity = 'unknown', status = 'reported',
  verification = 'acknowledged', startedAt, updatedAt, products, locations = [], globalImpact = false,
  publisher, url, updates = [], workaround = '' }) {
  if (!id || !text(title) || !url || !startedAt || !updatedAt || updatedAt < startedAt) return null;
  const evidence = [{ publisher, url, publishedAt: startedAt, title: text(title) }];
  return {
    id, title: text(title), summary: text(summary, 320), category, severity, status, verification,
    startedAt, updatedAt, products: products.slice(0, 8), locations, globalImpact, evidence,
    updates: updates.filter(update => update.at && update.text && update.at <= updatedAt)
      .map(update => ({ at: update.at, text: text(update.text, 240), url })),
    workaround: text(workaround, 300),
  };
}

function countryLocation(code, label) {
  const point = countryCentroid(code);
  return point && { label: label || countryNames.of(code), countryCode: code, lat: point.lat, lon: point.lng, scope: 'country' };
}

// Use the repository's GeoNames city and administrative-seat coordinates only
// within the country named by the source. Phoenix is excluded by the headline
// gazetteer as an ambiguous word. Its structured name uses the same point as
// server/_shared/city-coords.ts. Fall back to country precision when necessary.
function placeLocation(code, name, label, scope) {
  const key = code + ':' + name;
  const canonical = key === 'DE:Frankfurt' ? 'Frankfurt am Main' : name;
  const point = key === 'US:Phoenix' ? [name, 33.4484, -112.074]
    : places[code]?.find(([place]) => place === canonical);
  return point ? { label, countryCode: code, lat: point[1], lon: point[2], scope } : countryLocation(code);
}

function cloudflareLocations(components) {
  const result = new Map();
  for (const component of components) {
    const match = text(component.name).match(/^([^,]+), (.+?) - \([A-Z]{3}\)$/);
    if (!match) continue;
    const code = countryNameToIso2(match[2]);
    if (!code) continue;
    const location = placeLocation(code, match[1], match[1] + ', ' + match[2], 'city');
    if (location) result.set(location.label, location);
  }
  return [...result.values()];
}

// ISO countries for the regions named in the provider's location arrays.
// https://docs.cloud.google.com/compute/docs/regions-zones
const googleCountries = {
  'us-central1': 'US', 'us-east1': 'US', 'us-east4': 'US', 'us-east5': 'US', 'us-south1': 'US',
  'us-west1': 'US', 'us-west2': 'US', 'us-west3': 'US', 'us-west4': 'US',
  'northamerica-northeast1': 'CA', 'northamerica-northeast2': 'CA', 'northamerica-south1': 'MX',
  'southamerica-east1': 'BR', 'southamerica-west1': 'CL', 'africa-south1': 'ZA',
  'asia-east1': 'TW', 'asia-east2': 'HK', 'asia-northeast1': 'JP', 'asia-northeast2': 'JP',
  'asia-northeast3': 'KR', 'asia-south1': 'IN', 'asia-south2': 'IN', 'asia-southeast1': 'SG',
  'asia-southeast2': 'ID', 'asia-southeast3': 'TH', 'australia-southeast1': 'AU', 'australia-southeast2': 'AU',
  'europe-central2': 'PL', 'europe-north1': 'FI', 'europe-north2': 'SE', 'europe-southwest1': 'ES',
  'europe-west1': 'BE', 'europe-west2': 'GB', 'europe-west3': 'DE', 'europe-west4': 'NL',
  'europe-west6': 'CH', 'europe-west8': 'IT', 'europe-west9': 'FR', 'europe-west10': 'DE', 'europe-west12': 'IT',
  'me-central1': 'QA', 'me-central2': 'SA', 'me-west1': 'IL',
};

function google(data, source, now) {
  return rows(data, 100).map(item => {
    if (!/^[\w-]+$/.test(item.id ?? '')) return null;
    const ended = time(item.end) > 0 && time(item.end) <= now;
    const regions = ended ? item.previously_affected_locations : item.currently_affected_locations;
    const locations = [];
    for (const { id, title } of regions ?? []) {
      if (!Object.hasOwn(googleCountries, id)) continue;
      const label = text(title) || id;
      const point = placeLocation(googleCountries[id], label.replace(/ \(.+\)$/, ''), label, 'region');
      if (point) locations.push(point.scope === 'country' ? { ...point, label } : point);
    }
    const products = (item.affected_products ?? []).map(p => product('Google', p.title || p.current_title));
    return record({
      id: 'gcp-' + item.id, title: item.external_desc, category: 'outage',
      summary: item.most_recent_update?.text, publisher: source.name, url: source.origin + '/incidents/' + item.id,
      severity: ['high', 'medium', 'low'].includes(item.severity) ? item.severity : 'unknown',
      startedAt: time(item.begin), updatedAt: time(item.modified) || time(item.end) || time(item.created),
      status: ended ? 'resolved' : 'investigating', locations,
      globalImpact: regions?.some(region => region.id === 'global') ?? false,
      products: products.length ? products : [product('Google', item.service_name || 'Google Cloud')],
      updates: (item.updates ?? []).map(update => ({ at: time(update.when), text: update.text })),
    });
  });
}

function statusPage(data, source) {
  return rows(data.incidents, 50).map(item => {
    if (!/^[\w-]+$/.test(item.id ?? '') || !['investigating', 'identified', 'monitoring', 'resolved', 'postmortem'].includes(item.status)) return null;
    const status = ['resolved', 'postmortem'].includes(item.status) ? 'resolved'
      : item.status === 'monitoring' ? 'monitoring' : 'investigating';
    const updates = (item.incident_updates ?? []).map(u => ({ at: time(u.display_at || u.created_at), text: u.body }));
    const category = /\b(builds?|deployments?|deploys?|release downloads?|rollouts?|ci\/cd)\b/i.test(item.name) ? 'production'
      : source.slug === 'cloudflare' && /interconnect|network|packet loss|route leak/i.test(item.name) ? 'network' : 'outage';
    const components = item.components ?? [];
    const products = components.filter(c => c.name && !/ - \([A-Z]{3}\)$/.test(c.name)).map(c => product(source.brand, c.name));
    return record({
      id: source.slug + '-' + item.id, title: item.name, summary: updates[0]?.text,
      category, status, publisher: source.name, url: source.origin + '/incidents/' + item.id,
      startedAt: time(item.started_at || item.created_at), updatedAt: time(item.updated_at || item.created_at),
      severity: ({ critical: 'critical', major: 'high', minor: 'medium' })[item.impact] ?? 'unknown',
      locations: source.slug === 'cloudflare' ? cloudflareLocations(components) : [],
      products: products.length ? products : [product(source.brand, source.name)], updates,
    });
  });
}

function radar(data, source, now) {
  if (data.success !== true || data.errors?.length || data.configured === false) throw new Error('Radar unavailable');
  return rows(data.result?.annotations, 50).map(item => {
    if (!item.id || !item.outage) return null;
    const locations = [...new Set(item.locations ?? [])].map(code => countryLocation(code)).filter(Boolean);
    const ended = time(item.endDate) > 0 && time(item.endDate) <= now;
    return record({
      id: 'radar-' + item.id, title: 'Internet disruption' + (locations.length ? ' in ' + locations.map(l => l.label).join(', ') : ''),
      summary: item.description, category: 'network', publisher: source.name,
      url: sourceLink(item.linkedUrl, 'https://radar.cloudflare.com') || 'https://radar.cloudflare.com/outage-center',
      status: ended ? 'resolved' : 'reported', startedAt: time(item.startDate), updatedAt: time(ended ? item.endDate : item.startDate),
      products: (item.asnsDetails ?? []).map(asn => product(asn.name, 'Internet access')), locations,
    });
  });
}

function vscode(data, source) {
  return rows(data, 30).map(item => {
    if (item.pull_request || !Number.isInteger(item.number) || !['open', 'closed'].includes(item.state)) return null;
    const labels = new Set(item.labels?.map(l => l.name));
    if (!labels.has('bug')) return null;
    const closed = item.state === 'closed';
    const status = closed ? item.state_reason === 'completed' ? 'resolved' : 'withdrawn' : 'reported';
    return record({
      id: 'vscode-' + item.number, title: item.title, category: 'bug', status,
      summary: 'Visual Studio Code #' + item.number + ' · ' + (item.state_reason || item.state).replaceAll('_', ' '),
      verification: labels.has('confirmed') || labels.has('verified') || status === 'resolved' ? 'acknowledged' : 'reported',
      publisher: source.name, url: 'https://github.com/microsoft/vscode/issues/' + item.number,
      startedAt: time(item.created_at), updatedAt: time(item.updated_at), products: [product('Microsoft', 'Visual Studio Code')],
    });
  });
}

function firefox(data, source) {
  return rows(data.bugs, 30).map(item => {
    if (!Number.isInteger(item.id) || !item.status || /^(intermittent |.*TEST-UNEXPECTED-)/i.test(item.summary)) return null;
    const fixed = item.resolution === 'FIXED';
    return record({
      id: 'firefox-' + item.id, title: item.summary, category: 'bug',
      summary: 'Firefox #' + item.id + ' · ' + text(item.component) + ' · ' + (item.resolution || item.status),
      status: fixed ? 'resolved' : item.resolution ? 'withdrawn' : item.status === 'ASSIGNED' ? 'investigating' : 'reported',
      verification: item.status === 'UNCONFIRMED' || (item.resolution && !fixed) ? 'reported' : 'acknowledged',
      severity: ({ S1: 'critical', S2: 'high', S3: 'medium', S4: 'low' })[item.severity] ?? 'unknown',
      publisher: source.name, url: source.origin + '/show_bug.cgi?id=' + item.id,
      startedAt: time(item.creation_time), updatedAt: time(item.last_change_time),
      products: [product('Mozilla', 'Firefox', item.version === 'unspecified' ? '' : item.version)],
    });
  });
}

// History timestamps on Windows release health pages are Pacific local time.
const pacific = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'longOffset' });
function pacificTime(value) {
  if (!value) return 0;
  const clock = value.replace(', ', 'T');
  const guess = time(clock + '-08:00');
  if (!guess) return 0;
  const offset = pacific.formatToParts(guess).find(p => p.type === 'timeZoneName').value.slice(3);
  return time(clock + offset);
}

function windows(html, source) {
  const parts = html.split(/<div id="(\d+msgdesc)"><\/div>/i);
  if (parts.length === 1) throw new Error('Missing Windows release health history');
  const issues = [];
  for (let i = 1; i < parts.length && i < 100; i += 2) {
    const detail = parts[i + 1];
    const title = detail.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1];
    const history = text(detail.split('</table>')[0], 2000);
    const state = history.match(/\b(Resolved|Mitigated|Investigating|Confirmed)\b/i)?.[1]?.toLowerCase();
    const startedAt = pacificTime(history.match(/Opened: (\d{4}-\d\d-\d\d, \d\d:\d\d) PT/)?.[1]);
    const updatedAt = pacificTime(history.match(/(?:Last updated|Resolved): (\d{4}-\d\d-\d\d, \d\d:\d\d) PT/)?.[1]);
    if (!state || !startedAt || !updatedAt) throw new Error('Unknown Windows release health layout');
    const version = history.match(/OS Build ([\d.]+)/)?.[1];
    const paragraphs = Array.from(detail.matchAll(/<p class="font-size-sm">([\s\S]*?)<\/p>/g), m => text(m[1], 320));
    issues.push(record({
      id: 'win11-' + parts[i], title, summary: paragraphs[0], category: 'bug', publisher: source.name,
      status: state === 'resolved' ? 'resolved' : state === 'mitigated' ? 'monitoring' : 'investigating',
      url: source.url + '#' + parts[i], startedAt, updatedAt, products: [product('Microsoft', 'Windows 11', version ? '25H2 · ' + version : '25H2')],
      workaround: paragraphs.find(p => /^Workaround:/i.test(p))?.replace(/^Workaround:\s*/i, ''),
    }));
  }
  return issues;
}

const electronic = /\b(power banks?|battery packs?|batteries|lithium-ion|usb|chargers?|charging stations?|power adapters?|phones?|smartphones?|smartwatches?|tablets?|laptops?|chromebooks?|notebooks?|computers?|cameras?|routers?|monitors?|headphones?|earbuds?|speakers?|in-home locators?|drones?|printers?|graphics cards?|gaming consoles?)\b/i;
function cpsc(data, source) {
  return rows(data, 500).map(item => {
    const devices = item.Products?.filter(p => electronic.test(p.Name));
    if (!item.RecallID || !devices?.length) return null;
    const startedAt = time(item.RecallDate?.slice(0, 10));
    const brand = item.Title?.match(/^(.{1,60}?)(?: expands)? recalls? /i)?.[1] ?? '';
    return record({
      id: 'cpsc-' + item.RecallID, title: item.Title, summary: item.Hazards?.[0]?.Name || item.Description,
      category: 'hardware', publisher: source.name,
      url: sourceLink(item.URL, 'https://www.cpsc.gov') || sourceLink(item.URL, 'https://cpsc.gov'),
      startedAt, updatedAt: time(item.LastPublishDate?.slice(0, 10)) || startedAt,
      products: devices.map(p => product(p.Name.startsWith(brand) ? brand : '', p.Name, p.Model)),
      locations: [countryLocation('US', 'United States · recall scope')],
    });
  });
}

function ukSafety(data, source) {
  return rows(data.results, 100).map(item => {
    if (!item.content_id || !item.link?.startsWith('/product-safety-alerts-reports-recalls/') || !electronic.test(item.title)) return null;
    // OPSS may reissue one notice under a new content UUID and URL. The
    // trailing case number persists across those editorial corrections.
    const caseNumber = item.title.match(/\((\d{4}-\d{4})\)$/)?.[1];
    const name = item.title.replace(/^Product (?:Recall|Safety Report|Safety Alert):\s*/i, '').replace(/(?: sold via .*)? \([\d-]+\)$/, '');
    return record({
      id: 'opss-' + (caseNumber || item.content_id), title: item.title, summary: item.description, category: 'hardware',
      publisher: source.name, url: source.origin + item.link, startedAt: time(item.public_timestamp), updatedAt: time(item.public_timestamp),
      products: [product('', name)], locations: [countryLocation('GB', 'United Kingdom · notice scope')],
    });
  });
}

function kev(data, source, now) {
  if (!data.count || data.count !== data.vulnerabilities?.length) throw new Error('Incomplete KEV catalog');
  return rows(data.vulnerabilities, 10000).filter(item => time(item.dateAdded) >= now - 90 * DAY).map(item => {
    if (!/^CVE-\d{4}-\d{4,}$/.test(item.cveID ?? '')) return null;
    return record({
      id: item.cveID.toLowerCase(), title: item.cveID + ' · ' + item.vulnerabilityName, summary: item.shortDescription,
      category: 'security', publisher: source.name, url: source.origin + '/known-exploited-vulnerabilities-catalog?search_api_fulltext=' + item.cveID,
      startedAt: time(item.dateAdded), updatedAt: time(item.dateAdded), products: [product(item.vendorProject, item.product)],
      workaround: item.requiredAction,
    });
  });
}

const aiLabels = ['AI News', 'Anthropic News', 'MIT Tech Review AI', 'The Verge AI'];
const newsLabels = ['The Record', 'DataBreaches.net', 'BleepingComputer', 'Krebs Security', "Tom's Hardware", 'Semiconductor News', ...aiLabels];
const brandPatterns = [
  ['Microsoft', /Microsoft|Windows|Xbox/i], ['Google', /Google|Gemini|Android|Chrome\b/i], ['Apple', /Apple|iOS\b|macOS|iPhone/i],
  ['Anthropic', /Anthropic|Claude/i], ['OpenAI', /OpenAI|ChatGPT/i], ['Meta', /\bMeta\b|Facebook|WhatsApp|Instagram/i],
  ['Samsung', /Samsung/i], ['NVIDIA', /Nvidia/i], ['AMD', /\bAMD\b/], ['Intel', /\bIntel\b/i], ['TSMC', /TSMC/i],
  ['Sony', /\bPlayStation\b/i],
];

function newsCategory(title, source) {
  if (/^(?:who|why|how|what)\b|\b(?:indicted|sentenced|arrested|tax fraud)\b/i.test(title)) return '';
  if (/\b(ai|chatbots?|chatgpt|openai|anthropic|claude|gemini|llms?)\b/i.test(title)
    && /\b(bias(?:ed|es)?|discriminat\w+|racis\w+|sexist|hallucinat\w+|jailbr[eo]\w+|deceiv\w+|cheat\w*|manipulat\w+|unsafe|harmful)\b|(?:bypass|break|evade|ignore|defeat|fail)\w* .{0,30}(?:guardrails?|safeguards?|safety controls?)|guardrails? (?:fail|broken)|silently scanned|training AI on .{0,15}personal data/i.test(title)) return 'ai';
  if (aiLabels.includes(source)) return '';
  if (/production (?:halt|suspend|delay|fault|fail|issue|defect)|manufacturing (?:defect|fault|issue)|yield (?:issue|problem)|factory (?:shutdown|fire|outage)|(?:halts?|stops?|suspends?) .{0,30}production/i.test(title)) return 'production';
  if (source === 'Semiconductor News') return '';
  if (/data (?:theft|breach|exposure|leak)|cyberattack|ransomware|hackers? (?:steal|breach|target|stole|exploit)|\bbreach(?:ed)?\b|zero.day|security flaw|vulnerabilit/i.test(title)) return 'security';
  if (/\b(?:recall\w*|defect\w*|overheat\w*|catch(?:es)? fire)\b/i.test(title) && electronic.test(title)) return 'hardware';
  if (/\b(?:crash(?:es|ing)?|regression|glitch|bugs?|boot loop|bluescreen)\b/i.test(title)) return 'bug';
  return '';
}

function news(body, source) {
  const parsed = xml.parse(body);
  const channel = parsed.rss?.channel || parsed.feed;
  const entries = channel?.item || channel?.entry;
  if (!channel?.title || !entries) throw new Error('Missing RSS or Atom entries');
  const aggregator = source.origin === 'https://news.google.com';
  return rows([entries].flat(), 100).map(item => {
    const link = typeof item.link === 'string' ? item.link
      : [item.link].flat().find(value => value?.['@_rel'] === 'alternate')?.['@_href'];
    const url = sourceLink(decodeHtmlEntities(link), source.origin);
    const publisher = aggregator ? text(item.source?.['#text'], 80) : source.name;
    if (!publisher || !url) return null;
    const raw = text(item.title?.['#text'] ?? item.title);
    const title = raw.endsWith(' - ' + publisher) ? raw.slice(0, -publisher.length - 3) : raw;
    const category = newsCategory(title, source.name);
    if (!category) return null;
    const brands = brandPatterns.filter(([, pattern]) => pattern.test(title));
    const at = time(item.pubDate || item.published || item.updated);
    // A report on a specific vulnerability can support that advisory. Never
    // merge a reported intrusion with a vulnerability based on its CVE alone.
    const cves = title.match(/\bCVE-\d{4}-\d{4,}\b/gi);
    const singleCve = category === 'security' && cves?.length === 1 && !/breach|theft|intrusion|attack|hack|leak|ransomware/i.test(title);
    return record({
      id: singleCve ? cves[0].toLowerCase() : 'report-' + digestId(url), title, category, publisher, url, startedAt: at, updatedAt: time(item.updated) || at,
      verification: 'reported', products: brands.map(([brand]) => product(brand, '')),
    });
  });
}

export function issueSources(now, radarToken) {
  const sources = [
    { name: 'Google Cloud', url: 'https://status.cloud.google.com/incidents.json', interval: 5, parse: google },
    ...[
      { name: 'Cloudflare', slug: 'cloudflare', url: 'https://www.cloudflarestatus.com/api/v2/incidents.json' },
      { name: 'GitHub', slug: 'github', url: 'https://www.githubstatus.com/api/v2/incidents.json' },
      { name: 'Vercel', slug: 'vercel', url: 'https://www.vercel-status.com/api/v2/incidents.json' },
      { name: 'Claude', slug: 'claude', url: 'https://status.claude.com/api/v2/incidents.json' },
      { name: 'OpenAI', slug: 'openai', url: 'https://status.openai.com/api/v2/incidents.json' },
      { name: 'Discord', slug: 'discord', url: 'https://discordstatus.com/api/v2/incidents.json' },
    ].map(source => ({ ...source, brand: source.name === 'Claude' ? 'Anthropic' : source.name, interval: 5, parse: statusPage })),
    { name: 'VS Code issues', url: 'https://api.github.com/repos/microsoft/vscode/issues?labels=bug&state=all&sort=updated&per_page=30', interval: 15, parse: vscode },
    { name: 'Mozilla Bugzilla', url: 'https://bugzilla.mozilla.org/rest/bug?product=Firefox&type=defect&limit=30&order=changeddate%20DESC&include_fields=id,summary,creation_time,last_change_time,status,resolution,severity,version,component', interval: 15, parse: firefox },
    { name: 'Windows release health', url: 'https://learn.microsoft.com/en-us/windows/release-health/status-windows-11-25h2', interval: 15, parse: windows, format: 'text/html' },
    { name: 'CISA KEV', url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', interval: 60, parse: kev },
    { name: 'US CPSC', url: 'https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallDateStart=' + new Date(now - 90 * DAY).toISOString().slice(0, 10), interval: 60, parse: cpsc },
    { name: 'UK OPSS', url: 'https://www.gov.uk/api/search.json?filter_format=product_safety_alert_report_recall&order=-public_timestamp&count=100&fields=title,description,link,public_timestamp,content_id', interval: 60, parse: ukSafety },
  ];
  for (const name of newsLabels) {
    const { url } = catalog.feeds.find(feed => feed.name === name);
    if (!allowedDomains.includes(new URL(url).hostname)) throw new Error('RSS domain missing from allowlist for ' + name);
    sources.push({ name, url, interval: 15, parse: news, format: 'application/rss+xml, application/atom+xml, application/xml, text/xml' });
  }
  if (radarToken) sources.push({
    name: 'Cloudflare Radar', url: 'https://api.cloudflare.com/client/v4/radar/annotations/outages?dateRange=28d&limit=50',
    interval: 15, parse: radar, headers: { Authorization: 'Bearer ' + radarToken },
  });
  return sources.map(source => ({ ...source, origin: new URL(source.url).origin }));
}

import type { ProductIssue } from '../../shared/product-issues';
import { severityOrder as risk } from '../../shared/product-issues';

export const categories: Record<string, string> = {
  outage: 'Service outages',
  bug: 'Software bugs',
  security: 'Security',
  ai: 'AI failures',
  hardware: 'Hardware',
  production: 'Production',
  network: 'Network',
};
export const severityOrder: readonly string[] = risk;
export const day = 86_400_000;
export const locationKey = (issue: ProductIssue) =>
  issue.globalImpact
    ? 'Global'
    : issue.locations.length
      ? issue.locations.map((place) => place.label).join(', ')
      : 'Location unknown';
export const isFinding = (issue: ProductIssue) => issue.id.startsWith('ow-');
export const active = (issue: ProductIssue) =>
  !isFinding(issue) && issue.status !== 'resolved' && issue.status !== 'withdrawn';
export const assessmentDate = (issue: ProductIssue) =>
  new Date(issue.assessedAt || issue.startedAt).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
export const brand = (issue: ProductIssue) =>
  issue.products[0]?.brand || issue.products[0]?.name || issue.evidence[0]?.publisher || '';
export const textLabel = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const dateLabel = (stamp: number) =>
  stamp > 0
    ? new Date(stamp).toLocaleString('en-GB', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'UTC',
      }) + ' UTC'
    : 'Time unavailable';

export function elapsed(stamp: number, now: number) {
  if (!stamp || stamp > now + 60_000) return 'Unknown';
  const minutes = Math.max(0, Math.floor((now - stamp) / 60_000));
  if (!minutes) return 'Just now';
  if (minutes < 60) return minutes + 'm ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ago';
  return Math.floor(minutes / 1440) + 'd ago';
}

export interface Filters {
  query: string;
  state: string;
  severity: string;
  days: number;
  region: string;
  categories: Set<string>;
}

export function matches(issue: ProductIssue, filters: Filters, now: number) {
  const { query, state, severity, days, region, categories } = filters;
  if (issue.status === 'withdrawn') return false;
  if (days && issue.updatedAt < now - days * day) return false;
  if (severity && issue.severity !== severity) return false;
  if (state && (state === 'active' ? !active(issue) : state !== issue.status)) return false;
  if (categories.size && !categories.has(issue.category)) return false;
  if (region === 'global' && !issue.globalImpact) return false;
  if (region === 'unknown' && (issue.globalImpact || issue.locations.length)) return false;
  if (
    region &&
    !['unknown', 'global'].includes(region) &&
    !issue.locations.some((location) => location.label === region)
  )
    return false;
  if (!query) return true;
  const haystack = [
    issue.id,
    issue.title,
    issue.summary,
    ...issue.products.flatMap((p) => [p.name, p.brand, p.version]),
    ...issue.evidence.map((e) => e.publisher),
  ]
    .join(' ')
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((term) => haystack.includes(term));
}

export function compareBy(order: string) {
  return (a: ProductIssue, b: ProductIssue) => {
    const diff =
      order === 'new'
        ? b.startedAt - a.startedAt
        : order === 'severity'
          ? severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity)
          : 0;
    return diff || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id);
  };
}

export function evidenceUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

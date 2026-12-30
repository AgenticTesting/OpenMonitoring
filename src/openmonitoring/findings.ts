import { searchFindings } from '../services/issues';
import { day } from './issues';

type Results = Awaited<ReturnType<typeof searchFindings>>;
type Criteria = Omit<Parameters<typeof searchFindings>[0], 'page'>;
const latest = { q: '', days: 0, severity: '', order: 'updated' };

// A pasted URL can contain private paths, query parameters or credentials.
// Only a site name or plain search terms ever belong in the search request.
export function findingQuery(input: string) {
  const text = input.trim();
  if (!text || text.includes('@')) return '';
  if (!/[/?#:\\]/.test(text)) return text;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text);
    return url.hostname.includes('.') ? url.hostname : '';
  } catch {
    return '';
  }
}

export class FindingSearch {
  coverage?: Results;
  results?: Results;
  loading = true;
  failed = false;
  private page = 0;
  private sequence = 0;
  private timer?: number;

  constructor(
    private criteria: () => Criteria,
    private render: () => void,
  ) {}

  async refresh() {
    try {
      this.coverage = await searchFindings({ ...latest, page: 1 });
    } catch {
      this.coverage = undefined;
      this.failed = true;
    }
    this.search();
    this.render();
  }

  search(debounce = false) {
    window.clearTimeout(this.timer);
    this.sequence++;
    this.results = undefined;
    this.page = 0;
    this.loading = !this.coverage && !this.failed;
    if (!this.coverage) return;
    this.failed = false;
    const { q, days, severity, order } = this.criteria();
    // Reuse the coverage page whenever it contains every in-window result,
    // or is already the requested first page of the complete archive.
    if (!q && !severity && order !== 'severity') {
      const { issues, total } = this.coverage;
      const within = days ? issues.filter((issue) => issue.updatedAt >= Date.now() - days * day) : issues;
      if (!days || within.length < issues.length || total === issues.length) {
        this.results = { ...this.coverage, issues: within, total: days ? within.length : total };
        this.page = 1;
        return;
      }
    }
    this.loading = true;
    if (debounce) this.timer = window.setTimeout(() => void this.load(), 250);
    else void this.load();
  }

  async load() {
    const request = ++this.sequence;
    const page = this.page + 1;
    this.loading = true;
    this.failed = false;
    try {
      const next = await searchFindings({ ...this.criteria(), page });
      if (request !== this.sequence) return false;
      // Never splice together pages from different consent snapshots.
      if (this.results && this.results.generatedAt !== next.generatedAt) {
        await this.refresh();
        return false;
      }
      this.results = this.results ? { ...next, issues: [...this.results.issues, ...next.issues] } : next;
      this.page = page;
    } catch {
      if (request !== this.sequence) return false;
      this.failed = true;
      this.results = undefined;
    }
    this.loading = false;
    this.render();
    return !this.failed;
  }
}

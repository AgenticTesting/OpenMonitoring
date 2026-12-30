import { listProductIssues, getProductIssue } from '../services/issues';
import type { ProductIssue, IssueSnapshot } from '../../shared/product-issues';
import {
  brand,
  active,
  categories,
  compareBy,
  dateLabel,
  day,
  elapsed,
  evidenceUrl,
  locationKey,
  matches,
  textLabel,
} from './issues';
import { icon } from './icons';
import { IssueMap } from './map';

function get<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.textContent = text;
  return node;
}
function button(cls: string, text: string, action: () => void) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
}
function external(url: string, text: string) {
  const target = evidenceUrl(url);
  if (!target) return el('span', '', text);
  const link = el('a', 'evidence-link', text);
  link.href = target;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.append(icon('link'));
  return link;
}
document.querySelectorAll<HTMLElement>('[data-icon]').forEach((n) => n.replaceWith(icon(n.dataset.icon!)));
const query = get<HTMLInputElement>('search');
const state = get<HTMLSelectElement>('state');
const severity = get<HTMLSelectElement>('severity');
const region = get<HTMLSelectElement>('region');
const time = get<HTMLSelectElement>('time');
const order = get<HTMLSelectElement>('order');
const dialog = get<HTMLDialogElement>('detail');
const list = get('list');
const chosen = new Set<string>();
let data: IssueSnapshot | undefined;
let focus: { ids: Set<string>; name: string } | undefined;
let shown: ProductIssue[] = [];
let busy = false;
let failure = false;
let detailId = '';
let detailRecord: ProductIssue | undefined;
let listLimit = 50;
const map = new IssueMap(get('map'), (issues, name) => {
  if (issues.length === 1) {
    const original = data?.issues.find((i) => i.id === issues[0]!.id);
    if (original) showIssue(original);
    return;
  }
  focus = { ids: new Set(issues.map((issue) => issue.id)), name };
  setExpanded(false);
  render();
  if (matchMedia('(max-width: 900px)').matches) get('selection').scrollIntoView({ block: 'center' });
});

function updateHealth() {
  const stale = data && Date.now() - data.generatedAt > 900_000;
  const degraded = data?.sources.filter((s) => s.status !== 'ok').length;
  const offline =
    failure || stale || !navigator.onLine || (data && !data.sources.some((s) => s.status === 'ok'));
  get('sources').dataset.health = offline ? 'offline' : data ? (degraded ? 'partial' : 'online') : 'loading';
  get('feed-status').textContent = offline
    ? 'Offline'
    : data
      ? degraded
        ? 'Partial coverage'
        : 'Live sources'
      : 'Connecting';
  get('timestamp').textContent = data
    ? 'Updated ' + dateLabel(data.generatedAt)
    : failure
      ? 'No snapshot available'
      : 'Waiting for source data';
  const notice = get('notice');
  notice.hidden = !offline;
  if (offline)
    notice.replaceChildren(
      el(
        'span',
        '',
        data?.issues.length
          ? 'Showing last known reports. Updates are delayed.'
          : 'Reports unavailable. Check your connection or the issue worker.',
      ),
      button('text-button', 'Retry', () => void refresh()),
    );
}

function setRegions() {
  const prior = region.value;
  const locations = new Set(data?.issues.flatMap((i) => i.locations.map((l) => l.label)));
  region.replaceChildren(
    new Option('Worldwide', ''),
    new Option('Global impact', 'global'),
    new Option('Location unknown', 'unknown'),
    ...Array.from(locations)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => new Option(name, name)),
  );
  if (locations.has(prior) || prior === 'unknown' || prior === 'global') region.value = prior;
}

function metric(name: string, value: number, symbol: string) {
  const item = el('div', 'stat');
  const glyph = el('span', 'stat-icon');
  glyph.append(icon(symbol));
  const label = el('div');
  label.append(el('span', '', name), el('strong', '', data ? value.toLocaleString() : '—'));
  item.append(glyph, label);
  return item;
}

function render(reset = true) {
  const now = Date.now();
  const filters = {
    query: query.value.trim(),
    state: state.value.toLowerCase(),
    severity: severity.value.toLowerCase(),
    days: Number(time.value),
    region: region.value,
    categories: new Set<string>(),
  };
  const base = (data?.issues ?? []).filter((i) => matches(i, filters, now));
  const filtered = base.filter((i) => !chosen.size || chosen.has(i.category)).sort(compareBy(order.value));
  if (focus && !filtered.some((i) => focus?.ids.has(i.id))) focus = undefined;
  shown = focus ? filtered.filter((i) => focus!.ids.has(i.id)) : filtered;
  const selection = get('selection');
  selection.hidden = !focus;
  if (focus) {
    const remove = button('quiet', focus.name, () => {
      focus = undefined;
      render();
    });
    remove.append(icon('close'));
    selection.replaceChildren(remove);
  }
  get('total').textContent = data ? String(shown.length) : '';
  get('metrics').replaceChildren(
    metric('Active issues', filtered.filter(active).length, 'pulse'),
    metric(
      'High & critical',
      filtered.filter((i) => active(i) && ['critical', 'high'].includes(i.severity)).length,
      'alert',
    ),
    metric('New in 24 hours', filtered.filter((i) => i.startedAt > now - day).length, 'clock'),
    metric('Resolved', filtered.filter((i) => i.status === 'resolved').length, 'check'),
  );
  get('mapped').textContent = data
    ? filtered.filter((i) => i.locations.length).length + ' of ' + filtered.length + ' mapped'
    : '';
  get('categories').replaceChildren(
    ...Object.entries(categories).map(([id, name]) => {
      const b = button('category', '', () => {
        if (chosen.has(id)) chosen.delete(id);
        else chosen.add(id);
        focus = undefined;
        render();
        get('categories')
          .querySelector<HTMLButtonElement>('[data-key="' + id + '"]')
          ?.focus({ preventScroll: true });
      });
      b.setAttribute('aria-pressed', String(chosen.has(id)));
      b.dataset.key = id;
      b.append(
        icon(id),
        el('span', '', name),
        el('b', '', data ? String(base.filter((i) => i.category === id).length) : '—'),
      );
      return b;
    }),
  );
  get<HTMLButtonElement>('all-categories').disabled = !chosen.size;
  const mapBase =
    region.value && !['global', 'unknown'].includes(region.value)
      ? filtered.map((i) => ({ ...i, locations: i.locations.filter((l) => l.label === region.value) }))
      : filtered;
  map.update(mapBase);
  if (reset) {
    list.scrollTop = 0;
    listLimit = 50;
  }
  renderList();
  updateHealth();
}

function issueRow(issue: ProductIssue) {
  const row = button('issue', '', () => showIssue(issue));
  row.dataset.risk = issue.severity;
  const head = el('span', 'issue-head');
  const badge = el('span', 'badge', textLabel(issue.severity));
  badge.prepend(el('i'));
  head.append(
    badge,
    el('span', 'kind', categories[issue.category] || issue.category),
    el('time', '', elapsed(issue.updatedAt, Date.now())),
  );
  const bottom = el('span', 'issue-bottom');
  bottom.append(el('strong', '', brand(issue)), el('span', 'state', textLabel(issue.status)));
  bottom.append(el('span', 'where', locationKey(issue)));
  row.append(head, el('span', 'issue-title', issue.title), bottom);
  return row;
}

function renderList() {
  const rows = shown.slice(0, listLimit).map(issueRow);
  list.replaceChildren(...rows);
  if (shown.length > listLimit)
    list.append(
      button('load-more', 'Show more issues', () => {
        const index = listLimit;
        listLimit += 50;
        renderList();
        list.querySelectorAll<HTMLButtonElement>('.issue')[index]?.focus({ preventScroll: true });
      }),
    );
  if (!shown.length) {
    const empty = el(
      'div',
      'empty',
      !data
        ? failure
          ? 'No reports available.'
          : 'Collecting provider reports…'
        : !data.issues.length
          ? data.sources.some((s) => s.status === 'ok')
            ? 'No reports in the current snapshot.'
            : 'No sources available.'
          : 'No issues match these filters.',
    );
    if (data?.issues.length) empty.append(button('text-button', 'Reset filters', resetFilters));
    list.append(empty);
  }
}

function showModal(title: string, context: string) {
  const close = button('icon-button', '', () => dialog.close());
  close.setAttribute('aria-label', 'Close');
  close.append(icon('close'));
  const heading = el('div', 'row');
  heading.append(el('span', 'eyebrow', context), close);
  const name = el('h2', '', title);
  name.id = 'detail-title';
  dialog.replaceChildren(heading, name);
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function section(name: string) {
  dialog.append(el('h3', '', name));
}
function fact(label: string, value: string) {
  const line = el('div', 'fact');
  line.append(el('span', 'sub', label), el('span', '', value));
  dialog.append(line);
}
function setLink(id: string) {
  const url = new URL(location.href);
  if (id) url.searchParams.set('issue', id);
  else url.searchParams.delete('issue');
  history.replaceState(null, '', url);
}
dialog.addEventListener('close', () => {
  if (detailId) setLink('');
  detailId = '';
  detailRecord = undefined;
});
dialog.addEventListener('click', (e) => {
  const box = dialog.getBoundingClientRect();
  if (
    e.target === dialog &&
    (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
  )
    dialog.close();
});

async function workspace(issue?: ProductIssue) {
  if (dialog.open) dialog.close();
  try {
    const { openWorkspace } = await import('./workspace');
    await openWorkspace(issue);
  } catch {
    showModal('Workspace unavailable', 'My workspace');
    dialog.append(el('p', '', 'Check your connection and try opening the workspace again.'));
  }
}

function showIssue(issue: ProductIssue) {
  detailRecord = issue;
  detailId = issue.id;
  setLink(issue.id);
  showModal(issue.title, categories[issue.category] || 'Issue report');
  const save = button('primary', 'Track & test', () => void workspace(issue));
  save.prepend(icon('save'));
  dialog.append(save);
  if (issue.summary && issue.summary !== issue.title) dialog.append(el('p', '', issue.summary));
  const verification =
    issue.verification === 'acknowledged' ? 'Officially acknowledged' : textLabel(issue.verification);
  fact('Evidence', verification);
  fact('Status', textLabel(issue.status));
  fact('Severity', textLabel(issue.severity));
  fact('Impact', locationKey(issue));
  fact('Reported', dateLabel(issue.startedAt));
  fact('Updated', dateLabel(issue.updatedAt));
  if (issue.products.length) {
    section('Affected products');
    for (const p of issue.products)
      dialog.append(
        el('p', 'product', Array.from(new Set([p.brand, p.name, p.version].filter(Boolean))).join(' · ')),
      );
  }
  if (issue.workaround) {
    section('Reported workaround');
    dialog.append(el('p', '', issue.workaround));
  }
  section('Source evidence');
  for (const source of issue.evidence) {
    dialog.append(
      el('small', 'sub', source.publisher + ' · ' + dateLabel(source.publishedAt)),
      external(source.url, source.title || source.publisher),
    );
  }
  if (issue.updates.length) section('Timeline');
  for (const update of issue.updates) {
    const item = el('div', 'event');
    item.append(external(update.url, dateLabel(update.at)), el('p', '', update.text));
    dialog.append(item);
  }
}
function showSources() {
  showModal('Global software and hardware issues', 'About OpenMonitoring');
  dialog.append(
    el(
      'p',
      '',
      'Track outages, bugs, crashes, security incidents and AI failures worldwide. Investigate the evidence, reproduce issues and verify fixes.',
    ),
  );
  section('Reading the map');
  dialog.append(
    el(
      'p',
      '',
      'Markers show documented service locations, affected regions or recall jurisdictions. Country markers are approximate. A report can affect multiple places. Global and unlocated reports remain in the feed.',
    ),
  );
  section('Evidence and testing');
  dialog.append(
    el(
      'p',
      '',
      'Reported items are claims. Corroboration counts independent publishers. Official acknowledgement means an authoritative source documented the issue. A public resolution and your own retest are recorded separately.',
    ),
  );
  section('Provider coverage');
  dialog.append(
    el(
      'p',
      'sub',
      'Sources have different update schedules and reporting limits. Missing reports do not establish that a service is healthy. Times below show the last successful check.',
    ),
  );
  for (const s of data?.sources ?? [])
    fact(s.name, (s.status === 'ok' ? 'Available' : textLabel(s.status)) + ' · ' + dateLabel(s.lastSuccessAt));
  if (!data?.sources.length) dialog.append(el('p', '', 'No coverage data available yet.'));
  section('Attribution');
  dialog.append(
    el(
      'p',
      '',
      'Geography by Natural Earth. Expanded map tiles by OpenFreeMap with OpenStreetMap data. Reports remain attributable to the named publishers. OpenMonitoring is an independent fork of World Monitor, distributed under AGPL-3.0.',
    ),
    external('https://www.geonames.org/', 'City coordinates from GeoNames, adapted under CC BY 4.0'),
    external('https://github.com/AgenticTesting/OpenMonitoring', 'Source code and license'),
  );
}
function setExpanded(expanded: boolean) {
  document.body.classList.toggle('expanded', expanded);
  void map.expand(expanded);
  get('expand').setAttribute('aria-label', expanded ? 'Exit expanded map' : 'Expand map');
  get('expand').title = expanded ? 'Exit expanded map' : 'Expand map';
  get('expand').replaceChildren(icon(expanded ? 'close' : 'expand'));
}
function resetFilters() {
  for (const field of [query, state, severity, region]) field.value = '';
  time.value = '30';
  order.value = 'updated';
  chosen.clear();
  focus = undefined;
  map.reset();
  render();
}

async function refresh(initial = false) {
  if (busy) return;
  busy = true;
  try {
    const next = await listProductIssues();
    if (!next.generatedAt || !Array.isArray(next.issues) || !Array.isArray(next.sources))
      throw Error('Missing snapshot');
    data = next;
    failure = false;
    setRegions();
  } catch {
    failure = true;
  } finally {
    busy = false;
  }
  render(false);
  if (initial) document.documentElement.dataset.wmInitialDataReady = 'true';
  if (detailId && dialog.open && data && !failure) {
    const current = data.issues.find((i) => i.id === detailId);
    if (!current || current.status === 'withdrawn') dialog.close();
    else if (JSON.stringify(current) !== JSON.stringify(detailRecord)) showIssue(current);
  }
  const id = new URL(location.href).searchParams.get('issue');
  if (initial && id && !dialog.open) {
    const issue = data?.issues.find((i) => i.id === id) ?? (await getProductIssue(id).catch(() => undefined));
    if (issue && issue.status !== 'withdrawn') showIssue(issue);
    else {
      setLink('');
      showModal('Report unavailable', 'Issue feed');
      dialog.append(el('p', '', 'This report could not be found. It may have expired or been withdrawn.'));
    }
  }
}
for (const field of [state, severity, time, region, order, query])
  field.addEventListener('input', () => {
    focus = undefined;
    render();
  });
get('clear').onclick = resetFilters;
get('all-categories').onclick = () => {
  chosen.clear();
  focus = undefined;
  render();
};
get('expand').onclick = () => setExpanded(!document.body.classList.contains('expanded'));
get('sources').onclick = showSources;
get('about').onclick = showSources;
get('workspace').onclick = () => void workspace();
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') setExpanded(false);
  if (e.key === '/' && e.target !== query && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    query.focus();
  }
});
window.addEventListener('online', () => void refresh());
window.addEventListener('offline', updateHealth);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh();
});
setInterval(() => {
  if (!document.hidden) void refresh();
}, 300_000);
document.documentElement.dataset.wmEventHandlersReady = 'true';
render();
void refresh(true);

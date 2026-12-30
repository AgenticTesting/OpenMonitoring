import { listProductIssues, getProductIssue, requestAssessment } from '../services/issues';
import type { ProductIssue, IssueSnapshot } from '../../shared/product-issues';
import {
  brand,
  active,
  assessmentDate,
  categories,
  compareBy,
  dateLabel,
  day,
  elapsed,
  evidenceUrl,
  isFinding,
  locationKey,
  matches,
  textLabel,
} from './issues';
import { icon } from './icons';
import { IssueMap } from './map';
import { FindingSearch, findingQuery } from './findings';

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
const findings = new FindingSearch(
  () => ({
    q: findingQuery(query.value),
    days: query.value.trim() ? 0 : Number(time.value),
    severity: severity.value.toLowerCase(),
    order: query.value.trim() ? 'updated' : order.value,
  }),
  () => render(false),
);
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
  const degraded =
    data?.sources.some((s) => s.status !== 'ok') ||
    findings.failed ||
    findings.coverage?.complete === false ||
    findings.results?.complete === false;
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
  const includeFindings = (!filters.query || !!findingQuery(filters.query))
    && (!filters.state || filters.state === 'reported') && (!filters.region || filters.region === 'unknown');
  const bugCount = includeFindings ? findings.results?.total ?? 0 : 0;
  const findingCount = !chosen.size || chosen.has('bug') ? bugCount : 0;
  if (focus && !filtered.some((i) => focus?.ids.has(i.id))) focus = undefined;
  shown = focus ? filtered.filter((i) => focus!.ids.has(i.id)) : filtered;
  if (!focus && findingCount) {
    shown = [...findings.results!.issues, ...shown];
    if (!filters.query) shown.sort(compareBy(order.value));
  }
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
  get('total').textContent = data || findings.results
    ? String(focus ? shown.length : filtered.length + findingCount)
    : '';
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
  get('mapped').textContent = data || findings.results
    ? filtered.filter((i) => i.locations.length).length + ' of ' + (filtered.length + findingCount) + ' mapped'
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
        el('b', '', data || findings.results
          ? String(base.filter((i) => i.category === id).length + (id === 'bug' ? bugCount : 0))
          : '—'),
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
  renderList(!focus && findingCount > (findings.results?.issues.length ?? 0));
  updateHealth();
}

function issueRow(issue: ProductIssue) {
  const row = button('issue', '', () => showIssue(issue));
  const assessed = isFinding(issue);
  row.dataset.risk = issue.severity;
  const head = el('span', 'issue-head');
  const badge = el('span', 'badge', textLabel(issue.severity));
  badge.prepend(el('i'));
  head.append(
    badge,
    el('span', 'kind', categories[issue.category] || issue.category),
    el('time', '', assessed ? assessmentDate(issue) : elapsed(issue.updatedAt, Date.now())),
  );
  const bottom = el('span', 'issue-bottom');
  bottom.append(el('strong', '', assessed ? siteName(issue) : brand(issue)));
  if (assessed) bottom.append(el('span', 'state', 'Assessed by OpenWright.AI'));
  else bottom.append(el('span', 'state', textLabel(issue.status)), el('span', 'where', locationKey(issue)));
  row.append(head, el('span', 'issue-title', issue.title), bottom);
  return row;
}

function siteName(issue: ProductIssue) {
  return textLabel(issue.products[0]?.name || brand(issue));
}

function assessmentRating(issue: ProductIssue) {
  return [issue.grade, issue.score != null && issue.score >= 0 ? issue.score + '/100' : ''].filter(Boolean).join(' · ');
}

function runHeading(issue: ProductIssue) {
  const heading = el('div', 'assessment-heading');
  const title = el('h3', '', siteName(issue));
  const rating = assessmentRating(issue);
  if (rating) title.append(el('span', '', rating));
  const count = issue.runCount === 1 ? '1 issue' : issue.runCount + ' issues';
  heading.append(title, el('span', '', count + ' · Assessed ' + assessmentDate(issue)));
  return heading;
}

function canOfferAssessment() {
  const result = findings.results;
  if (!result?.complete || !findings.coverage?.complete || result.siteFound !== false || result.total !== 0) return false;
  if (!navigator.onLine || !data || failure || severity.value || state.value || region.value || chosen.size) return false;
  if (!findingQuery(query.value)) return false;
  const all = { query: query.value.trim(), days: 0, state: '', severity: '', region: '', categories: new Set<string>() };
  return !data.issues.some((issue) => matches(issue, all, Date.now()));
}

function renderList(moreFindings: boolean) {
  const searching = !!query.value.trim();
  list.replaceChildren();
  if (searching && shown[0] && isFinding(shown[0])) {
    list.append(el('div', 'assessment-label', 'Website assessments · All history'));
  }
  for (const [index, issue] of shown.slice(0, listLimit).entries()) {
    if (searching && isFinding(issue) && (index === 0 || issue.runId !== shown[index - 1]?.runId)) {
      list.append(runHeading(issue));
    }
    list.append(issueRow(issue));
  }
  if (moreFindings || shown.length > listLimit) {
    const more = button('load-more', 'Show more issues', async () => {
      const index = listLimit;
      if (moreFindings) {
        more.disabled = true;
        more.textContent = 'Loading…';
        if (!(await findings.load())) return;
      }
      listLimit += 50;
      render(false);
      list.querySelectorAll<HTMLButtonElement>('.issue')[index]?.focus({ preventScroll: true });
    });
    list.append(more);
  }
  if (searching && findings.loading) {
    list.append(el('div', 'empty', 'Searching website assessments…'));
    return;
  }
  if (searching && (findings.failed || findings.results?.complete === false)) {
    const notice = el('div', 'empty', 'Website assessment history is incomplete.');
    notice.append(button('text-button', 'Retry search', () => void findings.refresh()));
    list.append(notice);
    return;
  }
  if (searching && canOfferAssessment()) {
    const offer = el('div', 'empty assessment-offer');
    offer.append(
      icon('globe'),
      el('h3', '', 'No public assessment found'),
      el('p', '', 'Check your website for bugs with OpenWright.AI. Get a private report by email.'),
      button('primary', 'Get a free assessment', showAssessmentForm),
    );
    list.append(offer);
    return;
  }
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
function showAssessmentForm() {
  showModal('Free website assessment', 'OpenWright.AI');
  dialog.append(get<HTMLTemplateElement>('assessment-template').content.cloneNode(true));
  const form = dialog.querySelector<HTMLFormElement>('.assessment-form')!;
  const website = form.querySelector<HTMLInputElement>('[name=url]')!;
  const submit = form.querySelector<HTMLButtonElement>('button')!;
  const error = form.querySelector<HTMLElement>('[role=alert]')!;
  const candidate = findingQuery(query.value);
  if (/^[\w.-]+\.[a-z]{2,}$/i.test(candidate)) website.value = 'https://' + candidate;
  website.focus();
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const site = evidenceUrl(website.value.trim());
    if (!site) {
      error.textContent = 'Enter a public website URL without credentials.';
      return;
    }
    const values = new FormData(form);
    const publish = values.has('publish');
    const inputs = form.querySelectorAll('input');
    inputs.forEach((input) => (input.disabled = true));
    submit.disabled = true;
    submit.textContent = 'Requesting…';
    error.textContent = '';
    const { status } = await requestAssessment({
      url: new URL(site).origin,
      email: String(values.get('email')).trim(),
      publish,
    }).catch(() => ({ status: 'unavailable' }));
    if (!dialog.open || !form.isConnected) return;
    if (status === 'queued') {
      showModal('Assessment requested', 'OpenWright.AI');
      dialog.append(el('p', '', publish
        ? 'You chose to share the findings publicly. WorldDigitalReport.com will email you when the report is ready.'
        : 'WorldDigitalReport.com is sending you a secure, temporary link by email now. The page shows a pending status and refreshes automatically when your private report is ready.'));
      return;
    }
    inputs.forEach((input) => (input.disabled = false));
    submit.disabled = false;
    submit.textContent = 'Request free assessment';
    error.textContent = status === 'invalid'
      ? 'Check the website URL and email address.'
      : status === 'rate_limited'
        ? 'Too many requests. Please try again later.'
        : status === 'in_progress'
          ? 'An assessment is already in progress for this website. Please try again later.'
          : 'We could not confirm the request. Please try again later.';
  });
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
  dialog.querySelector('.assessment-form')?.remove();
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
  fact('Status', isFinding(issue) ? 'Observed during assessment' : textLabel(issue.status));
  fact('Severity', textLabel(issue.severity));
  fact('Impact', locationKey(issue));
  if (isFinding(issue)) {
    fact('Assessed', dateLabel(issue.assessedAt || issue.startedAt));
    if (issue.runCount != null) fact('Issues in assessment', String(issue.runCount));
    const rating = assessmentRating(issue);
    if (rating) fact('Website score', rating);
    fact('Source', 'WorldDigitalReport.com');
    fact('Reported by', 'OpenWright.AI');
  } else {
    fact('Reported', dateLabel(issue.startedAt));
    fact('Updated', dateLabel(issue.updatedAt));
  }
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
  const history = findings.coverage;
  fact(
    'WorldDigitalReport.com',
    history
      ? (history.complete ? 'Available' : 'Partial coverage')
      : findings.failed ? 'Unavailable' : 'Connecting',
  );
  const totals = history
    ? history.total.toLocaleString() + (history.total === 1 ? ' finding' : ' findings') + ' from '
      + history.runs.toLocaleString() + (history.runs === 1 ? ' assessment. ' : ' assessments. ')
      + 'Archive updated ' + dateLabel(history.generatedAt) + '. '
    : '';
  dialog.append(
    el('p', 'sub', totals + 'Reported by OpenWright.AI. Website findings describe the assessment date and are excluded from live incident metrics.'),
  );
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
  findings.search();
  render();
}

async function refresh(initial = false) {
  if (busy) return;
  busy = true;
  const coverage = findings.refresh();
  try {
    const next = await listProductIssues();
    if (!next.generatedAt || !Array.isArray(next.issues) || !Array.isArray(next.sources))
      throw Error('Missing snapshot');
    data = next;
    failure = false;
    setRegions();
  } catch {
    failure = true;
  }
  render(false);
  await coverage;
  busy = false;
  if (initial) document.documentElement.dataset.wmInitialDataReady = 'true';
  if (detailId && dialog.open && detailRecord && (isFinding(detailRecord) || !failure)) {
    const opened = detailId;
    const current = isFinding(detailRecord)
      ? await getProductIssue(opened).catch(() => undefined)
      : data?.issues.find((i) => i.id === opened);
    if (detailId !== opened || !dialog.open) return;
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
    if (field === query || field === severity || field === time || field === order)
      findings.search(field === query && !!query.value.trim());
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
get('assess').onclick = showAssessmentForm;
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
window.addEventListener('offline', () => render(false));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh();
});
setInterval(() => {
  if (!document.hidden) void refresh();
}, 300_000);
document.documentElement.dataset.wmEventHandlersReady = 'true';
render();
void refresh(true);

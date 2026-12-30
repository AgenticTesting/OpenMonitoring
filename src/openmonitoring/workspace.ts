import { severityOrder, type ProductIssue } from '../../shared/product-issues';
import { textLabel } from './issues';
import {
  qaChange, qaDraft, qaLink, qaOutcomes, qaSeverity, qaTransitions, type QaAction, type QaBoard,
  type QaDetail, type QaDirectory, type QaEvent, type QaIssue, type QaOutcome,
  type QaSpace, type QaStatus, type QaTeamAction,
} from '../../shared/qa-workspace';
import { cloudStore, deviceStore, loadClerk, type WorkspaceStore } from './workspace-store';
import './workspace.css';

type Child = Node | string;
type Task = () => void | Promise<void>;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, css: string, ...children: Child[]) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  node.append(...children);
  return node;
}
const row = (...children: Child[]) => el('div', 'qa-row', ...children);
const stack = (...children: Child[]) => el('div', 'qa-stack', ...children);
const note = (text: string) => el('p', 'qa-note', text);
const badge = (text: string) => el('span', 'qa-badge', text);
const time = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function button(text: string, task: Task, css = '') {
  const btn = el('button', css, text);
  btn.type = 'button';
  btn.onclick = () => { void task(); };
  return btn;
}
function submit(text: string) {
  const btn = el('button', 'qa-primary', text);
  btn.type = 'submit';
  return btn;
}
function field(label: string, name: string, max: number, value = '', type = 'text', required = true) {
  const control = type === 'textarea' ? el('textarea', '') : el('input', '');
  if (control instanceof HTMLInputElement) control.type = type;
  control.name = name;
  control.value = value.slice(0, max);
  control.maxLength = max;
  control.required = required;
  if (type === 'url') control.placeholder = 'https://';
  return el('label', 'qa-field', label, control);
}
function select(label: string, choices: [string, string?][], value?: string) {
  const control = el('select', '');
  control.setAttribute('aria-label', label);
  for (const [id, title] of choices) {
    const option = el('option', '', title ?? id);
    option.value = id;
    control.append(option);
  }
  if (value !== undefined) control.value = value;
  return control;
}
function link(label: string, value: string): HTMLElement {
  const anchor = el('a', '', label);
  try { anchor.href = qaLink(value); } catch { return note('Invalid link'); }
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

class Workspace {
  private directory!: QaDirectory;
  private space!: QaSpace;
  private board!: QaBoard;
  private current?: QaDetail;
  private busy = false;
  private readonly heading = el('h2', '', 'My workspace');
  private readonly nav = el('div', 'qa-nav');
  private readonly alert = el('p', 'qa-error');
  private readonly body = el('div', 'qa-body', note('Opening workspace…'));
  private readonly header = row(this.heading);
  readonly dialog = el('dialog', 'qa-dialog', this.header, this.nav, this.alert, this.body);

  constructor(private readonly store: WorkspaceStore, private source?: ProductIssue) {
    this.heading.id = 'qa-heading';
    this.header.classList.add('qa-head');
    this.dialog.setAttribute('aria-labelledby', this.heading.id);
    this.alert.setAttribute('role', 'alert');
    if (store.signOut) {
      this.header.append(this.button('Sign out', async () => { await store.signOut?.(); this.dialog.close(); }));
    }
    this.header.append(button('Close', () => this.dialog.close()));
    this.dialog.addEventListener('close', () => this.dialog.remove(), { once: true });
    document.body.append(this.dialog);
    this.dialog.showModal();
  }

  async start() {
    await this.run(() => this.refresh());
  }

  private async run(task: Task) {
    if (this.busy || !this.dialog.open) return;
    this.busy = true;
    this.alert.textContent = '';
    this.dialog.setAttribute('aria-busy', 'true');
    this.body.inert = this.nav.inert = true;
    try {
      await task();
    } catch (error) {
      // Leave form data in place on validation or save errors. Never surface
      // raw Convex stack traces, user data, or authentication details.
      const message = (error as { data?: unknown })?.data;
      this.alert.textContent = typeof message === 'string' && message.length < 160 ? message
        : error instanceof Error && error.constructor === Error && /^(Use an HTTPS|This issue|Could not save|Check the length|Invalid issue|Start retesting)/.test(error.message)
          ? error.message : 'Could not load or save the workspace. Check access and storage, then refresh.';
      if (!this.nav.childElementCount) this.nav.append(this.button('Refresh', () => this.refresh()));
    } finally {
      this.body.inert = this.nav.inert = this.busy = false;
      this.dialog.removeAttribute('aria-busy');
    }
  }

  private button(label: string, task: Task, css = '') {
    return button(label, () => this.run(task), css);
  }
  private form(handler: (get: (key: string) => string) => Promise<void>, ...fields: Child[]) {
    const form = el('form', 'qa-stack', ...fields);
    form.onsubmit = event => {
      event.preventDefault();
      const data = new FormData(form);
      void this.run(() => handler(key => String(data.get(key) ?? '').trim()));
    };
    return form;
  }
  private show(...nodes: Child[]) {
    this.body.replaceChildren(...nodes);
    this.body.scrollTop = 0;
  }
  private member(id: string) {
    if (!id) return 'Unassigned';
    return this.board.members.find(m => m.id === id)?.label ?? 'Former member';
  }

  private async refresh(id = this.space?.id, issueId?: string) {
    this.directory = await this.store.directory();
    this.space = this.directory.spaces.find(s => s.id === id) ?? this.directory.spaces[0]!;
    this.board = await this.store.board(this.space.id);
    const picker = select('Workspace', this.directory.spaces.map(s => [s.id, s.personal ? s.name : `Team · ${s.name}`]), this.space.id);
    picker.onchange = () => {
      const next = picker.value;
      picker.value = this.space.id;
      void this.run(() => this.refresh(next));
    };
    this.nav.replaceChildren(picker, this.button('Issues', () => { this.source = undefined; this.list(); }));
    if (this.store.manage) {
      const count = this.directory.invitations.length;
      this.nav.append(this.button(count ? `Teams (${count})` : 'Teams', () => this.teams()));
    }
    this.nav.append(
      this.button('Refresh', () => this.refresh(this.space.id, this.current?.issue.id)),
      this.button('New issue', () => { this.source = undefined; this.newIssue(); }, 'qa-primary'),
    );
    if (issueId && id === this.space.id) return this.details(issueId);
    if (this.source) return this.newIssue();
    this.list();
  }

  private list() {
    this.current = undefined;
    const intro = this.store.manage
      ? note(this.space.personal ? 'Private to your account.' : 'Visible only to members of this team.')
      : stack(note('Saved on this device only. Anyone using this browser profile can read this log.'),
        el('details', 'qa-setup', el('summary', '', 'Set up accounts and shared teams'),
          note('Configure VITE_CLERK_PUBLISHABLE_KEY and VITE_CONVEX_URL. Deploy the workspace functions with the Clerk issuer and a convex token template containing verified email claims. Device entries stay here.')));
    const issues = stack();
    const filter = select('Filter issues', [['', 'All issues'], ['open', 'Open work'], ['mine', 'Assigned to me'], ['closed', 'Closed']]);
    const search = el('input', '');
    search.type = 'search';
    search.placeholder = 'Find an issue or product';
    search.setAttribute('aria-label', search.placeholder);
    const render = () => {
      const query = search.value.trim().toLowerCase();
      const matches = this.board.issues.filter(i =>
        [i.title, i.product, i.version].join(' ').toLowerCase().includes(query)
        && (!filter.value || (filter.value === 'mine' ? i.assignee === this.board.self
          : filter.value === 'closed' ? i.status === 'Closed' : i.status !== 'Closed')));
      issues.replaceChildren();
      if (!matches.length) issues.append(note(this.board.issues.length
        ? 'No matches in the loaded issues.' : 'No issues yet. Create an issue or track one from the public feed.'));
      for (const issue of matches) {
        const btn = this.button('', () => this.details(issue.id), 'qa-list-item');
        btn.append(stack(el('strong', '', issue.title),
          note([issue.product, issue.version, textLabel(qaSeverity(issue.severity)) + ' severity',
            this.member(issue.assignee), time(issue.updatedAt)].filter(Boolean).join(' · '))),
        badge(issue.status));
        issues.append(btn);
      }
      if (this.board.next) issues.append(this.button('Load more issues', async () => {
        const more = await this.store.board(this.space.id, this.board.next);
        const ids = new Set(this.board.issues.map(i => i.id));
        this.board.issues.push(...more.issues.filter(i => !ids.has(i.id)));
        this.board.next = more.next;
        render();
      }));
    };
    search.oninput = filter.onchange = render;
    render();
    this.show(intro, row(search, filter), issues);
  }

  private newIssue() {
    this.current = undefined;
    const source = this.source;
    const product = source?.products[0];
    const title = source ? 'Track reported issue' : 'New issue';
    const productName = [...new Set([product?.brand, product?.name].filter(Boolean))].join(' ');
    const evidence = source?.evidence.find(item => item.url.startsWith('https://'));
    const severity = select('Severity', severityOrder.map(value => [value, textLabel(value)]), qaSeverity(source?.severity));
    severity.name = 'severity';
    const form = this.form(async get => {
      const draft = qaDraft({
        title: get('title'), product: get('product'), version: get('version'), description: get('description'),
        sourceId: source?.id || '', sourceUrl: get('sourceUrl'), severity: qaSeverity(get('severity')),
      });
      const id = await this.store.create(this.space.id, draft);
      this.source = undefined;
      await this.refresh(this.space.id, id);
    },
    field('Issue title', 'title', 300, source?.title),
    field('Product or service', 'product', 180, productName),
    el('div', 'qa-pair', field('Affected version (optional)', 'version', 100, product?.version, 'text', false),
      el('label', 'qa-field', 'Severity', severity)),
    field('Description (optional)', 'description', 3000, source?.summary, 'textarea', false),
    field('Source link (optional)', 'sourceUrl', 2048, evidence?.url, 'url', false),
    row(submit(source ? 'Track issue' : 'Create issue'), this.button('Cancel', () => { this.source = undefined; this.list(); })));
    this.show(el('h3', '', title), note(this.space.id === 'device'
      ? 'Saved on this device only, in the current browser profile.'
      : this.space.personal ? 'Private to your account. Select a team above to share with its members.'
        : `Visible to all members of ${this.space.name}.`),
    ...(source ? [note('Already tracking this report here? The existing issue will open.')] : []), form);
  }

  private async record(issue: QaIssue, action: QaAction) {
    const normalized = qaChange(issue, action, this.board.members.map(m => m.id));
    await this.store.record(this.space.id, issue, normalized.action);
    await this.refresh(this.space.id, issue.id);
  }

  private async details(id: string) {
    const detail = await this.store.detail(this.space.id, id);
    this.current = detail;
    const { issue } = detail;
    const member = select('Assignee', [['', 'Unassigned'], ...this.board.members.map((m): [string, string] => [m.id, m.label])],
      this.board.members.some(m => m.id === issue.assignee) ? issue.assignee : '');
    const controls = row(member, this.button('Assign', () => this.record(issue, { kind: 'assign', memberId: member.value })));
    for (const next of qaTransitions[issue.status]) {
      const labels: Partial<Record<QaStatus, string>> = {
        Open: 'Reopen', Investigating: 'Investigate', Retesting: 'Start retest', Closed: 'Close issue',
      };
      controls.append(this.button(labels[next] ?? next, () => this.record(issue, { kind: 'status', status: next })));
    }
    controls.append(this.button('Log test', () => this.test(issue), 'qa-primary'));
    if (issue.sourceUrl) controls.append(link('View source ↗', issue.sourceUrl));
    const history = stack();
    const render = () => {
      history.replaceChildren(...detail.history.map(event => this.event(event)));
      if (detail.next) history.append(this.button('Show earlier activity', async () => {
        const page = await this.store.detail(this.space.id, id, detail.next);
        detail.history.push(...page.history);
        detail.next = page.next;
        render();
      }));
    };
    render();
    this.show(row(badge(issue.status), note([issue.product, issue.version, textLabel(qaSeverity(issue.severity)) + ' severity']
      .filter(Boolean).join(' · '))),
      el('h3', '', issue.title), ...(issue.description ? [el('p', 'qa-copy', issue.description)] : []),
      controls, this.form(get => this.record(issue, { kind: 'comment', text: get('comment') }),
        field('Comment', 'comment', 3000, '', 'textarea'), row(submit('Add comment'))),
      el('h4', '', 'Activity'), history);
  }

  private event(event: QaEvent) {
    const { action, actor, at, status } = event;
    const card = stack(note(`${this.member(actor)} · ${time(at)}`));
    card.classList.add('qa-event');
    switch (action.kind) {
      case 'created': card.append('Issue opened'); break;
      case 'comment': card.append(el('p', 'qa-copy', action.text)); break;
      case 'status': card.append(`Status changed to ${status}`); break;
      case 'assign': card.append(action.memberId ? `Assigned to ${this.member(action.memberId)}` : 'Unassigned'); break;
      case 'test':
        card.append(row(el('strong', '', 'Test result'), badge(action.outcome),
          ...(status === action.outcome ? [] : [note(`Issue status · ${status}`)])),
          note(`${action.version} · ${action.environment}`));
        for (const [label, value] of [['Steps', action.steps], ['Expected', action.expected], ['Actual', action.actual]]) {
          card.append(el('p', 'qa-copy', el('strong', '', `${label}  `), value ?? ''));
        }
        if (action.evidenceUrl) card.append(link('Test evidence ↗', action.evidenceUrl));
    }
    return card;
  }

  private test(issue: QaIssue) {
    const retest = issue.status === 'Retesting';
    const outcome = select('Outcome', qaOutcomes.filter(o => retest || o !== 'Verified fixed').map(o => [o]));
    outcome.name = 'outcome';
    const previous = this.current?.history.find(event => event.action.kind === 'test')?.action;
    const prior = previous?.kind === 'test' ? previous : undefined;
    this.show(el('h3', '', retest ? 'Log retest' : 'Log test'), note(issue.title),
      this.form(get => this.record(issue, {
        kind: 'test', outcome: get('outcome') as QaOutcome, version: get('version'), environment: get('environment'),
        steps: get('steps'), expected: get('expected'), actual: get('actual'), evidenceUrl: get('evidenceUrl'),
      }),
      el('div', 'qa-pair', field('Tested version', 'version', 100, retest ? '' : issue.version),
        field('Environment', 'environment', 300, prior?.environment)),
      field('Steps to reproduce', 'steps', 3000, prior?.steps, 'textarea'),
      el('div', 'qa-pair', field('Expected result', 'expected', 1500, prior?.expected, 'textarea'),
        field('Actual result', 'actual', 1500, '', 'textarea')),
      field('Evidence link (optional)', 'evidenceUrl', 2048, '', 'url', false),
      el('label', 'qa-field', 'Outcome', outcome),
      note(retest ? 'Reproducing the problem reopens it. Verify the fix only after a successful retest.'
        : 'To verify a fix, start a retest from the issue. A test result stays in this workspace.'),
      row(submit('Save test'), this.button('Cancel', () => this.details(issue.id)))));
  }

  private async manage(action: QaTeamAction) {
    const next = await this.store.manage!(action);
    await this.refresh(next ?? this.space.id);
    if (!this.source) this.teams();
  }

  private teams() {
    this.current = undefined;
    const { verified, invitations } = this.directory;
    const { id: space, personal, owner, name } = this.space;
    const controls = stack(el('h3', '', 'Teams'));
    if (invitations.length) controls.append(note('Joining shares your verified email address with the other team members.'));
    for (const invitation of invitations) {
      const respond = (accept: boolean) => this.manage({ kind: 'respond', invitation: invitation.id, accept });
      controls.append(row(`${invitation.name} · ${invitation.inviter}`, this.button('Join', () => respond(true)),
        this.button('Decline', () => respond(false))));
    }
    if (!verified) controls.append(note('Team invitations need a verified email in your sign-in token.'));
    if (!personal) {
      controls.append(el('h4', '', name));
      for (const member of this.board.members) {
        const item = row(member.label);
        if (member.owner) item.append(badge('Owner'));
        else if (owner || member.id === this.board.self) {
          item.append(this.button(owner ? 'Remove member' : 'Leave team', async () => {
            if (confirm(owner ? 'Remove this member from the team?' : 'Leave this team?')) {
              await this.manage({ kind: 'remove', space, member: member.id });
            }
          }));
        }
        controls.append(item);
      }
      for (const invite of this.board.pending) {
        controls.append(row(invite.email, badge('Pending'), this.button('Revoke', () =>
          this.manage({ kind: 'revoke', space, invitation: invite.id }))));
      }
      if (owner && verified) controls.append(this.form(get => this.manage({ kind: 'invite', space, email: get('email') }),
        field('Member email', 'email', 254, '', 'email'),
        note('Invitations appear in Teams when the recipient signs in with that verified address. No email is sent.'),
        row(submit('Invite member'))));
    }
    if (verified) controls.append(this.form(get => this.manage({ kind: 'create', name: get('name') }),
      field('New team name', 'name', 60),
      note('Members see each other’s email addresses, issues and tests. Deleting the owner account deletes the team.'),
      row(submit('Create team'))));
    this.show(controls);
  }
}

export async function openWorkspace(issue?: ProductIssue): Promise<void> {
  if (document.querySelector('.qa-dialog[open]')) return;
  const key = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
  const url = import.meta.env.VITE_CONVEX_URL;
  if (!key || !url) return new Workspace(deviceStore, issue).start();
  const modal = el('dialog', 'qa-dialog', note('Connecting to your workspace…'));
  modal.setAttribute('aria-label', 'Workspace sign-in');
  modal.append(button('Close', () => modal.close()));
  modal.addEventListener('close', () => modal.remove(), { once: true });
  document.body.append(modal);
  modal.showModal();
  try {
    const clerk = await loadClerk(key);
    if (!modal.open) return;
    const session = clerk.session?.id;
    if (!session) {
      modal.prepend(button('Sign in', () => {
        modal.close();
        clerk.openSignIn();
        const stop = clerk.addListener(({ session }) => {
          if (session) { stop(); void openWorkspace(issue); }
        });
        window.setTimeout(stop, 300_000);
      }, 'qa-primary'));
      modal.querySelector('p')!.textContent = 'Sign in to use your private issue log and team workspaces.';
      return;
    }
    const store = await cloudStore(clerk, url);
    if (!modal.open || session !== clerk.session?.id) return modal.close();
    modal.close();
    const app = new Workspace(store, issue);
    const stop = clerk.addListener(state => {
      if (session !== state.session?.id) app.dialog.close();
    });
    app.dialog.addEventListener('close', stop, { once: true });
    await app.start();
  } catch {
    modal.querySelector('p')!.textContent = 'Could not connect. Check sign-in settings and try again.';
  }
}

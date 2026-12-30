import type { Clerk } from '@clerk/clerk-js';
import {
  qaChange, qaDraft, type QaAction, type QaBoard, type QaDetail, type QaDirectory,
  type QaDraft, type QaIssue, type QaTeamAction,
} from '../../shared/qa-workspace';
import { injectScript } from '../../shared/clerk-umd-loader';

export interface WorkspaceStore {
  directory(): Promise<QaDirectory>;
  board(space: string, cursor?: string | null): Promise<QaBoard>;
  detail(space: string, id: string, cursor?: string | null): Promise<QaDetail>;
  create(space: string, draft: QaDraft): Promise<string>;
  record(space: string, issue: QaIssue, action: QaAction): Promise<void>;
  manage?(action: QaTeamAction): Promise<string | null>;
  signOut?(): Promise<void>;
}

// Device work stays in this browser profile. No attempt to upload, sync or
// merge it with an authenticated workspace when credentials are configured.
const DEVICE_KEY = 'openmonitoring.qa.device.v1';
function load(): QaDetail[] {
  const raw = localStorage.getItem(DEVICE_KEY);
  if (!raw) return [];
  const rows: QaDetail[] = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error('Unable to read the device log.');
  return rows;
}

function save(rows: QaDetail[]) {
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(rows));
  } catch {
    throw new Error('Could not save this change. Check browser storage and available space.');
  }
}

export const deviceStore: WorkspaceStore = {
  async directory() {
    return {
      spaces: [{ id: 'device', name: 'On this device', personal: true, owner: true }],
      invitations: [], verified: false,
    };
  },
  async board() {
    return {
      members: [{ id: 'self', label: 'You', owner: true }], self: 'self', pending: [], next: null,
      issues: load().map(row => row.issue).sort((a, b) => b.updatedAt - a.updatedAt),
    };
  },
  async detail(_space, id) {
    const found = load().find(row => row.issue.id === id);
    if (!found) throw new Error('Issue no longer available. Refresh the workspace.');
    return found;
  },
  async create(_space, input) {
    const rows = load();
    const draft = qaDraft(input);
    const existing = draft.sourceId && rows.find(row => row.issue.sourceId === draft.sourceId);
    if (existing) return existing.issue.id;
    const at = Date.now();
    const id = crypto.randomUUID();
    rows.unshift({
      issue: { ...draft, id, updatedAt: at, status: 'Open', assignee: '', revision: 1 },
      history: [{ actor: 'self', at, action: { kind: 'created' }, status: 'Open' }], next: null,
    });
    save(rows);
    return id;
  },
  async record(_space, issue, action) {
    const rows = load();
    const row = rows.find(entry => entry.issue.id === issue.id);
    if (!row || row.issue.revision !== issue.revision) throw new Error('This issue changed. Refresh and try again.');
    const change = qaChange(row.issue, action, ['self']);
    const at = Date.now();
    row.issue = { ...row.issue, ...change.patch, updatedAt: at };
    row.history.unshift({ actor: 'self', at, action: change.action, status: change.patch.status });
    save(rows);
  },
};

let loading: Promise<Clerk> | undefined;
export function loadClerk(key: string): Promise<Clerk> {
  if (loading) return loading;
  loading = (async () => {
    const host = atob(key.replace(/^pk_(test|live)_/, '')).replace(/\$$/, '');
    if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('Invalid Clerk configuration.');
    const cdn = `https://${host}/npm/@clerk`;
    const browser = window as unknown as { Clerk?: Clerk; __internal_ClerkUICtor?: unknown };
    await Promise.all([
      browser.Clerk || injectScript(`${cdn}/clerk-js@${__CLERK_JS_VERSION__}/dist/clerk.browser.js`,
        { 'data-clerk-publishable-key': key }),
      browser.__internal_ClerkUICtor || injectScript(`${cdn}/ui@1.42.4/dist/ui.browser.js`),
    ]);
    const clerk = browser.Clerk;
    if (!clerk || !browser.__internal_ClerkUICtor) throw new Error('Cannot load sign-in.');
    await clerk.load({
      clerkUICtor: browser.__internal_ClerkUICtor,
      telemetry: { disabled: true },
    } as Parameters<typeof clerk.load>[0]);
    return clerk;
  })().catch(error => { loading = undefined; throw error; });
  return loading;
}

export async function cloudStore(clerk: Clerk, url: string): Promise<WorkspaceStore> {
  const session = clerk.session;
  const [{ ConvexHttpClient }, { api }] = await Promise.all([
    import('convex/browser'), import('../../convex/_generated/api'),
  ]);
  const qa = api.qaWorkspace;
  async function client() {
    const token = await session?.getToken({ template: 'convex' });
    if (!token || session?.id !== clerk.session?.id) throw new Error('Sign in again.');
    return new ConvexHttpClient(url, {
      auth: token, logger: false,
      fetch: (input, init) => globalThis.fetch(input, { ...init, cache: 'no-store' }),
    });
  }
  return {
    directory: async () => (await client()).mutation(qa.directory, {}),
    board: async (space, cursor = null) => (await client()).query(qa.board, { space, cursor }),
    detail: async (space, issue, cursor = null) => (await client()).query(qa.detail, { space, issue, cursor }),
    manage: async action => (await client()).mutation(qa.manage, { action }),
    create: async (space, draft) => (await client()).mutation(qa.create, { space, draft }),
    record: async (space, issue, action) => {
      await (await client()).mutation(qa.record, { space, issue: issue.id, revision: issue.revision, action });
    },
    signOut: async () => { await clerk.signOut(); },
  };
}

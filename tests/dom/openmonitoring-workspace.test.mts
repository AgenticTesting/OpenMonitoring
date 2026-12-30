import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWorkspace } from '../../src/openmonitoring/workspace';
import { cloudStore, deviceStore } from '../../src/openmonitoring/workspace-store';
import type { ProductIssue } from '../../shared/product-issues';

const reported: ProductIssue = {
  id: 'public-1', title: 'Editor hang', summary: 'Hangs when opening files',
  category: 'Bug', severity: 'High', status: 'Resolved', verification: 'Vendor confirmed',
  startedAt: 1, updatedAt: 2, products: [{ brand: 'Example', name: 'Editor', version: '2.1' }],
  locations: [], globalImpact: false, evidence: [], updates: [], workaround: '',
};
const dialog = () => document.querySelector<HTMLDialogElement>('dialog.qa-dialog[open]')!;
const fill = (name: string, text: string) => {
  const input = dialog().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  input.value = text;
};
async function click(label: string) {
  const button = [...dialog().querySelectorAll('button')].find(btn => btn.textContent === label)!;
  expect(button, label).toBeDefined();
  button.click();
  await vi.waitFor(() => expect(dialog()?.getAttribute('aria-busy')).toBeFalsy(), { interval: 1 });
}

describe('On-device QA log', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', '');
    vi.stubEnv('VITE_CONVEX_URL', '');
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    localStorage.clear();
  });
  it('creates an issue, renders untrusted text literally, records tests and keeps history after closing', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await openWorkspace();
    expect(dialog().textContent).toMatch(/on this device only/i);
    expect(dialog().textContent).not.toContain('Invite member');
    await click('New issue');
    expect(dialog().querySelector<HTMLSelectElement>('[name=severity]')?.value).toBe('unknown');
    fill('severity', 'medium');
    fill('title', 'Crash in <img src=x>');
    fill('product', 'Test viewer');
    await click('Create issue');
    expect(dialog().querySelector('h3')?.textContent).toBe('Crash in <img src=x>');
    expect(dialog().textContent).toContain('Medium severity');
    expect(dialog().querySelector('img')).toBeNull();
    await click('Investigate');
    await click('Log test');
    fill('version', '2.0');
    fill('environment', 'Desktop');
    fill('steps', 'Open a large document');
    fill('expected', 'Displays immediately');
    fill('actual', 'Crash');
    fill('outcome', 'Reproduced');
    await click('Save test');
    await click('Awaiting fix');
    await click('Start retest');
    await click('Log test');
    expect(dialog().querySelector<HTMLTextAreaElement>('[name=steps]')?.value).toBe('Open a large document');
    fill('version', '2.2');
    fill('actual', 'Document displayed');
    fill('outcome', 'Verified fixed');
    await click('Save test');
    await click('Close issue');
    dialog().close();
    await openWorkspace();
    expect(dialog().querySelector('.qa-list-item')?.textContent).toContain('Closed');
    const board = await deviceStore.board('device');
    const detail = await deviceStore.detail('device', board.issues[0]!.id);
    expect(detail.history.filter(e => e.action.kind === 'test')).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('opens a private tracked copy once and keeps provider state separate', async () => {
    await openWorkspace(reported);
    expect(dialog().querySelector<HTMLSelectElement>('[name=severity]')?.value).toBe('high');
    await click('Track issue');
    fill('comment', 'Check the patch.');
    await click('Add comment');
    dialog().close();
    await openWorkspace(reported);
    await click('Track issue');
    expect(dialog().textContent).toContain('Check the patch.');
    expect((await deviceStore.board('device')).issues).toMatchObject([{ status: 'Open', severity: 'high', sourceId: reported.id }]);
    expect(reported.status).toBe('Resolved');
  });
});

it('sends authenticated, uncached QA requests and blocks requests after an account switch', async () => {
  const getToken = vi.fn(async () => 'test-token');
  const clerk = { session: { id: 'one', getToken } };
  const fetch = vi.fn(async () => Response.json({
    status: 'success', value: { spaces: [], invitations: [], verified: true },
  }));
  vi.stubGlobal('fetch', fetch);
  try {
    const store = await cloudStore(clerk as unknown as Parameters<typeof cloudStore>[0], 'https://qa-test.convex.cloud');
    expect(await store.directory()).toMatchObject({ verified: true });
    expect(getToken).toHaveBeenCalledWith({ template: 'convex' });
    expect(fetch).toHaveBeenCalledWith('https://qa-test.convex.cloud/api/mutation', expect.objectContaining({
      cache: 'no-store', method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
    }));
    clerk.session = { id: 'two', getToken };
    await expect(store.directory()).rejects.toThrow(/Sign in again/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(localStorage.length).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

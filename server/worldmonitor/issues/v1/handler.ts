import type {
  IssuesServiceHandler,
  ListProductIssuesResponse,
} from '../../../../src/generated/server/worldmonitor/issues/v1/service_server';
// @ts-expect-error — Edge-safe JS helper shared with the bootstrap transports
import { decodeProductIssues, withoutRevokedProductIssues } from '../../../../api/_product-issues.js';
import { BOOTSTRAP_CACHE_KEYS } from '../../../_shared/cache-keys';
import { readRevokedUrlSet } from '../../../_shared/digest-revocations';
import { readRequiredSeed, SeedUnavailableError } from '../../../_shared/required-seed';

async function readPublicSnapshot(): Promise<ListProductIssuesResponse> {
  const key = BOOTSTRAP_CACHE_KEYS.productIssues;
  const [snapshot, revoked] = await Promise.all([
    readRequiredSeed<ListProductIssuesResponse>(key, decodeProductIssues),
    readRevokedUrlSet({ raw: true }),
  ]);
  if (!revoked.readable) throw new SeedUnavailableError(key);
  return withoutRevokedProductIssues(snapshot, revoked.urls);
}

export const issuesHandler: IssuesServiceHandler = {
  listProductIssues: readPublicSnapshot,
  async getProductIssue(_ctx, { id }) {
    const snapshot = await readPublicSnapshot();
    return { issue: snapshot.issues.find(issue => issue.id === id) };
  },
};

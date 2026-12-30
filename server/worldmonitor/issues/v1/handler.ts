import type {
  IssuesServiceHandler,
  ListProductIssuesResponse,
} from '../../../../src/generated/server/worldmonitor/issues/v1/service_server';
// @ts-expect-error — Edge-safe JS helper shared with the bootstrap transports
import { decodeProductIssues, withoutRevokedProductIssues } from '../../../../api/_product-issues.js';
// @ts-expect-error — shared with the single-process Node server
import { publishedDetail, searchPublished, submitAssessment } from '../../../../api/_openmonitoring.js';
import { getClientIp } from '../../../_shared/client-ip';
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
  async searchFindings(_ctx, request) {
    const [page, revoked] = await Promise.all([
      searchPublished(request), readRevokedUrlSet({ raw: true, fresh: true }),
    ]);
    if (!revoked.readable) throw new SeedUnavailableError('findings');
    const clean = withoutRevokedProductIssues(page, revoked.urls);
    // Do not offer an assessment based on an incomplete directory.
    if (clean.issues.length !== page.issues.length) throw new SeedUnavailableError('findings');
    return clean;
  },
  async requestAssessment({ request }, body) {
    if (request.headers.get('origin') !== new URL(request.url).origin
        || request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return { status: 'invalid' };
    }
    return submitAssessment(body, getClientIp(request));
  },
  async getProductIssue(_ctx, { id }) {
    if (id.startsWith('ow-')) {
      const [result, revoked] = await Promise.all([
        publishedDetail(id), readRevokedUrlSet({ raw: true, fresh: true }),
      ]);
      if (!revoked.readable) throw new SeedUnavailableError('findings');
      return revoked.urls.has(result.issue?.evidence[0]?.url) ? {} : result;
    }
    const snapshot = await readPublicSnapshot();
    return { issue: snapshot.issues.find(issue => issue.id === id) };
  },
};

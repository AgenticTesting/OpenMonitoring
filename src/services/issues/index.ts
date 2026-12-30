import {
  IssuesServiceClient,
  type ListProductIssuesResponse,
  type ProductIssue,
  type SearchFindingsRequest,
  type RequestAssessmentRequest,
} from '../../generated/client/worldmonitor/issues/v1/service_client';

const client = new IssuesServiceClient('', {
  fetch: (input, init) => globalThis.fetch(input, { ...init, credentials: 'omit' }),
});

export function listProductIssues(): Promise<ListProductIssuesResponse> {
  return client.listProductIssues({});
}

export async function getProductIssue(id: string): Promise<ProductIssue | undefined> {
  return (await client.getProductIssue({ id })).issue;
}

export function searchFindings(criteria: Omit<SearchFindingsRequest, 'order'> & { order?: string }) {
  return client.searchFindings({ ...criteria, order: criteria.order ?? 'updated' });
}

export function requestAssessment(request: RequestAssessmentRequest) {
  return client.requestAssessment(request);
}

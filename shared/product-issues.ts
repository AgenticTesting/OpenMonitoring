// Shared by the map, issue feed and private QA workspace. Source of truth is the issue RPC.
export type {
  ProductIssue, AffectedProduct, IssueLocation, IssueEvidence, IssueUpdate, SourceHealth,
  ListProductIssuesResponse as IssueSnapshot,
} from '../src/generated/client/worldmonitor/issues/v1/service_client';

export const severityOrder = ['critical', 'high', 'medium', 'low', 'unknown'] as const;

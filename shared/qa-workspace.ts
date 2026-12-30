import { severityOrder } from './product-issues';

// Private QA state is separate from the public provider's lifecycle. Both the
// on-device log and Convex apply the same validation and transitions.
export const qaStatuses = [
  'Open', 'Investigating', 'Reproduced', 'Awaiting fix', 'Retesting', 'Verified fixed', 'Closed',
] as const;
export const qaOutcomes = ['Reproduced', 'Unable to reproduce', 'Blocked', 'Verified fixed'] as const;
export type QaStatus = typeof qaStatuses[number];
export type QaOutcome = typeof qaOutcomes[number];
export const qaTransitions: Record<QaStatus, QaStatus[]> = {
  Open: ['Investigating'],
  Investigating: ['Awaiting fix', 'Retesting'],
  Reproduced: ['Awaiting fix', 'Retesting'],
  'Awaiting fix': ['Retesting', 'Investigating'],
  Retesting: ['Awaiting fix', 'Investigating'],
  'Verified fixed': ['Closed', 'Open'],
  Closed: ['Open'],
};

export type QaDraft = {
  title: string;
  product: string;
  version: string;
  severity: typeof severityOrder[number];
  description: string;
  sourceId: string;
  sourceUrl: string;
};
export type QaAction =
  | { kind: 'created' }
  | { kind: 'assign'; memberId: string }
  | { kind: 'comment'; text: string }
  | { kind: 'status'; status: QaStatus }
  | {
    kind: 'test'; outcome: QaOutcome; version: string; environment: string;
    steps: string; expected: string; actual: string; evidenceUrl: string;
  };
export type QaIssue = QaDraft & {
  id: string; updatedAt: number; revision: number; assignee: string; status: QaStatus;
};
export type QaEvent = {
  actor: string; at: number; action: QaAction; status: QaStatus;
};
export type QaSpace = { id: string; name: string; personal: boolean; owner: boolean };
export type QaDirectory = {
  spaces: QaSpace[]; invitations: { id: string; name: string; inviter: string }[]; verified: boolean;
};
export type QaBoard = {
  members: { id: string; label: string; owner: boolean }[];
  self: string;
  pending: { id: string; email: string }[];
  issues: QaIssue[];
  next: string | null;
};
export type QaDetail = { issue: QaIssue; history: QaEvent[]; next: string | null };
export type QaTeamAction =
  | { kind: 'create'; name: string }
  | { kind: 'invite'; space: string; email: string }
  | { kind: 'respond'; invitation: string; accept: boolean }
  | { kind: 'revoke'; space: string; invitation: string }
  | { kind: 'remove'; space: string; member: string };

export function qaText(value: string, max: number, optional = false): string {
  const text = value.trim();
  if ((!optional && !text) || text.length > max) throw new Error('Check the length of the entered text.');
  return text;
}

export function qaLink(value: string): string {
  if (!value.trim()) return '';
  try {
    const url = new URL(qaText(value, 2048));
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* show the same validation message for all invalid links */ }
  throw new Error('Use an HTTPS link without embedded credentials.');
}

export function qaDraft(input: QaDraft): QaDraft {
  return {
    title: qaText(input.title, 300),
    product: qaText(input.product, 180),
    version: qaText(input.version, 100, true),
    severity: qaSeverity(input.severity),
    description: qaText(input.description, 3000, true),
    sourceId: qaText(input.sourceId, 300, true),
    sourceUrl: qaLink(input.sourceUrl),
  };
}

export function qaSeverity(input?: string) {
  return severityOrder.find(value => value === input?.toLowerCase()) ?? 'unknown';
}

export function qaChange(
  issue: Pick<QaIssue, 'status' | 'assignee' | 'revision'>,
  action: QaAction,
  members: readonly string[],
) {
  let { status, assignee } = issue;
  switch (action.kind) {
    case 'created':
      throw new Error('This issue already exists.');
    case 'assign':
      if (action.memberId && !members.includes(action.memberId)) throw new Error('Choose a current member.');
      assignee = action.memberId;
      break;
    case 'comment':
      action = { ...action, text: qaText(action.text, 3000) };
      break;
    case 'status':
      if (!qaTransitions[status].includes(action.status)) throw new Error('Invalid issue transition.');
      status = action.status;
      break;
    case 'test':
      action = {
        ...action, version: qaText(action.version, 100), environment: qaText(action.environment, 300),
        steps: qaText(action.steps, 3000), expected: qaText(action.expected, 1500),
        actual: qaText(action.actual, 1500), evidenceUrl: qaLink(action.evidenceUrl),
      };
      if (action.outcome === 'Verified fixed') {
        if (status !== 'Retesting') throw new Error('Start retesting before verifying the fix.');
        status = 'Verified fixed';
      } else if (action.outcome === 'Reproduced') {
        status = ['Retesting', 'Verified fixed', 'Closed'].includes(status) ? 'Open' : 'Reproduced';
      } else if (status === 'Open') {
        status = 'Investigating';
      }
  }
  return { action, patch: { status, assignee, revision: issue.revision + 1 } };
}

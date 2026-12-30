import { v } from "convex/values";
import { qaOutcomes, qaStatuses } from "../../shared/qa-workspace";
import { severityOrder } from "../../shared/product-issues";

export const qaStatus = v.union(...qaStatuses.map((s) => v.literal(s)));
export const draftFields = {
  title: v.string(), product: v.string(), version: v.string(), description: v.string(),
  severity: v.union(...severityOrder.map(s => v.literal(s))), sourceId: v.string(), sourceUrl: v.string(),
};
export const qaAction = v.union(
  v.object({ kind: v.literal("created") }),
  v.object({ kind: v.literal("comment"), text: v.string() }),
  v.object({ kind: v.literal("assign"), memberId: v.string() }),
  v.object({ kind: v.literal("status"), status: qaStatus }),
  v.object({
    kind: v.literal("test"), outcome: v.union(...qaOutcomes.map((s) => v.literal(s))),
    environment: v.string(), version: v.string(), steps: v.string(), expected: v.string(),
    actual: v.string(), evidenceUrl: v.string(),
  }),
);

export const teamAction = v.union(
  v.object({ kind: v.literal("create"), name: v.string() }),
  v.object({ kind: v.literal("invite"), space: v.string(), email: v.string() }),
  v.object({ kind: v.literal("respond"), invitation: v.string(), accept: v.boolean() }),
  v.object({ kind: v.literal("revoke"), space: v.string(), invitation: v.string() }),
  v.object({ kind: v.literal("remove"), space: v.string(), member: v.string() }),
);

import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { resolveUserIdentity } from "./lib/auth";
import { isAccountDeleting } from "./accountDeletion/guard";
import { draftFields, qaAction, teamAction } from "./lib/qa";
import {
  qaChange, qaDraft, qaText, type QaBoard, type QaDetail, type QaDirectory, type QaIssue,
} from "../shared/qa-workspace";

type Ctx = QueryCtx | MutationCtx;
const MAX_TEAMS = 20;
const MAX_MEMBERS = 40;
const deny = (): never => { throw new ConvexError("Workspace access unavailable."); };

async function currentUser(ctx: Ctx) {
  const identity = await resolveUserIdentity(ctx);
  if (!identity || await isAccountDeleting(ctx, identity.subject)) return deny();
  const email = identity.emailVerified === true ? identity.email?.trim().toLowerCase() : undefined;
  return { userId: identity.subject, email };
}

async function access(ctx: Ctx, space: string) {
  const user = await currentUser(ctx);
  const id = ctx.db.normalizeId("qaWorkspaces", space);
  if (!id) return deny();
  const member = await ctx.db.query("qaMembers")
    .withIndex("by_user", q => q.eq("userId", user.userId).eq("space", id)).unique();
  if (!member) return deny();
  const workspace = await ctx.db.get(id);
  if (!workspace || await isAccountDeleting(ctx, workspace.ownerId)) return deny();
  return { ...user, workspace, member, owner: workspace.ownerId === user.userId };
}

async function teamCapacity(ctx: Ctx, userId: string) {
  const rows = await ctx.db.query("qaMembers")
    .withIndex("by_user", q => q.eq("userId", userId)).take(MAX_TEAMS + 1);
  const hasPersonal = await ctx.db.query("qaWorkspaces")
    .withIndex("by_owner", q => q.eq("ownerId", userId).eq("personal", true)).first();
  if (rows.length >= MAX_TEAMS + (hasPersonal ? 1 : 0)) throw new ConvexError("Team limit reached.");
}

async function createSpace(ctx: MutationCtx, ownerId: string, name: string, email?: string) {
  const space = await ctx.db.insert("qaWorkspaces", { ownerId, name, personal: !email });
  await ctx.db.insert("qaMembers", { space, userId: ownerId, label: email || "You" });
  return space;
}

export const directory = mutation({
  args: {},
  handler: async (ctx): Promise<QaDirectory> => {
    const { userId, email } = await currentUser(ctx);
    const personal = await ctx.db.query("qaWorkspaces")
      .withIndex("by_owner", q => q.eq("ownerId", userId).eq("personal", true)).unique();
    if (!personal) await createSpace(ctx, userId, "Personal");
    const memberships = await ctx.db.query("qaMembers")
      .withIndex("by_user", q => q.eq("userId", userId)).take(MAX_TEAMS + 1);
    const spaces: QaDirectory["spaces"] = [];
    for (const row of memberships) {
      const ws = await ctx.db.get(row.space);
      if (!ws || await isAccountDeleting(ctx, ws.ownerId)) continue;
      spaces.push({ id: ws._id, name: ws.name, personal: ws.personal, owner: ws.ownerId === userId });
    }
    spaces.sort((a, b) => Number(b.personal) - Number(a.personal) || a.name.localeCompare(b.name));
    const invitations: QaDirectory["invitations"] = [];
    if (email) {
      const incoming = await ctx.db.query("qaInvites").withIndex("by_email", q => q.eq("email", email)).take(50);
      for (const row of incoming) {
        const ws = await ctx.db.get(row.space);
        if (!ws || ws.personal || await isAccountDeleting(ctx, ws.ownerId)) continue;
        const owner = await ctx.db.query("qaMembers")
          .withIndex("by_user", q => q.eq("userId", ws.ownerId).eq("space", row.space)).unique();
        if (owner) invitations.push({ id: row._id, name: ws.name, inviter: owner.label });
      }
    }
    return { spaces, invitations, verified: Boolean(email) };
  },
});

export const manage = mutation({
  args: { action: teamAction },
  handler: async (ctx, { action }): Promise<string | null> => {
    if (action.kind === "create" || action.kind === "respond") {
      const { userId, email } = await currentUser(ctx);
      if (!email) return deny();
      if (action.kind === "create") {
        await teamCapacity(ctx, userId);
        return createSpace(ctx, userId, qaText(action.name, 60), email);
      }
      const id = ctx.db.normalizeId("qaInvites", action.invitation);
      const invitation = id && await ctx.db.get(id);
      if (!invitation || invitation.email !== email) return deny();
      const ws = await ctx.db.get(invitation.space);
      if (!ws || ws.personal || await isAccountDeleting(ctx, ws.ownerId)) return deny();
      await ctx.db.delete(invitation._id);
      if (!action.accept) return null;
      const joined = await ctx.db.query("qaMembers")
        .withIndex("by_user", q => q.eq("userId", userId).eq("space", ws._id)).unique();
      if (!joined) {
        await teamCapacity(ctx, userId);
        await ctx.db.insert("qaMembers", { space: ws._id, userId, label: email });
      }
      return ws._id;
    }
    const { workspace, member, owner, email } = await access(ctx, action.space);
    if (workspace.personal) return deny();
    const space = workspace._id;
    if (action.kind === "remove") {
      const id = ctx.db.normalizeId("qaMembers", action.member);
      const target = id && await ctx.db.get(id);
      if (!target || target.space !== space || target.userId === workspace.ownerId
        || (!owner && member._id !== id)) return deny();
      await ctx.db.delete(target._id);
      return member._id === id ? null : space;
    }
    if (!owner) return deny();
    if (action.kind === "revoke") {
      const id = ctx.db.normalizeId("qaInvites", action.invitation);
      const target = id && await ctx.db.get(id);
      if (!target || target.space !== space) return deny();
      await ctx.db.delete(target._id);
      return space;
    }
    const address = qaText(action.email, 254).toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return deny();
    const pending = await ctx.db.query("qaInvites").withIndex("by_space", q => q.eq("space", space)).collect();
    const members = await roster(ctx, space);
    if (members.some(m => m.label === address) || pending.some(i => i.email === address)) {
      throw new ConvexError("Already a member or invited.");
    }
    if (pending.length + members.length >= MAX_MEMBERS) throw new ConvexError("Team is full.");
    await ctx.db.insert("qaInvites", { space, email: address });
    return space;
  },
});

function roster(ctx: Ctx, space: Id<"qaWorkspaces">) {
  return ctx.db.query("qaMembers").withIndex("by_space", q => q.eq("space", space)).collect();
}

function present({ _id, _creationTime, space, ...issue }: Doc<"qaIssues">): QaIssue {
  return { id: _id, ...issue };
}

async function loadIssue(ctx: Ctx, space: Id<"qaWorkspaces">, issue: string) {
  const id = ctx.db.normalizeId("qaIssues", issue);
  const row = id && await ctx.db.get(id);
  if (!row || row.space !== space) return deny();
  return row;
}

const pageArgs = { space: v.string(), cursor: v.union(v.string(), v.null()) };
export const board = query({
  args: pageArgs,
  handler: async (ctx, args): Promise<QaBoard> => {
    const { workspace, member, owner } = await access(ctx, args.space);
    const space = workspace._id;
    const members = (await roster(ctx, space)).map(m => ({
      id: m._id, label: m.label, owner: m.userId === workspace.ownerId,
    }));
    const pending = owner ? (await ctx.db.query("qaInvites")
      .withIndex("by_space", q => q.eq("space", space)).collect())
      .map(i => ({ id: i._id, email: i.email })) : [];
    const issues = await ctx.db.query("qaIssues").withIndex("by_space", q => q.eq("space", space))
      .order("desc").paginate({ cursor: args.cursor, numItems: 40 });
    return {
      members, pending, self: member._id, issues: issues.page.map(present),
      next: issues.isDone ? null : issues.continueCursor,
    };
  },
});

export const detail = query({
  args: { ...pageArgs, issue: v.string() },
  handler: async (ctx, args): Promise<QaDetail> => {
    const { workspace } = await access(ctx, args.space);
    const issue = await loadIssue(ctx, workspace._id, args.issue);
    const events = await ctx.db.query("qaEvents").withIndex("by_issue", q => q.eq("issue", issue._id))
      .order("desc").paginate({ cursor: args.cursor, numItems: 30 });
    return {
      issue: present(issue), next: events.isDone ? null : events.continueCursor,
      history: events.page.map(({ actor, at, action, status }) => ({ actor, at, action, status })),
    };
  },
});

export const create = mutation({
  args: { space: v.string(), draft: v.object(draftFields) },
  handler: async (ctx, args): Promise<string> => {
    const { workspace, member } = await access(ctx, args.space);
    const space = workspace._id;
    const draft = qaDraft(args.draft);
    if (draft.sourceId) {
      const existing = await ctx.db.query("qaIssues")
        .withIndex("by_source", q => q.eq("space", space).eq("sourceId", draft.sourceId)).unique();
      if (existing) return existing._id;
    }
    const at = Date.now();
    const issue = await ctx.db.insert("qaIssues", {
      ...draft, space, status: "Open", assignee: "", updatedAt: at, revision: 1,
    });
    await ctx.db.insert("qaEvents", {
      space, issue, actor: member._id, at, action: { kind: "created" }, status: "Open", revision: 1,
    });
    return issue;
  },
});

export const record = mutation({
  args: { space: v.string(), issue: v.string(), revision: v.number(), action: qaAction },
  handler: async (ctx, args) => {
    const { workspace, member } = await access(ctx, args.space);
    const space = workspace._id;
    const issue = await loadIssue(ctx, space, args.issue);
    if (issue.revision !== args.revision) throw new ConvexError("This issue changed. Refresh and try again.");
    const members = await roster(ctx, space);
    const { action, patch } = qaChange(issue, args.action, members.map(m => m._id));
    const at = Date.now();
    await ctx.db.patch(issue._id, { ...patch, updatedAt: at });
    await ctx.db.insert("qaEvents", {
      space, issue: issue._id, actor: member._id, at, action, status: patch.status, revision: patch.revision,
    });
  },
});

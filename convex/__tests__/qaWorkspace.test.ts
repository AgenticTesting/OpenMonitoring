import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { runEraseBatch } from "../accountDeletion/batches";
import { ERASE_WRITE_BUDGET } from "../accountDeletion/registry";
import schema from "../schema";
import type { QaAction } from "../../shared/qa-workspace";

const modules = import.meta.glob("../**/*.*s");
const qa = api.qaWorkspace;
const draft = {
  title: "Editor hangs", product: "Example editor", version: "2", description: "Loading a large document",
  severity: "high", sourceId: "tracker-88", sourceUrl: "https://example.test/88",
} as const;
const run = {
  kind: "test", version: "2.1", environment: "Desktop", steps: "Open document",
  expected: "Document opens", actual: "Hangs", evidenceUrl: "https://example.test/test",
} as const;

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity({ subject: "alice", email: "alice@example.test", emailVerified: true });
  const bob = t.withIdentity({ subject: "bob", email: "bob@example.test", emailVerified: true });
  const personal = (await alice.mutation(qa.directory, {})).spaces[0]!.id;
  const team = (await alice.mutation(qa.manage, { action: { kind: "create", name: "Testers" } }))!;
  await alice.mutation(qa.manage, { action: { kind: "invite", space: team, email: "BOB@example.test" } });
  const invite = (await bob.mutation(qa.directory, {})).invitations[0]!.id;
  return { t, alice, bob, personal, team, invite };
}

describe("QA workspace privacy", () => {
  test("authenticates and requires verified email for accepting an invitation", async () => {
    const { t, alice, bob, personal, team, invite } = await setup();
    const unverified = t.withIdentity({ subject: "unverified", email: "bob@example.test", emailVerified: false });
    await expect(t.mutation(qa.directory, {})).rejects.toThrow();
    await expect(t.query(qa.board, { space: team, cursor: null })).rejects.toThrow();
    expect((await unverified.mutation(qa.directory, {})).invitations).toEqual([]);
    const join = { action: { kind: "respond", invitation: invite, accept: true } } as const;
    await expect(unverified.mutation(qa.manage, join)).rejects.toThrow();
    await expect(alice.mutation(qa.manage, join)).rejects.toThrow();
    await expect(bob.query(qa.board, { space: team, cursor: null })).rejects.toThrow();
    await expect(alice.mutation(qa.manage, {
      action: { kind: "invite", space: personal, email: "bob@example.test" },
    })).rejects.toThrow();
    expect(await bob.mutation(qa.manage, join)).toBe(team);
    await expect(bob.mutation(qa.manage, join)).rejects.toThrow();
    await expect(bob.query(qa.board, { space: personal, cursor: null })).rejects.toThrow();
    await expect(bob.mutation(qa.manage, {
      action: { kind: "invite", space: team, email: "outsider@example.test" },
    })).rejects.toThrow();
    const roster = await bob.query(qa.board, { space: team, cursor: null });
    expect(roster.members).toHaveLength(2);
    expect(roster.members[0]).not.toHaveProperty("userId");
    expect(roster.pending).toEqual([]);
    const personalIssue = await alice.mutation(qa.create, { space: personal, draft });
    await expect(bob.query(qa.detail, { space: team, issue: personalIssue, cursor: null })).rejects.toThrow();
    await expect(bob.mutation(qa.record, {
      space: team, issue: personalIssue, revision: 1, action: { kind: "comment", text: "Attempt" },
    })).rejects.toThrow();
    await alice.mutation(qa.manage, { action: { kind: "remove", space: team, member: roster.self } });
    await expect(bob.query(qa.board, { space: team, cursor: null })).rejects.toThrow();
    await expect(bob.mutation(qa.create, { space: team, draft })).rejects.toThrow();
  });

  test("only owners can revoke and a revoked invitation cannot be accepted", async () => {
    const { alice, bob, team, invite } = await setup();
    const revoke = { action: { kind: "revoke", space: team, invitation: invite } } as const;
    await expect(bob.mutation(qa.manage, revoke)).rejects.toThrow();
    await alice.mutation(qa.manage, revoke);
    await expect(bob.mutation(qa.manage, {
      action: { kind: "respond", invitation: invite, accept: true },
    })).rejects.toThrow();
  });

  test("deduplicates per workspace and keeps immutable, versioned test and assignment history", async () => {
    const { alice, bob, personal, team: space, invite } = await setup();
    await bob.mutation(qa.manage, { action: { kind: "respond", invitation: invite, accept: true } });
    const issue = await alice.mutation(qa.create, { space, draft });
    expect(await bob.mutation(qa.create, { space, draft })).toBe(issue);
    expect(await alice.mutation(qa.create, { space: personal, draft })).not.toBe(issue);
    const bobId = (await bob.query(qa.board, { space, cursor: null })).self;
    const update = (revision: number, action: QaAction) =>
      bob.mutation(qa.record, { space, issue, revision, action });
    await expect(update(1, { kind: "assign", memberId: "stranger" })).rejects.toThrow();
    await expect(update(1, { kind: "status", status: "Closed" })).rejects.toThrow();
    await expect(update(1, { ...run, outcome: "Verified fixed" })).rejects.toThrow();
    await expect(update(1, { ...run, outcome: "Blocked", evidenceUrl: "javascript:alert()" })).rejects.toThrow();
    await expect(update(1, { ...run, outcome: "Blocked", version: " " })).rejects.toThrow();
    await update(1, { kind: "assign", memberId: bobId });
    await expect(update(1, { kind: "comment", text: "stale" })).rejects.toThrow();
    await update(2, { kind: "comment", text: "Investigating in 2.1" });
    await update(3, { kind: "status", status: "Investigating" });
    await update(4, { ...run, outcome: "Reproduced" });
    await update(5, { kind: "status", status: "Awaiting fix" });
    await update(6, { kind: "status", status: "Retesting" });
    await update(7, { ...run, outcome: "Blocked" });
    await update(8, { ...run, outcome: "Unable to reproduce" });
    await update(9, { ...run, outcome: "Reproduced" });
    const reopened = await alice.query(qa.detail, { space, issue, cursor: null });
    expect(reopened.issue.status).toBe("Open");
    expect(reopened.history[1]!.status).toBe("Retesting");
    await update(10, { kind: "status", status: "Investigating" });
    await update(11, { kind: "status", status: "Retesting" });
    await update(12, { ...run, outcome: "Verified fixed", version: "2.2", actual: "Opens" });
    await update(13, { kind: "status", status: "Closed" });
    const closed = await alice.query(qa.detail, { space, issue, cursor: null });
    expect(closed.issue).toMatchObject({ assignee: bobId, revision: 14, status: "Closed", severity: "high" });
    expect(closed.history).toHaveLength(14);
    expect(closed.history[1]).toMatchObject({ actor: bobId, action: { outcome: "Verified fixed", version: "2.2" } });
  });

  test("account deletion fences team access and drains owned data across batches", async () => {
    const { t, alice, bob, personal, team, invite } = await setup();
    await bob.mutation(qa.manage, { action: { kind: "respond", invitation: invite, accept: true } });
    const bobTeam = (await bob.mutation(qa.manage, { action: { kind: "create", name: "Other team" } }))!;
    await bob.mutation(qa.manage, { action: { kind: "invite", space: bobTeam, email: "alice@example.test" } });
    const survivor = await bob.mutation(qa.create, { space: bobTeam, draft });
    const id = await alice.mutation(qa.create, { space: personal, draft });
    await bob.mutation(qa.create, { space: team, draft });
    const deletion = await t.run(async ctx => {
      const issue = await ctx.db.get(ctx.db.normalizeId("qaIssues", id)!);
      const actor = await ctx.db.query("qaMembers").withIndex("by_space", q => q.eq("space", issue!.space)).first();
      for (let i = 0; i < ERASE_WRITE_BUDGET; i++) {
        await ctx.db.insert("qaEvents", {
          space: issue!.space, issue: issue!._id, actor: actor!._id, action: { kind: "comment", text: "test" },
          at: Date.now(), revision: i + 2, status: "Open",
        });
      }
      return ctx.db.insert("accountDeletions", {
        userId: "alice", userIdHash: "deleted", source: "self", status: "pending", step: "personal",
        verifiedEmail: "alice@example.test", startedAt: Date.now(), updatedAt: Date.now(),
      });
    });
    await expect(alice.mutation(qa.directory, {})).rejects.toThrow();
    await expect(bob.query(qa.board, { space: team, cursor: null })).rejects.toThrow();
    expect((await t.run(ctx => runEraseBatch(ctx, deletion)))?.step).toBe("personal");
    expect((await t.run(ctx => runEraseBatch(ctx, deletion)))?.step).toBe("external");
    await t.run(async ctx => {
      expect((await ctx.db.query("qaIssues").collect()).map(i => i._id)).toEqual([survivor]);
      expect((await ctx.db.query("qaEvents").collect()).map(i => i.issue)).toEqual([survivor]);
      expect(await ctx.db.query("qaInvites").collect()).toEqual([]);
      expect((await ctx.db.query("qaMembers").collect()).every(m => m.userId === "bob")).toBe(true);
    });
  });
});

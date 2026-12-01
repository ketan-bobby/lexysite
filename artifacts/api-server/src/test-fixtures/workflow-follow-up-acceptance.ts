/**
 * Acceptance extensions for the existing private-schema HTTP journey harness.
 * No bootstrap, live email, model generation, or production data is used.
 */
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import * as tables from "@workspace/db";
import type { createTransactionalDb } from "./transactional-db";
import type { WorkflowFollowUp, PlannedCandidateWorkflow } from "@workspace/api-zod";

type Case = { jobId: string; candidateId: string; workflowId: string };
type Snapshot = WorkflowFollowUp & {
  journeyId: string;
  journeyVersion: number;
  workflowRevision: number;
};
type Actor = "admin" | "recruiter" | "hm" | "candidate" | "outsider" | null;
type Harness = {
  db: () => Awaited<ReturnType<typeof createTransactionalDb>>["db"];
  tenant: string;
  foreign: string;
  create: () => Promise<Case>;
  current: (c: Case) => Promise<PlannedCandidateWorkflow>;
  request: (
    path: string,
    body?: unknown,
    actor?: Actor,
  ) => Promise<{ status: number; body: unknown }>;
};

export function registerFollowUpAcceptance(h: Harness) {
  const path = (c: Case) => `/jobs/${c.jobId}/candidate-workflows/${c.workflowId}/follow-ups`;
  const read = async (c: Case) => {
    const result = await h.request(path(c));
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body as { blockedReason: string | null; followUps: Snapshot[] };
  };
  const approved = async (approver: "admin" | "hm" = "admin") => {
    const c = await h.create();
    const revision = (await h.current(c)).revision;
    const draft = await h.request(path(c), {
      action: "draft",
      subject: "Exact approved synthetic subject",
      body: "Exact approved synthetic body. Never a real delivery.",
      scheduledAt: new Date(Date.now() - 10_000).toISOString(),
      expectedRevision: revision,
      idempotencyKey: randomUUID(),
    });
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    const id = (draft.body as { id: string }).id;
    const result = await h.request(
      path(c),
      {
        action: "approve",
        id,
        expectedRevision: revision,
        expectedVersion: 1,
        acknowledgeUnknownCost: true,
        idempotencyKey: randomUUID(),
      },
      approver,
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const value = (await read(c)).followUps.find((v) => v.id === id)!;
    const input = {
      action: "send" as const,
      id,
      expectedVersion: value.version,
      expectedRevision: revision,
      idempotencyKey: randomUUID(),
    };
    const scope = { jobId: c.jobId, tenantId: h.tenant, actorId: "admin", canApprove: true };
    return { c, input, scope, value };
  };
  const source = async (c: Case, tenantId = h.tenant) => {
    const [row] = await h
      .db()
      .insert(tables.sourcedCandidatesTable)
      .values({
        tenantId,
        source: "internal",
        normalizedCandidateId: c.candidateId,
        rawData: { jobId: c.jobId },
      })
      .returning();
    return row.id;
  };

  test("follow-ups: every reply and campaign stop holds manual and scheduled sends", async () => {
    const { dispatchWorkflowFollowUp, dispatchDueWorkflowFollowUps } =
      await import("../lib/workflow-follow-ups");
    for (const gate of [
      "positive",
      "negative",
      "do_not_contact",
      "unclassified",
      "optout",
      "campaign_reply",
      "campaign_stopped",
      "campaign_replied",
    ]) {
      const { c, input, scope } = await approved();
      const candidateId = ["positive", "negative", "optout"].includes(gate)
        ? c.candidateId
        : await source(c);
      if (gate.startsWith("campaign")) {
        const [campaign] = await h
          .db()
          .insert(tables.outreachCampaignsTable)
          .values({
            tenantId: h.tenant,
            jobId: c.jobId,
            name: "Fictional campaign",
          })
          .returning();
        const [enrollment] = await h
          .db()
          .insert(tables.outreachEnrollmentsTable)
          .values({
            tenantId: h.tenant,
            jobId: c.jobId,
            candidateId,
            campaignId: campaign.id,
            status:
              gate === "campaign_stopped"
                ? "stopped"
                : gate === "campaign_replied"
                  ? "replied"
                  : "enrolled",
          })
          .returning();
        if (gate === "campaign_reply")
          await h.db().insert(tables.outreachRepliesTable).values({
            campaignId: campaign.id,
            enrollmentId: enrollment.id,
            body: "Synthetic question received before classification",
          });
      } else {
        const [message] = await h
          .db()
          .insert(tables.outreachMessagesTable)
          .values({
            tenantId: h.tenant,
            jobId: c.jobId,
            candidateId,
            subject: "Original synthetic outreach",
            body: "No send",
            status: "sent",
            sentAt: new Date(),
            ...(["positive", "negative", "optout"].includes(gate)
              ? {}
              : gate === "unclassified"
                ? { repliedAt: new Date() }
                : { replySentiment: gate }),
          })
          .returning();
        if (["positive", "negative", "optout"].includes(gate)) {
          // Exercise real reply persistence. Exclude downstream stage changes
          // from this contact test: they call a public-schema ownership function
          // which the private fixture deliberately forbids.
          const [application] = await h
            .db()
            .delete(tables.applicationsTable)
            .where(
              and(
                eq(tables.applicationsTable.candidateId, c.candidateId),
                eq(tables.applicationsTable.jobId, c.jobId),
              ),
            )
            .returning();
          try {
            const reply = await h.request(`/outreach/messages/${message.id}/reply`, {
              sentiment: gate === "optout" ? "do_not_contact" : gate,
            });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
          } finally {
            await h.db().insert(tables.applicationsTable).values(application);
          }
        }
      }
      if (gate === "optout") {
        const [candidate] = await h
          .db()
          .select()
          .from(tables.candidatesTable)
          .where(eq(tables.candidatesTable.id, c.candidateId));
        assert.equal(candidate.doNotContact, true);
        assert.equal((await h.request(path(c))).status, 404);
        let calls = 0;
        const transport = async (v: { id: string }) => {
          if (v.id === input.id) calls++;
          return { ok: true };
        };
        await assert.rejects(dispatchWorkflowFollowUp(scope, c.workflowId, input, transport));
        await dispatchDueWorkflowFollowUps(transport);
        assert.equal(calls, 0, gate);
        continue;
      }
      const state = await read(c);
      assert.match(state.blockedReason!, /replied|stopped|declined/);
      let calls = 0;
      const transport = async (v: { id: string }) => {
        if (v.id === input.id) calls++;
        return { ok: true, simulated: false };
      };
      await assert.rejects(
        dispatchWorkflowFollowUp(scope, c.workflowId, input, transport),
        /replied|stopped|declined/,
      );
      await dispatchDueWorkflowFollowUps(transport);
      assert.equal(calls, 0, gate);
      assert.equal((await read(c)).followUps[0].status, "approved");
      // A separate new draft cannot evade the contact hold.
      const result = await h.request(path(c), {
        action: "draft",
        expectedRevision: input.expectedRevision,
        subject: "Bypass attempt",
        body: "Do not deliver",
        scheduledAt: new Date().toISOString(),
        idempotencyKey: randomUUID(),
      });
      assert.equal(result.status, 409, gate);
    }
  });

  test("follow-ups: unrelated replies do not suppress the exact approved snapshot", async () => {
    const { dispatchWorkflowFollowUp } = await import("../lib/workflow-follow-ups");
    const { c, input, scope, value } = await approved();
    const foreignSource = await source(c, h.foreign);
    await h
      .db()
      .insert(tables.outreachMessagesTable)
      .values(
        [
          {
            tenantId: h.foreign,
            jobId: c.jobId,
            candidateId: c.candidateId,
            status: "replied",
            replySentiment: "negative",
          },
          {
            tenantId: h.tenant,
            jobId: randomUUID(),
            candidateId: c.candidateId,
            status: "replied",
            replySentiment: "negative",
          },
          {
            tenantId: h.tenant,
            jobId: c.jobId,
            candidateId: randomUUID(),
            status: "replied",
            replySentiment: "negative",
          },
          {
            tenantId: h.tenant,
            jobId: c.jobId,
            candidateId: foreignSource,
            status: "replied",
            replySentiment: "negative",
          },
        ].map((v) => ({ ...v, subject: "Unrelated reply", body: "Fictional only" })),
      );
    assert.equal((await read(c)).blockedReason, null);
    for (const actor of [null, "candidate", "outsider"] as const) {
      assert.notEqual((await h.request(path(c), undefined, actor)).status, 200);
      for (const action of ["send", "approve", "cancel"])
        assert.notEqual(
          (
            await h.request(
              path(c),
              {
                ...input,
                action,
                acknowledgeUnknownCost: true,
              },
              actor,
            )
          ).status,
          200,
        );
    }
    await assert.rejects(
      dispatchWorkflowFollowUp({ ...scope, tenantId: h.foreign }, c.workflowId, input, async () =>
        assert.fail("Foreign tenant must not send"),
      ),
    );
    assert.equal(
      (
        await h.request(
          `/jobs/${randomUUID()}/candidate-workflows/${c.workflowId}/follow-ups`,
          input,
        )
      ).status,
      404,
    );
    // Mutation cannot smuggle text or a new schedule through an approval/send.
    for (const fields of [
      { body: "Changed" },
      { subject: "Changed" },
      { scheduledAt: new Date().toISOString() },
    ]) {
      const result = await h.request(path(c), { ...input, ...fields });
      assert.equal(result.status, 400);
    }
    let calls = 0;
    await dispatchWorkflowFollowUp(scope, c.workflowId, input, async (actual) => {
      calls++;
      assert.equal(actual.recipient, value.recipient);
      assert.equal(actual.subject, value.subject);
      assert.equal(actual.body, value.body);
      assert.equal(actual.scheduledAt, value.scheduledAt);
      assert.equal(actual.journeyId, value.journeyId);
      assert.equal(actual.workflowRevision, value.workflowRevision);
      return { ok: true, simulated: false, messageId: "fake-acceptance-only" };
    });
    assert.equal(calls, 1);
    assert.equal((await read(c)).followUps[0].status, "sent");
  });

  test("follow-ups: approval, assignment and current approver authority are rechecked", async () => {
    const { dispatchWorkflowFollowUp } = await import("../lib/workflow-follow-ups");
    for (const gate of [
      "job_unapproved",
      "approver_suspended",
      "hm_unassigned",
      "recruiter_unassigned",
      "recipient_authority",
      "expired",
      "journey_changed",
      "version_changed",
    ]) {
      const { c, input, scope, value } = await approved(gate === "hm_unassigned" ? "hm" : "admin");
      let restore = async () => {};
      if (gate === "job_unapproved")
        await h
          .db()
          .update(tables.jobsTable)
          .set({ status: "pending_approval" })
          .where(eq(tables.jobsTable.id, c.jobId));
      if (gate === "approver_suspended") {
        await h
          .db()
          .update(tables.usersTable)
          .set({ status: "suspended" })
          .where(eq(tables.usersTable.id, "admin"));
        restore = async () => {
          await h
            .db()
            .update(tables.usersTable)
            .set({ status: "active" })
            .where(eq(tables.usersTable.id, "admin"));
        };
      }
      if (gate === "hm_unassigned") {
        // The approver changes job ownership after approving, while the caller
        // remains an authorized admin. Original approval must still be checked.
        await h
          .db()
          .update(tables.jobsTable)
          .set({ assignedHiringManagerId: null })
          .where(eq(tables.jobsTable.id, c.jobId));
      }
      if (gate === "recipient_authority")
        await h
          .db()
          .update(tables.usersTable)
          .set({ status: "suspended" })
          .where(eq(tables.usersTable.id, `pilotstaff-${c.candidateId}`));
      if (gate === "recruiter_unassigned") {
        await h
          .db()
          .update(tables.jobsTable)
          .set({ assignedRecruiterId: null })
          .where(eq(tables.jobsTable.id, c.jobId));
        assert.equal((await h.request(path(c), undefined, "recruiter")).status, 404);
        assert.equal((await h.request(path(c), input, "recruiter")).status, 403);
        continue;
      }
      if (gate === "expired") {
        const rows = await h
          .db()
          .select()
          .from(tables.recruitingWorkflowEventsTable)
          .where(eq(tables.recruitingWorkflowEventsTable.workflowId, c.workflowId));
        const row = rows.find(
          (r) =>
            r.action === "workflow.followup.updated" &&
            JSON.parse(r.note!).version === value.version,
        )!;
        await h
          .db()
          .update(tables.recruitingWorkflowEventsTable)
          .set({ note: JSON.stringify({ ...value, expiresAt: new Date(0).toISOString() }) })
          .where(eq(tables.recruitingWorkflowEventsTable.id, row.id));
      }
      if (gate === "journey_changed")
        await h
          .db()
          .update(tables.recruitingJourneysTable)
          .set({ version: value.journeyVersion + 1 })
          .where(eq(tables.recruitingJourneysTable.id, value.journeyId));
      if (gate === "version_changed") input.expectedVersion--;
      try {
        let calls = 0;
        await assert.rejects(
          dispatchWorkflowFollowUp(scope, c.workflowId, input, async () => {
            calls++;
            return { ok: true };
          }),
        );
        assert.equal(calls, 0, gate);
      } finally {
        await restore();
      }
    }
  });

  test("follow-ups: unconfirmed acceptance and lost outcome writes never permit retry", async () => {
    const { dispatchWorkflowFollowUp, dispatchDueWorkflowFollowUps } =
      await import("../lib/workflow-follow-ups");
    for (const mode of ["rejected", "simulated", "suppressed", "lost_receipt"]) {
      const { c, input, scope } = await approved();
      let calls = 0;
      let persistence: ReturnType<typeof mock.method> | undefined;
      const send = dispatchWorkflowFollowUp(scope, c.workflowId, input, async () => {
        calls++;
        if (mode === "lost_receipt")
          persistence = mock.method(h.db(), "transaction", async () => {
            throw new Error("Synthetic lost outcome write after provider acceptance");
          });
        return {
          ok: mode !== "rejected",
          simulated: mode === "simulated",
          suppressed: mode === "suppressed",
        };
      });
      try {
        if (mode === "lost_receipt") await assert.rejects(send, /lost outcome/);
        else await send;
      } finally {
        persistence?.mock.restore();
      }
      const snapshot = await read(c);
      assert.equal(snapshot.followUps[0].status, mode === "lost_receipt" ? "claimed" : "unknown");
      const transport = async (v: { id: string }) => {
        if (v.id === input.id) calls++;
        return { ok: true };
      };
      await dispatchWorkflowFollowUp(
        scope,
        c.workflowId,
        { ...input, idempotencyKey: randomUUID() },
        transport,
      );
      await assert.rejects(
        dispatchWorkflowFollowUp(
          { ...scope, actorId: "hm" },
          c.workflowId,
          { ...input, idempotencyKey: randomUUID() },
          transport,
        ),
        /different request/,
      );
      for (const action of ["draft", "cancel", "approve"]) {
        const result = await h.request(path(c), {
          ...input,
          action,
          expectedVersion: snapshot.followUps[0].version,
          idempotencyKey: randomUUID(),
          acknowledgeUnknownCost: true,
          ...(action === "draft"
            ? { subject: "Retry", body: "Never send", scheduledAt: new Date().toISOString() }
            : {}),
        });
        assert.equal(result.status, 409, `${mode}:${action}`);
      }
      await dispatchDueWorkflowFollowUps(transport);
      assert.equal(calls, 1, mode);
    }
  });
}

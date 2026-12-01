import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  dbAdmin,
  interviewSessionsTable,
  qorInterviewRequestsTable as requests,
  tenantAiBrandProfilesTable,
} from "@workspace/db";
import { buildMessageContext } from "./ai-message-context";
import { sendEmail, type SendEmailInput, type SendEmailResult } from "./email";
import { inviteEmailHtml, withInviteTips } from "./interview-invite-copy";
import { interviewRoomUrl } from "./interview-link-url";
import { qorConflict } from "./qor-interview-policy";
import {
  qorBoundContext,
  qorInvitationReview,
  qorRequest,
  qorReviewer,
  recordQorInvitation,
} from "./qor-interview-requests";

/** A durable claimed attempt survives transport/DB interruption; never auto-retry. */
export function qorInvitationDispatcher(
  deliver: (input: SendEmailInput) => Promise<SendEmailResult> = sendEmail,
  context: (
    input: Parameters<typeof buildMessageContext>[0],
  ) => Promise<
    Pick<Awaited<ReturnType<typeof buildMessageContext>>, "companyName">
  > = buildMessageContext,
  roomUrl: (id: string) => string = interviewRoomUrl,
) {
  return async (userId: string, requestId: string, reviewHash: string) => {
    const claim = await dbAdmin.transaction(async (tx) => {
      const tenantId = await qorReviewer(tx, userId);
      const row = await qorRequest(tx, tenantId, requestId, "update");
      const bound = await qorBoundContext(tx, row, true);
      if (row.invitationAttemptId)
        return {
          tenantId,
          attemptId: null,
          status: row.invitationDispatchState ?? "review_required",
        };
      if (!bound?.session || bound.session.status !== "scheduled")
        throw qorConflict("Prepare a current interview before sending.");
      const review = await qorInvitationReview(tx, bound);
      if (!review || review.reviewHash !== reviewHash)
        throw qorConflict("Invitation changed. Review it again.");
      if (row.invitationReportedAt || bound.session.inviteSentAt)
        throw qorConflict("This invitation has already been shared or sent.");
      const attemptId = randomUUID();
      await recordQorInvitation(tx, bound, userId, reviewHash, false);
      await tx
        .update(requests)
        .set({
          invitationAttemptId: attemptId,
          invitationDispatchState: "claimed",
          invitationDispatchedBy: userId,
          invitationDispatchAt: new Date(),
        })
        .where(and(eq(requests.id, row.id), eq(requests.tenantId, tenantId)));
      return { tenantId, attemptId, status: "review_required" };
    });
    if (!claim.attemptId)
      return { status: claim.status === "claimed" ? "review_required" : claim.status };

    // Revalidate after the durable claim. Retain locks until this one provider
    // attempt ends: erasure/revocation cannot commit through the subject lock.
    // Failure after provider dispatch leaves the earlier claim held.
    await dbAdmin.transaction(async (tx) => {
      await qorReviewer(tx, userId);
      const row = await qorRequest(tx, claim.tenantId, requestId, "update");
      if (row.invitationAttemptId !== claim.attemptId || row.invitationDispatchState !== "claimed")
        throw qorConflict("Invitation attempt changed.");
      const bound = await qorBoundContext(tx, row, true);
      const review = bound && (await qorInvitationReview(tx, bound));
      if (
        !bound?.session ||
        bound.session.status !== "scheduled" ||
        bound.session.inviteSentAt ||
        !review ||
        review.reviewHash !== reviewHash
      )
        throw qorConflict("Invitation authority changed. Attempt held; nothing retried.");
      const [brand] = await tx
        .select()
        .from(tenantAiBrandProfilesTable)
        .where(eq(tenantAiBrandProfilesTable.tenantId, claim.tenantId))
        .for("share");
      if (brand?.aiMessagingEnabled === false)
        throw qorConflict("Employer messaging is disabled. Attempt held.");
      const ctx = await context({ tenantId: claim.tenantId, jobId: bound.job.id });
      const text = withInviteTips(
        `${ctx.companyName || "The hiring team"} invites you to a structured interview for ${bound.job.title}.\n\n${roomUrl(bound.session.id)}`,
        review.durationMinutes,
      );
      let result: SendEmailResult;
      try {
        result = await deliver({
          to: bound.candidate.email,
          subject: `Interview invitation — ${bound.job.title}`,
          text,
          html: inviteEmailHtml(text),
          singleAttempt: true,
          audit: {
            tenantId: claim.tenantId,
            subjectType: "candidate",
            subjectId: bound.candidate.id,
            actorLabel: userId,
            action: "qor.interview.invitation",
            metadata: { requestId, attemptId: claim.attemptId },
          },
        });
      } catch {
        result = { ok: false };
      }
      const status =
        result.simulated || result.suppressed
          ? "simulated"
          : result.ok && result.messageId
            ? "provider_accepted"
            : "review_required";
      await tx
        .update(requests)
        .set({
          invitationDispatchState: status,
          invitationProviderId: status === "provider_accepted" ? result.messageId : null,
        })
        .where(and(eq(requests.id, row.id), eq(requests.tenantId, claim.tenantId)));
      if (status === "provider_accepted")
        await tx
          .update(interviewSessionsTable)
          .set({ inviteSentAt: new Date() })
          .where(
            and(
              eq(interviewSessionsTable.id, bound.session.id),
              eq(interviewSessionsTable.tenantId, claim.tenantId),
            ),
          );
    });
    const state = await dbAdmin.transaction(async (tx) => {
      await qorReviewer(tx, userId);
      return qorRequest(tx, claim.tenantId, requestId);
    });
    return { status: state.invitationDispatchState ?? "review_required" };
  };
}

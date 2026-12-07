import { Router, type Request, type Response } from "express";
import { z } from "zod/v4";
import {
  GetQorInterviewRequestResponse,
  GetQorOperationResponse,
  ListQorOperationsResponse,
  SubmitQorInterviewRequestBody,
  SubmitQorInterviewRequestHeader,
  SubmitQorInterviewRequestResponse,
} from "@workspace/api-zod";
import { dbAdmin, requestDbContext } from "@workspace/db";
import { resolveUser } from "../middlewares/resolveUser";
import { checkInterviewCreationAllowed, recordCreditEvent } from "../lib/plan-enforcement";
import { interviewRoomUrl } from "../lib/interview-link-url";
import { logger } from "../lib/logger";
import { QorError, missingQorRequest, qorConflict } from "../lib/qor-interview-policy";
import { listQorOperations, qorOperationSetup } from "../lib/qor-operations";
import { qorInvitationDispatcher } from "../lib/qor-invitation-dispatch";
import { qorDraftCreationAllowed } from "../lib/qor-draft-setup";
import {
  prepareQorInterview,
  qorBoundContext,
  qorCredential,
  qorInvitationReview,
  qorPreparation,
  qorReportReview,
  qorRequest,
  qorReviewer,
  qorStatus,
  recordQorInvitation,
  recordQorReport,
  submitQorRequest,
} from "../lib/qor-interview-requests";

const path = "/partner/v1/interview-requests";
const reviewPath = "/partner-review/v1/interview-requests/:requestId";
const requestIdentity = z.uuid();
const id = z.string().trim().min(1).max(200);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const version = z.number().int().min(0);
const confirmed = z.literal(true);
const binding = z.strictObject({ jobId: id, candidateId: id, planId: id });
const actions = z.discriminatedUnion("action", [
  binding.extend({ action: z.literal("prepare"), reviewHash: hash, confirm: confirmed }),
  z.strictObject({ action: z.literal("release_invitation"), reviewHash: hash, confirm: confirmed }),
  z.strictObject({ action: z.literal("send_invitation"), reviewHash: hash, confirm: confirmed }),
  z.strictObject({
    action: z.literal("record_invitation_sent"),
    reviewHash: hash,
    confirm: confirmed,
  }),
  z.strictObject({
    action: z.literal("approve_report"),
    reviewHash: hash,
    expectedVersion: version,
    confirm: confirmed,
  }),
  z.strictObject({
    action: z.literal("withdraw_report"),
    expectedVersion: version,
    confirm: confirmed,
  }),
]);
const invalid = () => new QorError(400, "invalid_request", "Invalid request data or approval.");

/**
 * Operator-only diagnostics. Never return these fields in an API response.
 * Do not read error messages, stacks, SQL, parameters, details or request data.
 */
function safeQorErrorDiagnostics(error: unknown): {
  failureCategory: string;
  databaseCode?: string;
} {
  const databaseCategories: Record<string, string> = {
    "42P01": "database_missing_table",
    "42703": "database_missing_column",
    "42883": "database_missing_function",
    "42501": "database_permission_denied",
    "23502": "database_required_value_missing",
    "23503": "database_foreign_key_violation",
    "23505": "database_unique_violation",
    "23514": "database_check_violation",
    "22P02": "database_invalid_value",
    "22001": "database_value_too_long",
    "28P01": "database_authentication_failed",
    "28000": "database_authentication_failed",
    "3D000": "database_not_found",
    "08001": "database_connection_failed",
    "08003": "database_connection_missing",
    "08006": "database_connection_failed",
    "53300": "database_connection_limit",
    "57P03": "database_not_ready",
    "40001": "database_serialization_failure",
    "40P01": "database_deadlock",
    "57014": "database_query_cancelled",
  };
  const runtimeCategories: Record<string, string> = {
    TypeError: "runtime_type_error",
    ReferenceError: "runtime_reference_error",
    SyntaxError: "runtime_syntax_error",
    RangeError: "runtime_range_error",
    ZodError: "schema_validation_error",
  };
  const networkCategories: Record<string, string> = {
    ECONNREFUSED: "connection_refused",
    ECONNRESET: "connection_reset",
    ETIMEDOUT: "connection_timeout",
    ENOTFOUND: "dns_lookup_failed",
    EAI_AGAIN: "dns_lookup_temporary_failure",
  };
  let failureCategory = "unexpected_error";
  let current: unknown = error;
  const visited = new Set<object>();
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth++) {
    if (visited.has(current)) break;
    visited.add(current);
    try {
      const item = current as { code?: unknown; name?: unknown; cause?: unknown };
      const code = item.code;
      if (
        typeof code === "string" &&
        Object.prototype.hasOwnProperty.call(databaseCategories, code)
      ) {
        return { failureCategory: databaseCategories[code], databaseCode: code };
      }
      if (
        typeof code === "string" &&
        Object.prototype.hasOwnProperty.call(networkCategories, code)
      ) {
        return { failureCategory: networkCategories[code] };
      }
      const name = item.name;
      if (
        failureCategory === "unexpected_error" &&
        typeof name === "string" &&
        Object.prototype.hasOwnProperty.call(runtimeCategories, name)
      ) {
        failureCategory = runtimeCategories[name];
      }
      current = item.cause;
    } catch {
      // A malformed error/getter must not replace the original safe 503 response.
      break;
    }
  }
  return { failureCategory };
}

function endpoint<T>(handle: (req: Request, res: Response) => Promise<T>) {
  return async (req: Request, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    try {
      await handle(req, res);
    } catch (err) {
      if (err instanceof QorError) {
        if (err.status === 401) res.set("WWW-Authenticate", "Bearer");
        res.status(err.status).json({ code: err.code, error: err.message });
      } else {
        // Never log the request, parameters, binding, PG detail or provider text.
        logger.error(
          { operation: req.method, ...safeQorErrorDiagnostics(err) },
          "QOR interview request unavailable",
        );
        res.status(503).json({ code: "unavailable", error: "QOR interview service unavailable." });
      }
    }
  };
}

function requestId(value: unknown) {
  const parsed = requestIdentity.safeParse(value);
  if (!parsed.success) throw missingQorRequest();
  return parsed.data;
}

export function createQorInterviewRouter({
  checkAllowed = async (tenantId: string) =>
    (await checkInterviewCreationAllowed(tenantId)).allowed,
  addCredit = (tenantId: string, sessionId: string) =>
    recordCreditEvent({
      tenantId,
      kind: "interview",
      refId: sessionId,
      metadata: { source: "qor-preparation" },
    }),
  roomUrl = interviewRoomUrl,
  checkDraftAllowed = qorDraftCreationAllowed,
  dispatchInvitation = qorInvitationDispatcher(undefined, undefined, roomUrl),
} = {}) {
  const router = Router();
  router.post(
    path,
    endpoint(async (req, res) => {
      const result = await dbAdmin.transaction(async (tx) => {
        const tenantId = await qorCredential(tx, req.get("authorization"), "create");
        const key = SubmitQorInterviewRequestHeader.safeParse({
          "Idempotency-Key": req.get("idempotency-key"),
        });
        const body = SubmitQorInterviewRequestBody.strict().safeParse(req.body);
        if (!key.success || !body.success) throw invalid();
        const input = {
          externalApplicationId: body.data.externalApplicationId.trim(),
          selectionRef: body.data.selectionRef.trim(),
          job: {
            externalId: body.data.job.externalId.trim(),
            title: body.data.job.title.trim(),
            brief: body.data.job.brief.trim(),
            revision: body.data.job.revision.trim(),
            approvalRef: body.data.job.approvalRef.trim(),
          },
          candidate: {
            externalId: body.data.candidate.externalId.trim(),
            firstName: body.data.candidate.firstName.trim(),
            lastName: body.data.candidate.lastName.trim(),
            email: body.data.candidate.email.toLowerCase(),
          },
        };
        if (
          !Object.values(input.job).every(Boolean) ||
          !Object.values(input.candidate).every(Boolean) ||
          !input.externalApplicationId ||
          !input.selectionRef
        )
          throw invalid();
        if (
          [
            input.externalApplicationId,
            input.selectionRef,
            ...Object.values(input.job),
            ...Object.values(input.candidate),
          ].some((value) => value.includes("\0"))
        )
          throw invalid();
        if (
          ["job", "candidate"].some((field) =>
            Object.keys(req.body[field]).some(
              (key) => !Object.hasOwn(input[field as "job" | "candidate"], key),
            ),
          )
        )
          throw invalid();
        return submitQorRequest(tx, tenantId, input, key.data["Idempotency-Key"], () =>
          requestDbContext.run({ db: dbAdmin, tenantId, isPlatformAdmin: false }, () =>
            checkDraftAllowed(tenantId),
          ),
        );
      });
      res
        .location(`/api${path}/${result.requestId}`)
        .status(result.replayed ? 200 : 201)
        .json(SubmitQorInterviewRequestResponse.parse(result));
    }),
  );
  router.get(
    `${path}/:requestId`,
    endpoint(async (req, res) => {
      const result = await dbAdmin.transaction(async (tx) => {
        const tenantId = await qorCredential(tx, req.get("authorization"), "read");
        const row = await qorRequest(tx, tenantId, requestId(req.params.requestId));
        return qorStatus(tx, row, await qorBoundContext(tx, row));
      });
      res.json(GetQorInterviewRequestResponse.parse(result));
    }),
  );

  router.get(
    "/partner-review/v1/interview-requests",
    resolveUser,
    endpoint(async (req, res) => {
      const query = z.strictObject({ after: z.uuid().optional() }).safeParse(req.query);
      if (!query.success) throw invalid();
      const result = await dbAdmin.transaction(async (tx) => {
        const tenantId = await qorReviewer(tx, req.resolvedUser!.id);
        return listQorOperations(tx, tenantId, query.data.after);
      });
      res.json(ListQorOperationsResponse.parse(result));
    }),
  );

  // Staff review lives outside the machine credential namespace. It is never
  // callable with a partner key, and does not expose an automated mail sender.
  router.get(
    reviewPath,
    resolveUser,
    endpoint(async (req, res) => {
      const result = await dbAdmin.transaction(async (tx) => {
        const tenantId = await qorReviewer(tx, req.resolvedUser!.id);
        const row = await qorRequest(tx, tenantId, requestId(req.params.requestId));
        const bound = await qorBoundContext(tx, row);
        const selected = Object.keys(req.query).length ? binding.safeParse(req.query) : null;
        if (selected && !selected.success) throw invalid();
        const preparation = selected?.success ? await qorPreparation(tx, row, selected.data) : null;
        const invitation = bound ? await qorInvitationReview(tx, bound) : null;
        const report = bound && (await qorReportReview(tx, bound));
        return {
          setup: await qorOperationSetup(tx, row),
          request: {
            id: row.id,
            externalApplicationId: row.externalApplicationId,
            externalCandidateId: row.externalCandidateId,
            selectionRef: row.selectionRef,
            job: {
              externalId: row.externalJobId,
              title: row.jobTitle,
              brief: row.jobBrief,
              revision: row.jobRevision,
              approvalRef: row.jobApprovalRef,
            },
          },
          status: await qorStatus(tx, row, bound),
          preparation:
            preparation && !preparation.alreadyPrepared
              ? {
                  reviewHash: preparation.reviewHash,
                  planTitle: preparation.plan.title,
                  language: preparation.plan.language,
                  questions: preparation.plan.questions,
                }
              : null,
          invitation,
          reportReview: { expectedVersion: (bound?.row ?? row).reportVersion, ...report },
        };
      });
      res.json(GetQorOperationResponse.parse(result));
    }),
  );
  router.post(
    reviewPath,
    resolveUser,
    endpoint(async (req, res) => {
      const parsed = actions.safeParse(req.body);
      if (!parsed.success) throw invalid();
      const input = parsed.data;
      if (input.action === "send_invitation") {
        res.json(
          await dispatchInvitation(
            req.resolvedUser!.id,
            requestId(req.params.requestId),
            input.reviewHash,
          ),
        );
        return;
      }
      const result = await dbAdmin.transaction(async (tx) => {
        const userId = req.resolvedUser!.id;
        const tenantId = await qorReviewer(tx, userId);
        const row = await qorRequest(tx, tenantId, requestId(req.params.requestId));
        if (input.action === "prepare") {
          if (!row.sessionId && !(await checkAllowed(tenantId)))
            throw new QorError(
              409,
              "interview_limit",
              "Native interview preparation is unavailable for this employer.",
            );
          return {
            tenantId,
            ...(await prepareQorInterview(tx, row, input, input.reviewHash, userId)),
          };
        }
        const bound = await qorBoundContext(tx, row, true);
        if (!bound) throw qorConflict("Prepare a reviewed interview first.");
        if (input.action === "release_invitation" || input.action === "record_invitation_sent") {
          const sent = input.action === "record_invitation_sent";
          await recordQorInvitation(tx, bound, userId, input.reviewHash, sent);
          return sent
            ? { status: "staff_reported_sent" }
            : {
                status: "ready_to_share",
                roomUrl: roomUrl(bound.session!.id),
                recipient: bound.candidate.email,
              };
        }
        await recordQorReport(
          tx,
          bound,
          userId,
          input.expectedVersion,
          input.action === "approve_report" ? input.reviewHash : null,
        );
        return { status: input.action === "approve_report" ? "approved" : "withdrawn" };
      });
      if ("sessionId" in result && result.prepared) {
        // Same post-commit accounting boundary as native link minting.
        await addCredit(result.tenantId, result.sessionId).catch(() =>
          logger.warn("QOR interview credit receipt could not be written"),
        );
      }
      res.json("sessionId" in result ? { status: "prepared" } : result);
    }),
  );
  return router;
}

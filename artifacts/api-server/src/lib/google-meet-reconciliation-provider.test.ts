import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { actor, config, operationFixture } from "./google-operation.test-fixture";
import { digest } from "./google-staff-config";
import { googleInterviewEventId, type GoogleEventDetails } from "./google-interview-event";

const rotations: unknown[][] = [];
let rotationAllowed = true;
mock.module("./google-staff-store", {
  namedExports: {
    googleStaffStore: () => ({
      rotate: async (...args: unknown[]) => {
        rotations.push(args);
        return rotationAllowed;
      },
    }),
  },
});
const { googleMeetReconciliationProvider } = await import("./google-meet-reconciliation-provider");

test("current organizer identity precedes the single original-event GET; revocation and uncertainty never retry", async () => {
  for (const scenario of [
    "valid",
    "revoked",
    "wrong_subject",
    "wrong_email",
    "unverified_email",
    "denied",
    "missing",
    "uncertain",
    "rotation_lost",
  ] as const) {
    rotations.length = 0;
    rotationAllowed = scenario !== "rotation_lost";
    const f = operationFixture(false, true);
    const c = f.state.connection!,
      s = f.state.context.schedule,
      a = f.state.attempt!;
    const details: GoogleEventDetails = {
      transactionId: a.transactionId,
      binding: digest(`${s.tenantId}|${s.id}`),
      jobTitle: f.state.context.job.title,
      recipientEmail: f.state.context.candidate.email,
      organizerEmail: c.accountEmail!,
      startAt: s.scheduledAt.toISOString(),
      endAt: new Date(s.scheduledAt.getTime() + s.durationMinutes * 60000).toISOString(),
    };
    const calls: string[] = [];
    const request: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(url);
      assert.ok(init?.signal);
      assert.equal(init?.redirect, "error");
      if (url === "https://oauth2.googleapis.com/token") {
        assert.equal(init?.method, "POST");
        if (scenario === "revoked")
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        return Response.json({
          access_token: "synthetic-access",
          refresh_token: "synthetic-rotated",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      assert.equal(init?.method ?? "GET", "GET");
      assert.equal(rotations.length, 1, "persist refresh rotation before a later failing read");
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        if (scenario === "denied") return Response.json({}, { status: 403 });
        return Response.json({
          sub: scenario === "wrong_subject" ? "foreign" : c.subject,
          email: scenario === "wrong_email" ? "foreign@example.test" : c.accountEmail,
          email_verified: scenario !== "unverified_email",
        });
      }
      assert.equal(
        url,
        `https://www.googleapis.com/calendar/v3/calendars/primary/events/${googleInterviewEventId(a.transactionId)}`,
      );
      if (scenario === "uncertain") throw new Error("read_timeout");
      if (scenario === "missing") return Response.json({}, { status: 404 });
      return Response.json({
        id: a.eventId,
        status: "confirmed",
        summary: `Interview: ${details.jobTitle}`,
        start: { dateTime: details.startAt },
        end: { dateTime: details.endAt },
        organizer: { email: c.accountEmail, self: true },
        attendees: [{ email: details.recipientEmail }],
        guestsCanInviteOthers: false,
        guestsCanSeeOtherGuests: false,
        visibility: "private",
        extendedProperties: {
          private: { lexyAttempt: a.transactionId, lexySchedule: details.binding },
        },
        conferenceData: {
          conferenceSolution: { key: { type: "hangoutsMeet" } },
          entryPoints: [{ entryPointType: "video", uri: a.googleSnapshot!.meetUrl }],
        },
      });
    };
    const work = googleMeetReconciliationProvider(config, request).read(
      { ...f.state, organizer: actor },
      details,
    );
    if (scenario === "valid") {
      const receipt = await work;
      assert.equal(receipt.subject, c.subject);
      assert.equal(receipt.receipt.meetUrl, a.googleSnapshot!.meetUrl);
    } else await assert.rejects(work);
    assert.equal(
      calls.length,
      scenario === "revoked" || scenario === "rotation_lost"
        ? 1
        : ["wrong_subject", "wrong_email", "unverified_email", "denied"].includes(scenario)
          ? 2
          : 3,
    );
    assert.ok(calls.length <= 3);
  }
});

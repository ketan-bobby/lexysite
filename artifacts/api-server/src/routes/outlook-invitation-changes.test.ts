import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import ts from "typescript";
import { UpdateOutlookInvitationBody } from "@workspace/api-zod";
import {
  CalendarError,
  utcInstant,
  type CalendarRequest,
  type GraphEvent,
} from "../lib/outlook-calendar-core";
import { invitationRecipientHash, invitedRecipients } from "../lib/outlook-candidate-invitation";
import { sameInvitationPanel, updateInvitationTime } from "../lib/outlook-invitation-update";
import { scheduleVersion } from "../lib/coordinator-schedule-version";

// Run the actual controller and approval code with isolated persistence/provider
// adapters. No external credentials, mail, Microsoft traffic or application data.
const text = readFileSync(new URL("./outlook-invitation-changes.ts", import.meta.url), "utf8");
const source = ts.createSourceFile("controller.ts", text, ts.ScriptTarget.Latest, true);
const compiled = ts.transpileModule(
  source.statements
    .filter((n) => !ts.isImportDeclaration(n) && !ts.isExportAssignment(n))
    .map((n) => n.getText(source))
    .join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const path = "/outlook-calendar/schedules/:scheduleId/invitation/change";
function harness() {
  const row = {
    schedule: {
      id: "schedule",
      tenantId: "tenant",
      applicationId: "application",
      scheduledAt: new Date("2035-11-04T07:30:00Z"),
      durationMinutes: 30,
      type: "technical",
      status: "confirmed",
      panelRevision: "panel",
      interviewerId: "panelist",
    },
    application: { id: "application", stage: "interview" },
    candidate: { id: "candidate", email: "candidate@example.invalid" },
    job: { id: "job", tenantId: "tenant", status: "approved" },
  };
  const evidence = {
    approvalToken: "a".repeat(64),
    organizerMailboxHash: "b".repeat(64),
    organizerEmailHash: invitationRecipientHash("organizer@example.invalid"),
    recipients: [
      {
        userId: "panelist",
        mailboxHash: "c".repeat(64),
        emailHash: invitationRecipientHash("panel@example.invalid"),
      },
    ],
  };
  const state = {
    allowed: true,
    panelAllowed: true,
    available: true,
    loseReply: false,
    patches: 0,
    panelChecks: 0,
    mailboxId: "mailbox",
    lockChecks: 0,
    revokeOnLock: 0,
    eventId: "original-event",
    etag: "revision-one",
    recipient: "candidate@example.invalid",
    attempt: {
      scheduleId: "schedule",
      applicationId: "application",
      candidateId: "candidate",
      organizerId: "organizer",
      status: "accepted",
      eventId: "original-event",
      recipientHash: invitationRecipientHash(row.candidate.email),
      scheduleVersion: "old-version",
      panelSnapshot: structuredClone(evidence),
      changes: [] as Array<Record<string, unknown>>,
    },
  };
  let event: GraphEvent = {
    id: "original-event",
    "@odata.etag": "revision-one",
    isOrganizer: true,
    type: "singleInstance",
    hideAttendees: true,
    start: { dateTime: "2035-11-03T07:30:00Z", timeZone: "UTC" },
    end: { dateTime: "2035-11-03T08:00:00Z", timeZone: "UTC" },
    attendees: ["candidate@example.invalid", "panel@example.invalid"].map((address) => ({
      emailAddress: { address },
    })),
  };
  const graph: CalendarRequest = async <T>(p: string, init?: RequestInit) => {
    if (!init?.method) {
      assert.equal(p, "/me?$select=id,mail,userPrincipalName");
      return { id: state.mailboxId, mail: "organizer@example.invalid" } as T;
    }
    assert.equal(init.method, "PATCH");
    assert.equal(p, "/me/events/original-event");
    assert.deepEqual(init.headers, { "If-Match": "revision-one" });
    state.patches++;
    assert.ok(state.attempt.changes.length, "intent must be committed before provider write");
    const body = JSON.parse(String(init.body));
    assert.deepEqual(Object.keys(body).sort(), ["end", "start"]);
    event = { ...event, ...body, "@odata.etag": "revision-two" };
    if (state.loseReply) throw new Error("lost provider reply");
    return event as T;
  };
  const handlers: Record<
    string,
    (req: unknown, res: unknown, next: (e: unknown) => void) => Promise<void>
  > = {};
  const tx = {
    update: () => ({
      set: (patch: object) => ({
        where: () => {
          Object.assign(state.attempt, patch);
          return { returning: async () => [state.attempt] };
        },
      }),
    }),
  };
  const fail = () => {
    throw new CalendarError(404, "not_found", "Not found.");
  };
  runInNewContext(compiled, {
    Router: () => ({
      get: (p: string, h: (typeof handlers)[string]) => {
        handlers[`GET ${p}`] = h;
      },
      post: (p: string, h: (typeof handlers)[string]) => {
        handlers[`POST ${p}`] = h;
      },
    }),
    createHash,
    randomUUID,
    UpdateOutlookInvitationBody,
    CalendarError,
    utcInstant,
    invitedRecipients,
    invitationRecipientHash,
    sameInvitationPanel,
    updateInvitationTime,
    scheduleVersion,
    attempts: { scheduleId: "schedule_id" },
    eq: () => true,
    getAuthUserId: () => "organizer",
    calendarStaff: async () => ({ id: "organizer", tenantId: "tenant", role: "recruiter" }),
    visibleSchedule: async () => {
      if (!state.allowed) fail();
      return row;
    },
    lockCurrent: async () => {
      state.lockChecks++;
      if (state.revokeOnLock === state.lockChecks) state.allowed = false;
      if (!state.allowed) fail();
      return row;
    },
    readAttempt: async () => state.attempt,
    requireAttemptStorage: async () => {},
    eligible: () => {},
    dbAdmin: { transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) },
    outlookCalendarRequest: async () => graph,
    linkedCalendarEvent: async () => ({
      ...event,
      id: state.eventId,
      "@odata.etag": state.patches ? event["@odata.etag"] : state.etag,
      attendees: [state.recipient, "panel@example.invalid"].map((address) => ({
        emailAddress: { address },
      })),
    }),
    scheduleBinding: () => "binding",
    assertCalendarAvailable: async () => {},
    assertSavedPanel: async () => {
      state.panelChecks++;
      if (!state.available) throw new CalendarError(409, "panel_conflict", "Busy.");
    },
    panelInvitationSnapshot: async () => {
      if (!state.panelAllowed) throw new CalendarError(409, "panel_changed", "Consent changed.");
      return {
        evidence,
        approvalToken: evidence.approvalToken,
        recipients: [{ userId: "panelist", name: "Panelist", email: "panel@example.invalid" }],
        panelEmails: ["panel@example.invalid"],
      };
    },
    inviteError: (e: unknown, _res: unknown, next: (e: unknown) => void) => next(e),
  });
  async function call(method = "GET", body?: unknown) {
    let result: any;
    let error: unknown;
    await handlers[`${method} ${path}`](
      { params: { scheduleId: "schedule" }, body },
      {
        setHeader() {},
        json: (v: unknown) => {
          result = v;
        },
      },
      (e) => {
        error = e;
      },
    );
    if (error) throw error;
    return result;
  }
  async function approval() {
    const preview = await call();
    assert.equal(preview.status, "ready");
    return {
      confirm: true,
      expectedVersion: preview.version,
      approvalVersion: preview.approvalVersion,
    };
  }
  return { state, row, evidence, call, approval };
}

test("panel update preserves the event and roster; repeat approval sends nothing", async () => {
  const h = harness();
  const input = await h.approval();
  const result = await h.call("POST", input);
  assert.equal(result.status, "current");
  assert.equal(result.panelRecipients[0].email, "panel@example.invalid");
  assert.equal(h.state.patches, 1);
  assert.equal(h.state.panelChecks, 1);
  assert.ok(h.state.attempt.changes[0].acceptedAt);
  await assert.rejects(h.call("POST", input));
  assert.equal(h.state.patches, 1);
});
test("lost response is reconciled by reading the same event, never by resending", async () => {
  const h = harness();
  const input = await h.approval();
  h.state.loseReply = true;
  await assert.rejects(h.call("POST", input));
  assert.equal(h.state.attempt.changes[0].acceptedAt, null);
  assert.equal((await h.call()).status, "current");
  assert.ok(h.state.attempt.changes[0].acceptedAt);
  await assert.rejects(h.call("POST", input));
  assert.equal(h.state.patches, 1);
});
test("changed mailbox, attendees, sharing consent, schedule or scope invalidate approval", async () => {
  for (const change of [
    (h: ReturnType<typeof harness>) => {
      h.state.mailboxId = "other-mailbox";
    },
    (h: ReturnType<typeof harness>) => {
      h.evidence.recipients[0].emailHash = "changed";
    },
    (h: ReturnType<typeof harness>) => {
      h.state.panelAllowed = false;
    },
    (h: ReturnType<typeof harness>) => {
      h.row.schedule.durationMinutes = 60;
    },
    (h: ReturnType<typeof harness>) => {
      h.state.allowed = false;
    },
    (h: ReturnType<typeof harness>) => {
      h.evidence.approvalToken = "new-consent";
    },
  ]) {
    const h = harness();
    const input = await h.approval();
    change(h);
    await assert.rejects(h.call("POST", input));
    assert.equal(h.state.patches, 0);
  }
});
test("a late panel conflict preserves the intent and prevents retries", async () => {
  const h = harness();
  const input = await h.approval();
  h.state.available = false;
  await assert.rejects(h.call("POST", input));
  assert.equal(h.state.attempt.changes.length, 1);
  assert.equal((await h.call()).status, "needs_review");
  await assert.rejects(h.call("POST", input));
  assert.equal(h.state.patches, 0);
});
test("confirmation must be explicitly true and contain no unreviewed inputs", async () => {
  const h = harness();
  const input = await h.approval();
  for (const body of [
    { ...input, confirm: false },
    { ...input, attendees: ["other@example.invalid"] },
  ])
    await assert.rejects(h.call("POST", body));
  assert.equal(h.state.patches, 0);
  assert.equal(h.state.attempt.changes.length, 0);
});

test("event identity, provider revision and candidate changes require fresh review", async () => {
  for (const change of [
    (h: ReturnType<typeof harness>) => {
      h.state.eventId = "replacement-event";
    },
    (h: ReturnType<typeof harness>) => {
      h.state.etag = "external-edit";
    },
    (h: ReturnType<typeof harness>) => {
      h.state.recipient = "different@example.invalid";
    },
    (h: ReturnType<typeof harness>) => {
      h.row.candidate.email = "new@example.invalid";
    },
  ]) {
    const h = harness();
    const approval = await h.approval();
    change(h);
    await assert.rejects(h.call("POST", approval));
    assert.equal(h.state.patches, 0);
    assert.equal(h.state.attempt.changes.length, 0);
  }
});

test("authority lost during availability checks preserves intent without a provider write", async () => {
  const h = harness();
  const approval = await h.approval();
  h.state.revokeOnLock = 3;
  await assert.rejects(h.call("POST", approval));
  assert.equal(h.state.patches, 0);
  assert.equal(h.state.attempt.changes.length, 1);
  assert.equal(h.state.attempt.changes[0].acceptedAt, null);
  h.state.allowed = true;
  assert.equal((await h.call()).status, "needs_review");
  await assert.rejects(h.call("POST", approval));
  assert.equal(h.state.patches, 0);
});

test("an update never replaces the initial send receipt or original event identity", async () => {
  const h = harness();
  const original = structuredClone(h.state.attempt);
  await h.call("POST", await h.approval());
  const { changes, ...stored } = h.state.attempt;
  const { changes: _oldChanges, ...before } = original;
  assert.deepEqual(stored, before);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].eventId, original.eventId);
});

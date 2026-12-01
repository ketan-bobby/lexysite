import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import test from "node:test";
import ts from "typescript";
import { z } from "zod/v4";
import { SendOutlookPanelInvitationBody } from "@workspace/api-zod";
import { CalendarError, type CalendarRequest, type GraphEvent } from "../lib/outlook-calendar-core";
import { scheduleVersion } from "../lib/coordinator-schedule-version";
import {
  invitationRecipientHash,
  sendCandidateCalendarInvitation,
} from "../lib/outlook-candidate-invitation";
import { sameInvitationPanel } from "../lib/outlook-invitation-update";

const source = ts.createSourceFile(
  "panel.ts",
  readFileSync(new URL("./outlook-panel-invitations.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const nodes = source.statements.filter(
  (n) =>
    (ts.isFunctionDeclaration(n) &&
      ["conflict", "same", "view"].includes(n.name?.getText(source) ?? "")) ||
    (ts.isExpressionStatement(n) &&
      ts.isCallExpression(n.expression) &&
      n.expression.expression.getText(source) === "router.post"),
);
assert.equal(nodes.length, 4);
const compiled = ts.transpileModule(nodes.map((n) => n.getText(source)).join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function harness() {
  const row = {
    schedule: {
      id: "schedule",
      tenantId: "tenant",
      applicationId: "app",
      scheduledAt: new Date("2035-11-04T10:00:00Z"),
      durationMinutes: 30,
      status: "confirmed",
    },
    application: { id: "app" },
    candidate: { id: "candidate", email: "candidate@example.invalid" },
    job: { id: "job", tenantId: "tenant" },
  };
  const token = "a".repeat(64);
  const state = {
    allowed: ["tenant"],
    owns: true,
    lost: false,
    sends: 0,
    attempt: undefined as any,
    remote: null as GraphEvent | null,
    hold: false,
    zoomActive: false,
  };
  let handler: (req: unknown, res: unknown, next: (e: unknown) => void) => Promise<void>;
  const graph: CalendarRequest = async <T>(_p: string, init?: RequestInit) => {
    if (!init?.method) return { value: [] } as T;
    assert.equal(init.method, "POST");
    assert.ok(state.attempt, "durable intent must precede attendee email");
    state.sends++;
    const body = JSON.parse(String(init.body));
    state.remote = { ...body, id: "meeting", isOrganizer: true, type: "singleInstance" };
    if (state.lost) throw new Error("reply lost");
    return state.remote as T;
  };
  const details = {
    organizerId: "organizer",
    organizer: { email: "organizer@example.invalid", graph },
    recipients: [{ userId: "panel", name: "Panel", email: "panel@example.invalid" }],
    panelEmails: ["panel@example.invalid"],
    approvalToken: token,
    evidence: { approvalToken: token },
  };
  const tx = {
    insert: () => ({
      values: (input: unknown) => ({
        returning: async () => {
          assert.equal(state.attempt, undefined);
          state.attempt = { ...(input as object), changes: [] };
          return [state.attempt];
        },
      }),
    }),
    update: () => ({
      set: (input: object) => ({
        where: () => ({
          returning: async () => {
            Object.assign(state.attempt, input);
            return [state.attempt];
          },
        }),
      }),
    }),
  };
  // Serialize claims like the real schedule row lock, including simultaneous clicks.
  let queue: Promise<unknown> = Promise.resolve();
  const transaction = <T>(fn: (t: typeof tx) => Promise<T>) => {
    const next = queue.then(() => fn(tx));
    queue = next.catch(() => {});
    return next;
  };
  runInNewContext(compiled, {
    router: {
      post: (_p: string, h: typeof handler) => {
        handler = h;
      },
    },
    z,
    randomUUID,
    SendOutlookPanelInvitationBody,
    CalendarError,
    invitationRecipientHash,
    sendCandidateCalendarInvitation,
    scheduleVersion,
    sameInvitationPanel,
    eq: () => true,
    attempts: { scheduleId: "schedule_id" },
    getAuthUserId: () => "organizer",
    calendarStaff: async () => ({ id: "organizer", role: "recruiter", tenantId: "tenant" }),
    visibleSchedule: async () => row,
    getDataScopeTenantIds: async () => state.allowed,
    recruiterOwnsResource: async () => state.owns,
    eligible: () => {},
    privateStorage: async () => {},
    lockCurrent: async () => row,
    readAttempt: async () => state.attempt,
    assertNoZoomMeeting: async () => {
      if (state.zoomActive)
        throw new CalendarError(409, "invitation_zoom_exists", "Review the existing Zoom meeting.");
    },
    snapshot: async () => details,
    scheduleBinding: () => "tenant-bound-schedule",
    linkedCalendarEvent: async () => (state.hold ? { id: "personal-hold" } : state.remote),
    dbAdmin: { transaction },
    inviteError: (e: unknown, _r: unknown, next: (e: unknown) => void) => next(e),
  });
  async function send() {
    let error: unknown;
    let result: any;
    await handler!(
      {
        params: { scheduleId: "schedule" },
        body: {
          confirm: true,
          expectedVersion: scheduleVersion(row.schedule),
          expectedApprovalToken: token,
        },
      },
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
  return { state, send };
}
test("simultaneous approvals produce one panel invitation and one durable receipt", async () => {
  const h = harness();
  await Promise.allSettled([h.send(), h.send()]);
  assert.equal(h.state.sends, 1);
  assert.equal(h.state.attempt.status, "accepted");
  assert.equal((await h.send()).status, "accepted");
  assert.equal(h.state.sends, 1);
});
test("a lost initial invitation response is never sent again", async () => {
  const h = harness();
  h.state.lost = true;
  await assert.rejects(h.send());
  assert.equal(h.state.attempt.status, "attempted");
  await assert.rejects(h.send());
  assert.equal(h.state.sends, 1);
});
test("foreign tenant, unowned job and personal holds cannot send panel invitations", async () => {
  for (const kind of ["foreign", "unowned", "hold"]) {
    const h = harness();
    if (kind === "foreign") h.state.allowed = ["other-tenant"];
    if (kind === "unowned") h.state.owns = false;
    if (kind === "hold") h.state.hold = true;
    await assert.rejects(h.send());
    assert.equal(h.state.sends, 0);
    assert.equal(h.state.attempt, undefined);
  }
});
test("an active Zoom meeting cannot be replaced by an Outlook panel invitation", async () => {
  const h = harness();
  h.state.zoomActive = true;
  await assert.rejects(h.send(), { code: "invitation_zoom_exists" });
  assert.equal(h.state.sends, 0);
  assert.equal(h.state.attempt, undefined);
});

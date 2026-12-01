import test, { mock } from "node:test";
import assert from "node:assert/strict";
import type { GoogleInvitationCaller, GoogleInvitationReview } from "./google-invitation-store";
import { CalendarError } from "./outlook-calendar-core";

const caller = { id: "staff", tenantId: "employer", role: "recruiter" } as GoogleInvitationCaller;
const context = {
  schedule: {
    id: "schedule",
    scheduledAt: new Date("2035-11-01T10:00:00Z"),
    durationMinutes: 30,
  },
} as GoogleInvitationReview["context"];
let agreed = false;
let checks = 0;
let entered = 0;
let status: "attempted" | "accepted" | undefined;
const events: string[] = [];

mock.module("./calendar-staff", {
  namedExports: { calendarStaff: async () => caller },
});
mock.module("../routes/outlook-candidate-invitations", {
  namedExports: {
    requireAttemptStorage: async () => {},
    lockCurrent: async () => {
      events.push("locked");
      return context;
    },
  },
});
mock.module("./google-invitation-panel", {
  namedExports: { readGoogleInvitationPanel: async () => undefined },
});
mock.module("./google-staff-store", {
  namedExports: { googleStaffStore: () => ({ allows: async () => true }) },
});
mock.module("./outlook-panel-candidate-consent", {
  namedExports: {
    assertPanelCandidateConsent: async (tx: unknown, row: unknown) => {
      assert.equal(tx, transaction);
      assert.equal(row, context);
      events.push("candidate-agreement");
      checks++;
      if (!agreed)
        throw new CalendarError(409, "candidate_confirmation_required", "Agreement required.");
    },
  },
});

// The real repository executes its lock/load/consent ordering against a
// database-shaped fixture. No database handle or provider is used.
const transaction = {
  execute: async () => ({ rows: [{ columns: 2 }] }),
  select() {
    const query = {
      from() {
        return query;
      },
      where() {
        return query;
      },
      for: async () => [],
      then(resolve: (value: unknown[]) => unknown) {
        return Promise.resolve(status ? [{ provider: "google", status }] : []).then(resolve);
      },
    };
    return query;
  },
};
const { googleInvitationStore } = await import("./google-invitation-store");
const store = googleInvitationStore({
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(transaction),
} as unknown as Parameters<typeof googleInvitationStore>[0]);
const original = { context } as GoogleInvitationReview;
const action = async () => {
  entered++;
  events.push("action");
};

test("Google requires exact candidate agreement under the lock before claim and attempted-event write", async () => {
  for (const attempt of [undefined, "attempted"] as const) {
    status = attempt;
    agreed = false;
    entered = 0;
    events.length = 0;
    await assert.rejects(
      store.run(caller, original, action),
      (error) => error instanceof CalendarError && error.code === "candidate_confirmation_required",
    );
    assert.equal(entered, 0);
    assert.deepEqual(events, ["locked", "candidate-agreement"]);
    agreed = true;
    events.length = 0;
    await store.run(caller, original, action);
    assert.equal(entered, 1);
    assert.deepEqual(events, ["locked", "candidate-agreement", "action"]);
  }
});

test("accepted Google event recovery does not require new initial-send agreement", async () => {
  status = "accepted";
  agreed = false;
  const before = checks;
  events.length = 0;
  await store.run(caller, original, action);
  assert.equal(checks, before);
  assert.deepEqual(events, ["locked", "action"]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { operationFixture, actor, config } from "./google-operation.test-fixture";
import {
  googleInvitationSnapshot,
  googleCandidateInvitationSnapshot,
} from "./google-invitation-identity";
import { googleMeetFreshnessBinding, GOOGLE_MEET_FRESHNESS_MS } from "./google-meet-freshness";
import { projectCandidateGoogleMeet, type CandidateMeetRecord } from "./candidate-google-meet";
import {
  reconcileGoogleMeet,
  type MeetCheck,
  type MeetReconciliationProvider,
} from "./google-meet-reconciliation";
import { googleInterviewEvents, type GoogleEventDetails } from "./google-interview-event";

export function meetFixture(panel = false) {
  const f = operationFixture(false, true);
  if (panel) f.panel();
  f.mutate((r) => {
    r.context.candidate.userId = "synthetic-portal-user";
    r.context.application.tenantId = r.context.schedule.tenantId;
    r.connection!.connectedAt = new Date();
    r.attempt!.googleSnapshot!.operations = [];
    r.attempt!.googleSnapshot!.snapshotHash = googleInvitationSnapshot(r, actor);
    r.attempt!.googleSnapshot!.candidateSnapshotHash = googleCandidateInvitationSnapshot(r, actor);
  });
  let current = { ...f.state, organizer: structuredClone(actor) } as CandidateMeetRecord;
  let clock = Date.now(),
    reads = 0,
    responseStatus = 200;
  let edit: (raw: any) => void = () => {};
  let during: () => void = () => {};
  let failure = false;
  const self = {
    candidateId: current.context.candidate.id,
    userId: current.context.candidate.userId!,
  };
  const store = {
    async read() {
      return structuredClone(current);
    },
    async save(expected: CandidateMeetRecord, check: MeetCheck) {
      if (JSON.stringify(expected.attempt) !== JSON.stringify(current.attempt)) return false;
      current.attempt!.googleSnapshot!.remoteCheck = structuredClone(check);
      return true;
    },
  };
  const request: typeof fetch = async (input, init) => {
    reads++;
    assert.equal(init?.method, "GET");
    assert.match(String(input), /\/calendars\/primary\/events\/a[a-f0-9]{64}$/);
    assert.ok(init?.signal);
    if (failure) throw new Error("uncertain_read");
    const d = latestDetails!;
    const raw = {
      id: current.attempt!.eventId,
      status: "confirmed",
      summary: `Interview: ${d.jobTitle}`,
      start: { dateTime: d.startAt },
      end: { dateTime: d.endAt },
      organizer: { email: d.organizerEmail, self: true },
      attendees: [d.recipientEmail, ...(d.panelEmails ?? [])].map((email) => ({ email })),
      guestsCanInviteOthers: false,
      guestsCanModify: false,
      guestsCanSeeOtherGuests: false,
      visibility: "private",
      extendedProperties: { private: { lexySchedule: d.binding, lexyAttempt: d.transactionId } },
      conferenceData: {
        conferenceSolution: { key: { type: "hangoutsMeet" } },
        createRequest: { requestId: d.transactionId, status: { statusCode: "success" } },
        entryPoints: [{ entryPointType: "video", uri: current.attempt!.googleSnapshot!.meetUrl }],
      },
    };
    edit(raw);
    return new Response(JSON.stringify(raw), { status: responseStatus });
  };
  let latestDetails: GoogleEventDetails | undefined;
  let subject = current.connection!.subject!,
    email = current.connection!.accountEmail!;
  const provider: MeetReconciliationProvider = {
    async read(r, details) {
      latestDetails = details;
      during();
      return {
        subject,
        email,
        receipt: await googleInterviewEvents(request).read("synthetic-access", details),
      };
    },
  };
  return {
    get record() {
      return current;
    },
    get reads() {
      return reads;
    },
    store,
    provider,
    self,
    read: () => projectCandidateGoogleMeet(current, self, config.fingerprint, clock),
    run: () => reconcileGoogleMeet(store, provider, config.fingerprint, () => clock),
    advance: (ms: number) => {
      clock += ms;
    },
    edit: (fn: typeof edit) => {
      edit = fn;
    },
    during: (fn: typeof during) => {
      during = fn;
    },
    status: (value: number) => {
      responseStatus = value;
    },
    fail: (value: boolean) => {
      failure = value;
    },
    identity: (sub: string, address = email) => {
      subject = sub;
      email = address;
    },
  };
}

test("fresh original solo and exact panel receipts publish; candidate polling is local and expiry fails closed", async () => {
  for (const panel of [false, true]) {
    const f = meetFixture(panel),
      approval = structuredClone(f.record.attempt);
    assert.equal(f.read()!.meetUrl, null);
    await f.run();
    assert.equal(f.read()!.status, "ready");
    const calls = f.reads;
    for (let i = 0; i < 5; i++) assert.equal(f.read()!.status, "ready");
    assert.equal(f.reads, calls);
    const { remoteCheck, ...unchanged } = f.record.attempt!.googleSnapshot!;
    assert.equal(remoteCheck!.state, "verified");
    assert.deepEqual(unchanged, approval!.googleSnapshot);
    assert.equal(f.record.attempt!.acceptedAt?.toISOString(), approval!.acceptedAt?.toISOString());
    assert.doesNotMatch(
      JSON.stringify(f.read()),
      /subject|organizer|guests|panel|binding|checkedAt|@example/,
    );
    f.advance(GOOGLE_MEET_FRESHNESS_MS);
    assert.equal(f.read()!.meetUrl, null);
    await f.run();
    assert.equal(f.read()!.status, "ready");
  }
});

test("outside deletion, cancelled events, reschedules, guest/organizer drift and lost access suppress Join", async () => {
  const changes: Array<(f: ReturnType<typeof meetFixture>) => void> = [
    (f) => f.status(404),
    (f) => f.status(410),
    (f) => f.status(401),
    (f) => f.status(403),
    (f) => f.status(429),
    (f) => f.status(503),
    (f) => f.fail(true),
    (f) =>
      f.edit((e) => {
        e.status = "cancelled";
      }),
    (f) =>
      f.edit((e) => {
        e.start.dateTime = new Date(Date.parse(e.start.dateTime) + 60_000).toISOString();
      }),
    (f) =>
      f.edit((e) => {
        e.end.dateTime = new Date(Date.parse(e.end.dateTime) + 60_000).toISOString();
      }),
    (f) =>
      f.edit((e) => {
        e.attendees.push({ email: "unapproved@example.test" });
      }),
    (f) =>
      f.edit((e) => {
        e.attendees.pop();
      }),
    (f) =>
      f.edit((e) => {
        e.organizer.email = "foreign@example.test";
      }),
    (f) =>
      f.edit((e) => {
        e.organizer.self = false;
      }),
    (f) =>
      f.edit((e) => {
        e.extendedProperties.private.lexyAttempt = "foreign";
      }),
    (f) =>
      f.edit((e) => {
        e.extendedProperties.private.lexySchedule = "foreign";
      }),
    (f) =>
      f.edit((e) => {
        e.id = "foreign";
      }),
    (f) =>
      f.edit((e) => {
        e.attendeesOmitted = true;
      }),
    (f) =>
      f.edit((e) => {
        e.guestsCanSeeOtherGuests = true;
      }),
    (f) =>
      f.edit((e) => {
        e.conferenceData.entryPoints[0].uri = "https://meet.google.com/xyz-abcd-efg";
      }),
    (f) =>
      f.edit((e) => {
        e.conferenceData.createRequest.status.statusCode = "pending";
      }),
    (f) => f.identity("different-subject"),
    (f) => f.identity(f.record.connection!.subject!, "different@example.test"),
  ];
  for (const panel of [false, true])
    for (const change of changes) {
      const f = meetFixture(panel);
      await f.run();
      assert.equal(f.read()!.status, "ready");
      const before = structuredClone(f.record.attempt);
      change(f);
      await f.run();
      assert.equal(f.read()!.meetUrl, null, change.toString());
      assert.equal(f.record.attempt!.googleSnapshot!.remoteCheck!.state, "unavailable");
      const { remoteCheck: _after, ...after } = f.record.attempt!.googleSnapshot!;
      const { remoteCheck: _before, ...original } = before!.googleSnapshot!;
      assert.deepEqual(after, original);
      assert.equal(f.record.attempt!.status, "accepted");
      assert.deepEqual(f.record.attempt!.googleSnapshot!.operations, []);
    }
});

test("uncertain reads and external drift recover only from a new exact read, without a meeting write", async () => {
  const f = meetFixture(true);
  await f.run();
  f.fail(true);
  await f.run();
  assert.equal(f.read()!.meetUrl, null);
  f.fail(false);
  await f.run();
  assert.equal(f.read()!.status, "ready");
  f.edit((e) => {
    e.attendees = [];
  });
  await f.run();
  assert.equal(f.read()!.meetUrl, null);
  f.edit(() => {});
  await f.run();
  assert.equal(f.read()!.status, "ready");
});

test("local revocation and exact panel/receipt mismatch prevent provider egress", async () => {
  for (const change of [
    (r: CandidateMeetRecord) => {
      r.connection!.needsReconnect = true;
    },
    (r: CandidateMeetRecord) => {
      r.connection!.invitationConsent = false;
    },
    (r: CandidateMeetRecord) => {
      r.connection!.subject = "different";
    },
    (r: CandidateMeetRecord) => {
      r.organizer!.status = "suspended";
    },
    (r: CandidateMeetRecord) => {
      r.panel!.binding = "changed";
    },
    (r: CandidateMeetRecord) => {
      r.attempt!.eventId = "foreign";
    },
    (r: CandidateMeetRecord) => {
      r.attempt!.googleSnapshot!.operations = [{ acceptedAt: null } as any];
    },
  ]) {
    const f = meetFixture(true);
    change(f.record);
    await f.run();
    assert.equal(f.reads, 0);
    assert.equal(f.read()!.meetUrl, null);
  }
});

test("a fresh grant for the same original organizer recovers only after exact remote verification", async () => {
  const f = meetFixture();
  await f.run();
  const approval = structuredClone(f.record.attempt!.googleSnapshot!);
  f.record.connection!.needsReconnect = true;
  await f.run();
  assert.equal(f.read()!.meetUrl, null);
  f.record.connection!.needsReconnect = false;
  f.record.connection!.revision = "synthetic-renewed-grant";
  assert.equal(f.read()!.meetUrl, null);
  await f.run();
  assert.equal(f.read()!.status, "ready");
  assert.equal(f.record.attempt!.googleSnapshot!.connectionRevision, approval.connectionRevision);
  assert.equal(
    f.record.attempt!.googleSnapshot!.candidateSnapshotHash,
    approval.candidateSnapshotHash,
  );
  f.record.connection!.subject = "other-person";
  await f.run();
  assert.equal(f.read()!.meetUrl, null);
});

test("in-flight grant changes and receipt writes cannot revive Join with a late response", async () => {
  for (const change of [
    (r: CandidateMeetRecord) => {
      r.connection!.revision = "new-grant";
    },
    (r: CandidateMeetRecord) => {
      r.panel!.binding = "new-panel";
    },
    (r: CandidateMeetRecord) => {
      r.attempt!.googleSnapshot!.operations = [{ acceptedAt: null } as any];
    },
  ]) {
    const f = meetFixture(true);
    f.during(() => change(f.record));
    await f.run();
    assert.equal(f.read()!.meetUrl, null);
    assert.notEqual(f.record.attempt!.googleSnapshot!.remoteCheck!.state, "verified");
  }
});

test("candidate publication rejects missing, malformed, future, stale and wrong-binding freshness evidence", async () => {
  const f = meetFixture();
  await f.run();
  const check = structuredClone(f.record.attempt!.googleSnapshot!.remoteCheck!);
  for (const invalid of [
    undefined,
    { ...check, state: "checking" },
    { ...check, state: "unavailable" },
    { ...check, binding: "foreign" },
    { ...check, checkedAt: "invalid" },
    { ...check, checkedAt: new Date(Date.now() + 60_000).toISOString() },
    { ...check, checkedAt: new Date(Date.now() - GOOGLE_MEET_FRESHNESS_MS - 1).toISOString() },
  ]) {
    f.record.attempt!.googleSnapshot!.remoteCheck = invalid as MeetCheck;
    assert.equal(f.read()!.meetUrl, null);
  }
  f.record.attempt!.googleSnapshot!.remoteCheck = check;
  assert.equal(check.binding, googleMeetFreshnessBinding(f.record));
  assert.equal(f.read()!.status, "ready");
});

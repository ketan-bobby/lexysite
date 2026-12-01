import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { operationFixture, actor, config } from "./google-operation.test-fixture";
import { projectCandidateGoogleMeet } from "./candidate-google-meet";
import {
  googleCandidateInvitationSnapshot,
  googleInvitationSnapshot,
} from "./google-invitation-identity";
import { scheduleVersion } from "./coordinator-schedule-version";
import type { GoogleInvitationReview } from "./google-invitation-store";
import { googleInvitationService } from "./google-interview-invitation";
import { googleMeetFreshnessBinding } from "./google-meet-freshness";

function verified(f: ReturnType<typeof operationFixture>, now = Date.now()) {
  f.mutate((r) => {
    r.attempt!.googleSnapshot!.remoteCheck = {
      binding: googleMeetFreshnessBinding({ ...r, organizer: actor }),
      checkedAt: new Date(now).toISOString(),
      state: "verified",
    };
  });
}

async function ready(move = true, panel = false, legacy = false) {
  const f = operationFixture(false, !legacy);
  const self = { candidateId: f.state.context.candidate.id, userId: "fixture-portal-user" };
  f.mutate((r) => {
    r.context.candidate.userId = self.userId;
    r.connection!.connectedAt = new Date();
  });
  if (move) await f.service.apply(actor, f.state.context.schedule.id, await f.input());
  else
    f.mutate((r) => {
      r.attempt!.scheduleVersion = scheduleVersion(r.context.schedule);
      r.attempt!.googleSnapshot!.operations = [];
      r.attempt!.googleSnapshot!.snapshotHash = googleInvitationSnapshot(r, actor);
      if (!legacy)
        r.attempt!.googleSnapshot!.candidateSnapshotHash = googleCandidateInvitationSnapshot(
          r,
          actor,
        );
    });
  // Historical panel receipts remain readable, but never create new panel
  // operations through the current candidate-only Google operation service.
  if (panel) {
    f.panel();
    f.mutate((r) => {
      const g = r.attempt!.googleSnapshot!;
      const op = g.operations!.at(-1);
      if (op) {
        op.nativeVersion = scheduleVersion(r.context.schedule);
        op.targetSnapshotHash = googleInvitationSnapshot(r, actor);
      }
      g.snapshotHash = googleInvitationSnapshot(r, actor);
      if (!legacy) g.candidateSnapshotHash = googleCandidateInvitationSnapshot(r, actor);
    });
  }
  verified(f);
  const read = (now?: number) =>
    projectCandidateGoogleMeet({ ...f.state, organizer: actor }, self, config.fingerprint, now);
  return { f, self, read };
}

test("initial, rescheduled, solo, panel and legacy receipts expose only safe appointment fields without provider I/O", async () => {
  for (const moved of [false, true])
    for (const panel of [false, true])
      for (const legacy of [false, true]) {
        const { f, read } = await ready(moved, panel, legacy);
        const before = structuredClone(f.state);
        const { reads, writes } = f;
        for (let i = 0; i < 2; i++) {
          const v = read()!;
          assert.equal(v.status, "ready");
          assert.equal(v.meetUrl, "https://meet.google.com/abc-defg-hij");
          assert.deepEqual(Object.keys(v).sort(), [
            "durationMinutes",
            "meetUrl",
            "scheduleId",
            "scheduledAt",
            "status",
          ]);
          assert.doesNotMatch(
            JSON.stringify(v),
            /refresh|organizer|subject|snapshot|approval|panel@example|staff@example|recipients/i,
          );
        }
        assert.deepEqual(f.state, before);
        assert.equal(f.reads, reads);
        assert.equal(f.writes, writes);
      }
});

test("canonical candidate, portal user, application, job and schedule tenant must match", async () => {
  const { f, self } = await ready();
  for (const other of [
    { ...self, userId: "foreign-user" },
    { ...self, candidateId: "foreign-candidate" },
  ])
    assert.equal(
      projectCandidateGoogleMeet({ ...f.state, organizer: actor }, other, config.fingerprint),
      null,
    );
  for (const change of [
    (r: GoogleInvitationReview) => {
      r.context.application.candidateId = "foreign";
    },
    (r: GoogleInvitationReview) => {
      r.context.schedule.applicationId = "foreign";
    },
    (r: GoogleInvitationReview) => {
      r.context.application.jobId = "foreign";
    },
    (r: GoogleInvitationReview) => {
      r.context.schedule.tenantId = "foreign";
    },
  ]) {
    const fixture = await ready();
    fixture.f.mutate(change);
    assert.equal(fixture.read(), null);
  }
});

test("changed, barred, malformed or uncertain evidence hides the URL", async () => {
  const changes: Array<(r: GoogleInvitationReview) => void> = [
    (r) => {
      r.context.schedule.status = "cancelled";
    },
    (r) => {
      r.context.schedule.status = "pending";
    },
    (r) => {
      r.context.schedule.status = "completed";
    },
    (r) => {
      r.context.schedule.scheduledAt = new Date("2020-01-01");
    },
    (r) => {
      r.context.schedule.scheduledAt = new Date(NaN);
    },
    (r) => {
      r.context.schedule.durationMinutes += 5;
    },
    (r) => {
      r.context.schedule.durationMinutes = NaN;
    },
    (r) => {
      r.context.schedule.type = "ai_interview";
    },
    (r) => {
      r.context.schedule.interviewerId = "different-staff";
    },
    (r) => {
      r.context.schedule.panelRevision = "new-panel";
    },
    (r) => {
      r.context.job.status = "draft";
    },
    (r) => {
      r.context.job.title = "Changed role";
    },
    (r) => {
      r.context.candidate.doNotContact = true;
    },
    (r) => {
      r.context.candidate.dataErasedAt = new Date();
    },
    (r) => {
      r.context.candidate.email = "different@example.test";
    },
    (r) => {
      r.connection!.needsReconnect = true;
    },
    (r) => {
      r.connection!.invitationConsent = false;
    },
    (r) => {
      r.connection!.refreshTokenEnc = null;
    },
    (r) => {
      r.connection!.subject = "foreign-subject";
    },
    (r) => {
      r.connection!.revision = "foreign-revision";
    },
    (r) => {
      r.connection!.userId = "foreign-owner";
    },
    (r) => {
      r.connection!.tenantId = "foreign-tenant";
    },
    (r) => {
      r.connection!.clientFingerprint = "foreign-config";
    },
    (r) => {
      r.attempt!.eventId = "foreign-event";
    },
    (r) => {
      r.attempt!.candidateId = "foreign-candidate";
    },
    (r) => {
      r.attempt!.applicationId = "foreign-application";
    },
    (r) => {
      r.attempt!.scheduleId = "foreign-schedule";
    },
    (r) => {
      r.attempt!.organizerId = "foreign-owner";
    },
    (r) => {
      r.attempt!.recipientHash = "foreign-recipient";
    },
    (r) => {
      r.attempt!.provider = "outlook";
    },
    (r) => {
      r.attempt!.status = "attempted";
    },
    (r) => {
      r.attempt!.status = "needs_review";
    },
    (r) => {
      r.attempt!.acceptedAt = null;
    },
    (r) => {
      r.attempt!.acceptedAt = new Date(NaN);
    },
    (r) => {
      r.attempt!.googleSnapshot!.candidateSnapshotHash = "";
    },
    (r) => {
      r.attempt!.googleSnapshot!.conferenceStatus = "pending";
    },
    (r) => {
      r.attempt!.googleSnapshot!.conferenceStatus = "failed";
    },
    (r) => {
      r.attempt!.googleSnapshot!.operations!.at(-1)!.acceptedAt = null;
    },
    (r) => {
      r.attempt!.googleSnapshot!.operations!.at(-1)!.kind = "cancel";
    },
    (r) => {
      r.attempt!.googleSnapshot!.operations!.at(-1)!.targetStart = "2061-01-01T00:00:00Z";
    },
    (r) => {
      r.attempt!.googleSnapshot!.operations!.at(-1)!.targetEnd = "2061-01-01T00:00:00Z";
    },
    (r) => {
      r.attempt!.googleSnapshot!.operations!.push({ ...r.attempt!.googleSnapshot!.operations![0] });
    },
  ];
  for (const change of changes) {
    const { f, read } = await ready();
    f.mutate(change);
    assert.equal(read()!.meetUrl, null, change.toString());
  }
});

test("missing or inactive organizer, configuration and receipt fail closed", async () => {
  const { f, self } = await ready();
  for (const organizer of [
    undefined,
    { ...actor, status: "suspended" as const },
    { ...actor, role: "candidate" as const },
    { ...actor, accountErasedAt: new Date() },
  ])
    assert.equal(
      projectCandidateGoogleMeet({ ...f.state, organizer }, self, config.fingerprint)!.meetUrl,
      null,
    );
  assert.equal(
    projectCandidateGoogleMeet({ ...f.state, organizer: actor }, self, undefined)!.meetUrl,
    null,
  );
  f.mutate((r) => {
    r.attempt = undefined;
  });
  assert.equal(
    projectCandidateGoogleMeet({ ...f.state, organizer: actor }, self, config.fingerprint)!.meetUrl,
    null,
  );
});

test("hostile links and malformed operation histories never serialize a join URL", async () => {
  for (const url of [
    "javascript:alert(1)",
    "http://meet.google.com/abc-defg-hij",
    "https://evil.test/abc-defg-hij",
    "https://meet.google.com.evil.test/abc-defg-hij",
    "https://user@meet.google.com/abc-defg-hij",
    "https://meet.google.com/abc-defg-hij?token=private",
    "https://meet.google.com/abc-defg-hij#private",
    "https://meet.google.com:8443/abc-defg-hij",
    "https://meet.google.com/xyz-abcd-efg",
  ]) {
    const { f, read } = await ready();
    f.mutate((r) => {
      r.attempt!.googleSnapshot!.meetUrl = url;
    });
    assert.equal(read()!.meetUrl, null, url);
  }
  for (const ops of [null, {}, [null], [{}], [{ id: "invalid", acceptedAt: "invalid" }]]) {
    const { f, read } = await ready();
    f.mutate((r) => {
      r.attempt!.googleSnapshot!.operations = ops as never;
    });
    assert.equal(read()!.meetUrl, null);
  }
});

test("pending Meet becomes ready only after staff refresh persists provider verification", async () => {
  const { f, read } = await ready();
  f.mutate((r) => {
    r.attempt!.googleSnapshot!.conferenceStatus = "pending";
    r.attempt!.googleSnapshot!.meetUrl = null;
  });
  assert.equal(read()!.meetUrl, null);
  const { reads, writes } = f;
  read();
  assert.equal(f.reads, reads);
  assert.equal(f.writes, writes);
  const service = googleInvitationService({
    store: f.store,
    config: () => config,
    provider: f.provider,
    events: {
      async read() {
        return f.remote;
      },
      async create() {
        throw new Error("Must not resend");
      },
      async canMeet() {},
    },
  });
  assert.equal((await service.review(actor, f.state.context.schedule.id)).status, "accepted");
  verified(f);
  assert.equal(read()!.status, "ready");
  assert.equal(f.writes, writes);
});

test("private notes preserve candidate binding but legacy receipts remain conservative", async () => {
  for (const legacy of [false, true]) {
    const { f, read } = await ready(true, false, legacy);
    f.mutate((r) => {
      r.context.schedule.notes = "private notes";
      r.context.schedule.feedbackNotes = "private assessment";
      r.context.schedule.feedbackRating = 4;
    });
    assert.equal(read()!.status, legacy ? "unavailable" : "ready");
    assert.doesNotMatch(JSON.stringify(read()), /private|assessment/);
  }
});

test("native join details cannot be silently replaced by the derived provider URL", async () => {
  for (const location of [
    "https://zoom.us/j/12345678901",
    "https://meet.google.com/xyz-abcd-efg",
    "Office room 3",
    "Join at https://meet.google.com/abc-defg-hij",
  ]) {
    const { f, read } = await ready();
    f.mutate((r) => {
      r.context.schedule.location = location;
      // Even a provider-accepted snapshot must not override a native conflict.
      r.attempt!.googleSnapshot!.candidateSnapshotHash = googleCandidateInvitationSnapshot(
        r,
        actor,
      );
    });
    const before = structuredClone(f.state);
    assert.equal(read()!.meetUrl, null, location);
    assert.deepEqual(f.state, before);
  }
  const { f, read } = await ready();
  f.mutate((r) => {
    r.context.schedule.location = r.attempt!.googleSnapshot!.meetUrl;
    r.attempt!.googleSnapshot!.candidateSnapshotHash = googleCandidateInvitationSnapshot(r, actor);
  });
  verified(f);
  assert.equal(read()!.status, "ready");
});

test("joining remains available during the interview with a bounded reconnection grace", async () => {
  const { f, read } = await ready();
  const start = f.state.context.schedule.scheduledAt.getTime();
  const end = start + f.state.context.schedule.durationMinutes * 60_000;
  for (const now of [start - 60_000, start, start + 300_000, end, end + 3_599_999]) {
    verified(f, now);
    assert.equal(read(now)!.status, "ready");
  }
  assert.equal(read(end + 3_600_000)!.meetUrl, null);
});

test("changed panel membership, account or consent hides Join without exposing a roster", async () => {
  for (const change of [
    (r: GoogleInvitationReview) => {
      r.panel = undefined;
    },
    (r: GoogleInvitationReview) => {
      r.panel!.binding = "changed-account-or-consent";
    },
    (r: GoogleInvitationReview) => {
      r.panel!.revision = "changed-panel";
    },
    (r: GoogleInvitationReview) => {
      r.context.schedule.panelRevision = null;
    },
    (r: GoogleInvitationReview) => {
      delete r.attempt!.googleSnapshot!.panelSnapshot;
    },
    (r: GoogleInvitationReview) => {
      r.attempt!.googleSnapshot!.panelSnapshot!.binding = "foreign";
    },
  ]) {
    const { f, read } = await ready(true, true);
    f.mutate(change);
    assert.equal(read()!.meetUrl, null);
    assert.doesNotMatch(JSON.stringify(read()), /panel@example|binding|recipients/);
  }
});

test("candidate store has no provider, credential refresh or event verification entrypoint", () => {
  const source = readFileSync(new URL("./candidate-google-meet-store.ts", import.meta.url), "utf8");
  assert.doesNotMatch(
    source,
    /googleStaffProvider|openGoogleCredential|sealGoogleCredential|verifyCandidateGoogleEvent|readVerifiedCandidateGoogleMeet/,
  );
  assert.doesNotMatch(source, /\.(?:insert|update|delete|refresh|rotate)\(/);
});
async function readyPanel(move = true) {
  const f = operationFixture(false, true);
  const self = { candidateId: f.state.context.candidate.id, userId: "panel-portal-user" };
  f.mutate((r) => {
    r.context.candidate.userId = self.userId;
    r.connection!.connectedAt = new Date();
  });
  if (move) await f.service.apply(actor, f.state.context.schedule.id, await f.input());
  // Read-only compatibility with historical panel receipts does not authorize
  // new panel operations through the candidate-only operation service.
  f.panel();
  f.mutate((r) => {
    const op = r.attempt!.googleSnapshot!.operations!.at(-1);
    if (op) {
      op.nativeVersion = scheduleVersion(r.context.schedule);
      op.targetSnapshotHash = googleInvitationSnapshot(r, actor);
    }
    r.attempt!.googleSnapshot!.snapshotHash = googleInvitationSnapshot(r, actor);
    r.attempt!.googleSnapshot!.candidateSnapshotHash = googleCandidateInvitationSnapshot(r, actor);
  });
  verified(f);
  const read = (now?: number) =>
    projectCandidateGoogleMeet({ ...f.state, organizer: actor }, self, config.fingerprint, now);
  return { f, self, read };
}
test("panel Join hides pending/uncertain/cancelled operations and keeps private notes out of its binding", async () => {
  const { f, read } = await readyPanel();
  f.mutate((r) => {
    r.context.schedule.notes = "private coordinator notes";
    r.context.schedule.feedbackNotes = "private panel assessment";
    r.context.schedule.feedbackRating = 4;
  });
  assert.equal(read()!.status, "ready");
  f.mutate((r) => {
    r.attempt!.googleSnapshot!.operations!.at(-1)!.acceptedAt = null;
  });
  assert.equal(read()!.meetUrl, null);
  for (const cancel of [false, true]) {
    const fixture = await readyPanel(false);
    fixture.f.mutate((r) => {
      if (cancel) r.context.schedule.status = "cancelled";
    });
    if (!cancel) fixture.f.lose();
    // A historical pending/cancelled receipt is an input to publication,
    // not permission to create a panel mutation in the current service.
    fixture.f.mutate((r) => {
      r.attempt!.googleSnapshot!.operations = [
        {
          id: "historical-panel-change",
          priorId: null,
          kind: cancel ? "cancel" : "reschedule",
          nativeVersion: scheduleVersion(r.context.schedule),
          targetSnapshotHash: googleInvitationSnapshot(r, actor),
          sourceEtag: '"historical-etag"',
          previousStart: fixture.f.remote.startAt,
          previousEnd: fixture.f.remote.endAt,
          targetStart: cancel ? null : r.context.schedule.scheduledAt.toISOString(),
          targetEnd: cancel
            ? null
            : new Date(r.context.schedule.scheduledAt.getTime() + 1800000).toISOString(),
          meetUrl: r.attempt!.googleSnapshot!.meetUrl,
          approvalHash: "f".repeat(64),
          attemptedAt: new Date().toISOString(),
          acceptedAt: cancel ? new Date().toISOString() : null,
        },
      ];
    });
    assert.equal(fixture.read()!.meetUrl, null);
    if (cancel) {
      fixture.f.mutate((r) => {
        r.context.schedule.status = "confirmed";
      });
      assert.equal(fixture.read()!.meetUrl, null);
    }
  }
});

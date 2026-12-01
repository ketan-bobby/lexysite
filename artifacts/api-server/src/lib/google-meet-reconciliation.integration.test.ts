import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { pool, dbAdmin, interviewCalendarInvitationAttemptsTable as attempts } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { operationFixture, actor, config } from "./google-operation.test-fixture";
import {
  googleInvitationSnapshot,
  googleCandidateInvitationSnapshot,
} from "./google-invitation-identity";
import { projectCandidateGoogleMeet, type CandidateMeetRecord } from "./candidate-google-meet";
import { reconcileGoogleMeet, type MeetReconciliationProvider } from "./google-meet-reconciliation";

// The real save/queue SQL runs on disposable PostgreSQL; unrelated route
// bootstraps are excluded and canonical reader identity is supplied explicitly.
mock.module("./candidate-google-meet-store", {
  namedExports: {
    readCandidateMeetRecord: async () => {
      throw new Error("Use explicit development fixture reader");
    },
  },
});
const { googleMeetReconciliationStore, dueGoogleMeetChecks, deferUncheckableGoogleMeet } =
  await import("./google-meet-reconciliation-store");

test("development-only PostgreSQL preserves approval, fences races and fairly revisits failed original events", async () => {
  assert.equal(process.env.NODE_ENV, "test");
  assert.ok(process.env.GOOGLE_MEET_FIXTURE_DIRECTORY, "Disposable fixture runner required");
  const guard = await pool.query("select current_setting('data_directory') as directory");
  assert.equal(guard.rows[0].directory, process.env.GOOGLE_MEET_FIXTURE_DIRECTORY);
  try {
    await dbAdmin.execute(sql`
      CREATE TABLE interview_calendar_invitation_attempts (
        schedule_id text PRIMARY KEY, application_id text, candidate_id text, organizer_id text,
        transaction_id text, event_id text, provider text, status text, google_snapshot jsonb,
        recipient_hash text, schedule_version text, attempted_at timestamptz, accepted_at timestamptz,
        changes jsonb, panel_snapshot jsonb);
      CREATE TABLE interview_schedules (id text PRIMARY KEY, application_id text, status text,
        scheduled_at timestamptz, duration_minutes integer);
      CREATE TABLE applications (id text PRIMARY KEY, candidate_id text);
      CREATE TABLE candidates (id text PRIMARY KEY, user_id text);
    `);
    const f = operationFixture(false, true);
    f.mutate((r) => {
      r.context.candidate.userId = "synthetic-owner";
      r.context.application.tenantId = r.context.schedule.tenantId;
      r.connection!.connectedAt = new Date();
      r.attempt!.googleSnapshot!.operations = [];
      r.attempt!.googleSnapshot!.snapshotHash = googleInvitationSnapshot(r, actor);
      r.attempt!.googleSnapshot!.candidateSnapshotHash = googleCandidateInvitationSnapshot(
        r,
        actor,
      );
    });
    const record = { ...f.state, organizer: actor } as CandidateMeetRecord;
    const a = record.attempt!,
      s = record.context.schedule;
    // Minimal fixture rows, never genuine candidates or appointments.
    await dbAdmin.execute(sql`INSERT INTO interview_calendar_invitation_attempts
      (schedule_id, application_id, candidate_id, organizer_id, transaction_id, event_id, provider, status, google_snapshot) VALUES (
      ${a.scheduleId}, ${a.applicationId}, ${a.candidateId}, ${a.organizerId},
      ${a.transactionId}, ${a.eventId}, 'google', 'accepted', ${JSON.stringify(a.googleSnapshot)}::jsonb)`);
    await dbAdmin.execute(
      sql`INSERT INTO interview_schedules VALUES (${s.id}, ${s.applicationId}, 'confirmed', ${s.scheduledAt}, 30)`,
    );
    await dbAdmin.execute(
      sql`INSERT INTO applications VALUES (${a.applicationId}, ${a.candidateId})`,
    );
    await dbAdmin.execute(sql`INSERT INTO candidates VALUES (${a.candidateId}, 'synthetic-owner')`);
    const self = { candidateId: a.candidateId, userId: "synthetic-owner" };
    const read = async () => {
      const result = await dbAdmin
        .select({ snapshot: attempts.googleSnapshot })
        .from(attempts)
        .where(eq(attempts.scheduleId, a.scheduleId));
      return {
        ...structuredClone(record),
        attempt: { ...structuredClone(a), googleSnapshot: result[0].snapshot },
      };
    };
    const store = googleMeetReconciliationStore(self, s.id, dbAdmin, read);
    let failure = false;
    const provider: MeetReconciliationProvider = {
      async read() {
        if (failure) throw new Error("synthetic deletion, revoked account or uncertain read");
        return {
          subject: record.connection!.subject!,
          email: record.connection!.accountEmail!,
          receipt: {
            id: a.eventId!,
            meetUrl: a.googleSnapshot!.meetUrl,
            conferenceStatus: "ready",
          },
        };
      },
    };
    let now = Date.now();
    const queue = await dueGoogleMeetChecks(now);
    assert.equal(queue.length, 1);
    await reconcileGoogleMeet(store, provider, config.fingerprint, () => now);
    assert.equal(
      await deferUncheckableGoogleMeet(queue[0].attempt, now),
      false,
      "queue fallback cannot overwrite a completed check",
    );
    assert.equal(
      projectCandidateGoogleMeet((await read())!, self, config.fingerprint, now)!.status,
      "ready",
    );
    assert.equal((await dueGoogleMeetChecks(now)).length, 0);
    now += 120_001;
    assert.equal((await dueGoogleMeetChecks(now)).length, 1);
    failure = true;
    await reconcileGoogleMeet(store, provider, config.fingerprint, () => now);
    assert.equal(
      projectCandidateGoogleMeet((await read())!, self, config.fingerprint, now)!.meetUrl,
      null,
    );
    failure = false;
    await reconcileGoogleMeet(store, provider, config.fingerprint, () => now);
    const recovered = (await read())!;
    assert.equal(
      projectCandidateGoogleMeet(recovered, self, config.fingerprint, now)!.status,
      "ready",
    );
    const { remoteCheck: _, ...receipt } = recovered.attempt!.googleSnapshot!;
    assert.deepEqual(receipt, a.googleSnapshot);
    const competing = (await read())!;
    const check = recovered.attempt!.googleSnapshot!.remoteCheck!;
    assert.equal(await store.save(competing, { ...check, state: "checking" }), true);
    assert.equal(
      await store.save(competing, { ...check, state: "verified" }),
      false,
      "late writer fenced",
    );
    const claimed = (await read())!;
    await dbAdmin.execute(sql`UPDATE interview_calendar_invitation_attempts SET google_snapshot =
      jsonb_set(google_snapshot, '{operations}', '[{"kind":"cancel","acceptedAt":null}]') WHERE schedule_id = ${s.id}`);
    assert.equal(
      await store.save(claimed, { ...check, state: "verified" }),
      false,
      "pending operation preserved",
    );
    const pending = (await read())!;
    assert.equal(pending.attempt!.googleSnapshot!.operations![0].kind, "cancel");
    assert.equal(projectCandidateGoogleMeet(pending, self, config.fingerprint, now)!.meetUrl, null);
    // Private receipt ownership is repeated in actual UPDATE predicates.
    const foreign = googleMeetReconciliationStore(
      { candidateId: "foreign", userId: self.userId },
      s.id,
      dbAdmin,
      read,
    );
    assert.equal(await foreign.save(pending, check), false);
    // Fresh evidence is not transferable to another original event/receipt.
    await dbAdmin.execute(
      sql`UPDATE interview_calendar_invitation_attempts SET transaction_id = 'other' WHERE schedule_id = ${s.id}`,
    );
    assert.equal(await store.save(pending, check), false);
    const uncheckable = (await dueGoogleMeetChecks(now + 120_001))[0];
    assert.equal(await deferUncheckableGoogleMeet(uncheckable.attempt, now + 120_001), true);
    assert.equal(
      (await dueGoogleMeetChecks(now + 120_001)).length,
      0,
      "failed authority reads do not starve the queue",
    );
  } finally {
    await pool.end();
  }
});

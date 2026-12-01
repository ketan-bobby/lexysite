import assert from "node:assert/strict";
import { test } from "node:test";
import {
  zoomJoinEligible,
  matchesZoomEvidence,
  readVerifiedCandidateZoom,
  type CandidateZoomProof,
  type CandidateZoomRead,
} from "./candidate-zoom-meeting";
import { zoomSnapshot } from "./staff-zoom-link";
import type { ZoomMeetingEvidence } from "./zoom-provider";

function fixture() {
  const row = {
    schedule: {
      id: "s",
      tenantId: "t",
      applicationId: "a",
      scheduledAt: new Date("2035-11-01T10:00:00Z"),
      durationMinutes: 30,
      type: "video",
      status: "confirmed",
      interviewerId: "host",
      panelRevision: null,
    },
    application: { id: "a", tenantId: "t", candidateId: "c", jobId: "j", stage: "interview" },
    job: { id: "j", tenantId: "t", title: "Engineer", status: "active" },
    candidate: { id: "c", userId: "u", tenantId: "t", email: "c@example.test" },
  } as CandidateZoomProof["row"];
  const saved = {
    scheduleId: "s",
    tenantId: "t",
    candidateId: "c",
    hostUserId: "host",
    hostZoomId: "zoom-host",
    operationId: "op",
    status: "confirmed",
    action: "create",
    meetingId: "12345678901",
    joinUrl: "https://zoom.us/j/12345678901",
    snapshotHash: zoomSnapshot(row),
    approvedAt: new Date(),
    acceptedAt: new Date(),
  } as CandidateZoomProof["saved"];
  const proof = { row, saved };
  const read: CandidateZoomRead = {
    view: {
      scheduleId: "s",
      status: "available",
      joinUrl: saved.joinUrl,
      providerVerified: true,
      source: "zoom_api",
    },
    proof,
  };
  const remote: ZoomMeetingEvidence = {
    meetingId: saved.meetingId!,
    joinUrl: saved.joinUrl!,
    hostZoomId: saved.hostZoomId,
    topic: "Interview — Engineer",
    startTime: row.schedule.scheduledAt.toISOString(),
    durationMinutes: 30,
    agenda: "Lexy operation: op",
  };
  return { row, proof, read, remote };
}

test("Zoom Join remains available at start, during and within bounded reconnection grace", () => {
  const { row } = fixture();
  const start = row.schedule.scheduledAt.getTime();
  for (const minutes of [-10, 0, 15, 30, 89])
    assert.equal(zoomJoinEligible(row, start + minutes * 60_000), true);
  assert.equal(zoomJoinEligible(row, start + 90 * 60_000), false);
  for (const status of ["cancelled", "pending", "rescheduled", "no_show", "completed"])
    assert.equal(
      zoomJoinEligible({ ...row, schedule: { ...row.schedule, status } } as typeof row, start),
      false,
    );
  assert.equal(
    zoomJoinEligible({ ...row, candidate: { ...row.candidate, doNotContact: true } }, start),
    false,
  );
  assert.equal(zoomJoinEligible({ ...row, job: { ...row.job, status: "draft" } }, start), false);
});
test("Zoom evidence must match the exact host, operation, appointment and participant link", () => {
  const { proof, remote } = fixture();
  assert.equal(matchesZoomEvidence(proof, remote), true);
  assert.equal(matchesZoomEvidence(proof, null), false);
  for (const patch of [
    { hostZoomId: "other" },
    { agenda: "similar meeting" },
    { topic: "Other role" },
    { meetingId: "12345678902" },
    { startTime: "2035-11-01T10:30:00Z" },
    { durationMinutes: 60 },
    { joinUrl: "https://zoom.us/j/12345678902" },
  ])
    assert.equal(matchesZoomEvidence(proof, { ...remote, ...patch }), false);
});
test("Candidate Zoom verifies only authorized ready receipts and never falls back after uncertainty", async () => {
  const { read } = fixture();
  let checks = 0;
  assert.equal(
    await readVerifiedCandidateZoom(
      async () => null,
      async () => {
        checks++;
        return true;
      },
    ),
    null,
  );
  assert.equal(checks, 0);
  assert.equal(
    (
      await readVerifiedCandidateZoom(
        async () => read,
        async () => false,
      )
    )?.joinUrl,
    null,
  );
  assert.equal(
    (
      await readVerifiedCandidateZoom(
        async () => read,
        async () => {
          throw new Error("provider down");
        },
      )
    )?.joinUrl,
    null,
  );
  assert.equal(
    (
      await readVerifiedCandidateZoom(
        async () => read,
        async () => true,
      )
    )?.joinUrl,
    read.view.joinUrl,
  );
  let reads = 0;
  const changed = structuredClone(read);
  changed.proof!.saved.operationId = "new-operation";
  assert.equal(
    (
      await readVerifiedCandidateZoom(
        async () => (++reads === 1 ? read : changed),
        async () => true,
      )
    )?.joinUrl,
    null,
  );
  reads = 0;
  assert.equal(
    (
      await readVerifiedCandidateZoom(
        async () =>
          ++reads === 1 ? read : { view: { ...read.view, status: "unavailable", joinUrl: null } },
        async () => true,
      )
    )?.joinUrl,
    null,
  );
});

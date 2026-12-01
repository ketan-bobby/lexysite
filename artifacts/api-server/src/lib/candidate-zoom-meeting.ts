import type { CandidateZoomLinkView } from "@workspace/api-zod";
import type { interviewZoomMeetingsTable } from "@workspace/db";
import type { PanelSchedule } from "./calendar-panel-access";
import { isJobApproved } from "./job-approval-gate";
import { zoomJoinUrl, zoomSnapshot } from "./staff-zoom-link";
import { zoomOperationMarker, type ZoomMeetingEvidence } from "./zoom-provider";

export type CandidateZoomProof = {
  row: PanelSchedule;
  saved: typeof interviewZoomMeetingsTable.$inferSelect;
};

/** Joining is not sending: retain access during the appointment and one-hour grace. */
export function zoomJoinEligible(row: PanelSchedule, now = Date.now()): boolean {
  const s = row.schedule;
  const start = s.scheduledAt.getTime();
  return (
    s.status === "confirmed" &&
    s.type !== "ai_interview" &&
    Number.isFinite(start) &&
    Number.isInteger(s.durationMinutes) &&
    s.durationMinutes >= 5 &&
    s.durationMinutes <= 480 &&
    now < start + (s.durationMinutes + 60) * 60_000 &&
    isJobApproved(row.job.status) &&
    !row.candidate.dataErasedAt &&
    !row.candidate.doNotContact &&
    !["rejected", "withdrawn", "hired", "started"].includes(row.application.stage)
  );
}

export function matchesZoomEvidence(proof: CandidateZoomProof, remote: ZoomMeetingEvidence | null) {
  const { row, saved } = proof;
  return Boolean(
    remote &&
    remote.meetingId === saved.meetingId &&
    remote.hostZoomId === saved.hostZoomId &&
    remote.agenda === zoomOperationMarker(saved.operationId) &&
    remote.topic === `Interview — ${row.job.title}` &&
    Date.parse(remote.startTime) === row.schedule.scheduledAt.getTime() &&
    remote.durationMinutes === row.schedule.durationMinutes &&
    remote.joinUrl === saved.joinUrl,
  );
}

export type CandidateZoomRead = { view: CandidateZoomLinkView; proof?: CandidateZoomProof };
function binding(proof: CandidateZoomProof) {
  return JSON.stringify([zoomSnapshot(proof.row), proof.saved]);
}

/** Authorize before provider I/O; re-read ownership and authority afterwards.
 * No network calls while holding booking locks, no cached-ready fallback.
 */
export async function readVerifiedCandidateZoom(
  read: () => Promise<CandidateZoomRead | null>,
  verify: (proof: CandidateZoomProof) => Promise<boolean>,
): Promise<CandidateZoomLinkView | null> {
  const original = await read();
  if (!original) return null;
  if (!original.proof) return original.view;
  const hidden: CandidateZoomLinkView = {
    scheduleId: original.view.scheduleId,
    status: "unavailable",
    joinUrl: null,
    providerVerified: false,
    source: "zoom_api",
  };
  try {
    if (!(await verify(original.proof))) return hidden;
    const fresh = await read();
    if (!fresh) return null;
    if (
      !fresh.proof ||
      !zoomJoinEligible(fresh.proof.row) ||
      binding(original.proof) !== binding(fresh.proof)
    )
      return hidden;
    return { ...fresh.view, joinUrl: zoomJoinUrl(fresh.view.joinUrl!) };
  } catch {
    return hidden;
  }
}

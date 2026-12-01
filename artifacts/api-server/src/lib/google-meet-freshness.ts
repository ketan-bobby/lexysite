import { digest } from "./google-staff-config";
import { googleCandidateInvitationSnapshot } from "./google-invitation-identity";
import type { CandidateMeetRecord } from "./candidate-google-meet";

export const GOOGLE_MEET_FRESHNESS_MS = 5 * 60_000;
export const GOOGLE_MEET_RECHECK_MS = 2 * 60_000;

/** Bind to the exact accepted receipt, current public booking, grant and panel.
 * Private reviewer notes are intentionally not part of this publication domain.
 */
export function googleMeetFreshnessBinding(r: CandidateMeetRecord) {
  const { remoteCheck: _ignored, ...receipt } = r.attempt?.googleSnapshot ?? {};
  return digest(
    JSON.stringify([
      googleCandidateInvitationSnapshot(r, r.organizer!),
      r.organizer,
      r.attempt?.transactionId,
      r.attempt?.eventId,
      r.attempt?.status,
      r.attempt?.acceptedAt,
      receipt,
    ]),
  );
}

export function googleMeetIsFresh(r: CandidateMeetRecord, now: number) {
  const check = r.attempt?.googleSnapshot?.remoteCheck;
  if (!check || check.state !== "verified") return false;
  const time = Date.parse(check.checkedAt);
  return (
    Number.isFinite(time) &&
    time <= now &&
    now - time < GOOGLE_MEET_FRESHNESS_MS &&
    check.binding === googleMeetFreshnessBinding(r)
  );
}

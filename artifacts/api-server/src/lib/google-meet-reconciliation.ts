import type { CandidateMeetRecord } from "./candidate-google-meet";
import { projectCandidateGoogleMeet } from "./candidate-google-meet";
import { googleMeetFreshnessBinding } from "./google-meet-freshness";
import { digest } from "./google-staff-config";
import {
  googleInterviewEventId,
  type GoogleEventDetails,
  type GoogleEventReceipt,
} from "./google-interview-event";

export type MeetCheck = NonNullable<
  NonNullable<NonNullable<CandidateMeetRecord["attempt"]>["googleSnapshot"]>["remoteCheck"]
>;
export interface MeetReconciliationStore {
  read(): Promise<CandidateMeetRecord | null>;
  /** Both writes compare the entire original snapshot. No provider result may
   * overwrite a concurrent operation, newer check or changed receipt. */
  save(expected: CandidateMeetRecord, check: MeetCheck): Promise<boolean>;
}
export interface MeetReconciliationProvider {
  read(
    r: CandidateMeetRecord,
    details: GoogleEventDetails,
  ): Promise<{
    subject: string;
    email: string;
    receipt: GoogleEventReceipt;
  }>;
}

/** System-side only. Never creates/updates/deletes an event, adopts a changed
 * URL, accepts an uncertain operation, or rewrites the human approval.
 */
export async function reconcileGoogleMeet(
  store: MeetReconciliationStore,
  provider: MeetReconciliationProvider,
  fingerprint: string,
  now: () => number = Date.now,
) {
  const original = await store.read();
  const a = original?.attempt,
    g = a?.googleSnapshot;
  if (!original || !a || !g) return;
  const checkedAt = new Date(now()).toISOString();
  const binding = googleMeetFreshnessBinding(original);
  const checking: MeetCheck = { binding, checkedAt, state: "checking" };
  if (!(await store.save(original, checking))) return;
  // This local provisional evidence is used only to reuse all publication
  // authority gates BEFORE egress; it is never persisted as verified.
  const claimed: CandidateMeetRecord = {
    ...original,
    attempt: { ...a, googleSnapshot: { ...g, remoteCheck: checking } },
  };
  let state: MeetCheck["state"] = "unavailable";
  try {
    const provisional: CandidateMeetRecord = {
      ...claimed,
      attempt: {
        ...claimed.attempt!,
        googleSnapshot: {
          ...claimed.attempt!.googleSnapshot!,
          remoteCheck: { ...checking, state: "verified" },
        },
      },
    };
    const c = original.connection!,
      s = original.context.schedule;
    const self = {
      candidateId: original.context.candidate.id,
      userId: original.context.candidate.userId!,
    };
    if (projectCandidateGoogleMeet(provisional, self, fingerprint, now())?.status !== "ready")
      throw new Error("publication_not_authorized");
    if (a.eventId !== googleInterviewEventId(a.transactionId)) throw new Error("unknown_event");
    const remote = await provider.read(original, {
      transactionId: a.transactionId,
      binding: digest(`${s.tenantId}|${s.id}`),
      jobTitle: original.context.job.title,
      recipientEmail: original.context.candidate.email.trim().toLowerCase(),
      organizerEmail: c.accountEmail!,
      panelEmails: original.panel?.recipients
        .filter((p) => p.userId !== c.userId)
        .map((p) => p.email),
      startAt: s.scheduledAt.toISOString(),
      endAt: new Date(s.scheduledAt.getTime() + s.durationMinutes * 60_000).toISOString(),
    });
    if (
      remote.subject !== c.subject ||
      remote.email.trim().toLowerCase() !== c.accountEmail!.trim().toLowerCase() ||
      remote.receipt.id !== a.eventId ||
      remote.receipt.conferenceStatus !== "ready" ||
      remote.receipt.meetUrl !== g.meetUrl
    )
      throw new Error("remote_event_changed");
    // Reauthorize after provider latency; authority/erasure changes cannot
    // resurrect publication. The final snapshot CAS also fences late results.
    const current = await store.read();
    if (current && googleMeetFreshnessBinding(current) === binding) state = "verified";
  } catch {
    // Includes 404/410, revoked access, timeout, malformed data and drift.
    // Absence never becomes attributable Lexy cancellation success.
  }
  await store.save(claimed, { binding, checkedAt, state });
}

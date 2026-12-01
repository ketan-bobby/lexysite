import {
  assertPersonalHold,
  CALENDAR_BINDING,
  CalendarError,
  eventView,
  type CalendarRequest,
  type GraphEvent,
} from "./outlook-calendar-core";
import type { OutlookSyncIntent } from "@workspace/db";

export type SyncBaseline = {
  nativeVersion: string;
  providerRevision: string;
  start: string;
  durationMinutes: number;
  intent: OutlookSyncIntent | null;
};
export type SyncNative = {
  version: string;
  start: string;
  durationMinutes: number;
  status: string;
  approved: boolean;
  panel: boolean;
};
type Decision =
  | { kind: "review"; code: string }
  | { kind: "settled" | "cancelled" | "completed" }
  | { kind: "pull"; start: string; durationMinutes: number }
  | { kind: "cancelNative" }
  | { kind: "push"; intent: OutlookSyncIntent };

/** Only a verified direct-ID 404 is a deletion; denied/failed reads are unknown. */
export async function readSyncEvent(request: CalendarRequest, id: string, binding: string) {
  let event: GraphEvent;
  try {
    const query = new URLSearchParams({
      $select: "id,start,end,isCancelled,isOrganizer,attendees,type",
      $expand: `singleValueExtendedProperties($filter=id eq '${CALENDAR_BINDING}')`,
    });
    event = await request(`/me/events/${encodeURIComponent(id)}?${query}`);
  } catch (error) {
    if (error instanceof CalendarError && error.providerStatus === 404) return null;
    throw error;
  }
  if (
    event.id !== id ||
    !event.singleValueExtendedProperties?.some(
      (p) => p.id === CALENDAR_BINDING && p.value === binding,
    )
  )
    throw new CalendarError(409, "binding_changed", "The linked Outlook hold needs human review.");
  assertPersonalHold(event);
  if (!event["@odata.etag"])
    throw new CalendarError(409, "revision_required", "Outlook did not return an event revision.");
  return event;
}

/** Three-way reconciliation. No provider calls, emails, or implicit last-writer-wins. */
export function decideCalendarSync(
  baseline: SyncBaseline,
  native: SyncNative,
  event: GraphEvent | null,
): Decision {
  if (native.status === "completed") return { kind: "completed" };
  if (native.panel) return { kind: "review", code: "panel_requires_review" };
  const provider = event ? eventView(event) : null;
  const deleted = !provider || provider.cancelled;
  if (deleted && native.status === "cancelled") return { kind: "cancelled" };
  if (baseline.intent) {
    const intent = baseline.intent;
    const accepted =
      intent.action === "cancel"
        ? deleted
        : !deleted &&
          provider!.start === intent.start &&
          provider!.durationMinutes === intent.durationMinutes;
    if (accepted && native.version === intent.nativeVersion)
      return { kind: intent.action === "cancel" ? "cancelled" : "settled" };
    // Never replay a write whose outcome is uncertain, even after a restart.
    return { kind: "review", code: "uncertain_write" };
  }
  const nativeChanged = native.version !== baseline.nativeVersion;
  const providerChanged = deleted || event!["@odata.etag"] !== baseline.providerRevision;
  if (nativeChanged && providerChanged) return { kind: "review", code: "concurrent_changes" };
  if (deleted)
    return native.status === "cancelled" ? { kind: "cancelled" } : { kind: "cancelNative" };
  if (!native.approved) return { kind: "review", code: "job_not_approved" };
  if (providerChanged) {
    if (native.status === "cancelled") return { kind: "review", code: "schedule_closed" };
    // Subject-only provider edits can advance the revision without changing Lexy.
    if (provider!.start === native.start && provider!.durationMinutes === native.durationMinutes)
      return { kind: "settled" };
    return { kind: "pull", start: provider!.start, durationMinutes: provider!.durationMinutes };
  }
  if (nativeChanged) {
    if (
      native.status !== "cancelled" &&
      provider!.start === native.start &&
      provider!.durationMinutes === native.durationMinutes
    )
      return { kind: "settled" };
    return {
      kind: "push",
      intent: {
        action: native.status === "cancelled" ? "cancel" : "update",
        nativeVersion: native.version,
        start: native.start,
        durationMinutes: native.durationMinutes,
      },
    };
  }
  return { kind: "settled" };
}

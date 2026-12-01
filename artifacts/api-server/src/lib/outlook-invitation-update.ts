import type { PanelInvitationSnapshot } from "@workspace/db";
import { CalendarError, type CalendarRequest, type GraphEvent } from "./outlook-calendar-core";
import { invitedRecipients } from "./outlook-candidate-invitation";

/** Time changes cannot authorize replacing the original mailbox or guest list. */
export function sameInvitationPanel(
  original: PanelInvitationSnapshot,
  current: PanelInvitationSnapshot,
): boolean {
  return (
    original.organizerMailboxHash === current.organizerMailboxHash &&
    original.organizerEmailHash === current.organizerEmailHash &&
    original.recipients.length === current.recipients.length &&
    original.recipients.every((recipient, index) => {
      const other = current.recipients[index];
      return (
        recipient.userId === other?.userId &&
        recipient.mailboxHash === other.mailboxHash &&
        recipient.emailHash === other.emailHash
      );
    })
  );
}

/** One conditional write to the original event; never recreate or email separately. */
export async function updateInvitationTime(
  graph: CalendarRequest,
  input: {
    eventId: string;
    sourceEtag: string;
    start: string;
    end: string;
    emails: string[];
    panel: boolean;
  },
) {
  const event = await graph<GraphEvent>(`/me/events/${encodeURIComponent(input.eventId)}`, {
    method: "PATCH",
    headers: { "If-Match": input.sourceEtag },
    body: JSON.stringify({
      start: { dateTime: input.start, timeZone: "UTC" },
      end: { dateTime: input.end, timeZone: "UTC" },
    }),
  });
  if (
    event?.id !== input.eventId ||
    !invitedRecipients(event, input.emails, input.start, input.end, input.panel)
  )
    throw new CalendarError(
      503,
      "invitation_change_uncertain",
      "Outlook may have updated the invitation. Reload status; do not send again.",
    );
  return event;
}

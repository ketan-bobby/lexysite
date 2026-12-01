import { eq } from "drizzle-orm";
import { interviewZoomMeetingsTable, interviewZoomLinksTable } from "@workspace/db";
import type { PanelTx } from "./calendar-panel-access";
import { CalendarError } from "./outlook-calendar-core";

/** Called under the shared schedule lock before claiming a first invitation.
 * Changing calendar provider must not replace an active/uncertain Zoom meeting.
 */
export async function assertNoZoomMeeting(tx: PanelTx, scheduleId: string) {
  const [managed] = await tx
    .select()
    .from(interviewZoomMeetingsTable)
    .where(eq(interviewZoomMeetingsTable.scheduleId, scheduleId));
  const [manual] = await tx
    .select()
    .from(interviewZoomLinksTable)
    .where(eq(interviewZoomLinksTable.scheduleId, scheduleId));
  if ((managed && managed.status !== "cancelled") || manual?.joinUrl)
    throw new CalendarError(
      409,
      "invitation_zoom_exists",
      "This appointment has a Zoom meeting or an unresolved Zoom operation. Review it in the Zoom controls before creating a calendar invitation.",
    );
}

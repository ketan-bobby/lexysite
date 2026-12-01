import {
  db,
  applicationsTable,
  candidatesTable,
  interviewSchedulesTable,
  jobsTable,
} from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { calendarStaff } from "./calendar-staff";
import { getDataScopeTenantIds, type TenantScopeReader } from "./tenantUtils";
import { recruiterOwnsResource } from "./ownership";
import { compliantCandidatePredicate } from "./compliance-scope";
import { CalendarError, calendarScheduleVisible } from "./outlook-calendar-core";

export async function visibleSchedule(
  caller: Awaited<ReturnType<typeof calendarStaff>>,
  scheduleId: string,
  cleanup = false,
  reader: TenantScopeReader = db,
) {
  const [row] = await reader
    .select({
      schedule: interviewSchedulesTable,
      application: applicationsTable,
      job: jobsTable,
      candidate: candidatesTable,
    })
    .from(interviewSchedulesTable)
    .innerJoin(applicationsTable, eq(applicationsTable.id, interviewSchedulesTable.applicationId))
    .innerJoin(jobsTable, eq(jobsTable.id, applicationsTable.jobId))
    .innerJoin(candidatesTable, eq(candidatesTable.id, applicationsTable.candidateId))
    .where(
      and(
        eq(interviewSchedulesTable.id, scheduleId),
        eq(interviewSchedulesTable.tenantId, applicationsTable.tenantId),
        cleanup ? undefined : compliantCandidatePredicate(),
      ),
    )
    .limit(1);
  if (!row) throw new CalendarError(404, "schedule_not_found", "Schedule not found.");
  const allowed = await getDataScopeTenantIds(caller, reader);
  if (
    !calendarScheduleVisible({
      callerId: caller.id,
      role: caller.role,
      allowedTenantIds: allowed,
      ownsJob: await recruiterOwnsResource(caller, { kind: "jobId", value: row.job.id }, reader),
      jobTenantId: row.job.tenantId,
      applicationTenantId: row.application.tenantId,
      scheduleTenantId: row.schedule.tenantId,
      interviewerId: row.schedule.interviewerId,
    })
  )
    throw new CalendarError(
      404,
      "schedule_not_found",
      "Schedule not found or assigned to a different interviewer.",
    );
  return row;
}

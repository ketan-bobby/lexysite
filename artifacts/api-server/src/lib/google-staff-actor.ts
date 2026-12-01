import { controlDb, tenantsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { calendarStaff } from "./calendar-staff";
import { googleStaffFailure } from "./google-staff-config";
import type { GoogleStaffActor } from "./google-staff-store";

/** Identity comes from the stored staff account, never the tenant-view override. */
export async function googleStaffActor(
  id: string | null,
  staff = calendarStaff,
  reader: Pick<typeof controlDb, "select"> = controlDb,
): Promise<GoogleStaffActor> {
  const user = await staff(id);
  if (!user.tenantId) {
    if (user.role !== "platform_admin") throw googleStaffFailure("staff_employer_required", 403);
    return { id: user.id, tenantId: "" };
  }
  const [tenant] = await reader
    .select({ status: tenantsTable.status })
    .from(tenantsTable)
    .where(eq(tenantsTable.id, user.tenantId))
    .limit(1);
  // Trial and past-due grace are usable states; missing/suspended owners are not.
  if (!tenant || !["active", "trial", "past_due"].includes(tenant.status))
    throw googleStaffFailure("staff_employer_inactive", 403);
  return { id: user.id, tenantId: user.tenantId };
}

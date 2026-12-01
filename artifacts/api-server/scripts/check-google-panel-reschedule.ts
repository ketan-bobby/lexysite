/** Opt-in, fingerprint-verified DEVELOPMENT fixture. Never calls Google. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { eq, inArray } from "drizzle-orm";
import {
  dbAdmin,
  pool,
  tenantsTable as tenants,
  usersTable as users,
  jobsTable as jobs,
  candidatesTable as candidates,
  applicationsTable as applications,
  interviewSchedulesTable as schedules,
  interviewSchedulePanelsTable as panels,
  staffGoogleCalendarsTable as grants,
  googlePanelConsentsTable as consents,
  interviewCalendarInvitationAttemptsTable as attempts,
} from "@workspace/db";

assert.notEqual(process.env.REPLIT_DEPLOYMENT, "1");
assert.notEqual(process.env.NODE_ENV, "production");
const expected = process.argv[2];
assert.match(expected ?? "", /^[a-f0-9]{32}$/, "Supply a verified DEVELOPMENT fingerprint");
const identity = await pool.query(
  "SELECT md5(current_database() || ':' || coalesce(inet_server_addr()::text,'local')) AS fingerprint",
);
assert.equal(identity.rows[0].fingerprint, expected, "Unconfirmed target; refusing fixtures");

const config = await import("../src/lib/google-staff-config");
const fingerprint = "synthetic-panel-reschedule-config";
mock.module("../src/lib/google-staff-config.ts", {
  namedExports: {
    ...config,
    googleStaffConfig: () => ({
      clientId: "fixture",
      clientSecret: "synthetic-only",
      fingerprint,
      redirectUri: "https://example.invalid/api/google-calendar/callback",
      settingsUrl: "https://example.invalid/settings/calendar",
    }),
  },
});
process.env.SESSION_SECRET = "synthetic-panel-reschedule-fixture-only";
const { googleInvitationStore } = await import("../src/lib/google-invitation-store");
const { calendarStaff } = await import("../src/lib/calendar-staff");
const { googleInterviewEventId } = await import("../src/lib/google-interview-event");
const { invitationRecipientHash } = await import("../src/lib/outlook-candidate-invitation");
const { checkPanelAvailabilityFixture } =
  await import("./meeting-notes-panel-availability-fixture");
const tenant = randomUUID(),
  actor = randomUUID(),
  member = randomUUID(),
  job = randomUUID(),
  candidate = randomUUID(),
  app = randomUUID(),
  schedule = randomUUID(),
  panelRevision = randomUUID(),
  grantRevision = randomUUID(),
  transactionId = randomUUID(),
  grantedAt = new Date();
try {
  await dbAdmin
    .insert(tenants)
    .values({ id: tenant, name: "Synthetic reschedule fixture", slug: tenant, plan: "enterprise" });
  await dbAdmin.insert(users).values([
    {
      id: actor,
      tenantId: tenant,
      name: "Synthetic organizer",
      email: `${actor}@example.invalid`,
      role: "recruiter",
      status: "active",
      passwordHash: "synthetic-only",
    },
    {
      id: member,
      tenantId: tenant,
      name: "Synthetic member",
      email: `${member}@example.invalid`,
      role: "tenant_admin",
      status: "active",
      passwordHash: "synthetic-only",
    },
  ]);
  await dbAdmin.insert(jobs).values({
    id: job,
    tenantId: tenant,
    title: "Synthetic role",
    description: "Fixture",
    status: "active",
    assignedRecruiterId: actor,
  });
  await dbAdmin.insert(candidates).values({
    id: candidate,
    tenantId: tenant,
    firstName: "Synthetic",
    lastName: "Candidate",
    email: `${candidate}@example.invalid`,
  });
  await dbAdmin
    .insert(applications)
    .values({ id: app, tenantId: tenant, jobId: job, candidateId: candidate });
  await dbAdmin.insert(schedules).values({
    id: schedule,
    tenantId: tenant,
    applicationId: app,
    interviewerId: actor,
    scheduledAt: new Date(Date.now() + 86_400_000),
    durationMinutes: 30,
    status: "rescheduled",
    type: "video",
    panelRevision,
  });
  await dbAdmin.insert(grants).values([
    {
      userId: actor,
      tenantId: tenant,
      revision: randomUUID(),
      subject: "synthetic-organizer",
      accountEmail: "organizer@example.invalid",
      connectedAt: new Date(),
      refreshTokenEnc: "synthetic-only",
      clientFingerprint: fingerprint,
      invitationConsent: true,
    },
    {
      userId: member,
      tenantId: tenant,
      revision: grantRevision,
      subject: "synthetic-member",
      accountEmail: "member@example.invalid",
      connectedAt: new Date(),
      refreshTokenEnc: "synthetic-only",
      clientFingerprint: fingerprint,
    },
  ]);
  await dbAdmin
    .insert(consents)
    .values({ userId: member, tenantId: tenant, connectionRevision: grantRevision, grantedAt });
  await dbAdmin.insert(panels).values({
    scheduleId: schedule,
    coordinatorId: actor,
    revision: panelRevision,
    bufferMinutes: 5,
    members: [
      {
        provider: "google",
        userId: member,
        subjectHash: config.digest("synthetic-member"),
        connectionRevision: grantRevision,
        grantedAt: grantedAt.toISOString(),
      },
    ],
  });
  // Seed only synthetic accepted authority. This is not live provider acceptance.
  const caller = await calendarStaff(actor);
  const review = await googleInvitationStore().read(caller, schedule);
  await dbAdmin.insert(attempts).values({
    scheduleId: schedule,
    applicationId: app,
    candidateId: candidate,
    organizerId: actor,
    transactionId,
    provider: "google",
    status: "accepted",
    eventId: googleInterviewEventId(transactionId),
    scheduleVersion: "synthetic-only",
    recipientHash: invitationRecipientHash(review.context.candidate.email),
    attemptedAt: new Date(),
    acceptedAt: new Date(),
    googleSnapshot: {
      connectionRevision: review.connection!.revision,
      subjectHash: config.digest(review.connection!.subject!),
      snapshotHash: "synthetic-only",
      meetUrl: "https://meet.google.com/abc-defg-hij",
      conferenceStatus: "ready",
      panelSnapshot: { revision: panelRevision, binding: review.panel!.binding },
      operations: [],
    },
  });
  const checks = await checkPanelAvailabilityFixture(actor, member, schedule);
  process.stdout.write(
    `Google panel reschedule: ${checks} development DB checks passed; mocked provider only.\n`,
  );
} finally {
  await dbAdmin.delete(attempts).where(eq(attempts.scheduleId, schedule));
  await dbAdmin.delete(panels).where(eq(panels.scheduleId, schedule));
  await dbAdmin.delete(schedules).where(eq(schedules.id, schedule));
  await dbAdmin.delete(consents).where(eq(consents.userId, member));
  await dbAdmin.delete(grants).where(inArray(grants.userId, [actor, member]));
  await dbAdmin.delete(applications).where(eq(applications.id, app));
  await dbAdmin.delete(candidates).where(eq(candidates.id, candidate));
  await dbAdmin.delete(jobs).where(eq(jobs.id, job));
  await dbAdmin.delete(users).where(inArray(users.id, [actor, member]));
  await dbAdmin.delete(tenants).where(eq(tenants.id, tenant));
  assert.equal((await dbAdmin.select().from(tenants).where(eq(tenants.id, tenant))).length, 0);
  await pool.end();
}

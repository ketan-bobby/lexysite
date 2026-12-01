# Shared Outlook interview booking

## Staff and candidate flow

1. Each participating staff member connects their own Outlook mailbox with
   calendar consent and independently enables panel availability sharing in
   Settings. Administrators cannot grant this on someone else's behalf.
2. On the interview coordinator, use **Find common panel times**. The directory
   is work-order scoped; interviewer-only accounts must be assigned to this
   interview, hiring managers to the job, and recruiters must own the job.
   A failed or unknown calendar never counts as a free calendar.
3. Save the panel and time. This publishes a native proposal, not a reservation
   or invitation. The candidate reviews the proposal in their local time zone;
   labels include the UTC offset at that instant, including repeated DST hours.
4. The candidate confirms the current proposal through the existing portal or
   deliberately published booking choices. A scoped public booking capability
   records agreement, not proof of recipient identity. The confirmation event
   binds the application, schedule, duration and candidate-visible proposal
   revision. Staff setting “confirmed” alone is not candidate agreement.
5. Review **Invite panel**. Staff review the connected organizer, exact candidate
   address, complete panel, time and duration. The approval digest binds these
   details and current mailbox/sharing evidence. Availability and authorization
   are rechecked at dispatch.

**Microsoft Graph owns the invitation.** Lexy creates one private,
organizer-owned guest meeting with hidden attendees. It never also sends a
Lexy/SES invitation. A personal hold is not silently converted to a panel meeting;
an existing bound event requires review instead of a second creation.

## Rescheduling

Use the saved-panel controls to select and publish a new common time. The
candidate must confirm the new proposal. Saving or confirming in Lexy does not
update the existing Outlook meeting.

The original organizer then uses **Update existing Outlook invitation**. Review
shows the old/new times, organizer, candidate and unchanged panel. Approval binds
the native revision, provider event identity and ETag, delegated mailbox and
current panel consent. Only a conditional time-only PATCH to that original
event is permitted. Graph may email its existing attendees about that change;
Lexy does not send another invitation.

Changing the recipient roster or organizer requires human handling, not a
time-update bypass. Revoked sharing, changed identity/assignment, unapproved jobs,
withdrawn/rejected applications and erased/do-not-contact candidates fail closed.

## Recovery and limits

- The original send intent and each subsequent change intent are retained before
  a provider mutation. They are not reset when a schedule is edited.
- Uncertain outcomes are read-only recovery cases. Reload status and inspect
  Outlook; never resend solely because a response was lost.
- A late calendar conflict preserves the attempt evidence. It cannot make the
  old approval retryable. Publish and review a genuinely new proposal if needed.
- Existing guest meetings remain busy during common-time search. Overlapping
  moves can therefore be conservatively refused; do not remove busy events to
  force a slot to appear free.
- Provider acceptance/current event time does not prove email delivery, guest
  RSVP or a reservation accepted on every panel member's calendar.
- Legacy confirmations without the exact proposal evidence cannot authorize
  a new panel send or update. Publish a fresh proposal for candidate agreement.
- No new database table or migration is needed. Existing invitation-attempt,
  panel-consent and saved-panel storage protections must be present; missing
  protections make booking unavailable.

## Automated verification

Run `pnpm --filter @workspace/api-server run test:outlook-shared-scheduling`.
It covers the actual send/change controllers using isolated provider and
persistence adapters, including concurrent approvals, lost replies, durable
intents, unchanged roster/event, stale approval, cross-tenant/assignment denials,
personal-hold protection, candidate agreement, time-zone offsets and DST.

Frontend review-state checks:

```
pnpm --filter @workspace/lexy exec tsx --test \
  src/components/scheduling/outlook-invitation-change-state.test.ts \
  src/components/scheduling/outlook-panel-invitation-state.test.ts \
  src/lib/interview-time-display.test.ts
```

These tests do not establish live Microsoft acceptance or actual mailbox delivery.
The isolated PostgreSQL/HTTP suite also verifies concurrent panel sends and
same-event rescheduling through actual request middleware and RLS:
`test:candidate-time-postgres` requires a freshly verified development database
fingerprint before it creates its disposable private fixture. The panel-specific
cases were exercised; this is not a claim that every unrelated case in that
larger suite was run.

No real invitation is sent by them. Live acceptance requires prior consent from
every participating staff account and an approved dummy candidate recipient.
Verify incremental permissions without disrupting mail, one event/one invitation
per recipient, hidden attendee behavior and a same-event time update. Do not
deliberately lose a live send response and then resend.

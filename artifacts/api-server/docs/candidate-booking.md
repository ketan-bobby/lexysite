# Candidate interview booking

The recruiter coordinator's **Offer alternative times** dialog publishes a
versioned candidate-only set (the original pending proposal plus up to four
alternatives). **Create link** separately approves that exact set against the
creator's Outlook calendar, or the already-reviewed saved panel's calendars.
The assigned interviewer must create a single-interviewer link. The saved
panel's coordinator creates its link.

The link is a scoped bearer capability, not proof of candidate identity. It is
returned once, carried in the URL fragment, stored only as a hash, and expires
within seven days or at the earliest offered time. It must be shared deliberately
with the intended candidate. Nothing sends an email when publishing or booking.

## Confirmation and changes

- Every candidate acceptance path checks an associated booking grant's current
  calendar owner, authorization and mailbox binding, then rechecks availability.
  Single-interviewer booking uses the exact meeting duration with no extra
  buffer; saved panels retain their reviewed buffers and sharing consent.
- Ordered database locks cover every attending panel member and authorized
  calendar identity, including shared members across different coordinators
  and shared mailboxes across staff accounts. Reviewed panel buffers apply to
  native conflicts as well as provider availability.
  Background Outlook timing pulls use the same native claim boundary and stop
  for staff review on conflict; they do not mistake their own enrolled hold for
  unrelated provider availability.
  Overlapping confirmed/rescheduled native appointments and retained booking
  claims block another selection. The schedule, claim, consumed-link receipt,
  candidate event and staff in-app notices commit or roll back together.
- A failed, throttled, malformed or uncertain provider read never means free.
  A lost native success response recovers the exact consumed receipt rather
  than confirming twice.
- **Revoke link** removes the capability, not the appointment or its claim.
  Changing the schedule, interviewer, panel or published choices invalidates
  old links. Cancellation releases the native booking; a staff timing change
  moves its conflict window to the current native appointment.
- Candidates can request another time without changing their appointment.
  To cancel they contact the recruiter. Staff separately cancel/reschedule in
  Lexy and, where applicable, review the controlled external meeting change.

An accepted native booking is **not** an Outlook reservation, delivered invitation
or attendee RSVP. Provider state can change after a read. Graph writes and attendee
email remain in the existing explicit staff-approved invitation/change flows;
booking performs provider reads only. Interest, contact and invitation approval
are not granted by holding or consuming a booking link.

## Rollout and local verification

Apply the additive migration
`lib/db/drizzle/0119_interview_booking_availability.sql` through the project's
reviewed database migration process before enabling the changed API. It adds
private calendar bindings, persistent native claims, and interviewer/panel
change-back invalidation. Existing grants without a calendar owner fail closed;
staff must issue fresh links. Runtime checks refuse public links when required
invalidation triggers or private-table protections are missing. No startup
schema repair or production migration is performed by the application.

The development database was separately verified before local application.
Production rollout and live delegated Outlook acceptance remain separate.

`test:candidate-time-postgres` in the API package runs real HTTP, middleware,
PostgreSQL row locks and RLS inside a disposable private schema, with provider
transports replaced and outbound traffic denied. Obtain the development
fingerprint using the exact query at the top of that test file and supply
`TEST_DEVELOPMENT_DATABASE_FINGERPRINT`. It exercises cross-link concurrency,
revocation, stale revisions, mailbox changes, expiry during provider reads,
provider failures and recovery without candidate email or production hosting.
`test:outlook-sync-isolated` additionally runs a disposable local PostgreSQL
cluster with no inherited provider credentials. Its cases prove candidate-first
and provider-first conflicts and a real background-pull/confirmation lock race.

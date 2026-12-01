# Outlook Calendar

## Connect

1. Open **Settings → Outlook Calendar** while signed in as a staff member.
2. Choose **Connect Outlook Calendar** (or reconnect) and sign in to the **same Microsoft account** used for Outlook email.
3. Approve the delegated `Calendars.ReadWrite` permission. Microsoft tenant policy may require an administrator to approve it for the existing app registration.

This reuses the existing Outlook email app registration and OAuth callback
(`/api/auth/microsoft-graph/callback`). It does not require a new callback URL,
an application-wide calendar permission. Background synchronization adds separate
private state tables (migration `0119_outlook_calendar_sync.sql`); it does not
change Outlook email storage, scopes, sending, reply polling, or LLM settings.
Existing email-only connections do not imply calendar consent.
Calendar consent must actually grant `Mail.Send`, `Mail.Read` and
`Calendars.ReadWrite` for Microsoft Graph. A partial grant or a different
Microsoft account is rejected before replacing the stored working connection.

The connection is per user. An administrator's connection does not grant Lexy
access to another interviewer's mailbox. Disconnecting Outlook removes both
email and calendar access; it does **not** delete existing Outlook events.

## Use

Open **Interview Coordinator** at `/coordinator` (`/recruiter/coordinator` is also supported):

- The availability card shows busy intervals from your connected Outlook
  calendar, for the selected day in your browser's time zone. It does not expose
  event subjects, descriptions, or attendees.
- On an existing authorized schedule, choose **Outlook**.
- **Add private hold** creates a private, attendee-free Outlook event.
- **Use Lexy timing** updates that private hold from the native schedule.
- **Use Outlook timing** explicitly pulls the linked event's time and duration
  into the native schedule.
- **Cancel schedule and hold** removes the personal hold and cancels the native
  schedule. A cancelled native schedule can still have its remaining personal
  hold cleaned up; a completed schedule cannot be overwritten as cancelled.

Every explicit control requires a human confirmation. Candidate interview invitations
remain in the existing controlled invitation flow. These holds send **no
candidate or guest invitations**.

By default these remain manual controls. For an individually enrolled personal
hold, native and Outlook edits (including cancellation) propagate in the background.
An unenrolled schedule's **Cancel in Lexy** still does not delete an Outlook event.

## Opt-in background synchronization

1. In **Settings → Outlook Calendar**, review and choose **Enable / resume mailbox
   sync**. This grants background personal-hold synchronization only for the
   current staff tenant, MSAL home account, and Graph `/me` mailbox ID.
2. In a schedule's **Outlook** dialog, create a private hold and deliberately
   align the saved times using the existing explicit controls.
3. Review the background-sync explanation and choose **Enable / re-enable
   aligned hold**. The server requires the displayed native content revision,
   matching time/duration, current authorization, an approved open work order,
   an attendee-free single-instance organizer event, and its tenant-bound
   extended property. It will not automatically enroll existing events.
4. Settings and the dialog poll background status every 30 seconds. The dialog
   shows the hold's own last check and any human-review reason. Settings reports
   holds needing review, mailbox failures, retry timing and pause/resume controls.

The elected scheduler checks due mailboxes every 30 seconds; each healthy mailbox
is due again after 60 seconds. It processes up to 25 mailboxes per tick and the
20 least-recently-checked eligible holds per mailbox. Large backlogs and slow
provider requests can increase latency; this is polling, **not real-time webhooks**.
No subscription renewal, webhook signature, or delta cursor is involved. Direct
immutable-ID reads of **only enrolled events** are the durable change feed:
replaying a poll, skipping a tick, or restarting a replica does not lose changes.
Transient failures back off from one minute to a maximum of one hour. Unknown
reads never mean that an event was deleted or that a slot is free.

`outlook_calendar_sync_users` stores mailbox/tenant-bound opt-in, health,
last-check time, failures and the next attempt. `outlook_calendar_sync_links`
stores one owner per native schedule, immutable event ID, both baseline
revisions, timing, state, and any committed write intent. RLS is enabled without
request-role policies; only the explicitly owner-scoped service uses the admin
pool. Provider bodies, tokens, attendee rosters and calendar subjects are not
stored in these tables or returned in background-status responses.

### Reconciliation and replay

- Compare the current native content revision and current provider ETag to the
  last shared baseline. A provider-only move pulls time/duration with a full-row
  native compare-and-set. A native-only move conditionally patches the existing
  personal hold with `If-Match`. Non-timing edits can advance the baseline
  without rewriting interview timing.
- If both sides changed, stop that hold with `review_required`; do not select a
  last writer. The staff member reviews both times, uses the explicit controls
  to align them, then pauses/re-enables the aligned hold deliberately.
- A verified direct-ID 404 or cancelled event cancels the unchanged native
  schedule and leaves a durable `cancelled` tombstone. Native cancellation
  conditionally deletes the linked personal hold and leaves the same terminal
  state. The worker has **no create/POST path** and never recreates a deleted hold.
  Unrelated events and new holds with a reused subject are not adopted.
- Persist an update/delete intent **before** provider I/O. If the response is
  lost, the next poll reads the same event: a matching target with the same native
  revision completes the receipt; a mismatch requires review. An uncertain write
  is never automatically repeated, including after a process restart.
- A PostgreSQL session advisory lock serializes each mailbox's worker,
  enrollment, recovery and explicit personal-hold actions across replicas.
  Native schedule and parent/privacy rows are locked across the bounded provider
  mutation, sharing the schedule-lock boundary with controlled invitation sends.
  Native writes still compare the complete snapshot. Microsoft and PostgreSQL
  cannot participate in one atomic transaction; later provider edits are handled
  on the next poll, not advertised as cross-system exactly-once guarantees.

### Recovery

- **Pause mailbox sync** requires no working Microsoft permission and never
  deletes events. **Pause this hold** retains its baseline and any uncertain
  intent. Resuming the mailbox does not silently resume individually paused or
  review-required holds.
- **Check enrolled holds now** performs the same safe reconciliation; it is not
  a resend command. **Refresh sync status** is read-only.
- Calendar permission loss, suspended/non-staff accounts or changed mailbox/
  tenant stop the worker. Calendar-only failures never change mail-account
  health. Reconnect Calendar in Settings, then explicitly resume.
- A different Microsoft mailbox cannot inherit old opt-in. **Use current mailbox
  afresh** explicitly detaches the previous enrollments while leaving completed
  and cancellation tombstones terminal. It changes no interview or Outlook
  event, leaves mailbox sync paused, and requires new mailbox opt-in and
  individual alignment/enrollment before any background work resumes.
- On conflicts or uncertain writes, inspect Outlook and the latest native
  schedule before choosing which timing to retain. Guest/recurring events,
  panels and interviews with controlled invitation attempts are never silently
  adopted or edited; use their deliberate invitation-change workflow instead.

## Boundaries and recovery

- Optional **automatic background two-way synchronization covers only enrolled
  personal holds**. Manual controls remain available for unenrolled holds.
- Guest meetings, recurring events and events owned by someone else are
  deliberately not changed. Manage those in Outlook.
- Availability is checked immediately before creating or moving a hold. It is
  not an atomic reservation across Microsoft and Lexy; another application can
  change a calendar concurrently.
- Provider failures, incomplete pagination and missing permissions never mean
  "free." Errors remain visible and no successful sync is invented.
- Remote updates/deletes require the current Outlook revision. Native pulls and
  cancellations use a compare-and-set against the original native schedule.
- If Microsoft accepts a write but a response is lost, or native timing changes
  concurrently, refresh both views before deciding what to do next. Stable
  creation transaction IDs reduce duplicate retries; this is not an
  exactly-once delivery guarantee.
- The durable link is a tenant-bound, opaque extended property on the Outlook
  event. It is scoped to the connected mailbox, not a subject-line match.
- Work-order visibility, recruiter ownership, interviewer assignment, staff
  status, job approval and candidate contact restrictions remain enforced.
  Calendar failures do not mark an otherwise healthy email connection broken.
- A completed interview is terminal for the worker, even if Outlook is deleted
  or moved. Neither a pull nor a cancellation overwrites that interview.

## Schema setup

Apply the additive migration before running the new worker/API:

```sh
pnpm --filter @workspace/api-server exec tsx ../../scripts/apply-outlook-calendar-sync.ts
```

The post-merge script runs this idempotent, transactional migration. The helper
also supports `--expect-database=<verified-name> --expect-oid=<verified-oid>` to
refuse an unexpected database target. Do not run a broad Drizzle push (which can
strip this project's RLS layer). Verify the actual target and follow the
project's established production migration process; do not assume publishing
migrates an externally hosted database. A missing schema produces an explicit
unavailable status/error and scheduler warning, not invented synchronization.

## Verification

Run `pnpm --filter @workspace/api-server run test:outlook-calendar`.
These isolated tests cover consent state integrity, scope and ownership rules,
busy-time pagination, private-event safety, action receipts, retries and
concurrent-change recovery without calling Microsoft. SDK/transport substitutions
also cover token refresh, same-account consent, partial grants, permission loss,
throttling, event revisions and malformed or lost provider responses.
Provider exception payloads are not persisted as mailbox errors or exposed in
the wrapper's logs; only normalized failure codes are retained.

Run `pnpm --filter @workspace/api-server run test:outlook-sync-isolated` for the
background service regressions. The runner initializes a disposable socket-only
PostgreSQL cluster, strips integration credentials from its child environment,
verifies the exact cluster data directory, applies the real sync migration and
removes the cluster afterward. Other domain tables are minimal schema-derived
fixtures; they are not a full production schema/RLS acceptance simulation.
Graph responses are mocks behind an egress guard. A fresh worker process also
recovers a committed uncertain-write intent using reads only. Checks cover the shared
baseline, provider/native moves, replay, cancellations, lost-write recovery,
conditional updates, guests/recurrence, completed interviews, conflicts,
cross-child-tenant visibility, changed mailbox/assignment, permission loss,
throttling, replica serialization and default-deny sync-state RLS.

Browser API replays verify the UI contract, not real Microsoft consent or live
calendar acceptance. Live acceptance still requires a staff member to grant
calendar access and verify a personal hold in their own connected account.

The background-sync browser pass used a synthetic staff session on Settings and
the real shared component in an isolated per-hold harness. It verified cancelled
versus accepted confirmations, exact enrollment bodies, pause/reset, conflict
guidance and hiding cached status after failed reads. It did not exercise the
real coordinator dialog with a live staff session. A narrow Settings button
overflow found in that pass was fixed by constraining and wrapping sync buttons;
that small CSS correction was checked in code rather than a second browser pass.

### Live Microsoft acceptance is separate

No isolated test proves live Microsoft consent, Graph extended-property query
support in a customer's mailbox, or provider acceptance. In an explicitly
authorized synthetic test account, record: granted calendar scopes, stable
same-account mailbox identity, initial aligned hold, an Outlook move reaching
Lexy, a native move reaching Outlook, a deletion reaching a retained tombstone,
and permission-revocation recovery without breaking email. Separately verify
that a guest/series change stops for review and that a completed interview
remains unchanged. Record timestamps and redacted receipts, not tokens or
candidate data. Do not call provider mocks live acceptance.

Shared-slot selection, candidate self-booking and guest invitations retain
their own authorization and approval workflows; personal-hold background sync
does not replace or approve them.

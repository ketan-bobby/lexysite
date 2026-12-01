# Candidate-owned Google Meet projection

The candidate interviews page can now show **Join Google Meet** for a confirmed
native appointment. This is a projection of a previously provider-verified
receipt bound to the current booking, not a live Google availability check.
Publication additionally requires a recent, exact system-side check of that
original event. This is bounded freshness, not a guarantee that Google has not
changed since the check.

## Read boundary

`GET /api/portal/interview-schedules/:scheduleId/google-meet` requires the canonical
candidate session. Its administrative SQL is constrained by both the candidate
ID and owning portal user ID, joined through that candidate's application.
Employer, agency and portal tenant IDs may differ; tenant membership alone
is never self authorization. Foreign and missing appointments return the same
404 response. Non-candidate identities cannot enter the reader.

The response contains exactly five fields: appointment ID, start instant,
duration, `ready`/`unavailable`, and a nullable Meet URL. It never serializes
staff notes, Google identity, organizer account information, tokens, event IDs,
approval digests, private receipts, calendar contents or guest rosters.
Responses are `no-store`; storage failures return a generic 503 without private
provider or database payloads.

The reader makes **no provider request**, refresh, reconciliation, database
mutation, credential decryption or notification. It cannot create a conference.
External changes are detected separately by the scheduler described below.

## When the link is withheld

- Native booking not confirmed, expired, AI-only, unsupported panel or an
  unapproved job; erased or do-not-contact profile.
- Missing/uncertain initial send, non-Google provider, wrong candidate,
  application, recipient, event, organizer or verified Google subject.
- Missing/revoked/replaced grant, missing configuration, mismatched OAuth
  fingerprint, inactive or erased organizer.
- Pending/failed conference, unsafe URL, pending or malformed operation
  history, broken operation chain, cancelled original event, or stale target.

Cancellation stays terminal even if native content is restored. No old link is
resurrected from the original accepted send status.

## Bounded external reconciliation

The scheduler leader runs a private queue once per minute (first run after ten
seconds), selecting at most 20 oldest-due accepted Google receipts, four at a
time. Only confirmed native appointments within seven days and before the end
of the one-hour joining grace are considered. Each is due again after two
minutes. Each provider request has an eight-second timeout and no retry; there
are at most three requests: organizer token refresh, current account identity,
and GET of the known original event ID. There is no event search/listing,
free/busy request, invitation resend, meeting creation/update/deletion, or
notification. Token rotations persist before later reads can fail.

Candidate Join requires verified evidence less than five minutes old, matching
the exact current public booking, organizer/grant, private accepted receipt and
panel binding. Evidence is withheld while checking. Missing, stale, future,
malformed, failed or uncertain evidence hides the URL. A stopped/unconfigured
or overloaded worker therefore fails closed; larger queues may temporarily
withhold valid links rather than make a false freshness claim. Appointments
outside the seven-day window remain withheld until they enter that window.

The provider verifies the current OAuth subject and verified account email,
event ID, private Lexy bindings, times, organizer ownership, exact candidate and
panel guests, privacy flags and the original safe Meet URL. External deletion,
cancellation, reschedule, guest/organizer changes, lost access, malformed data,
timeouts and rate limits all suppress publication. An exact fresh read can
recover a transient failure or an externally restored event. A fresh grant for
the same subject and original account may recheck an otherwise exact original
receipt; it does not change the original approval. Changed panel/account
bindings remain blocked. Where the immutable booking cannot be proved against
the current or original accepted grant revision, recovery stays fail-closed.

Checks only replace the private `remoteCheck` JSON field. They never mark a
missing event as successful Lexy cancellation, accept an uncertain operation,
adopt an external reschedule/new URL, or alter the human approval or original
send claim. Exact snapshot compare-and-set fences concurrent operations and
late responses. A second authority read follows provider latency. Inaccessible
rows are deferred with unavailable evidence so they cannot starve the queue;
that deferral cannot replace a newer receipt/check. Nothing from these checks
is disclosed through the five-field candidate response.

Verification commands:

- `pnpm --filter @workspace/api-server run test:google-meet-reconciliation`
- `pnpm --filter @workspace/api-server run test:google-meet-reconciliation-isolated`
- `pnpm --filter @workspace/api-server run test:candidate-google-meet`

The first uses synthetic provider responses with external egress blocked. The
second starts disposable PostgreSQL on a private Unix socket with no inherited
integration credentials, checks its actual data directory before mutations and
removes it afterwards. Neither is live acceptance. Use an explicitly consenting,
isolated Google account/booking for separate live acceptance of deletion,
reschedule, revocation/reconnection and recovery; never use a real candidate.

Joining is available before and during the appointment, with one hour after
its scheduled end for reconnection or overrun. A send-time-only future gate
must not block a candidate who joins on time. After that grace, the read
returns no link; it never cancels or alters the actual Google conference.

## Candidate vs staff revisions

Staff approval still binds the full staff-visible revision. Candidate link
publication uses a separate candidate-visible booking binding, computed only
when the existing staff writer saves a provider-verified acceptance or accepted
event change. It excludes staff-only notes/feedback, so those edits do not
remove a valid candidate Join control or reveal a private content digest.
Identity, recipient, appointment, connection and public booking drift still
invalidate publication.

This optional binding is stored in existing private Google receipt JSON; no
new column or SQL migration is required. Legacy receipts without it retain
strict full-snapshot matching until a verified staff read or accepted change
can safely publish the binding. The candidate reader never invents or upgrades
legacy evidence. Pending operations hide links even when a previous binding
exists; accepted cancellation cannot be undone by a binding.

## Client behavior

The client validates the exact appointment ID, instant and duration and permits
only an HTTPS `meet.google.com` conference-code URL without credentials,
alternate ports, query strings or fragments. It scopes cache by candidate
identity and booking, refreshes on mount/focus and while visible, and does a
fresh uncached read before joining. A changed identity, role, booking, failed
read, cancelled booking or unmounted control cannot navigate on a late reply.

AI room links, native time-change/confirmation and Prep remain unchanged.
The controls do not claim delivery, RSVP, attendance or a live reservation.

Real staff OAuth consent and a consenting isolated live Google booking remain
release acceptance work. No live meeting or candidate email is created by this
feature's automated checks.

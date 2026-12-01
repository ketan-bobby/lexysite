# Optional staff-owned Zoom meetings — development verification

## Validation repairs after synchronization

The merged Google Meet fixture now proves that provider acceptance alone leaves
Join hidden, then stores fresh verification evidence bound to the exact private
record. Its focused PostgreSQL/HTTP check passed without provider calls. No Google
privacy rule was weakened to restore an unverified link.

The Google operation browser fixtures now reflect the supported panel
rescheduling flow: all recipients are shown before separate approval, changed
attendees invalidate approval, and malformed recipients remain blocked. All 17
browser checks passed. The notice no longer incorrectly says all panel updates
are unsupported. Newly merged formatting failures were corrected without changing
provider behavior.

The current isolated Zoom suite still passes all 27 checks. The configured
completion run is the authority for the final combined project result; the
earlier passing results below describe the revisions actually checked.

## Result

The existing Zoom account, coordinator and candidate controls remain additive to
Google Meet, Outlook and native Lexy interviews. Staff review now identifies the
candidate email and native staff attendees as well as the exact appointment and
host. OpenAPI contracts and generated client/server models were regenerated.

Managed candidate Join reads verify only the known original Zoom meeting, using
the original staff host's current grant. Verification checks the operation,
host, meeting ID, topic, time, duration and participant URL. Local ownership and
publication evidence are checked again after the provider read. Unknown or
changed evidence hides Join without mutating Zoom or retrying a creation.
Join eligibility includes the appointment and a one-hour reconnection grace.

An active or uncertain Zoom meeting cannot be bypassed by claiming a first
Google/Outlook calendar invitation; the reverse exclusion remains in place.
Cancellation can clean up the known meeting after a native cancellation or after
the appointment ends. Changed candidate details during a provider call cannot be
silently adopted into the provider receipt.

## Checks

- `pnpm --filter @workspace/api-spec run codegen` — passed.
- `pnpm run typecheck:libs` — passed.
- API and Lexy frontend typechecks — passed.
- ESLint on changed application files, tests and runner — passed.
- `pnpm --filter @workspace/api-server run test:zoom-native-isolated` — 27 passed.
- `pnpm --filter @workspace/api-server run test:google-invitations` — 26 passed.
- `pnpm --filter @workspace/api-server run test:google-operations` — 28 passed.
- `pnpm --filter @workspace/api-server run test:outlook-shared-scheduling` — 94 passed.
- `pnpm --filter @workspace/lexy run test:google-operation-browser` — 17/17 passed
  after aligning the merged panel-rescheduling fixtures and notice.
- `pnpm test:release-scheduling-postgres` — passed against the independently
  verified development instance; the candidate scheduling fixture reported 201
  passed and one existing skip. All writes stayed within owned private fixtures.
- `pnpm run format:check` — passed after formatting-only cleanup of newly merged
  files that blocked the configured project gate.
- API workflow build, including existing ownership, privacy and rubric guards —
  passed; API and frontend workflows restarted and served requests.
- Unauthenticated `/api/zoom-account/me` — 401 with no account data.
- Preview screenshot — sign-in screen rendered. Its unauthenticated session
  check returned the expected 401. This does not verify the signed-in controls.
- `git diff --check` — passed.

The disposable PostgreSQL runner strips inherited credentials, verifies its own
data directory, applies the real Zoom migrations and denies external HTTP. It
tests browser-bound OAuth state and replay, account ownership across agency/client
tenants, concurrent approval, lost responses, exact-operation recovery,
rescheduling, cancellation, panel revisions, candidate isolation, private-note
edits, external meeting changes, unavailable provider evidence and overexposed
private-table readiness failures. The erasure trigger body in this fixture is
minimal; production erasure behavior remains the responsibility of its dedicated
tests.

The reschedule fixture persists the solo native UI's `rescheduled` transition,
not just a new timestamp. Zoom review is rejected and Join stays hidden until
native reconfirmation sets `confirmed`; a separate newly approved Zoom update
then changes the original meeting. This is an isolated lifecycle fixture, not
a browser test of the native reschedule dialog.

The PostgreSQL conflict fixtures first prove that an active Zoom publication
blocks a new calendar invitation without a provider write. They then reconstruct
historical contradictory receipts only inside the private test schema to retain
coverage of suppressed Join links and stale-link alerts. They do not weaken the
current invitation gate to create their setup.

Existing workflows and non-secret feature settings were preserved through the
configuration merge. Plaintext credentials were not restored. The development
database fingerprint was refreshed only after reading its exact identity formula
through the explicit development database connection; the fail-closed comparison
before fixture creation remains intact.

The typecheck workflow now builds the shared library references before checking
the frontend, avoiding stale emitted declarations after synchronizing generated
contracts. The merged recovery imports were consolidated and both app typechecks
and the 27 isolated Zoom checks passed again. Current candidate compliance remains
required before Zoom recovery evidence reads, including cancellation recovery.

## Acceptance boundaries

- No live Zoom requests, meeting creation, invitation sends or candidate email
  were performed by these tests.
- No shared or production schema changes were applied.
- A Replit project connector is not a staff/employer host grant.
- Real-account acceptance still needs configured customer-owned Zoom OAuth access
  and a consenting staff host. Check connection, creation, candidate Join,
  rescheduling, cancellation and permission withdrawal only after that approval.
- Signed-in Zoom UI interactions were not browser-tested in this verification
  pass; the project baseline's existing calendar browser fixtures use intercepted
  identity and provider responses, not live consenting host accounts.
- Startup retained the pre-existing dormant-billing warning; its log recorded
  zero external alert email attempts. No billing settings were changed.

# Google panel time-change preflight — development

## Delivered boundary

- Time-only updates support an unchanged, accepted Google panel, with current
  staff, grant, sharing, account, booking and working-hours checks.
- Refresh and durable credential rotation run outside the shared ordered locks.
  The private preparation is short-lived and snapshot-bound; all calendars,
  including the organizer, are checked before the intent and again before PATCH.
- Saved buffers apply to every calendar. Only one correlated original meeting
  copy is excluded, never a merged busy interval. Organizer exclusion now also
  verifies the observed version and meeting details, not just its local ID.
- Incomplete, revoked, malformed, unknown or busy evidence stops the operation.
  Calendar contents, including malformed provider response text, are not exposed.
- The existing dialog displays the panel recipients for human approval.
  Changed rosters, panel cancellation and replacement invitations are not enabled.
  Late failures retain the intent; the original send boundary remains unchanged.

## Verification

- **75 focused tests passed:** 32 Google operation/transport/HTTP tests,
  26 invitation tests, 16 panel tests and one frontend recipient/approval test.
- API and web TypeScript, changed-file ESLint, diff whitespace checks and managed
  API build guards passed after rebuilding shared declarations.
- Dedicated, fingerprint-guarded development DB fixture using synthetic records,
  real private joins/locks, credential compare-and-swap, hours and operation
  persistence, with fake provider transport and HTTP egress denied.
- The DB fixture covers both calendars with a five-minute saved buffer, revoked
  sharing, replaced grants, empty working hours, busy results, rotations surviving
  a later rollback and another participant's refresh failure, and an approved
  two-phase update retaining the original event/transaction identity.
  Synthetic records are removed in `finally`; it never edits existing accounts.
- **18 development DB check groups passed.** The managed API and web services
  restarted successfully; `/api/healthz` reported healthy database access.
  The login-page screenshot confirmed startup only, not signed-in acceptance.
  The existing dormant-billing startup warning remains unchanged.

Run the DB check only after obtaining the exact fingerprint formula through
the explicitly development database handle:

```sql
SELECT md5(current_database() || ':' ||
  coalesce(inet_server_addr()::text,'local')) AS fingerprint
```

```sh
NODE_ENV=test pnpm --filter @workspace/api-server exec tsx \
  --experimental-test-module-mocks \
  --import ../../scripts/test-egress-guard.mjs \
  scripts/check-google-panel-reschedule.ts VERIFIED_DEVELOPMENT_FINGERPRINT
```

The broader `check-meeting-notes.ts` fixture was also attempted but stopped at
its unrelated candidate panel Join expectation (`unavailable` versus `ready`),
before reaching panel availability. It is not reported as passing. The dedicated
fixture avoids that separate publication boundary rather than relaxing it.

No production access, live Google mutation, migration, AI change or commercial
restriction was introduced. Availability is a preflight, not a reservation.

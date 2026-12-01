# Staff alert UI regression checks

Run from the workspace root:

```sh
pnpm test:staff-alerts-browser
```

The package command is also available:

```sh
pnpm --filter @workspace/lexy run test:staff-alerts-browser
```

## Coverage

The suite renders the real `AppLayout`, staff notifications page, Offer Inbox,
and candidate notifications page with the real auth provider, router, and query
client. Every scenario runs at both `/` and `/synthetic-preview/`.

- Pending, zero, positive, 99, 99+, and invalid unread counts.
- Polling updates and failures, initial-load failures, and explicit retry.
- No invented activity badges or successful empty-state claims during failures.
- Staff account changes with a retained query cache, late old-account responses,
  sign-out, and switching to a candidate.
- Mark-one/read-all requests, shared count/history invalidation, and failed writes.
- Removal of notification polling intervals on unmount, before cache disposal.
- Offer workflow alerts select the corresponding Offer Inbox detail; ownership
  recovery alerts retain their employer work-order destination.
- Offer Inbox's work-order link preserves the selected workflow and overview tab.
- Candidate portal navigation, its existing bell indicator, and local read
  behavior, without staff notification calls.
- Notification API URLs and navigation links keep the application prefix.

## Isolation and limits

This is synthetic UI regression coverage, not a real offer-delivery test.
It uses an ephemeral loopback Vite server and Chromium; all API requests are
intercepted before navigation. Unknown API calls, non-notification mutations,
and external traffic fail the run. The Node process also loads the shared
egress guard. There is no backend proxy, database connection, real login, offer
creation, candidate contact, or provider invocation.

Only notification read requests mutate in-memory fixtures. The actual
30-second notification interval callbacks are controlled by the harness, so
tests do not depend on waiting for real polling cycles. Pre-existing development
server timers are recorded before React mounts and excluded from cleanup checks.
Runtime browser errors and unexpected requests fail the suite.

Screenshots are written to ignored `generated-artifacts/staff-alerts-browser/`.
The fixtures are development-only and are not imported by the application router.
The existing database/HTTP offer workflow suite remains responsible for backend
authorization, delivery, and persistence.

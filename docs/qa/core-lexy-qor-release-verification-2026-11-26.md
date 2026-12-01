# Core Lexy + QOR — current development verification

Recorded November 26, 2026 UTC (November 25 in America/New_York).

## Release decision

**Not cleared for launch.** The selected scope remains core employer and candidate
Lexy plus QOR, with no feature expansion or new project tasks. This report records
development evidence, not connected QOR acceptance or production certification.
Ready changes in separate task workspaces have not been merged by this work.

## Corrections made

- Self-service and staff erasure now retain interview sessions until the shared
  cascade resolves session-only background jobs and employer-scoped ATS receipts.
  The cascade then deletes the sessions. Retention and authorization rules were
  not broadened.
- Generated calendar/meeting requests use the existing development sign-in
  fallback when preview cookies are blocked. They read the current session for
  each request. Production remains cookie-only; explicit authorization headers
  and genuine unauthorized responses are preserved.
- Fully mounted testing exposed a rejected post-erasure withdrawal annotation:
  the governance writer was changing a retained reason outside the existing
  erasure barrier's allowed fields. Internal GDPR withdrawal annotations now
  preserve that reason. No database policy, trigger or permission was weakened.

## Completed targeted evidence

| Check | Result | Boundary |
| --- | --- | --- |
| Candidate erasure | **10/10 passed** | Real development PostgreSQL, synthetic row-isolated fixtures and blocked provider traffic; not a credential-free replica of production |
| Generated-client session bootstrap | **2/2 passed** | Actual SDK and development registration; session change, logout, cookie credentials, explicit headers and production 401 behavior |
| QOR sandbox | **16/16 scenarios passed** | 17 reported passes including the parent test; dedicated temporary PostgreSQL, two fake employers, provider traffic blocked |

The erasure cases include both supported session-only queue references, private
payload/result scrubbing, same-session receipt keys belonging to another employer,
rollback, retained history, self/staff/admin paths and fixture teardown.

The added full Express-app case uses the actual mounted routing, cookie parsing,
CSRF, session revocation and database context, rather than only extracted route
controllers. It proved:

- Anonymous erasure: `401`.
- Candidate calling the staff erasure route: `403`.
- Staff attempting foreign-employer erasure: `404`.
- Logout followed by reuse of that session: `401`, with the subject untouched.
- Cookie-authenticated self and staff erasure: `200`, private queue data scrubbed,
  and withdrawal provenance recorded without replacing the retained audit reason.

Storage methods were replaced with explicit failed synthetic transports.
`cleanupPending: true` is expected and does **not** prove real object deletion or
mail delivery. The app was imported without the scheduler/worker bootstrap.
Development test target guards require an explicitly verified database identity;
the corresponding non-secret settings were configured only for development.

The final mounted fixture captures append-only decision-event emission rather
than committing disposable events; immutable audit-table retention is covered
by the rollback-only case. Two synthetic immutable decision events from an
earlier diagnostic run remain in development history. They were not deleted or
rewritten to bypass history protections. No production history was touched.
The latest fixture left no candidate or pending cleanup-request rows.

Commands used:

```sh
pnpm --filter @workspace/api-server exec tsx \
  --experimental-test-module-mocks \
  --import ../../scripts/test-egress-guard.mjs \
  --test --test-force-exit src/routes/candidate-erasure.test.ts

pnpm --filter @workspace/api-server exec tsx \
  --import ../../scripts/test-egress-guard.mjs \
  --test ../../artifacts/lexy/src/lib/generated-session-bootstrap.test.ts

pnpm --filter @workspace/api-server run test:qor-sandbox
```

The erasure command requires the development identity settings to match a
separately verified target. Do not copy those settings to production or infer
that an arbitrary configured database is safe for fixtures.

## Consolidated development baseline

The invocation completed with **71/73 checks passing**. Its two failed entries
were the erasure-containing batch and the derived API aggregate, not two
independent product defects. The batch failed closed because it was launched
before the new explicit development-fixture identity settings existed.

After configuration and completion of the expanded mounted-API coverage, the
**exact affected four-file batch passed 69/69 tests**. A fresh API type check and
the final two SDK-session tests also passed. The original consolidated report
remains `failed`; the successful scoped recheck does not rewrite it.

The completed invocation also passed:

- Frontend logic: **305/305 tests** and the frontend type check.
- Every other API batch and all included browser fixtures.
- API build and existing ownership/privacy/stage/rubric/prompt guards.
- Lint: zero errors and zero new error fingerprints; warnings were not eliminated.
- Formatting: zero differing files.

Retained original summary and logs:
`generated-artifacts/core-lexy-qor-release/baseline/`.
The scoped recheck and refreshed type-check/session logs are alongside it.
These files are excluded from version control and deployment.

## Restart and runtime verification

The managed API and application workflows were restarted after the code batch.
The API rebuilt successfully, started listening, and its development health
endpoint returned `status: ok` with a healthy database at
`2026-11-26T03:30:40.887Z` (7 ms database latency). A fresh anonymous preview
rendered the sign-in screen; this is not signed-in journey acceptance.

The existing dormant-billing configuration warning remains. Startup logs
recorded zero external billing-alert email attempts. Billing configuration was
not changed.

## QOR connection and production boundaries

- A read-only development query found **zero QOR partner credential records**.
  No credential values were read, generated for sharing, pasted or provisioned.
- A real QOR backend has not submitted the connected acceptance cycle. QOR must
  use employer-scoped credentials, durable idempotency keys and polling, with no
  automatic invitation on intake and only the exact separately approved report.
- The deployment service reported **no active Replit deployment for this
  workspace**. This does not establish the status of any separately hosted Lexy
  production system. No production deployment, database or configuration changed.
- A reachable authorized sandbox, secure employer mappings/credentials and access
  to QOR's backend configuration are required for the external round trip.
- Team acceptance on the selected merged build, production database/security
  rollout, private-file operations, approved delivery checks and rollback
  responsibility remain release gates. Historical storage permission findings
  have not been revalidated by these synthetic tests.
- Human multilingual accuracy reviews remain paused; no independent accuracy
  certification, paid regrading or model/prompt changes are implied.

## Next release action

Review the ready changes and select the exact release build. Complete the real
QOR-to-Lexy sandbox round trip and the remaining four-gate acceptance on that
build. Do not add optional financial-offer automation, ATS remote writes or
competitive-parity work to this release.

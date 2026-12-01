# Scheduling release verification — November 29, 2026

## Result

The dedicated scheduling PostgreSQL release command passed:

- 207 tests reported.
- 206 passed.
- Zero failed or cancelled.
- One intentionally skipped interactive time-change browser fixture.
- Duration: approximately 174 seconds.
- Command: `pnpm test:release-scheduling-postgres`.

This was a new shell invocation. The earlier failed workflow entry remains a
historical failed attempt; it was not relabelled or rerun without verified input.

## Cause and correction

The earlier attempt used a saved development database fingerprint that no longer
matched the current database instance. The fingerprint includes the PostgreSQL
server start time, so it is intentionally short-lived.

The exact identity query from the suite was executed through the explicitly
selected development database connection. Its result was supplied only to the
test invocation. The stale development environment setting was removed.

The suite independently matched that identity against its application pool
before creating its private fixtures. No assertion was bypassed, no fingerprint
was derived from the application's connection to authorize itself, and no
production operation or live calendar/email acceptance was performed.

## Evidence scope

The full guarded suite exercised PostgreSQL and isolated HTTP scheduling paths,
including candidate ownership, time-change requests, panel scheduling, Google
and Zoom meeting handling, privacy, erasure barriers and uncertain-operation
recovery. External HTTP egress remained blocked.

This passing result clears the database-verification gap reported during the
IT-testing readiness review. It does not certify interactive browser acceptance,
real provider delivery, the external QOR handoff, production migrations, or
public-launch approval.

## Future runs

Obtain a fresh fingerprint through the explicit development database connection
using the suite's exact query. Supply it only for the intended invocation.
Never persist it in project configuration or reuse it after a database restart.
Missing or mismatched verification must continue to fail closed.

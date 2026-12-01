# Logout across API instances and restart

## Run

```sh
pnpm --filter @workspace/api-server run test:session-logout-isolated
```

This opt-in command requires the locally installed PostgreSQL tools (`initdb`,
`pg_ctl`, and `pg_controldata`). It creates a disposable, socket-only PostgreSQL
cluster and applies the real session-control migrations 0113–0115. It never uses
the application's database connection or needs a development database fingerprint.
Instead it verifies the newly created cluster's exact data directory, system
identifier, disabled TCP listener, and unique ownership row before importing the
HTTP assembly. Existing shared-database fingerprint checks and Mail Holds fixture
ownership/recovery remain unchanged.

## Verified on 2026-11-28

The check passed **76 real protected HTTP requests**, using two simultaneously
running API assemblies and one replacement process:

- Native password logins issue distinct sessions for the same synthetic account.
- Both processes repeatedly accept the copied credential before logout. Those
  successful reads warm any accidental positive-validity cache.
- Cookie logout on the first process immediately fences both cookie and bearer
  replay on both processes. No retry delay or cache-expiry wait is used.
- An independent same-account session and another account stay authorized.
- Replacing the second API process preserves denial of the retained copied
  credential. The original non-revoked credentials still work, ruling out a lost
  signing key as an explanation.
- Renaming the real revocation table makes reads fail closed with 503 on both
  processes, including previously accepted credentials. Logout also returns 503
  for cookie and bearer attempts and does not clear the browser cookie or claim
  success.
- Restoring storage preserves the original revoked/active distinction; the
  failed logout did not silently commit. Removing the account table independently
  also fails closed.
- Bearer logout on the replacement process fences replay on the original
  process. A new login still works.
- Logout replay is idempotent. The store contains only two token fingerprints
  and timestamps, not raw credentials.

These are real Express auth-router handlers, cookie parsing, token issuance,
the common revocation guard, and real Drizzle/PostgreSQL queries and commits.
Only the database module binding is substituted with the explicitly owned
private connection. There is no injected revocation decision or fake HTTP
response.

The assembly intentionally does not load the full application or production
bootstrap, tenant/RLS request-context stack, background schedulers, Mail Holds
business routes, or provider transports. Child environments are allowlisted and
contain no inherited application credentials. The random test signing secret,
password, and copied sessions stay in process memory/IPC; no credential files
are written. The network guard permits only IPC-ready owned child HTTP ports and
checks worker exits for even caught outbound attempts.

This is isolated integration evidence, not browser acceptance, deployed
load-balancer verification, production capacity, cancellation of already
authorized in-flight requests, or proof of all authentication routes.
No production process or managed development workflow is restarted.

## Cleanup and interrupted-run recovery

Normal teardown stops every owned HTTP worker, closes the database pool, checks
cluster identity, stops that exact PostgreSQL instance, removes its data/socket
directories, and retains a credential-free completion journal. A repeated
cleanup verifies absence rather than deleting a recreated cluster.

Journals live under the ignored directory
`generated-artifacts/session-logout/EXACT_RUN_ID/owner.json`. The transient Unix
socket has a short `/tmp/lx-logout-EXACT_RUN_ID` path to meet the operating system's
socket-path limit. The run ID identifies only a disposable local fixture.

If the runner is forcibly killed, review that exact journal and run:

```sh
node artifacts/api-server/scripts/session-logout-cluster.mjs --cleanup=EXACT_RUN_ID
```

Recovery refuses a live owner or changed cluster identity. There is no prefix
scan or shared-database deletion. The integration check includes live-owner and
wrong-system-identifier negative controls, then verifies cleanup is idempotent.
Missing or altered ownership evidence requires manual review, not a broader
cleanup command.

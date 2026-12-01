# Mail Holds — repeatable browser and real-session verification

Scope: automated development checks only. No production access, new schema,
runtime authorization change, provider/configuration change or candidate email.

## Results

Native session evidence refreshed on **2026-11-28**. Browser results below
are the earlier isolated browser run, not a new browser acceptance claim.

- **5/5 repeatable browser scenarios passed.** The real Mail Holds page,
  application layout/providers and generated API client run in an isolated
  temporary Vite server. Authentication/queue/review responses are synthetic.
  There is no backend proxy; server-side `/api` fallback refuses requests.
  Browser interception blocks external requests and unexpected mutations.
- The suite is a **required `mail-holds-browser` group** in the assisted baseline,
  not just a one-time interactive test. It covers explicit decision/reference/
  acknowledgement and exact POST contract; success reset/refetch; stale 409;
  direct read 403; mutation 403 followed by read 401; fresh authorized recovery
  without resurrecting the old form; cursor navigation; version drift; and
  identity changes without displaying the prior account's cached holds.
- **Thirteen real HTTP denial scenarios passed: 39 denied resource requests.**
  Native password login issues cookies for two isolated platform-admin accounts.
  These cookies, not intercepted responses or forged request identities, reach
  an owned local process's real application middleware/router/database stack.
  It imports `app.ts`, not the production bootstrap, and starts no schedulers.
  Each denial scenario checks first-page GET, cursor GET and review POST.
- Scenarios: absent cookie, malformed cookie, account suspension, role downgrade
  to tenant admin/recruiter admin/recruiter/candidate, fresh tenant-admin and
  candidate logins, cookie removed after logout, copied cookie and bearer
  replay after server-side logout, and deleted identity reusing its original cookie.
- Every negative scenario requires an authentication/authorization denial
  (either 401 or 403, not one prescribed status), no resource payload, and no
  private fixture data. A stale-input 409, malformed-input 400, server error or
  redirect is not accepted as proof of denied authority.
- Negative cases compare complete owned review-audit rows, queue metadata and
  the original send hold, not only the number of audit rows. An independent
  unchanged admin cookie still reads and reviews successfully after each denial.
- **Seventeen authorized positive-control reviews passed.** Each requires one
  persisted audit matching the response ID, actor and operation, plus a fresh
  queue read confirming the disposition. Another session for the same account
  also remains able to read and review after one session logs out.
- Positive reviews preserve `pending` status and null send time. No provider,
  retry, send-release or delivery mutation occurs.
- The child receives only the verified database connection, an ephemeral test
  signing key and inert SDK initialization values, not provider credentials.
  Both processes block unapproved HTTP, the child must exit cleanly, and even
  attempted simulated email fails the check. No email was attempted.
- Wrong development fingerprint was refused before any fixture journal was
  created. Exact cleanup in the refreshed run checked absence of the owned
  tenant, users, candidate, mail event and review audits. The earlier
  completed-journal recovery result is historical, not a new recovery run.
  No prefix-wide cleanup is used.
- The refreshed runner and process helper passed targeted ESLint and diff
  checks; the existing focused real-router test also passed. The API
  `tsc --noEmit` reported 84 errors in 28 unrelated source/test files, including
  missing generated ATS/calendar/offer types. This is not a passing full API
  typecheck claim; the API tsconfig does not include the CLI scripts.

This is separate evidence from the earlier 58 focused email tests. That result
is not a new combined-run invocation and has not been relabelled.

## Revocation scope

The earlier stateless-logout limitation is superseded by the existing
server-side session revocation implementation. This run proves copied cookie
and bearer credentials cannot read or review Mail Holds after logout, while an
independent same-account cookie and a separate control account remain authorized.
Suspension and role downgrades take effect against the original admin cookie.
Fresh tenant-admin and candidate cookies are also denied.

This is HTTP-stack evidence, not browser cookie-policy coverage, production
attestation, multi-replica/restart Mail Holds evidence, or provider acceptance.
It does not cancel already-authorized in-flight requests. No runtime auth
behavior, models, prompts or provider settings were changed in this increment.

## Run browser regression

```sh
pnpm --filter @workspace/lexy run test:mail-holds-browser
```

Requires installed Chromium/Puppeteer and existing dependencies. Uses no live
application or database, and can run in the ordinary assisted baseline.

## Run native cookie-session checks

No frontend or API workflow is required: the command starts and stops its own
isolated real-app process. Independently obtain the database fingerprint through
the explicit **development** SQL handle:

```sql
SELECT md5(current_database() || ':' || system_identifier::text) AS fingerprint
FROM pg_control_system();
```

Then replace the placeholder:

```sh
pnpm run test:mail-hold-session-access --development-fingerprint=YOUR_VERIFIED_DEVELOPMENT_FINGERPRINT
```

The runner refuses production mode and verifies application/admin and control
database identities before fixture writes and again before cleanup. The only
HTTP target allowed is the owned IPC-ready loopback process. Native login and
`/auth/me` must identify the fixture user, proving the real HTTP service can see
the verified fixture. Candidate cookies come from the native candidate login;
the fixture stays within the unchanged real login-rate budget.
This committed native test is **opt-in**, not an unguarded
database-mutating step in the ordinary baseline.

Credentials/cookies remain in memory. A private, non-credential journal under
`generated-artifacts/mail-hold-session/` records exact canonical fixture identity,
database fingerprint, ownership and owner PID before writes. Successful cleanup
marks the journal complete. Interruptions attempt cleanup; a force kill can
require recovery:

```sh
pnpm run test:mail-hold-session-access --development-fingerprint=YOUR_VERIFIED_DEVELOPMENT_FINGERPRINT --cleanup=EXACT_RUN_UUID
```

Recover only an inspected exact journal. Recovery rejects altered identity,
another live owner or unexpected fixture contents. Missing/uncertain ownership
requires review; it is not permission to scan/delete similarly named records.
Ordinary request/security telemetry retains its normal retention policy.

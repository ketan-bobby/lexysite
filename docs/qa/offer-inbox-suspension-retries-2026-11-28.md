# Real staff-session suspension and retry privacy — 2026-11-28

## Result

**PASS in independently verified development.** Extended the existing opt-in
real-session runner rather than adding a second fixture system. This verifies
same-employer suspension, not cross-customer isolation or active-role changes.
The historical setup and safety boundaries remain described in
[Real staff-session offer access](offer-inbox-real-session-access-2026-11-03.md).

The runner uses two independent Chromium contexts, genuine password login and
HttpOnly session cookies, one disposable employer, and 26 synthetic assigned
candidate/application/workflow records. Both sessions must render all 26 rows
across two cursor pages and open the second-page detail before suspension.
No authentication or inbox responses are substituted.

The retained staff member suspends its synthetic peer through the supported
`PATCH /api/users/:userId` path. The original revoked browser session then:

- Receives actual 401/403 denials without private data on first-page,
  cursor-page, and detail reads.
- Loses its already-loaded private rows and detail through ordinary polling,
  without a reload, cache rewrite, or credential substitution.
- Clicks both Retry and Refresh. Each must produce at least two actual denied
  list responses, covering the manual request and the app's automatic retry.
- Remains free of private rows, detail/loading panels and candidate-name text
  throughout these retries, monitored with a DOM mutation observer.
- Cannot load more or display a misleading empty-inbox message.

The independent authorized peer retains 200 responses for all three reads,
refreshes its list, reloads the later cursor page and retains its selected detail
and authenticated identity.

## Bug found and fixed

The initial real-session run failed the new no-flash assertion: explicit
TanStack refetch reset both `error` and `failureReason` while retaining previously
successful private data. This temporarily made cached rows/detail renderable
despite the real backend continuing to deny access.

The inbox now retains observed denial independently of those transient query
error channels. It releases that boundary only after a strictly newer,
settled successful first-page read with no remaining observed page denial.
The state is reconciled before committing child content, not in a post-render
effect. This changes presentation only; backend authorization is unchanged.

A focused follow-up of the same suspension journey passed, observing **five
denied list retry responses** with no private-content flash. Both runs completed
their fixture cleanup. No role-change or unrelated browser journey was rerun.

## Verification and safety

- **34** focused inbox page/action regressions passed, including the new
  error-reset, pending/cancelled/failed retry and fresh-recovery regression.
  After incorporating the latest pagination changes, the combined **39**
  focused regressions and frontend typecheck passed.
- Frontend strict TypeScript passed.
- Changed-source ESLint passed with zero errors and the existing unnecessary
  callback-dependency warning. Formatting, runner syntax and patch whitespace
  checks passed.
- API workflow startup passed after rebuilding stale shared declarations;
  frontend was restarted after the presentation fix.
- The runner verified no controlled offers, candidate outcomes or fee entries.
  Its browser write allowlist permits only fixture login and the exact staff
  suspension. External browser requests are blocked.
- An independent read through the explicit development database handle found
  **zero** remaining tenants, users, jobs, candidates, applications, journeys or
  workflows for both exact fixture namespaces.
- Passwords and session credentials remained in memory. Real staff, production,
  providers, email delivery, billing configuration and LLM settings were not
  changed by this check.

Ignored synthetic-only screenshots from the passing run are under:

`generated-artifacts/offer-session-access/offer_session_93f6a178-0167-4b0b-b63d-f29f0512f128/`

The four captures are `before-revocation.jpg`, `revoked-session-hidden.jpg`,
`revoked-retries-hidden.jpg`, and `authorized-session-retained.jpg`.

## Repeating only this scenario

Obtain the fingerprint independently through the explicit **development** SQL
handle as documented in the original real-session QA note, then run:

```sh
pnpm run test:offer-session-access --development-fingerprint=<verified-development-fingerprint> --scenario=suspension
```

This remains an explicit opt-in development write fixture, not an unattended
combined-baseline test. Existing recovery journals protect interrupted runs.
This is not production proxy/cookie, browser-history restoration, cross-customer
isolation, or permission-restoration acceptance.

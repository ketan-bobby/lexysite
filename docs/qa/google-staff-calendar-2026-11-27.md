# Staff-owned Google Calendar: authorization and private availability

## Scope and current implementation

This unit uses the existing dedicated staff OAuth flow, not a project connection.
The installed connector SDK exposes project connection selection/proxying; its
presence does not establish an authenticated Lexy staff user's ownership. The
separate Google web OAuth flow verifies a Google-signed subject, issuer, client
audience, token freshness, verified email and nonce, plus browser-bound one-time
PKCE state. Matching email strings are not used as identity proof.

The owning staff user and employer come from the current stored account, not
request bodies or a tenant-view override. Missing or suspended employers now
fail before staff calendar access; usable trial and past-due grace states remain
supported. An unscoped platform administrator owns only their own empty-tenant
binding. Identity is revalidated before and after private status reads and after
provider availability reads.

The staff UI, account binding, encrypted token storage, local disconnect and
bounded interval reads already existed in this checkout. This change closes
stale-state gaps rather than replacing that implementation:

- Failed status refreshes hide cached private account details and controls until
  a successful recovery read. An in-flight interval cannot restore hidden data.
  Local authority status refreshes every minute; these are not Google calendar
  queries. Google availability still requires an explicit click.
- Invalid, future-dated and minute-old receipts are rejected. Displayed checks
  expire within one minute (checked every five seconds), or when the interval
  starts. Focus, input, account/revision changes and reload clear the result.
- The server rejects provider reads taking more than 30 seconds and intervals
  which have already started. Working hours are re-read before publication.
- Disconnect remains owner/revision-bound and works without OAuth configuration.
  Its confirmation distinguishes deleting Lexy's saved credentials from revoking
  Google's account-level consent, and links to Google's connection controls.
- The admin project diagnostic explicitly says it establishes no staff binding,
  rather than incorrectly implying that all staff authorization is unimplemented.

Private checks remain future-only, within 90 days and 15–480 minutes. They
return only the exact interval's free/busy/outside-working-hours result, not
events, calendar IDs, busy ranges or general calendar data. They reserve nothing
and send nothing. Separate provider-account/revision-bound panel-sharing consent
and existing candidate-visible offered-slot boundaries are unchanged.

Existing optional invitation code belongs to separate work. It was not enabled,
expanded or exercised against Google in this unit.

## Verification

- `pnpm --filter @workspace/api-server run test:google-calendar`: **54 passed**.
  Includes staff/employer isolation, replay, denial, changed accounts/revisions,
  revoked grants, disconnect races, status revalidation, employer lifecycle,
  credential-context checks, late reads and changed working hours.
- `pnpm --filter @workspace/api-server run test:google-panel`: **16 passed**.
  Explicit sharing, revoked/reconnected grants, provider-specific identities,
  working hours and sanitized suggestions remain covered.
- `pnpm --filter @workspace/lexy run test:google-staff-calendar-browser`:
  **16 passed** against the real component, auth provider and generated client
  with intercepted synthetic responses. Includes failed authority refresh,
  in-flight recovery, account changes, reload, stale receipts, missing setup,
  two-step disconnect and narrow-screen controls.
- Shared library, API and staff-app TypeScript checks passed after rebuilding
  the existing shared declarations. Initial stale declaration errors were not
  fixed by changing unrelated application code.
- `pnpm --filter @workspace/lexy run test:google-calendar-browser`: **6 passed**.
  The project diagnostic still makes no automatic reads, requires explicit
  administrator action and never establishes customer authorization.
- Scoped ESLint passed. No new dependencies or API/schema changes were needed.
- Both managed services restarted. The API build's access/privacy guards passed;
  the running self-status, private-availability and project-pilot endpoints
  returned **401** without authentication. The preview rendered sign-in without
  a crash; the signed-in card was checked by the isolated browser suite, not
  that unauthenticated screenshot. Startup retained the existing dormant-billing
  configuration warning and explicitly skipped external warning emails.

These are isolated backend/browser checks, not real Google authorization,
live tenant-session certification or production acceptance.

The first full assisted-baseline completion attempt passed the Google suites
and completion review, but failed the pre-existing Outlook invitation browser
fixture before mounting its component: the fixture lacked the production
component's staff context and blocked its shared toast module. The fixture now
mounts the real context with synthetic intercepted identity data, allows only
that exact shared module, and asserts the current, stronger delivery/acceptance/
reservation disclaimer. No production Outlook behavior or egress boundary was
weakened. The next full `pnpm test:assisted-baseline` run passed, including
the Outlook fixture and all Google browser suites.

The newly configured `pnpm test:release-scheduling-postgres` initially refused
to run because the required development identity was missing. Its exact identity
query was then run through the explicit development database tool, and the
non-secret fingerprint was set for development only. The guarded private-schema
suite passed: **192 passed, zero failed, one intentionally skipped browser-fixture
entry**. Provider HTTP remained blocked. This is real development SQL/HTTP
fixture evidence, not live calendar or invitation acceptance. The fingerprint
includes the database server start time and must be independently reverified
after a restart; it must never be derived from an unverified application pool.

## External prerequisites and prohibitions

All four dedicated `GOOGLE_CALENDAR_*` OAuth settings remain absent in this
environment. The UI must continue to show setup required. Follow
`docs/engineering/google-staff-calendar-setup.md` for configuration and authorized
synthetic live acceptance. Do not substitute the project-connected account.

No credentials were requested or changed. No calendar event, invitation, Meet
link, sharing permission or provider setting was written. No database schema,
production data, deployment or AI configuration was changed.

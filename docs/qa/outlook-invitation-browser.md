# Outlook candidate-invitation browser regression

Run from the repository root:

```sh
pnpm test:outlook-invitation-browser
```

For one named scenario or group:

```sh
pnpm --filter @workspace/lexy run test:outlook-invitation-browser -- "duplicate"
```

Requires installed workspace dependencies and Puppeteer's Chrome or `chromium`
on PATH. No running application, database, account, token, OAuth consent or
provider connection is needed. A missing browser, unknown filter, unexpected
request, browser runtime exception or failed assertion exits nonzero.

The development-only fixture mounts the real `OutlookCandidateInvitation`,
including its dialogs, state helpers, time formatter and API client. It does not
replace the component with a mock UI. It uses an isolated loopback Vite server,
temporary dependency cache, fresh credential-free browser contexts, a fixed
future appointment, fixed eligibility clock and `example.invalid` recipients. Network interception is
installed before navigation. Only synthetic invitation GET/POST responses and
Vite module/style assets are allowed; the optional Google font stylesheet is
replaced with an empty local response. All unrecognized endpoints are aborted
and fail the scenario. A negative-control scenario proves this for unknown
local/API routes, Microsoft Graph and OAuth. The Node egress guard additionally
blocks non-harness HTTP requests. No invitation reaches a server or provider.

Coverage includes:

- Opening/reviewing/cancelling never sends; a distinct final confirmation is
  required with the exact recipient, time (including offset) and duration shown.
- Multiple confirmation clicks during a held response make only one POST, with
  the exact approved version and recipient.
- Schedule revision changes close confirmation; refreshed recipient, revision,
  instant, duration or authority changes invalidate the old review.
- Accepted means Outlook accepted the request, not that a candidate received it.
- Lost responses, conflicts and `needs_review` results remain blocked across
  focus, manual status reload and dialog reopen, even with stale `not_sent` reads.
- Mismatched, malformed, past, already-accepted and uncertain status cannot send.

`pnpm test:assisted-baseline` requires this as its own
`outlook-invitation-browser` step. The controlled-offer browser suite and its
runner remain separate and unchanged. The focused release-hook test is:

```sh
node --test scripts/outlook-invitation-release-hook.test.mjs
```

This is component regression evidence, **not** proof of backend authorization,
cross-session idempotency, provider acceptance or delivery. The expanded full
release gate and live acceptance retain their separate requirements.

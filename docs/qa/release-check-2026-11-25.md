# Lexy development release check — November 25, 2026

## Decision

**Ready for controlled team acceptance, not production sign-off.**

The complete consolidated invocation finished with **68/69 checks passing**.
Its only failure was a Google panel browser fixture setup timeout. The exact
failed scenario subsequently passed unchanged in isolation. The original
invocation remains **failed**; the scoped pass does not rewrite it as 69/69.

No product-code change was needed or made during this release check. Production,
external employer accounts, credentials and live candidate contact were not
changed. No live invitation or financial offer was sent.

## Build and timing

- Checked Git revision: `bf1e076f850b275dd3b1a27b10a2735d0041425e`.
- Working tree was clean when validation started.
- Full gate started: **2026-11-25 20:38:21 UTC**.
- Full gate completed: **2026-11-25 21:03:59 UTC**.
- Command: `pnpm test:assisted-baseline`.
- Original runtime report: `/tmp/lexy-assisted-baseline-hEAzc7/summary.json`.
- Retained summary: `generated-artifacts/release-check-2026-11-25/summary.json`.
- This document and its handover links were added after validation; they are not
  application changes to the checked revision.

## Results

| Check | Result |
| --- | --- |
| Baseline runner, batching, fixture and checker regressions | Passed: 78 tests |
| Test HTTP egress guard regressions | Passed: 5 tests |
| Recent database schema | Passed |
| ATS database schema and security metadata | Passed |
| Zoho handoff database schema | Passed |
| Meeting usage database schema | Passed |
| API regression aggregate | Passed: 157 files across 42 bounded batches |
| Frontend logic | Passed: 303 tests |
| Frontend TypeScript | Passed |
| Meeting notes browser | Passed |
| Controlled offer browser | Passed |
| Session handoff browser | Passed |
| All-session logout browser | Passed |
| Mail Holds browser | Passed |
| Zoho campaign browser | Passed |
| Panel invitation browser | Passed |
| Google calendar browser | Passed |
| Google invitation browser | Passed |
| Google operation browser | Passed |
| Candidate Google Meet browser | Passed |
| Google panel browser | Failed: 33/34 scenarios passed; one setup timeout |
| Google staff calendar browser | Passed |
| Greenhouse offer browser | Passed |
| API TypeScript | Passed |
| API build and existing security guards | Passed |
| Lint gate | Passed: zero total errors, zero new error fingerprints |
| Formatting gate | Passed: zero differing files |

The 69-check total includes individual API batches and their derived aggregate.
It is not a count of independent product features or manual acceptance cases.
The lint/format gates use the repository's existing grandfathered baseline;
this invocation nevertheless reported zero total errors/differing files.

## Sole failure and focused recheck

`google-panel-browser` failed while the scenario **“stale directory version
blocks search”** waited for the fixture actor to render inside `open()`.
The 30-second wait expired before that scenario reached its search-blocking
assertion. The other 33 scenarios in the same group passed.

After the full gate ended, ran only:

```sh
pnpm --filter @workspace/lexy exec node \
  --import ../../scripts/test-egress-guard.mjs \
  scripts/check-google-panel-browser.mjs \
  'stale directory version blocks search'
```

Result: **1/1 passed, zero failures**, with no code, timeout or assertion changes.
This establishes a successful scoped recheck, not the cause of the original
setup timeout. Fixture startup reliability remains an observation for subsequent
runs, not a demonstrated application permission failure.

## Development runtime

- `/api/healthz` returned HTTP 200, `status: ok`, healthy database, 3 ms database
  latency at **2026-11-25 21:04:58 UTC**.
- A 1280×720 preview screenshot confirmed `/login` renders.
- The anonymous session check returned 401 as expected; the screenshot does not
  prove signed-in journeys or external SSO.
- No application source changed, so no API restart was needed for this check.

## Boundaries and remaining acceptance

These are synthetic/local regression results, not connected-provider or
production certification. The current invocation does not independently rerun
every historical test, including the separately documented disposable QOR
sandbox and multi-process session-replica checks.

Use the [team acceptance checklist](../team-handoff/remaining-acceptance-2026-11-14.md)
and [editable execution sheet](../team-handoff/remaining-acceptance-2026-11-14.csv).
Their manual cases remain unexecuted unless the team supplies attributable
results; automated checks do not change those statuses.

- Zoho remote stage activation still requires reviewed employer transition
  evidence and authorized dummy-record execution/read-back.
- Greenhouse financial execution remains disabled by default. Authoritative
  custody/review/evidence bindings, explicit configured bootstrap and employer
  sandbox acceptance remain required.
- Real calendar/meeting/Recall lifecycles, mail callbacks, supported-device
  interview audio/recording/recovery, deployed authorization and replica checks
  still require their respective owners.
- External production migrations, deployment and smoke checks were not performed.

No full Noon parity, production capacity, legal/fairness certification or
unattended hiring authority is established by this report.

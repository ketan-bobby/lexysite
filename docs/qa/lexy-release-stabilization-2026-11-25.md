# Lexy release stabilization — 2026-11-25

**Latest full development check:** see
[the November 25 release-check report](release-check-2026-11-25.md).
The new consolidated invocation completed at 21:03:59 UTC with **68/69 checks
passing**. Its only failure was a Google panel browser fixture setup timeout;
the exact scenario passed unchanged on a focused recheck. Earlier runs and
their distinct failures below remain historical evidence, not the current
invocation's failure list.

Scope: the development workspace and synthetic regression checks. No production
database, external employer account configuration, financial offer, or candidate
invitation was changed or sent as part of verification.

## Resolved

| Finding | Correction and verification |
|---|---|
| The managed API workflow failed with `EADDRINUSE` although Preview still answered | Verified the old listener's exact working directory and process ancestry; stopped only the previous API process tree and restarted its existing managed workflow. Current build and security guards passed; the managed API now owns its assigned port. |
| Four erasure tests and one reporting test failed | All five failures traced to the absent QOR migration in the workspace database. Compared the app's database identity with the development SQL connection before applying the existing `0116_qor_interview_requests.sql`, including its private-table access restrictions. All **19 tests across both affected suites passed** afterward. This does not apply the migration to external production. |
| Formatting check failed in six frontend files | Ran the repository formatter only on those six files. The full repository formatting check then passed. No behavior or styling values were changed. |
| Standalone offer-browser workflow stopped after 7 passing scenarios | Its failure was fixture navigation timeout, not an asserted offer-policy violation. The existing serial baseline subsequently completed the same controlled-offer harness: **36/36 passed**, no failures or omitted scenarios. No timeout or assertion was weakened. |
| A new assisted-baseline invocation failed immediately | The exclusive-run guard found the earlier baseline still running. No duplicate gate was started. Preserve the original report and its scoped rechecks; do not reinterpret a lock refusal as either a functional failure or passing evidence. |

The API startup retained its existing Stripe-dormancy warning and recorded
**zero external billing-alert email attempts**. Billing activation, secrets,
allowances, AI providers, prompts and assessment rubrics were not changed.

## Previously reported Lexy problems

These fixes already existed before this stabilization pass. Their local
regressions were checked again; connected-account acceptance is still separate.

| Reported problem | Current local evidence | Remaining acceptance |
|---|---|---|
| Candidate options returned by API but not shown in scheduling | The picker parses both canonical first/last-name fields and historical full-name fields; invalid rows cannot become selectable records. Scheduling/picker regression group passed. | Confirm the actual affected recruiter's authorized response and saved draft in the deployed build. |
| One bad schedule row hides the interview list | Valid rows remain visible; unverified rows get read-only diagnostics and never receive mutation controls or invented revisions. The mixed-list regression passed. | Team checks the original user's returned records and actual rendered list. |
| Candidate Career Engine requests staff agents or impersonation endpoints | Shared shell waits for identity and limits agent polling to authorized staff; impersonation polling is platform-admin-only and discards late results. Permission regressions passed. Anonymous `/api/agents` still returns **401**, as intended. | Sign in with candidate and staff roles on the deployed build; do not loosen API permissions to suppress errors. |
| Outlook panel sharing does not stay updated | Save cancels stale reads before its single mutation; only a valid matching receipt confirms the choice. Lost or contradictory receipts are not retried automatically. Consent regressions passed. | Microsoft account owner and coordinator verify real opt-in, reload, withdrawal and slot-only privacy. No live account was reconfigured here. |
| Missing move-forward control on sourced cards | Source-level regression verifies the footer's “Move to stage” menu, wrapping on narrow cards and deliberate `skipAutomation: true` selection. **3/3 passed.** This is not a new browser interaction result. | Recruiter confirms the stage action on the actual work order and role; no automatic emails or agents should run for manual placement. |

The combined targeted scheduling, list, permission and Outlook-consent group
passed **25/25**. Together with the two corrected suites and pipeline source
checks, this pass has **47 targeted passing tests**, in addition to the
36 controlled-offer browser scenarios completed by the original baseline.

## Still open versus team-owned

- **Full baseline sign-off:** the original run retains its pre-migration
  failures and is not an all-green release certificate. Successful scoped
  correction evidence above does not overwrite it. At this report's snapshot
  it had completed 63 checks and was running `google-staff-calendar-browser`.
  The reported failures were the two pre-migration batches and their derived
  API aggregate. Completed browser groups for meeting notes, controlled offers,
  session handoff, all-session logout, mail holds, Zoho campaigns, Outlook panel
  invitations, Google calendar, Google invitations, Google changes, candidate
  Meet visibility and Google panels had passed. Remaining groups are not counted
  as passing before completion.
- **Final baseline outcome:** the original run finished at **2026-11-25
  02:39:46 UTC**, with **66/69 checks passed**. Its three failing entries are
  the two pre-migration batches and their derived API aggregate; all remaining
  checks, including the remaining browser groups, API build/type-check, lint
  and formatting, passed. The 19-test scoped rerun above verifies the corrected
  suites after migration. Preserve the original failed result rather than
  relabelling it as a clean full rerun.
- **Zoho remote stage changes:** the November 16 implementation already includes
  staff API/UI execution controls and uncertainty handling. Live activation and
  employer-specific transition evidence/read-back still require an authorized
  isolated test. See [controlled stage execution](../engineering/zoho-controlled-stage-execution.md).
- **Greenhouse financial offers:** the local human-owned workspace, controlled
  assembly, history and crash recovery exist. Trusted production bindings,
  explicit bootstrap and authorized employer acceptance remain. No claim of a
  live offer connection is made. See [HR workspace](../engineering/greenhouse-offer-workspace.md).
- **Connected release acceptance:** the native dummy hiring journey; real
  calendar/meeting/Recall lifecycles; AWS mail callbacks; interview speech,
  recording/download and resume on supported devices; session revocation across
  the deployed replicas; employer/privacy checks; and production migration
  verification remain in the [team acceptance checklist](../team-handoff/remaining-acceptance-2026-11-14.csv).
- **QOR:** the development schema is now present; employer credential provisioning
  and a connected partner acceptance cycle remain separate. No credentials were
  provisioned or exposed in this stabilization pass.

## Evidence and reproduction

- `pnpm --filter @workspace/api-server run test:candidate-erasure-sandbox`
- `pnpm --filter @workspace/api-server exec node --import ../../scripts/test-egress-guard.mjs --import tsx --test --experimental-test-module-mocks --test-concurrency=1 --test-force-exit src/routes/synthetic-fixture-reporting.integration.test.ts`
- Frontend logic files: `schedule-applications.test.ts`,
  `coordinator-schedule-overview.test.ts`, `schedule-edit.test.ts`,
  `shell-permissions.test.ts`, `outlook-panel-consent.test.ts` and
  `pipeline-card-actions.test.ts`, run with the workspace's `tsx` loader.
- `pnpm run format:check`
- Managed API startup rebuilt the server and ran its type-check and security guards.
- Preview `/api/healthz`: healthy database response after the managed restart.

The original run's temporary report is
`/tmp/lexy-assisted-baseline-H9KenZ/summary.json`. Temporary files are not durable
handoff artifacts. The summary above distinguishes corrected failures from
the unchanged original execution result.

## Follow-on development work — 2026-11-25, 16:00 UTC

- The managed frontend recovered and owns port 24601; Preview `/login` returned
  HTTP 200 and a screenshot confirmed the sign-in page renders. No speculative
  port or routing change was made. Paused restored standalone type-check, lint,
  formatting and offer-browser workflows to avoid competing with the existing
  full baseline. Interrupted standalone runs are not counted as passes.
- Added `configuredGreenhouseOfferWorkspace` and
  `createGreenhouseControlledOffersRouter` as explicit server-only composition
  entry points. Complete authority readers, workflow evidence and transport
  are required. Construction performs no credential reads, provider calls or
  sends; the default application router remains unavailable for live financial
  writes. Real authoritative services and explicit replacement of the default
  mounted router are still required, not just credentials or a feature flag.
- **28 targeted tests passed**: three composition tests, a real mounted-handler
  anonymous-denial test covering default/two configured instances and both
  financial methods, and 24 existing controlled-assembly regressions.
  Synthetic service containers do not establish authenticated tenant isolation
  or remote employer acceptance.
- Registered the new tests in future assisted-baseline runs. The already-running
  restored run loaded its file list before this registration; it is not used as
  proof that these new tests ran.
- API type-check, build and security guards passed during one managed restart.
  The preview API health check returned a healthy database response. Startup
  billing warnings remained internal, with zero external alert email attempts.
- **New unresolved development release blocker:** the restored full run's
  `recent-database-schema` phase reported a missing erasure write-barrier trigger
  on `qor_interview_requests`. The table is present; this is different from the
  earlier missing-table failure. Do not mark the new run green. A correction must
  preserve the exact hash-only erasure scrub and prevent later rehydration;
  blindly attaching the generic old-candidate barrier can obstruct that scrub.
  No unreviewed database-security change was applied in this follow-on pass.

## QOR erasure safeguard resolved — 2026-11-25, 16:38 UTC

- Added numbered migration `0117_qor_erasure_write_barrier.sql`, after `0116`.
  It installs the missing QOR trigger and updates the shared barrier with a
  QOR-only exception for the exact terminal scrub. The supplemental reviewed
  barrier definition is synchronized; the sandbox asserts their definitions
  agree so later supplemental reapplication cannot silently restore the old rule.
- The scrub retains only request/employer identity, the three retry hashes,
  `erased_at` and zero `report_version`. All other fields must be NULL.
  Replay identity cannot change, partial scrubs are rejected, and erased rows
  allow only a true no-op. Other tables keep their existing barrier behavior.
- Applied `0117` only to the independently verified development database,
  guarded by database name and OID. No production connection, real candidate,
  invitation send or external provider call was used.
- **12 isolated QOR sandbox tests passed**, with two fake employers in a
  disposable socket-only PostgreSQL cluster. They exercise the real erasure
  functions, apply the migration twice, scrub after subject marking/tombstoning,
  reject field restoration and identity mutation, retain retry fences, reject
  late writes after hard deletion and reject a writer actually waiting on an
  erasure lock. Cross-employer polling remains isolated. The command is
  `pnpm --filter @workspace/api-server run test:qor-sandbox`.
- **20 existing erasure/account/cleanup regression tests passed** against
  synthetic development fixtures with external traffic guarded.
- **15 schema-checker and fixture-generator tests passed**; targeted ESLint,
  formatting and `git diff --check` passed.
- **238/238 current read-only development schema checks passed**, including
  `trigger:qor_interview_requests`. The preview API health check returned
  `status: ok`, with the database healthy.
- The restored full baseline's original report remains **68/69**, with only
  `recent-database-schema` failing before this correction. Its corrected phase
  passed independently; no new full baseline or browser acceptance run was
  claimed. Test and security-DDL changes do not require an API process restart.
- The local migration-order guide and QOR setup guide now include `0116` followed
  by `0117`. The team must separately apply and verify `0117` in external
  production before claiming that environment has this safeguard.

## Greenhouse native-authority boundary tightened — 2026-11-25, 17:26 UTC

- The real financial workspace now checks tenant/job/workflow identity before
  reading private history. Stale workflow evidence, withdrawn packet approval,
  a non-Hire decision or unavailable designated staff stop external evidence
  loading. An earlier successful read does not bypass a later revocation.
- Explicitly read-only internal callers cannot save, prepare, approve, submit
  or journal recovery. This repeats the HTTP edit restriction at the service
  boundary; it does not expand anyone's HR role.
- **56 targeted tests passed**, including 28 new native-workspace boundary
  checks (parent/subtest count), existing startup composition/anonymous denial,
  and the 24 controlled-assembly regressions. Native context and journal
  readers in the new tests are mocked with synthetic data. These are not
  authenticated database/HTTP isolation or live-provider acceptance results.
- Registered the authority regression in future assisted-baseline runs. No new
  full baseline or browser acceptance pass was run or claimed.
- Targeted ESLint, formatting and diff checks passed. One managed development
  API restart passed TypeScript, build and existing security guards. Readiness
  returned healthy with a successful database check, and the login screenshot
  rendered. The sign-in screenshot is not signed-in financial-workspace proof.
- No migration, credential changes, live financial requests or production
  changes were made. Isolated tests made no live mail requests; the ordinary
  development restart retained its existing internal billing warning with zero
  external alert email attempts.
- **Still not activated:** employer-specific custody and independent review
  readers, explicit configured bootstrap installation and authorized Greenhouse
  employer acceptance remain required. The default workspace remains
  unavailable for financial execution; BUILD-02 is not marked Passed.

# Lexy documentation and IT acceptance pack

## Current engineering status — December 4

Read [the current integrated release report](../qa/integrated-release-verification-2026-12-04.md)
for the four release gates, completed checks, scoped corrections and the one
blocked scheduling database check. The team pack below remains the human
acceptance starting point; automated checks are not production approval.

For current package-security status, read
[the dependency security closure report](../qa/dependency-security-closure-2026-12-04.md).
The fresh dependency audit reports **zero critical, high, moderate or low
findings**. It includes 132 passing focused tests, tool/build checks and the
remaining IT acceptance boundaries. This is not production approval.

The subsequent [compatible build-tool patch](../qa/build-tool-security-patch-2026-12-04.md)
reduced dependency matches from **144 to 43**, with runtime dependency versions
unchanged during that first batch.

The [compatible production-dependency patch](../qa/compatible-dependency-security-patch-2026-12-04.md)
closed **all six targeted high findings**, reducing matches from **43 to 25**.

The [Microsoft SDK security upgrade](../qa/microsoft-sdk-security-upgrade-2026-12-04.md)
then reduced the historical count to 24; the closure report above clears those
remaining findings. The Microsoft report's **real sign-in/Graph consent
acceptance checklist for IT still applies**.

## Current team test pack — Core Lexy + QOR

The release-focused pack is generated with:

```sh
python3 docs/team-handoff/build-release-test-pack.py
node docs/team-handoff/render-release-test-pack.mjs
```

Outputs are under `generated-artifacts/lexy-release-test-pack/`: an editable
Excel tracker, portable CSV, searchable self-contained HTML, printable PDF,
synthetic QOR request and source manifest. The workbook includes **279 unexecuted
cases**: 128 core, 55 engineering-assurance and 96 optional/conditional cases.
Start with the 20-case First Pass, then assign applicable deeper coverage.
These are test scenarios, not new project tasks.

This pack takes precedence over the older generated manual test library for
release scope, tenant-admin work-order self-approval, QOR operations and
candidate opportunity publication expectations. It does not supersede valid
historical evidence or claim to have rerun application tests. Select the actual
build and environment before execution. No credentials or candidate data are
included; provider contact must use a sink or separately approved sandbox.

The dated reports below remain historical evidence, not current run status.

**Historical development release check — November 25:** read
[the release-check report](../qa/release-check-2026-11-25.md).
The consolidated invocation passed **68/69 checks**; its only failure was a
Google panel fixture setup timeout. That exact scenario passed unchanged on a
focused rerun. The original run remains failed, not relabelled 69/69. API and
frontend tests, types, build/security guards, lint and formatting passed.
This is evidence for controlled team acceptance, not production approval.

**Historical acceptance archive:** see
[the remaining team acceptance checklist](remaining-acceptance-2026-11-14.md)
and its [editable execution sheet](remaining-acceptance-2026-11-14.csv).
At that date they separated 18 unexecuted team checks from two unfinished
implementation items; they are not the current release workload.
Use [the consolidated development report](../qa/consolidated-development-acceptance-2026-11-14.md)
for the dated broader run status, not proof of live acceptance.

**November 14 addendum:** read
[independent ATS and scheduling checks](../qa/independent-ats-checks-2026-11-14.md)
for the current fixes, focused results and exact remaining boundaries. Share it
alongside the older ZIP; that ZIP's source manifest does not cover later edits.

**Latest authentication increment:** read `All-Device-Signout-Verification.md`.
Staff and candidate settings support password-confirmed **Sign out all devices**
with atomic private auditing; ordinary logout remains session-specific.
Deploy migrations **0113 → 0114 → 0115** before coordinated API replacement.
Only development was changed. SSO-only accounts require a future fresh-auth flow;
they do not receive a password-confirmation bypass.

**Earlier authentication increment:** read `Credential-Session-Replica-Verification.md`
first. Password changes now invalidate prior account sessions while logout stays
session-specific. Real cross-process/restart, staff and candidate reset checks
passed. External deployment requires migrations **0113 and 0114** and a coordinated
API cutover; only development was changed here.

Earlier increment: `Session-Handoff-Contention-Closeout.md` in the ZIP.
Session-specific server revocation, human-reported manual offer handoff and
bounded local campaign contention are implemented/tested. Migration **0113** is
required in the identity/control database before external deployment; it was
applied only in development here. This supersedes older cookie-only logout
statements. Live provider/team acceptance remains pending.

Included backend addendum:
[weekly recap recovery](../engineering/weekly-digest-recap-recovery.md).
The refreshed pack includes this recovery change and metadata-only Mail Holds
review. Source-Version.json identifies the exact allowlisted source content.

Automated verification addendum:
[repeatable Mail Holds browser and real-cookie checks](../qa/mail-holds-automated-verification-2026-11-10.md).
The pack includes this report as `Mail-Holds-Automated-Verification.md`.
Five browser scenarios and nine native-session denial scenarios passed. Those
historical native checks predated server-side revocation. The later authentication
increments above supersede their cookie-only logout boundary.

Snapshot: **2026-11-10**. Internal, development-first handoff. This is documentation,
not production approval or a claim that every provider integration has been live-tested.

## Share with the IT team

Start with [the current code handover](code-handover.md): implemented capabilities,
remaining boundaries and links to the current acceptance checklist. The broader
recorded verification is [the November 14 report](../qa/consolidated-development-acceptance-2026-11-14.md),
with subsequent [campaign process checks](../qa/campaign-process-recovery-2026-11-14.md).
The [November 10 closeout](../qa/code-handover-closeout-2026-11-10.md) and generated
pack below are historical snapshots, not verification of later source changes.

The generated download pack is under
`generated-artifacts/lexy-it-handoff-2026-11-05/`:

- **Lexy-System-Documentation.pdf** — product, architecture, roles, workflows,
  integrations, privacy, configuration, operations, evidence and remaining gaps.
- **Lexy-Code-Handover.pdf** — current scope/boundaries and one ordered team run.
- **Lexy-IT-Test-Plan.pdf** — execution instructions and numbered test cases.
- **Lexy-IT-Test-Cases.xlsx** — editable cases, smoke selection, coverage,
  dependencies, defect log, execution summary and sign-off.
- **Lexy-System-Documentation.html** — self-contained, searchable documentation.
- **Lexy-IT-Handoff.zip** — all outputs, editable Markdown/CSV and technical inventories.
- **Source-Version.json** — base revision plus per-file and combined
  code/config/schema digests, including uncommitted content. No secrets or data.

## Editable sources and regeneration

- `system-documentation.md`: primary handbook.
- `test-cases.py`: curated manual acceptance cases and their requirements.
- `build-pack.py`: produces the workbook and printable documents without touching
  the application, database, secrets, provider accounts or production.
- `render-pack.mjs`: local HTML-to-PDF renderer using the existing Puppeteer package.

Run:

```sh
python docs/team-handoff/build-pack.py
node docs/team-handoff/render-pack.mjs
```

Generated binaries are deliberately excluded from Git/deployments. The Library
cards in the delivery message provide the shareable downloads.

## Start here

1. Read sections 1–5 and the evidence/remaining-gaps sections of the handbook.
2. Assign the sandbox owner, independent job approver, recruiter, meeting host,
   candidate tester, security reviewer and release owner.
3. Fill **Run Setup** in the workbook and keep all execution results **Not Run**
   until the team actually executes them.
4. Run the **Smoke** selection, then the **E2E** cases, then the remaining
   module and negative tests.
5. Never send to real candidates, dispatch a meeting assistant, modify an external
   ATS or run a destructive erasure/load test without the stated approval.
6. Record **Blocked** for missing setup, not **Pass**. A source-review or mocked
   regression is not human acceptance or live provider evidence.

## Important evidence correction

The November 10 combined run completed **58/60 checks**: one missing-subject
regression failed plus its derived API aggregate. The bug was fixed and all
**27 tests in that workflow group passed on rerun**; **43 mail tests** and
**34 runner/planner tests** also passed. The wider run passed **283 frontend
tests, ten browser groups**, schema/type/build/security/lint/format checks.
Its original report is retained, not relabelled 60/60. This is consolidated
development evidence, not a fresh all-green monolithic invocation.
See `docs/qa/code-handover-closeout-2026-11-10.md`.

The refreshed workbook has **252 unique cases across 25 groups**. Every manual
execution result remains **Not Run**. Building this pack does not execute tests,
contact providers or certify production. Its historical output-directory name is
retained for stable download paths; the documents and evidence show the update.

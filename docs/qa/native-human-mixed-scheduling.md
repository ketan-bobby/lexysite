# Native human/mixed scheduling verification

Verified 2026-11-26 against the development app after backend cleanup.

## Result and acceptance boundary

**PASS: the existing native human scheduling lifecycle and the human scheduling
leg on an `ai_then_human` work order.** This is **not full human/mixed interview
or six-stage pilot acceptance**. The mixed AI-to-human transition was not run.
No new interview product, model/provider configuration, prompts, approval rules,
or consent rules were introduced or changed.

## Isolation and safety

- Fresh, disposable agency, child employer, and unrelated candidate-portal
  tenants; new active recruiter, administrator, interviewer and candidate users.
- Unique synthetic work orders only. No historical Linx work orders or candidates.
- Database fingerprint matched the explicitly selected development instance
  before creating fixture records. Cleanup is bound to that journal and instance.
- Candidate and staff email addresses used the reserved `example.invalid` domain.
  No email/invitation endpoints or provider controls were invoked.
- Pipelines had `autoRun: false`; no AI interview sessions or live provider
  requests were created by the acceptance fixture.
- Existing PostgreSQL tests ran with an outbound integration guard and private
  schemas. The browser used separate staff/candidate contexts, restricted API
  writes and blocked third-party hosts.
- Synthetic rows and the private authentication journal were removed after
  verification. No credentials are included in this report.

## Evidence

| Check | Result |
| --- | --- |
| Existing PostgreSQL/HTTP candidate-scheduling suite | 123 passed, 0 skipped, 0 failed |
| Coordinator access + candidate-confirmation route tests | 29 passed, 0 skipped, 0 failed |
| Mounted API native mixed-path lifecycle | Passed |
| Focused authenticated human-scheduling browser journey | Passed |
| Final PostgreSQL state | Both native schedule rows cancelled |
| Candidate confirmation events | Two, one per synthetic schedule |
| API server and frontend typechecks | Passed |
| Acceptance fixture's dedicated TypeScript check | Passed |

### Mounted API checks

Created the mixed work order's technical human appointment with an assigned
interviewer and private staff notes:

1. Anonymous creation returned 401; candidate creation 403.
2. Unassigned recruiter creation returned 404; approved assignment did not
   authorize scheduling on the draft work order (403).
3. Assigned recruiter created a pending appointment. Replaying the exact save
   request recovered the same appointment instead of creating a duplicate.
4. Assigned interviewer could list it; the unassigned recruiter could not.
5. Owning candidate saw the proposal across the agency/employer boundary
   without private staff notes. An unrelated candidate saw no proposal and
   received 404 attempting confirmation.
6. Owning candidate confirmed; a fresh staff read showed `confirmed`.
7. Staff changed the time and returned the proposal to `pending`.
   The old candidate revision and stale staff edit both returned 409.
8. Staff cancelled. A fresh staff read showed `cancelled`; candidate fresh reads
   excluded it.

### One authenticated browser journey

Browsers used UTC, with distinct candidate and recruiter sessions.

1. Recruiter opened `/coordinator` and used **Schedule Interview** to create
   a technical human appointment for **2035-11-03 13:00 UTC, 60 minutes**.
   Saved interviewer display name, location and private notes.
2. Success notice explicitly said no Outlook hold or candidate invitation
   was created. Reload showed the pending appointment.
3. Candidate opened `/portal/interviews`, selected the original offered time,
   and used **Confirm this time**. Reload retained **Time confirmed in Lexy**;
   private staff notes were absent.
4. Staff reload reflected confirmation. **Reschedule in Lexy** saved
   **2035-11-04 14:30 UTC, 45 minutes**, retained notes, and persisted
   `rescheduled` across reload.
5. Candidate reload showed the new time/duration without falsely claiming
   confirmation. No reconfirmation action was available.
6. Staff used **Cancel in Lexy**. Reload retained the cancelled status.
   Candidate reload showed **No upcoming interviews scheduled**.
7. Independent database checks confirmed both appointments' final saved state,
   the human reschedule's exact instant/duration, and two confirmation events.

Browser evidence was captured for creation, pending state, candidate
confirmation/reload, rescheduling, candidate reschedule visibility, cancellation,
and the candidate's final empty state.

## Still pending — do not count as accepted coordination

- **Rescheduled-time acceptance:** the staff reschedule UI saves `rescheduled`,
  while candidate confirmation and offered-time controls currently require
  `pending`. The changed time is visible but cannot be reconfirmed through that
  candidate UI. The API test's explicit return to `pending` does not prove a
  complete UI re-proposal workflow. Existing gates were not bypassed.
- **Browser calendar-status authentication:** confirmed native appointments
  produced browser 401s on candidate Zoom/Google Meet reads and staff panel
  reads. A separate authenticated HTTP check with the same fixture identities
  returned 200/unavailable for candidate links, 200/no reservation for Outlook
  panel, and 409/panel changed for Google panel after cancellation. This points
  to a browser request/authentication difference, not proof of missing provider
  permission. The candidate saw a Zoom-check warning despite no Zoom link being
  provisioned. Provider authorization, booking and invitations remain untested.
- **Mixed-stage coordination:** no AI assessment, AI completion handoff, live
  human attendance, feedback approval or final hiring decision was executed.
- **External coordination:** no delivered invitations, real candidate contact,
  calendar reservations, provider rescheduling/cancellation or meeting
  attendance is claimed.

## Reproduce

Run from the repository root, using only a verified development database.
Obtain the fingerprint with the exact SQL formula in the fixture through the
explicit development database handle; do not copy an old fingerprint.

```sh
pnpm --filter @workspace/api-server run test:candidate-time-postgres
# Requires TEST_DEVELOPMENT_DATABASE_FINGERPRINT in this shell.

cd artifacts/api-server
pnpm exec tsx scripts/native-scheduling-acceptance.ts prepare
pnpm exec tsx scripts/native-scheduling-acceptance.ts http
# Run the single browser journey above using the private generated journal.
pnpm exec tsx scripts/native-scheduling-acceptance.ts final
pnpm exec tsx scripts/native-scheduling-acceptance.ts cleanup
pnpm exec tsc -p tsconfig.native-scheduling.json --noEmit
```

The API/web managed workflows must be running for HTTP/browser phases.
Authentication stays in `generated-artifacts/native-scheduling-private.json`
(gitignored and excluded from deployment). Do not print, commit or share it.
Run cleanup even after a failed phase; inspect a partial run before retrying.
The fixed 2035 fixture dates must still be in the future when rerunning.

The frontend initially reported stale generated-library declarations. Rebuilding
shared TypeScript libraries resolved those errors; the subsequent frontend
typecheck passed without changing product code.

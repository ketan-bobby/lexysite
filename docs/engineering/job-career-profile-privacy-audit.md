# Job creation career-profile privacy audit

## Scope and finding

Audited the career-profile exception associated with job creation, including its
current alert fan-out, ICP delegation and generator. No employer-scoring privacy
violation was demonstrated in this path. No runtime fix, scoring change, prompt
change, migration or historical score repair is justified by this exception.

The current read is **not in `POST /jobs`**. It resides in
`fanOutRoleOpenAlerts` in `artifacts/api-server/src/routes/jobs.ts`.
The Class-B baseline already identifies that function as a controlled private
subscription lookup. Baseline membership alone was not treated as evidence.

## Field-to-sink trace

| Source | Selected here? | Destination / influence |
| --- | --- | --- |
| `candidateId` | Yes, alert fan-out only | Address a candidate-owned notification callback; not staff response or ICP input |
| `targetCompanies` | Yes, alert fan-out only | Compare company names to decide which candidate receives a private alert |
| `baselineConversation`, `baselineInterviewCompleted` | No | None |
| `recordingUrl`, `recordingDurationSec`, `recordingStatus` | No | None |
| `interviewLanguage`, `transcriptEnglish`, `transcriptNative`, `analysisEnglish`, `analysisNative` | No | None |
| `aiSummary`, `strengthAreas`, `growthAreas`, `careerPaths` | No | None |
| `profileCompleteness`, `interviewQualityScore` | No | None; not ranking modifiers |
| `resumeParsedProfile`, `resumeSignals` | No | None |
| Remaining career facts, salary, goals, industry/role/work-style preferences, motivations and timestamps | No | None |
| Preparation and learning records in separate tables | No | No reads from those tables in this path |

`POST /jobs` authenticates staff and resolves the job tenant, inserts job facts,
updates the recruiter roster and returns `jobWithCount(job)`. That response is
job metadata, counts and staff names/creator role, not candidate profile data.
The automatic ICP call sends only `jobId`, `title`, `description`, `department`
and `location`. The orchestrator's `_runICP` delegates only `jobId` and optional
staff notes. `lib/icp-generator.ts` reloads the job, builds the existing prompt
from job facts/staff notes, and reads/writes the job's ICP. Its only source tables
are jobs and ICP. This audit did not invoke the model.

The alert branch reloads the current job and rejects internal/unpublished or
confidential jobs before reading subscriptions. Only explicit publication or an
eligible published-role edit invokes it. Cross-owner subscriptions are necessary
to notify their owners; that is not authorization for employers to see them.
`recordRoleOpenAtTarget` in `lib/market-event-emitter.ts` independently rechecks
current publication, confidentiality, candidate identity, subscription and quiet
contact settings via `loadRoleAlertContext` in `lib/role-alert-policy.ts`.
Its outputs are a candidate-private `role_open_at_target` activity and, when
permitted, a candidate email. It writes neither applications nor
candidate-job intelligence and invokes no scoring agent.

## Comparison with the approved boundary

Baseline, coaching, preparation and learning evidence must remain private even
as derived scores or positive summaries. An employer's tenant access does not
authorize that evidence. This path does not select or forward it. Candidate
company interest is a private subscription, not a hiring signal or permission
to disclose an internal employer role.

Separately approved employer introductions are not read or created here.
Job-specific assessment sessions/results are also not read or created here.
The absence of both is intentional: ICP generation defines job criteria, not a
candidate assessment. This is a bounded finding, not a platform-wide proof that
all historical scoring, denormalized candidate facts or reporting is safe.

## Synthetic evidence and reproducibility

Run from the workspace root:

```sh
pnpm --filter @workspace/api-server exec node --import ../../scripts/test-egress-guard.mjs --import tsx --test src/routes/job-career-privacy-isolated.test.ts src/lib/approved-shortlist-presentation.test.ts
pnpm --filter @workspace/api-server run check:classb-read
```

The new isolated suite executes the current job-create handler, alert function
and ICP method using in-memory substitutes. It fails on unapproved profile
columns, unexpected reads/writes, background failures or new dynamic imports.
It proves private sentinels and changed baseline metrics do not alter ICP
inputs/alerts; legitimate job changes do alter ICP inputs; subscriptions do alter
private alert recipients; malformed subscriptions, unpublished/confidential
roles and candidate callers retain their negative controls.

Existing `job-create-development-privacy.test.ts` and `role-alert-safety.test.ts`
provide database-backed coverage of publication, contact suppression and
delivery deduplication. They were inspected, not executed for this audit; no
database or provider access was needed. The separately approved presentation
suite retains positive approved-introduction and negative historical/private,
withdrawal and wrong-candidate controls.

Verification completed: all eight isolated/presentation tests passed;
`check:classb-read` passed (154 reads); shared-library declaration rebuild and
API-server typecheck passed; `git diff --check` passed. The initial API typecheck
reported stale shared declarations; rebuilding the existing libraries resolved
those errors without source changes. The new suite is registered in
`scripts/check-assisted-baseline.mjs`. The full database-backed assisted suite
was not run. No running application restart was needed for these test,
audit-document and guard-evidence-only changes.

Completion validation also identified an existing mismatch in the combined
assisted runner: compliance acceptance requires its disposable database wrapper
but was listed as a direct API batch. It now runs as a separate required
`test:compliance-analytics` step, not a direct batch. Eighteen database-free
runner regressions passed, including dispatch through that wrapper, retention
of the isolated job-career suite, and failure propagation when the compliance
step fails. These tests substitute child results; they do not claim the full
assisted suite or the compliance database acceptance was executed here.

# Approved follow-up acceptance

## Scope and safety

This verifies the existing separately approved workflow check-ins, not a new
outreach system and not the initial Interested-before-invitation gate.
Commercial and sourcing access, models, prompts, providers, invitation tokens,
historical uncertain claims and real recipients were not changed.

The API harness uses the existing isolated HTTP application assembly and a
random private PostgreSQL schema, with no public-table fallback. It imports
neither the production bootstrap nor its schedulers. The existing egress
preload denies external HTTP and unapproved loopback targets; even a caught
outbound attempt fails the test process. Email delivery is a fictional adapter.
Fixture data and the schema are removed on normal completion.

## Findings and fixes

The previous follow-up gate checked negative first-touch replies only. It now
holds a check-in after **any** recorded reply, including positive interest,
an unclassified reply timestamp, and do-not-contact sentiment. Campaign
enrollment replies, stored inbound campaign replies and stopped enrollments are
also checked, including sourced-to-canonical candidate resolution. Both message
and campaign lookups retain explicit tenant, job and candidate predicates.

These holds do not revoke or reinterpret an Interested reply's separate
invitation authority. They prevent another check-in from treating a responding
candidate as silent. An already claimed external effect can still finish:
there is no promise to recall email accepted before a reply or stop is observed.

The recruiter component now hides cached follow-ups after a failed read and
retains a mutation's request key when retrying the same uncertain request.
The permanent server-side natural send claim remains the duplicate-send fence.

Review of `routes/outreach.ts` confirmed that staff reply recording persists
`status`, `repliedAt` and `replySentiment`, and DNC recording sets the canonical
candidate's contact block. Its legacy `/messages/:id/send-followup` endpoint
only records a legacy marker; it is not a transport or evidence that a separately
approved check-in was delivered. This task did not add a delivery mechanism to
that legacy endpoint.

## API evidence

Run:

```sh
pnpm --filter @workspace/api-server run test:workflow-followups
```

Eight tests passed with external HTTP denied. The focused command includes the
four original follow-up tests and four additional acceptance groups:

| Boundary | Verified result |
| --- | --- |
| Exact approval | Stored recipient, subject, body, schedule, journey and revision reach the fake adapter unchanged; approval/send cannot smuggle replacement text or time. |
| Draft and approval lifecycle | Explicit unknown-cost acknowledgement, role checks, saved reload reads, edit invalidation, stale-version rejection, cancellation and idempotent draft replay. |
| Reply handling | Real staff HTTP positive/negative reply recording blocks manual dispatch and scheduler dispatch; unclassified timestamps and sourced-candidate DNC sentiment also hold. |
| Opt-out | Real staff HTTP DNC recording sets the canonical contact block; subsequent reads are private/not-found, and manual/scheduled sends make no adapter calls. |
| Campaign contact | Stored replies hold even before enrollment classification completes; replied and stopped enrollment receipts also hold. |
| Suppression | Erasure, DNC, messaging disabled, paused/cancelled workflows, changed revision/recipient, revoked controlled-inbox authority, identity loss and unresolved original actions prevent transport. |
| Ownership | Candidate/anonymous/foreign staff cannot read or mutate the check-in; substituted job/tenant scope fails; unassigned recruiter cannot read; removed hiring-manager approval ownership and suspended approvers prevent sending. |
| Scope-positive controls | Unrelated candidate/job/tenant replies and foreign sourced aliases do not block a legitimate approved send. |
| Schedule | Future schedules do not send; due scheduler dispatch runs once; expired approvals and changed journeys cannot send. |
| Acceptance uncertainty | Concurrent calls yield one send; thrown/unsuccessful/simulated/suppressed results remain unknown; a lost outcome write after fictional provider acceptance remains claimed. |
| Replay | Same-message retries, changed request keys, another actor, draft edits, cancellation and scheduler ticks cannot release an unknown/claimed send. Usage stays workflow-attributed. |

The reply HTTP fixture temporarily removes and restores its own application
association while recording the reply. This deliberately excludes downstream
stage/governance transitions, which call a schema-qualified ownership function
outside the private fixture. It verifies real reply/DNC persistence and contact
suppression, **not** stage advancement or initial invitation ordering.

## Recruiter browser evidence

Run:

```sh
pnpm --filter @workspace/lexy run test:workflow-followups-browser
```

One focused isolated component pass completed all eight journey steps:

- Empty state and exact recipient.
- Draft save returning a synthetic 503, followed by a retry with the identical
  request key and body; exact saved multiline text and schedule.
- Explicit checkbox acknowledgement before approval; exact version/revision
  input with no replacement content; approved state after reload, with future
  send disabled.
- Edit returning to an unapproved draft, with acknowledgement reset after reload.
- Due fake send displaying provider acceptance **without** claiming inbox
  confirmation, preserved after reload.
- Reply-held state retaining the approved snapshot but disabling send, approval,
  editing and new drafts, including held legacy-message preparation.
- Unknown/claimed states showing uncertainty and no edit/cancel/approve/send
  controls.
- A 403 read hiding previously cached recipient, message and actions; a fresh
  successful read restoring the list.

The runner reported zero external/unexpected API attempts, interception
violations and browser errors. Screenshots and `report.json` are generated under
`generated-artifacts/workflow-followups-browser/` (excluded from Git/deployment).
The runner uses a private temporary Vite cache, no API proxy, a denied backend
API middleware and browser interception installed before navigation.

The pass checks the actual React component and generated request hooks against
a synthetic in-process API that persists across page reloads. Browser interception
does not replace the real HTTP authorization and database checks above, nor
does it prove a signed-in full-app session or live inbox delivery. Browser time
zone was UTC, periodic polling was not timed, and unknown/claimed results were
rendered snapshots rather than a real process crash. Cancellation of an unclaimed
approved message remains intentionally available while contact is held; it does
not authorize another send.

After the pass, the read-error copy was corrected to describe reload/refresh,
not mutation-key reuse. No second browser pass was needed for that text-only fix.

## Engineering checks

- API typecheck, build and all build-time access/privacy/rubric guards passed
  during the final managed restart.
- Frontend typecheck, changed-file ESLint, Prettier and `git diff --check` passed.
- Both managed services restarted and served successfully; the app's public
  sign-in page rendered in the final preview check.
- No live follow-up approval or email delivery was performed.

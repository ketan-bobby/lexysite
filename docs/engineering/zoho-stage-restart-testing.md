# Controlled Zoho execution: isolated restart regression

## Purpose and safety boundary

The restart suite reconstructs the connected stage-execution assembly in fresh
worker processes. It uses a newly initialized PostgreSQL cluster with a private
Unix socket, no TCP listener, and default durable writes enabled. Before importing
the assembly, each worker verifies the exact database directory, PostgreSQL system
identifier, and a random ownership marker.

The application database, production servers and real Zoho accounts are not used.
Workers receive an allowlisted environment with synthetic SDK initialization
values, never inherited provider credentials. The HTTP egress guard permits only
servers owned by the test process. No candidates are contacted.

## What is real and what is simulated

Real application modules:

- Staff-facing stage-execution HTTP router, strict command validation, generated
  response validation and `no-store` responses.
- Dispatch service and the prepare → approve → execute separation.
- Employer rule journal and independent-review checks.
- Execution journal, immutable local/execution purpose and committed claim.
- SQL stage-authority barrier, including current staff, connection custody,
  candidate privacy, exact application binding, mapping and source rows.
- OAuth connection adapter, application-response parsing, stage HTTP payload
  adapter, provider acceptance/read-back and read-only recovery.

Simulated boundaries:

- Login identity is supplied by a fixture; this is not a session-authentication
  regression or a test of deployed server bootstrap.
- Canonical interview/note source assembly is replaced by a persisted fixture
  source and transaction fence. Separate source-race tests retain coverage of
  the real canonical note-source checker.
- OAuth refresh/organization responses and upstream application responses are
  synthetic. The independent provider-effect row represents a committed external
  side effect, not a Zoho transaction or a real remote stage change.
- Source tables have the minimal shape needed by the actual SQL stage barrier.
  This does not validate the complete production migration/trigger set, complete
  request-role policy catalogue or production load capacity. The specific
  restricted-role controls below are exercised separately.

## New scenarios

Every command below runs in a new worker with a new service graph and ephemeral
HTTP listener. Only committed database state survives:

1. Kill before claim: the approval remains; a deliberate execution with the same
   command can complete one simulated effect.
2. Kill after committed claim but before provider invocation: restart/replay
   never sends; recovery observes the original status and retains the hold.
3. Kill after the simulated provider effect but before acknowledgement:
   restart/replay never sends; read-only recovery observes the target without
   claiming attributable delivery or releasing the hold.
4. Kill after saved provider acceptance: restart/replay remains local and
   read-only recovery retains the hold.
5. Immediately stop/restart PostgreSQL after a killed worker's provider effect:
   the claim, duplicate protection and immutable local-only approval boundary
   survive database crash recovery.
6. Disabled execution in a fresh assembly rejects before OAuth/provider access.
7. Expired evidence in a fresh assembly rejects before OAuth/provider access.
8. Revoking the independent reviewer's staff authority persists across workers
   and blocks execution.
9. Changing the persisted source revision blocks execution by a fresh worker.

The existing seven ledger/source-race scenarios remain in the same suite.

## Revocation and waiting-writer proof

The authority scenario now runs independent PostgreSQL sessions through the
**real combined note-source and stage fence**, not just callback-order mocks.
It uses `pg_blocking_pids` to prove the expected lock dependency rather than
assuming a delay means a statement is blocked.

The matrix covers:

- Candidate DNC and pool changes, canonical erasure, canonical tombstones
  without candidate tuple changes, and ATS-alias tombstones. Tombstone writers
  acquire the candidate lock, matching the erasure protocol.
- Suspension, demotion and account erasure of both the acting administrator and
  connection owner; missing owner; revoked employer approval; changed connection
  revision/configuration; and replaced refresh-grant custody at an unchanged
  revision.
- Campaign/mapping changes, recipient application/candidate/job rebinding, job
  tenant and plan-job changes, interview answers, assessment content, plan
  questions, job context, and a new recipient-serialized human review.

Results and assertions:

| Layer | Cases | Ordering checks |
| --- | ---: | ---: |
| SQL stage barrier | 23 | 46 |
| Combined canonical source + stage fence | 28 | 84 |
| Committed ledger + uncertain provider + actual request-service recovery | 23 | 23 scenarios |

For each combined-fence mutation, a change already committed before acquisition
rejects without invoking the protected provider callback. A revoker holding the
lock first makes the fence wait, then its commit rejects the stale operation.
Conversely, a paused provider callback holding the fence blocks the writer until
the operation completes; the next operation rejects the committed revocation.
Unchanged positive controls ensure denial is not merely a broken fixture.

The uncertainty scenarios commit a synthetic provider effect on an independent
connection, pause the provider, and observe a waiting revocation writer. They
rotate among a lost acknowledgement, an uncertain response, and accepted work
with an unreadable final observation. The real ledger retains an unresolved
attempt; neither exact replay nor a new execution command resends. Recovery
through `zohoStageRequests.act` cannot read upstream after revocation. After
restoring authority **without deleting receipts**, recovery may save only
`observed_target`, never `verified` or `not_sent`; the effect count remains one.

The request-role probe creates `lexy_app` with `NOSUPERUSER NOBYPASSRLS` only in
the disposable cluster. It applies the checked-in migrations' relevant private
Zoho RLS/ACL restrictions, checks SELECT and UPDATE denial on five private tables,
and exercises the SQL and combined fences under that actual role. It also applies
the checked-in candidate tenant-isolation policy with visible-own-tenant and
hidden-foreign-tenant controls. A missing grant must raise `42501`, not masquerade
as an empty RLS result.

The expected architecture is **denial** of direct request-role Zoho access:
Zoho services use a privileged database handle behind explicit authority checks.
A positive service-fence control passes under that privileged handle, and
candidate erasure still blocks it. No private grants are added to make a restricted
fence pass, and no shared roles or privileges are changed.

Each session has statement/lock deadlines; lock-dependency polling has a
four-second deadline, and the authority worker has a ninety-second outer
deadline. Test sessions are destroyed on release and the parent stops/removes
its own cluster. No application runtime behavior, AI settings or live execution
switches are changed.

## Running the suite

The complete expanded run passed **18/18 test results** (17 scenarios and their
parent), with zero failures, skips or cancellations. API type checking, targeted
fixture lint and whitespace checks also passed.

The added uncertainty-closure scenario kills an execution worker after its
simulated provider effect, recovers read-only, saves a closure proposal and races
two independent reviewer processes. Exactly one review commits. After an
immediate PostgreSQL stop/restart, the approved closure and original observation
remain; exact execution replay performs no provider requests and the simulated
effect count stays one.

```sh
pnpm --filter @workspace/api-server run test:zoho-stage-durability
```

For focused investigation only:

```sh
ZOHO_DURABILITY_CASE_FILTER=before_claim \
  pnpm --filter @workspace/api-server run test:zoho-stage-durability
```

A filtered run explicitly reports skipped scenarios and is not a full pass.
The parent always shuts down only its own PostgreSQL cluster and cleans its
temporary files. A failed shutdown preserves the cluster for investigation
rather than deleting files from a running database.

## Still separate

Live execution stays disabled by default. These tests do not authorize enabling
it. Genuine employer evidence, independent review and an authorized isolated
dummy write/read-back remain connected-acceptance work. Staff resolution of
uncertain attempts uses the [separate independent-review control](zoho-stage-uncertainty-resolution.md):
read-only recovery itself never releases a hold,
automatically retries, or changes an observation into a delivery receipt.

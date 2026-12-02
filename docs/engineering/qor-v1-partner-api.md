# QOR interview partner API v1

The [OpenAPI 3.1 contract](../../lib/api-spec/openapi.yaml) defines the two `qor-partner` operations (`submitQorInterviewRequest` and `getQorInterviewRequest`), their strict input, statuses, and response examples. The server prefix is `/api`. No webhooks are registered.

## Partner integration

1. **Submit** `POST /api/partner/v1/interview-requests` with the approved brief, recruiter-selected candidate, and selection reference. Require `Authorization: Bearer` and `Idempotency-Key`. Keep the same key for the lifetime of this submission, including when retrying after a timeout or rotating the credential. `201` records a request; `200` returns the same receipt for the same normalized payload and key. Changing the payload or resubmitting the same external application under a different key returns `409`. Intake now atomically creates or reuses employer-scoped **draft** job and candidate records. It does not create an interview, approve the job or send anything. Conflicting job content is never silently overwritten.
2. **Poll** `GET /api/partner/v1/interview-requests/{requestId}` using the response `Location` or the returned UUID. Start at 15 seconds, back off on repeated failures or inactive requests, and read again before presenting report content. Responses are `private, no-store`. A miss, other employer, or inaccessible candidate returns the same `404`.

| Status field | Values |
|---|---|
| `invitation.status` | `not_sent`, `ready_to_share`, `staff_reported_sent`, `provider_accepted`, `review_required`, `simulated` |
| `interview.status` | `awaiting_review`, `prepared`, `in_progress`, `completed`, `expired`, `abandoned`, `needs_attention` |
| `reportStatus` | `not_ready`, `processing`, `awaiting_review`, `approved`, `withdrawn`, `needs_attention` |

`staff_reported_sent` is a manual attestation, not mailbox delivery.
`provider_accepted` means accepted for delivery, not delivered.
`review_required` holds an ambiguous/interrupted attempt with **no automatic
resend**; `simulated` is not a live delivery. `processing` means the session completed and the summary isn't present yet; a recorded terminal summary failure is `needs_attention`. Report `awaiting_review` can include a summary that still needs generation and approval as a structured evaluation. After approval, a changed source or withdrawal makes the report unavailable. L3XY cannot recall any copy already taken outside the service.

## QOR Operations screen

Active employer administrators (`tenant_admin`) have `/qor` in the application
sidebar. It lists only their exact employer's requests and shows the source
brief, draft setup, saved plans and three independent status axes.

* `GET /api/partner-review/v1/interview-requests?after=<cursor>` returns up to
  25 visible requests and a nullable `nextCursor`.
* `GET /api/partner-review/v1/interview-requests/{requestId}` returns setup and
  current review. Adding `jobId`, `candidateId` and `planId` reviews preparation.
* The existing POST control endpoint now also accepts
  `{"action":"send_invitation","reviewHash":"<current review hash>","confirm":true}`.

These staff routes use the native authenticated session, never a partner
credential. The screen links to existing work-order approval and provides
**Create interview plan** for requests awaiting preparation after work-order
approval. This uses the existing native plan-generation API, previews the saved
questions and selects the saved plan; it creates no session and sends no mail.
QOR's approval reference does not bypass native review. All external/contact/
report actions require an explicit confirmation. Preparation sends no mail.
Only the exact reviewed report can be shared; withdrawal remains separate.

The send action commits a durable attempt before transport, rechecks authority
and recipient availability, and uses the native branded single-attempt mailer.
Repeated/concurrent clicks reuse that attempt; failure after dispatch cannot
silently trigger another message. New candidates remain tenant-pool records,
not public discovery profiles. New work-order numbers are separate from QOR's
external identifiers. Existing candidate details are not overwritten.

Apply `0118_qor_invitation_dispatch.sql` after `0116` and `0117` before using
this source version. It adds nullable draft references and durable invitation
receipt fields. The matching erasure scrubber clears all new private fields
while retaining the replay fence. A matching retry can complete draft setup
for an older intake, but cannot rehydrate an erased request.
No production migration, credential provisioning or live send is implied.

### Exact employer credentials

- Apply `0116_qor_interview_requests.sql`, `0117_qor_erasure_write_barrier.sql`, then `0118_qor_invitation_dispatch.sql` from `lib/db/drizzle` through the approved migration flow before provisioning QOR. The shared erasure-barrier functions are prerequisites (see `docs/local-database-migration-order.md`). QOR uses private PostgreSQL tables with forced RLS and no browser-role access. `0117` permits only an exact terminal scrub, retains immutable replay hashes and rejects later restoration; `0118` also protects draft-only subject links. The API fails closed if that draft barrier is missing or disabled. Do not schema-push over this security SQL. The externally hosted production database requires the team's separate migration rollout.
- For each employer and environment, provision a separate high-entropy credential with the literal format `qor_` followed by 43 base64url characters (32 randomly generated bytes, without padding). Generate and share it through the approved secret manager. Store **only the lowercase SHA-256 hex digest of the entire credential** in `qor_partner_credentials.digest`, along with `tenant_id`, `can_create`, `can_read`, and `expires_at`. `can_create` and `can_read` authorize `interviews:create` and `interviews:read`, respectively. Roles and credentials are not set via request JSON. No real credential is provided or installed here.
- Set `revoked_at` to invalidate a credential. A rotated credential for the exact same employer retains that employer's request IDs and idempotency history. A credential cannot inherit parent/child tenant access.
- QOR is a backend integration; do not use the generated client hooks to put the credential in browser code. Neither the legacy résumé-import key nor a staff session credential is accepted on these partner routes.

## L3XY reviewer workflow

Use QOR Operations to review automatic draft setup and create/select a plan, then
the existing work-order and Evaluation screens for native approval. The staff API, not the QOR
credential, controls preparation, contact and disclosure. It uses an active
L3XY session for a `tenant_admin` of the exact employer. It is available at:

`GET|POST /api/partner-review/v1/interview-requests/{requestId}`

1. **Review intake.** A GET returns the QOR employer brief, selection reference, external candidate reference, setup and current status. QOR request rows do not duplicate plaintext names or addresses; those remain in the canonical employer candidate record. Only an employer-local, contact-eligible candidate whose current email matches the submitted normalized address can be linked. Automatic draft creation respects native job-creation limits.
2. **Prepare.** The local open, approved work order must match the submitted title and description; set its client work-order number to the QOR external job ID. Add `?jobId=…&candidateId=…&planId=…` to the staff GET, review the displayed plan, then POST:
   ```json
   {
     "action": "prepare",
     "jobId": "fixture-work-order",
     "candidateId": "fixture-candidate",
     "planId": "fixture-plan",
     "reviewHash": "<current preparation.reviewHash>",
     "confirm": true
   }
   ```
   The native session uses a frozen copy of the plan. Preparation sends no invitation. A previously bound request cannot mint a replacement; a known native interview for that candidate and work order blocks parallel preparation.
3. **Contact separately.** Get the latest `invitation` review and explicitly confirm `send_invitation` in QOR Operations for a single native-mailer attempt. Manual sharing remains optional: POST `{"action":"release_invitation","reviewHash":"<current invitation.reviewHash>","confirm":true}` to obtain the native room URL and verified recipient; after sharing, post `record_invitation_sent` with the same review hash. The manual actions send no mail and prove no provider delivery. The candidate room keeps native verification, consent and runtime; its URL never appears in QOR polling.
4. **Review evidence.** After the interview and summary are ready, generate and human-approve the native structured evaluation. Then GET the staff review and inspect `reportReview.report`. If it is absent, the native evaluation isn't yet eligible (for example a draft, stale review overlay, or an evaluation associated with a different session). Separately POST:
   ```json
   {
     "action": "approve_report",
     "reviewHash": "<current reportReview.reviewHash>",
     "expectedVersion": 0,
     "confirm": true
   }
   ```
   Use `reportReview.expectedVersion` from the fresh GET, not the example value. Approval binds the exact projection, native evaluation revision and QOR session. The returned report contains only summary, competency evidence and limitations; it excludes draft content, raw answers, recordings, private notes, identity verification, and hiring decisions. Review the exact projection for any sensitive material before approving.
5. **Withdraw if needed.** POST `{"action":"withdraw_report","expectedVersion":1,"confirm":true}` using the latest `expectedVersion`. A prior review cannot silently reauthorize withdrawn content. A changed native evaluation also invalidates prior QOR approval. Publishing or withdrawing a report does not advance, reject, make an offer, or alter a hiring stage.

## Isolated verification

From the repository root:

```sh
pnpm --filter @workspace/api-server run test:qor-sandbox
```

The plan-creation UI also has browserless, synthetic-response checks (no AI,
database or email calls):

```sh
cd artifacts/lexy
pnpm exec tsx --tsconfig tsconfig.json --test --test-force-exit src/lib/qor-plan-creation.test.ts
```

The sandbox starts its own socket-only PostgreSQL instance, applies the actual QOR SQL, and runs two local HTTP listeners with two synthetic employers. It blocks outbound HTTP and does not inherit provider credentials. Native completion and assessment rows are synthetic fixtures, not a live AI interview. The tests exercise scope separation (including identical external IDs), eight concurrent submissions, zero sessions on intake, concurrent frozen-plan preparation, separate invitation and interview states, exact QOR disclosure and withdrawal, and credential revocation and candidate erasure. It does not certify a production migration or live provider delivery.

**Original sandbox result:** All eight scenarios passed (nine reported passes including the parent test), including health, authenticated polling, and malformed JSON against the full Express API. The API build, type-check, and repository build guards passed. No live messages or provider requests were made, and that run applied the migration only to its temporary sandbox database.

**Development rollout, 2026-11-25:** the existing migration was subsequently applied to the verified workspace development database during [release stabilization](../qa/lexy-release-stabilization-2026-11-25.md). The API was rebuilt and restarted, and affected erasure/reporting regressions passed. No partner credentials were provisioned and external production remains unchanged. Connected QOR acceptance is still pending.

**Operations extension, 2026-11-25:** `0118` was subsequently applied to the
verified workspace development database, with all seven nullable fields, active
draft erasure barrier, forced RLS and denied browser reads verified. See the
[operations verification report](../qa/qor-operations-2026-11-25.md).
Do not mix old and new API versions after writing setup references or dispatch
receipts: older erasure code cannot clear the new private fields.

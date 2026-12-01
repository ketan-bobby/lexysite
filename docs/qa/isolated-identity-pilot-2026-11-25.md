# Isolated identity pilot safety acceptance

## Result

`pnpm --filter @workspace/api-server run test:identity-pilot-sandbox` passed:
**85 tests, 85 passed, 0 failed**.

This runs the existing HTTP journey suite and runtime-evidence checks against a
new socket-only PostgreSQL cluster. The journey fixture then clones only its
required tables into a private schema. Application integration credentials are
not inherited. HTTP egress is denied except to servers owned by the fixture.
The cluster is removed after the run.

The native identity acceptance test executes the production orchestrator,
configured AI request construction, JSON parsing, canonical-candidate adapter,
workflow claim and real PostgreSQL persistence. Only the SDK response is
controlled. It exercises `clear`, `review`, `flag` and missing-data responses.
This is **not a real provider response or independent identity verification**,
and does not prove production RLS, foreign-key policies, billing or crash recovery.

## Safety boundaries verified

- Activation remains an explicit admin-controlled, expiring, single-step permit.
- Verification requires unchanged saved screening evidence and the matching
  human-review audit for this workflow and journey. A manual prerequisite note,
  deleted source, changed grade or absent review audit cannot authorize it.
- Verification requires the candidate's current active staff inbox. A separately
  approved candidate-login test recipient does not substitute for staff binding.
- The permit binds the canonical candidate owner. Job/discovery visibility alone
  does not authorize identity writes in another tenant.
- Source, consent, staff, expiry, approver, recipient, owner, existing identity
  records, current brief and Pause/Cancel/revocation are checked before claiming.
- Existing canonical or saved identity evidence is preserved instead of repeated.
- The native adapter receives one canonical target despite hostile caller input.
  Changing the request key cannot authorize another natural action.
- All valid AI verdicts remain pending, unverified advice requiring human
  resolution. AI warning flags are retained. Missing data produces no successful
  identity evidence, and the claimed uncertain action cannot automatically retry.
- A `verified` status without `identityVerified` does not appear as corroborated
  runtime evidence.
- The action does not complete workflow steps, change the application stage,
  start legacy intelligence scoring, create outreach/interviews, or enqueue work.
- No sourcing-meter entitlement, provider price, model, prompt or routing changed.

## Additional checks

- Shared-library typecheck passed after OpenAPI generation.
- API-server and Lexy frontend typechecks passed.
- Focused lint and `git diff --check` passed.
- Both managed services restarted. The API build's existing security and
  ownership guards passed, and the server started. It retained the existing
  dormant-Stripe configuration warning without sending external warning emails.
- A public preview screenshot confirmed the sign-in page rendered. The pilot
  controls are behind authentication; their behavior was checked through the
  real HTTP fixture and frontend typecheck, not through that screenshot.

## Live rollout remains conditional

No live identity request, staff mail, sourcing run or outreach was performed.
The preceding live-screening milestone was still awaiting input when this work
was performed. Do not infer completion of that prerequisite from these
controlled fixtures.

Once screening has actual saved evidence reviewed by a human, an authorized
admin must separately activate verification for the exact isolated workflow.
The historical live-check runner now rejects synthetic/manual screening setup;
do not rewrite old screening evidence or repeat a paid assessment just to make
an old fixture runnable. A genuine independent identity-provider integration
remains outside this advisory adapter.

# Native offer delivery reconciliation

## Safety contract

- Native employer ownership is required. Only an active, eligible designated owner
  or sender, or the employer's own active tenant administrator, may reconcile.
  Agency/platform privileges and an offer approver designation alone are insufficient.
- The request names the exact workflow revision, offer ID/version and original
  delivery attempt, includes a non-blank written reason of at least 10 characters,
  and explicitly confirms reconciliation.
- The server reads existing outbound system acceptance receipts scoped to tenant,
  candidate, workflow, offer, version, attempt and original recipient, plus verified
  attempt-bound provider events. A human reference or local receipt field alone
  cannot establish acceptance.
- No provider request or letter is sent. Missing/conflicting evidence, missing original
  response capabilities, and unidentifiable legacy attempts stay held. Timeouts only
  affect the display of an in-flight send; they never unlock it.
- The old `confirmed_not_sent` request is deliberately rejected. Written claims of
  non-delivery cannot reset a draft, clear approval, remove the response capability,
  release the claim or allow a new send. Withdrawal cannot bypass this restriction.
- Corroborated acceptance activates only the original response capability. It is
  **not** confirmation of inbox receipt, reading, a candidate response, employment
  or a fee event. Original terms, approval, claim, provider facts and response survive.
- Every review retains the previous offer snapshot and adds a durable workflow
  event and idempotency receipt. A competing stale review loses the job lock race.
  The original send finalizer cannot overwrite a reconciled/accepted response.
- Unavailable-staff recovery remains a separate action after trustworthy
  reconciliation. Contradictory signed provider message IDs remain recorded and
  block reconciliation/recovery, including when a candidate has already responded.

## Verification

From `artifacts/api-server`:

```sh
NODE_ENV=test node --experimental-test-module-mocks \
  --import ../../scripts/test-egress-guard.mjs --import tsx \
  --test --test-concurrency=1 --test-force-exit \
  src/lib/offer-delivery-reconciliation.test.ts

NODE_ENV=test node --experimental-test-module-mocks \
  --import ../../scripts/test-egress-guard.mjs --import tsx \
  --test --test-concurrency=1 --test-force-exit \
  --test-name-pattern='controlled offers' src/routes/recruiting-workflows.test.ts
```

The HTTP fixture uses unique synthetic employers, candidates and manual terms,
an injected fake delivery transport, and an egress guard. It covers signed callback
corroboration, in-flight finalization racing reconciliation and candidate acceptance,
duplicate/stale reviews, suspended/foreign/non-designated staff, DNC/privacy denial,
wrong recipient/version/attempt receipts, legacy attempts, and recovery after staff
departure. It checks that employment, fees and real provider execution do not occur.
Do not reproduce these checks on real offers or rerun providers to repair old evidence.

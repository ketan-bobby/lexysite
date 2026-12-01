# QOR operations verification — 2026-11-25

## Outcome and boundaries

The development build now provides an exact-employer **QOR Operations** inbox
at `/qor`, automatic draft job/candidate setup, reviewed native interview
preparation, explicit invitation dispatch and separate report-disclosure review.

This is **not connected QOR acceptance or production certification**. No partner
credentials were provisioned, no live candidate data was used for testing and
no live mail was sent by these tests. Production was not changed.

## Implemented workflow

1. Partner intake atomically creates or reuses exact-employer administrative
   records. A new job is a draft, with its own internal work-order number;
   QOR's external identifier remains separate. Native job-creation limits
   still apply. Existing job content and candidate details are not overwritten.
2. Native job approval and saved-plan review precede interview preparation.
   Intake and preparation do not send an invitation.
3. An active employer administrator explicitly confirms invitation dispatch.
   A durable claim precedes transport; repeated/concurrent attempts cannot
   silently resend. Unknown outcomes are held, not retried.
4. Invitation, interview and report states remain separate. Provider acceptance
   is not delivery, simulation is not a live send, and manual sharing is only a
   staff attestation.
5. Only the exact separately approved employer-facing projection is exposed to
   QOR. Withdrawal and changed source evidence invalidate that disclosure.
6. Erasure clears draft references and dispatch receipts as well as the original
   QOR private fields. Opaque replay/source fences prevent recreation, including
   after the canonical candidate address changes.

## Automated backend verification

Command:

```sh
pnpm --filter @workspace/api-server run test:qor-sandbox
```

**Result: 16 scenarios passed; 17 reported passes including the parent test.**

The sandbox used its own PostgreSQL instance, actual additive security SQL,
two HTTP listeners and two synthetic employers. Provider traffic was blocked.
The mail transport and company context used explicit synthetic fixtures.

Coverage included:

- Machine permission, expiry/revocation, strict body and idempotency validation.
- Eight concurrent submissions resolving to one request and zero intake sessions.
- Identical external identifiers remaining isolated across employers.
- Missing/disabled draft erasure protection making the API fail closed.
- Automatic draft setup, source mapping, native job-limit rejection and rollback.
- Changed briefs, changed contacts and changed canonical mappings failing
  without overwriting or creating replacement identities.
- Staff-only paginated inbox/detail and inaccessible-employer rejection.
- Concurrent reviewed preparation minting one frozen-plan native session.
- Confirmed dispatch, concurrent/repeated clicks, ambiguous provider receipts,
  simulated sends and disabled employer messaging.
- No automatic retry after a held attempt, including after messaging is restored.
- Manual invitation evidence staying separate from interview progress.
- Exact session-bound report approval, stale approvals and withdrawal.
- Draft-only and prepared-request erasure, receipt scrubbing, immutable replay
  identity and late-write rejection.
- The full Express API mounting the partner routes and rejecting malformed input.

## Browser verification

The real application UI was exercised with **synthetic browser API fixtures**,
not an authorized partner connection or live staff account. This complemented
the real-PostgreSQL tests; it did not substitute for them.

Passed:

- Preparation review kept base detail visible and sent the selected binding.
- Preparation, invitation dispatch and report approval required acknowledgement.
  Cancel and unacknowledged dialogs sent no mutations.
- Each confirmed action sent one mutation with its exact review fingerprint;
  report approval also sent the current approval revision.
- Native `{status:"prepared"}` did not overwrite the invitation status.
- A held dispatch stayed held after reload and could not silently resend.
- The exact report projection was visible before disclosure approval.
- After forced access loss, private brief, candidate, recipient, plan, evidence
  and dialogs disappeared. No repeated requests occurred during the final
  three-second observation.
- Desktop layout was checked at 1440×900. At 390×844 the inbox/detail stacked
  without horizontal overflow; the forbidden screen also fit the viewport.

The pass found and resolved an access-loss refetch loop and cross-axis mutation
status display. The focused recheck covered those fixes, not a second full run.
Shell reads absent from the fixture generated expected fixture-only 404s; there
were no uncaught page errors. The shared mobile Help-button placement was not
changed as part of QOR.

## Build and runtime checks

- API generation and shared-library compilation passed.
- API and frontend type checks passed.
- API build and ownership/privacy/stage/rubric/prompt guards passed.
- Repository lint completed with zero errors and 521 warnings; no lint errors
  were waived for this feature.
- Development migration target was independently matched through the database
  tool and application's pool before writing: local `heliumdb`, OID `16384`.
- `0118_qor_invitation_dispatch.sql` was applied transactionally in development.
  Metadata confirmed seven nullable operation fields, active draft protection,
  forced RLS and no browser-role table reads.
- API and frontend workflows were restarted after the implementation batch.
- Health at `2026-11-25T22:06:37.886Z`: status `ok`, database latency 2 ms.
  Anonymous staff-inbox and partner-polling requests both returned `401`.
- The anonymous `/qor` preview correctly displayed sign-in, not private data.

The normal dormant-billing configuration warning remains in startup logs; its
development notification policy reported zero external email attempts. Billing
configuration was not changed.

This targeted verification does not replace the earlier all-platform release
baseline, whose outcome is recorded in
[the release report](release-check-2026-11-25.md).

## Before connected use

1. Apply the reviewed migration chain to the separately managed target database
   and deploy all API instances on compatible source. Do not mix old/new erasure
   code after the new fields are populated.
2. Provision employer-scoped backend credentials through the approved secret
   process; never put them in browser code or chat.
3. Run QOR-to-Lexy sandbox acceptance with authorized synthetic employers and
   fake candidates, polling each independent status axis and testing withdrawal.
4. Approve any real-provider mail trial separately; the synthetic transport
   receipts here do not prove live delivery.

Contract and operator actions:
[QOR API handoff](../engineering/qor-v1-partner-api.md) and
[OpenAPI](../../lib/api-spec/openapi.yaml).

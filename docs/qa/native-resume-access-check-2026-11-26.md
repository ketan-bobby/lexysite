# Private résumé verification — 2026-11-26

**Final result:** Native and external PDF/DOCX development checks have now
passed. See the [completed verification report](private-resume-verification-2026-11-27.md).

**Historical update before the repair:** The importer secret was configured. A fresh external
import now fails at the authenticated database-context boundary, before
parsing/uploading. See the [2026-11-27 importer check](bulk-resume-access-check-2026-11-27.md).
The remaining secret-related statements below describe the earlier run.

## Result

**Native DOCX and PDF upload, attachment and authenticated access passed against
real AWS S3 in development.** The prior AWS tagging denial did not recur:
atomic tagged uploads and subsequent candidate-binding tag updates succeeded.

**Full-field external machine-to-machine bulk import remains blocked.**
`LEXY_IMPORT_API_KEY` is absent from the development secret configuration.
The isolated test-process key does not enable the running importer. No live
bulk-import success or production verification is claimed.

## Live evidence

Fresh create-once journals are retained under the ignored workspace directory
`generated-artifacts/resume-access/`. They contain no credentials.

| Journal | Outcome |
| --- | --- |
| `native-docx-2026-11-26.json` | Verified native DOCX |
| `native-pdf-browser-2026-11-26.json` | Verified native PDF generated from the fictional HTML fixture |
| `native-pdf-2026-11-26.json` | Original PDF attachment persisted, but skill assertions failed; not replayed |
| `pdf-initial-reconciliation-2026-11-26.json` | Original failed fixture inspected and marked do-not-contact without reattachment or parsing |

For **each passing format**, the real development API verified:

- Private upload to the server-minted résumé namespace and successful attachment.
- Saved pointer and extracted SQL/PostgreSQL skills visible in both the response
  and a fresh candidate read; manually entered skill and source preserved.
- Bearer and cookie-authenticated same-origin downloads returned HTTP 200 and
  exactly the original file bytes, with `private` and `no-store` cache controls.
- Anonymous access returned HTTP 401.
- Moving only the new fictional candidate to a new unrelated disposable tenant
  revoked the old uploader's download access: HTTP 403 with bearer and cookie.
- Restoring that candidate's scope restored a successful exact-byte download,
  providing a positive control between the two denial checks.
- Setting do-not-contact then revoked bearer and cookie access with HTTP 403.
- Zero job/application links; canonical synthetic-fixture exclusion confirmed.

No old Linx work orders, historical upload ownership, models, prompts or provider
routing were changed. The checks did not invoke candidate email or hiring
actions. All three newly created fictional candidates were left do-not-contact.
Temporary unrelated tenants were removed after restoring the fresh candidates'
scope. Stored private documents and journals were retained as evidence.

### First PDF limitation

The initial PDFKit-generated fixture uploaded and attached successfully, but the
running server logged `bad XRef entry` during text extraction and returned no
parsed skills. The stored file's bytes matched the generated original. Local
parsing of the same bytes succeeded, so the precise server/parser discrepancy
has not been established. This attempt is **not** a complete intake pass.

It was not reuploaded or reattached. A different PDF was generated from
`docs/qa/fixtures/native-resume.html` with installed Chromium, locally checked
for expected skill text, and used with a different new candidate and journal.
That independently journaled run passed. No parser or AI settings were changed.

## Regression checks

- Résumé access contracts: **10/10 passed**, with mocked S3 and AI and isolated
  fictional database fixtures. Includes missing-tagging-permission fail-closed
  behavior, foreign claims, terminal erasure, native bindings and bulk fields.
- Avatar claim seal: **16/16 passed**.
- API TypeScript check: **passed**.

The erasure test now uses a dedicated disposable candidate rather than attempting
to restore an erased shared fixture. It also asserts that restoration is denied;
the database write barrier was not disabled.

The API workflow built and started successfully. It retained its existing
dormant-Stripe configuration warning; no billing configuration was changed.
These API checks are not interactive browser download/UI verification.

## Safe continuation

1. Configure the **existing authorized** machine-to-machine importer credential
   securely as `LEXY_IMPORT_API_KEY`; do not generate a test-only live bypass.
2. Restart the API once to load it.
3. Inspect external-import fixture and reporting/cleanup safeguards before any
   live full-field import. Use fictional content, fresh explicit create-once
   journals and no contact/job linkage. Do not treat native evidence as bulk proof.

Native checks now require explicit workspace-relative paths:

```sh
pnpm --filter @workspace/api-server exec tsx scripts/check-native-resume-intake.ts \
  --document docs/qa/fixtures/native-resume.docx \
  --journal generated-artifacts/resume-access/<new-unique-docx-journal>.json
```

This is a dry run. Adding `--execute` performs a fresh upload/attachment and can
invoke paid parsing. Add `--pdf` and supply a prepared fictional PDF for that
format. Never reuse any journal listed above or replay an uncertain attempt.

Contract command:

```sh
NODE_ENV=test pnpm --filter @workspace/api-server exec node \
  --experimental-test-module-mocks \
  --import ../../scripts/test-egress-guard.mjs --import tsx \
  --test --test-concurrency=1 src/routes/resume-access.test.ts
```

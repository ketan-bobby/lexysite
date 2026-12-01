# External résumé importer verification — 2026-11-27

**Resolved after user-approved repair:** See the
[completed development verification](private-resume-verification-2026-11-27.md).
The blocker and unverified scopes below describe the original failed attempt.

## Current result: blocked by application request context, not the secret

The authorized `LEXY_IMPORT_API_KEY` is now configured in development. Its
presence was checked without displaying its value, and the API was restarted
successfully to load it.

A fresh, explicitly journaled DOCX import reached the real development server:

| Request | Result |
| --- | --- |
| Missing importer key, no file | HTTP 401 |
| Incorrect importer key, no file | HTTP 401 |
| Configured key with fresh fictional DOCX and isolated tenant | HTTP 500 |

The configured-key request passed the importer key gate, then failed at its
first tenant lookup. The shared database proxy rejected use from a request
without a staff-session database context. The importer uses its separate
machine credential, not a staff session.

The failure was **before** batch creation, AI parsing, S3 upload or candidate
creation. This is a real application-assembly failure that the bare-router
contract suite does not exercise. It is not an AWS tagging denial.

## Evidence and safety

The ignored workspace evidence directory `generated-artifacts/resume-access/`
contains:

- `bulk-live-2026-11-27.json`: original create-once execution journal, retained
  at its claimed DOCX import stage. It has not been replayed or rewritten.
- `bulk-live-reconciliation-2026-11-27.json`: separate read-only reconciliation
  recording HTTP 500, zero candidates, zero import records and zero batches
  in the two new isolated test tenants. The temporary test reviewer was
  suspended by cleanup.
- `bulk-fixtures-331ad204-d8e5-4626-a63e-9d0f5091c978/`: fictional PDF/DOCX
  content and manifest, including `.invalid` email addresses. No PDF import
  request was made.

No secret values were recorded. No candidate emails, work-order edits,
historical ownership grants, public-file exposure or security bypasses were
performed. The previously successful native PDF/DOCX access checks remain
separate evidence; they do not prove external bulk import.

The new explicit verifier,
`artifacts/api-server/scripts/check-bulk-resume-intake.ts`, prepares for:

- New PDF/DOCX imports and full mapped candidate fields, plus parsed
  experience/education/summary in the import receipt.
- Private exact-byte bearer and same-origin-cookie downloads.
- Missing/wrong credential and anonymous-file denials.
- Current ownership/privacy revocation.
- An explicitly separate successful duplicate import preserving an existing
  pointer and manually added skills.

Only the credential denials and failing DOCX attempt ran against the live
import endpoint. **The other bulk assertions remain unverified.** The verifier's
dry-run prerequisites pass. Its journals use create-once files, and failures
are not automatically retried.

## Required next step

Repair the importer's authenticated database context without disabling the
shared fail-closed guard, adding a broad public bypass, or substituting a staff
cookie for the machine credential. Retain explicit target-company scoping and
the existing importer key gate. Add coverage through the real request-context
middleware, including bad-key denial.

After that fix, use new explicitly journaled fictional import attempts. Inspect
this failure's receipts before any retry; do not reuse the journal above.

## Separate PDF parsing finding

Local fixture validation also reproduced intermittent `bad XRef entry`
failures with the existing legacy PDF parser. An uncompressed PDF parsed
successfully in a standalone invocation but failed in another invocation;
the Chromium PDF passed subsequent local checks. No parser settings, provider
routing or AI prompts were changed. This complements the native PDF failure
recorded in the earlier report and warrants a separate focused regression
investigation rather than claiming all PDF compatibility is established.

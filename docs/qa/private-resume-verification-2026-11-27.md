# Private résumé verification — completed development checks

## Outcome

Real S3 native **PDF and DOCX** upload/attachment/download checks passed.
After the authorized importer secret was configured and the user approved a
secure authorization repair, real external **DOCX and PDF** full-field imports
also passed, using separately journaled fictional data.

This is development API and real-storage evidence, not production verification,
interactive browser testing, a .NET client test, or general PDF compatibility
certification. No model, AI prompt or provider-routing configuration changed.

## Evidence matrix

All journals are private local evidence in the ignored workspace directory
`generated-artifacts/resume-access/`. No credentials are included.

| Journal | Verified scope |
| --- | --- |
| `native-docx-2026-11-26.json` | Native DOCX upload, attachment, persisted skills and protected downloads |
| `native-pdf-browser-2026-11-26.json` | Native PDF upload, attachment, persisted skills and protected downloads |
| `bulk-live-final-2026-11-27.json` | External DOCX new import **201**, explicit successful duplicate **200**, full mapped fields and private downloads; its later PDF attempt failed **422** and was not replayed |
| `bulk-live-pdf-owned-bytes-2026-11-27.json` | Independent fresh PDF-only import **201**, full mapped fields and private downloads; journal reached `verified`, cleanup completed |

The successful DOCX and independent PDF-only bulk checks verified:

- Stored name, email, phone, location, title, employer, LinkedIn/GitHub URLs,
  extracted SQL/PostgreSQL skills, tenant-private pool and import provenance.
- Experience, education and summary were retained in the tenant-scoped import
  receipt. These are not claimed as additional candidate-table columns.
- The normal staff candidate API exposed the saved file pointer and skills.
- Bearer and same-origin session-cookie downloads returned **200** and matched
  every original document byte, with `private` and `no-store` cache controls.
- Anonymous file access returned **401**.
- Moving only the new fictional candidate to an unrelated isolated test company
  revoked bearer and cookie file access with **403**. Restoring its scope
  restored exact-byte access before the separate privacy test.
- Do-not-contact revoked both authenticated download methods with **403**.
- Synthetic reporting exclusion and absence of job/application links.
- The DOCX duplicate retained its existing pointer, manual skill and single
  candidate row.

The PDF-only check intentionally did not repeat the already-successful DOCX or
duplicate imports. The combined journals prove those distinct scopes; no
failed combined run is presented as wholly successful.

## Approved repair

The importer key was accepted, but the ordinary HTTP database guard initially
rejected the machine-only request. The repair establishes a dedicated
`lexy_app` database context **after** key verification and form validation:

- Exact target-company scope only, no descendant access.
- No platform-administrator flag or inherited candidate identity.
- Tenant identifiers reject delimiter/injection-shaped input.
- The shared fail-closed guard and public bypass list are unchanged.
- Connections are discarded/reset before reuse; reset failure destroys the
  connection rather than returning unknown authority to the pool.

Failure and needs-review receipts now also carry the target tenant. Real RLS
correctly rejected a previously unscoped receipt while verifying this repair;
the policies were not weakened to accept it.

The external PDF parser now receives an owned plain `Uint8Array` instead of the
original Node Buffer view. This preserves the original bytes later uploaded
and avoided the observed live parser failure in the independent PDF check.
The parser package/version and its options were not changed. The earlier native
PDF enrichment failure remains a separate compatibility finding.

## Failure reconciliation

Original journals were preserved, never replayed:

- `bulk-live-2026-11-27.json`: database-context rejection before parsing, file
  upload or candidate creation. Its reconciliation confirmed zero candidates,
  records and batches.
- `bulk-live-scoped-2026-11-27.json`: the AI returned no usable name for the
  explicitly synthetic-name fixture; the needs-review receipt lacked tenant
  scope and was rejected by RLS. Reconciliation confirmed zero candidates, one
  batch, and a private unbound file. No historical ownership was backfilled.
- `bulk-live-final-2026-11-27.json`: DOCX scopes passed; the PDF parser returned
  **422** before uploading that PDF. Its failed receipt is retained, and the
  successful candidate remained do-not-contact.

Fresh explicitly labeled fictional names were used for later checks without
changing prompts. All fresh candidate rows were marked synthetic and
do-not-contact; temporary reviewers were suspended. Evidence and private
documents were retained. No candidate emails, hiring outcomes, fees, real work
orders, or existing customer records were created or modified by these checks.
Actual provider dollar cost is not inferred from successful requests.

## Checks

- Résumé contracts with **real database-context middleware and mocked provider
  transports: 13/13 passed**.
- The contracts cover missing/wrong keys, exact-tenant non-admin authority,
  cross-company read/write denial, unchanged unauthenticated fail-closed
  behavior, invalid tenant scopes, failed/needs-review receipts, private
  bindings, terminal erasure, duplicates, and repeated real PDF text extraction
  with exact stored-byte preservation.
- Avatar claim seal: **16/16 passed**; its separate namespace was unchanged.
- API workflow build, typecheck and included safety guards: passed.
- Frontend typecheck: passed after refreshing the ignored API-client declaration
  build cache; no generated source or frontend features were changed.
- The already-running assisted baseline passed its 167 API files across 46
  batches, 307 web-logic assertions, browser stages, lint and format. Its
  aggregate result was **failed**, not passed, because the API build stage read
  stale ignored declarations after the main-project sync. Rebuilding all root
  TypeScript project references and independently rerunning the exact API
  build-and-guards command then passed. A second full aggregate run was not
  performed; the repaired failed stage was verified directly.
- Changed-file lint: zero errors; legacy importer warnings remain.
- The configured scheduling PostgreSQL release check also passed: **192 passed,
  zero failed, one intentionally disabled browser fixture**. Its development
  identity was independently confirmed through the development database tool
  and supplied for that invocation only, never persisted as a trusted default.
  A test-only lock helper now observes pending rejection immediately while still
  returning the original rejection to the caller's assertion. No production
  scheduling or erasure safeguard was changed.
- The unattended aggregate completion rerun cannot supply the scheduling
  command's invocation-local development identity without persisting a
  prohibited trusted default. Its independently targeted successful manual
  result above is retained as evidence rather than weakening the target guard
  or storing the fingerprint in project configuration.
- Login preview rendered successfully. Its unauthenticated session check
  returned the expected 401; no browser sign-in flow was changed or tested.

See the earlier [native report](native-resume-access-check-2026-11-26.md) and
[initial external-import report](bulk-resume-access-check-2026-11-27.md) for the
historical blockers rather than treating them as current failures.

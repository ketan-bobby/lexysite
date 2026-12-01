# Assessment reliability before one fresh Linx run

## Disposition

**Evidence handling is ready for a bounded human-reviewed test, not certification
of AI assessment accuracy or real identity.** No scoring-policy change is needed
to expose the problems found here. Stabilised models, routing, deployments,
prompts and rubrics are unchanged. Cost reconciliation is parallel and is not
a functionality gate.

## Saved evidence inspected

The read-only audit used the exact retained interview referenced by
`controlled-interview-completion-2026-10-09.json`, in the current development
database. It did not substitute another interview or run any provider. All reads
ran in a repeatable-read, read-only transaction. Candidate text and contact
details were not printed or added to this report.

| Evidence | Confirmed now | Limits / required human review |
| --- | --- | --- |
| Completed job-specific interview | Five expected, five captured and five graded answers. Saved score **46/100**, recommendation **Yes**. | The positive recommendation conflicts with the existing moderate-score band. Preserve both; reviewer must judge the actual answers. This is not an automatic rejection threshold. |
| Saved answer snapshot | Summary's saved answer text and scores agree with the captured session answers. | Agreement proves retained consistency, not that transcription is verbatim speech or that grades are semantically correct. No new microphone test is warranted just to establish consistency. |
| Saved narrative | Existing output validator accepts the captured-answer support and quoted material. | It cannot certify unquoted/paraphrased narrative truth, job-fit conclusions, or multilingual assessment accuracy. Human review remains required. |
| Audit source snapshot | One job/candidate-scoped audit row has an input hash and agrees on score/recommendation. | It has neither a full transcript nor a session binding. Do not call it a complete reproducibility receipt or uniquely attribute it to this attempt. Do not rerun grading to manufacture one. |
| Screening for this workflow | One source row exists; **zero** results have the required job/candidate screening-evidence binding. Screening step is manually completed. | This pilot's predecessor screening is synthetic, not proof of real screening. The separate successful screening fixture documented earlier is not this candidate's evidence. Original assessor input is not retained in the runtime source record. |
| Identity | Canonical identity remains **pending**. Controlled-inbox synthetic fixture marker remains present. | Workflow-only synthetic clearance is not independent verification. A model's assessment of supplied profile fields is advice only. |
| Evaluation review | Saved source-review notes exist on the interview and evaluation-review steps. | There is **no saved employer evaluation row** for this exact job/candidate. A completed evaluation-review step must not be described as a generated or approved employer report. No report was generated to fill the gap. |
| Final decision | Workflow is completed; structured intent remains **test-only**. | This proves recorded review intent, not qualification, verified identity, employment, a billable outcome, or authority to send another offer. |

The assessment/answer fingerprint stayed
`ef79812a74d1b150d27dda9229d88f7d60877800f9921be5a0753c0093561438`
across read-only checks during this work. Existing pilot evaluations, decisions,
source records and interview answers were not rewritten. Deterministic HTTP
tests wrote only disposable fixtures and cleaned them up.

## Reliability changes

- Completed interviews without summaries remain visible as missing assessment
  evidence, rather than disappearing from the review.
- Source-backed review rejects empty/ungraded answers, invalid scores or
  recommendations, empty narratives, and unsupported quoted claims under the
  existing validator. A real scored zero remains valid evidence.
- Partial grading, headline/answer disagreement, and positive/negative
  recommendation conflicts stay explicit human-review warnings, not new hiring
  cutoffs. Completion is separate from assessment approval.
- Both interview and evaluation-review bindings include the full saved
  assessment, captured answers and expected question count. A changed answer,
  even with the same score, invalidates the old review token.
- New source-review notes retain the source's limitations. Manual completion is
  labelled as an observation, not a verified saved assessment. Historical notes
  are preserved, not rewritten into new approvals.
- A `verified` label without the independent-corroboration flag is not presented
  as usable verified identity evidence.
- Final-decision and controlled-offer views display evidence limitations.
  Assigned offer-inbox detail reads current scoped assessment warnings, including
  contradictions on a completed workflow. Its list also warns about manual
  completions without source bindings. Raw answers/narrative are not serialized
  into those warnings.
- No private coaching, LMS, baseline or mock evidence was added to employer
  sources. Existing job/tenant/candidate/path/time/privacy boundaries remain.

These safeguards deliberately do not prohibit a human from recording a
manual observation or making an explicit decision with known uncertainty.
Such a record is not assessment certification. Synthetic control tests remain
possible without pretending their prerequisites were real.

## Deterministic verification

Run from the workspace root:

```sh
pnpm --filter @workspace/api-server run test:assessment-reliability
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/lexy run typecheck
pnpm --filter @workspace/api-server exec tsx --import ../../scripts/test-egress-guard.mjs scripts/audit-saved-linx-assessment.ts
```

The regression command covers actual HTTP review refusal and stale-token
rejection, persisted conflict warnings, offer-inbox warnings without raw-answer
disclosure, genuine zero, missing/partial grading, unsupported quotes, identity
labels, privacy/tenant scoping and existing offer approval/send/response
controls. Provider/email network calls are blocked or mocked. None proves
live provider billing, real inbox delivery, identity, employment, or model
semantic accuracy.

Final results: **92/92 tests passed** using the registered regression command;
API and frontend typechecks passed; focused formatting and diff checks passed.
The managed API restart passed its build and security/privacy/rubric guards;
the API health endpoint returned HTTP 200 with a successful database check.
The frontend restarted and the public sign-in preview rendered. Staff-only
warnings were verified through deterministic HTTP assertions and compilation,
not a signed-in visual/browser test. No fresh interview was run.

Startup still emits the existing dormant-billing configuration alert; billing
remains disabled and development external alert emails were skipped. That
unrelated warning is not an assessment failure or a reason to repeat provider
calls. Existing PostgreSQL/Express deprecation warnings in the fixture run did
not fail the tests.

The first configured completion run caught an older six-stage regression
fixture that expected a summary with no captured/graded answers to be usable.
The fixture now supplies one explicit fictional graded answer and checks that
completion without a summary is unassessed. The focused journey recheck passed
**8/8 tests**; the production guard was not weakened. Other configured checks
passed, including transcription, avatar-claim isolation, multilingual grading,
offer-browser, lint and formatting.

## Exactly one planned fresh Linx E2E test — not executed here

1. **Authorize once.** An assigned Linx approver selects one fresh isolated work
   order and one explicitly consented test participant/controlled inbox. Record
   the exact job, journey, participant, recipient and permitted provider/contact
   actions. Keep the old pilot read-only. Confirm the requisition and journey
   are approved. Use the existing configured models and question/rubric setup.
2. **Prepare existing inputs first.** Inspect the saved job requirements and
   permitted profile/résumé evidence already ingested. Record what inputs the
   assessor actually consumes and any missing historical snapshot. Check
   existing provider receipts before authorizing anything new; do not repeat
   previously claimed calls just to obtain better accounting.
3. **Screen and resolve identity honestly.** Review an actual saved job-bound
   screening result, or separately authorize its one required new assessment.
   Record independent identity corroboration only if it exists. If synthetic
   workflow-only clearance is used, keep identity pending and all decisions and
   offers test-only. Do not claim this test proves a real identity provider.
4. **Prove contact order.** One held draft, exact human first-send approval,
   actual Interested reply, human reply review, then separately approved
   invitation. No automatic invite on interest; no resend on unknown delivery.
5. **One interview, one completed assessment.** Conduct a single fresh job
   interview in the existing configured room. Use ordinary saved progress for
   recovery if needed, not repeated microphone sessions. Retain recording
   pointer, captured answers, question counts, per-answer grades and saved
   summary. Missing capture/grades are unassessed, not zeros or failure by the
   participant.
6. **Human evidence comparison.** The reviewer compares saved answers with the
   retained source/recording where available, compares the headline with actual
   grades, and checks narrative claims against the answers and job context.
   Explicitly record conflicts, uncertainty and absent snapshots. Missing or
   unsupported summaries cannot be selected as assessment evidence. Bind the
   review to the current saved source. Inspect any employer report only if
   separately authorized; do not silently generate one to make the run green.
7. **Decision and controlled offer.** An authorized human records Hire, Hold or
   Decline and a reason; synthetic runs remain test-only. Confirm limitations
   survive reload and appear in offer review. Prepare an offer only under
   explicit employer ownership; exact-version approval and separately
   authorized sending remain mandatory. Do not send another message or answer
   an offer on the recipient's behalf. No employment, placement or fee is
   inferred from the decision or offer response.
8. **Close with a bounded result.** Preserve immutable evidence references and
   one result: passed with named limitations, needs human review, or blocked at
   the named stage. Stop on unsupported evidence, missing approval or uncertain
   provider outcomes. Do not reset claims, regrade history, repeat paid calls,
   or start another interview without a new specific authorization. Reconcile
   dollars against bills separately; unknown cost does not prevent functional
   review or turn usage into a known charge.

# Spoken-answer capture safety

## Investigation and evidence limits

The current room was traced from microphone acquisition through segment recording,
full-answer finalization, candidate review, `save-turn`, conversation history and
resume. The protections described here were already present when this verification
started; this work does not introduce a new speech gate or change its threshold.

Earlier project investigation of the internal pilot isolated candidate-only
recording windows. Long answers could be recovered more consistently than the
disputed short answers. The short windows produced inconsistent independent
transcripts. An interviewer repeating a questionable saved phrase was not evidence
that the candidate originally said it. This remains inconclusive about the
candidate's actual words and the physical source of the signal.

That earlier investigation is recorded in the project's recording-diagnostic
context. Its original private audio is not retained in this checkout. This
verification did **not** replay those recordings again, perform a new
physical-microphone test, or use simulated audio as proof of physical-device or
language-recognition accuracy.

The identifiable software risk is narrower: a single above-threshold microphone
sample can make `answerHadVoice` true and permit transcription. Nonempty
recognition alone cannot establish that the candidate intentionally answered.

## Current safety boundary

- Segment transcripts are previews. A separate, continuous **microphone-only**
  recorder supplies the full-answer transcription used at submission; the mixed
  interview recording is separate.
- The level-continuity check routes less than 200ms of uninterrupted evidence to
  review. Separate spikes cannot accumulate into that evidence. It is not a
  recognition-confidence or speaker-identity check.
- Weak evidence plus nonempty transcription opens an editable review with
  **Confirm this answer** and **Record again**. Until confirmation, it does not
  call `save-turn`, append a candidate turn to conversation history, or advance
  the question.
- Review is conditional, not required after every answer. Sustained levels do
  not prove that speech-like background audio was the candidate's voice.
- Manual Send permits transcription below the microphone threshold. Quiet,
  short, non-English and honest skill-gap answers are not rejected for their
  length, language or lack of a voice flag; uncertain text can be corrected and
  confirmed.
- An empty capture does not become a scored answer. Retry and typed input remain
  available. A delayed silence callback cannot submit typed input or a pending
  review.
- Recorder or final-transcription failure requires explicit text review rather
  than automatically trusting the last segment preview.
- A successful save precedes conversation advance. Failed saves retain the
  answer for retry. Resume reconstructs progress from saved answers, not a
  pending unconfirmed preview.
- Consent gates, question accounting, recording checkpoints, provider routing,
  models, prompts, rubrics and completed interviews are unchanged.

## Repeatable checks

Run from the workspace root:

```sh
pnpm --filter @workspace/lexy run test:answer-capture
pnpm --filter @workspace/lexy run typecheck
pnpm --filter @workspace/api-server exec tsx \
  --import ../../scripts/test-egress-guard.mjs --test \
  src/lib/interview-turn-policy.test.ts \
  src/lib/interview-summary-result.test.ts \
  src/routes/interview-runtime-consent-gate.test.ts \
  src/routes/interview-transcribe-consent-gate.test.ts \
  src/lib/transcribe.test.ts
```

On 2026-11-25, the focused client suite passed 53 checks, the backend suite passed
94 checks, and the frontend typecheck passed. The client suite includes the exact
199ms/200ms boundary, interrupted spikes, browser sample intervals, invalid clocks,
fresh evidence on retry/resume, short and multilingual answer preservation,
microphone-only final audio including its tail, recording checkpoints, consent
wiring and saved-progress recovery. Backend checks cover consent revocation,
existing provider fallback behavior, conservative clarification accounting,
historical immutability and assessment evidence integrity.

These checks establish software behavior, not what a historical candidate said.

## Browser verification

The real room component also passed **15/15** synthetic browser checks. These
exercised consent/start, automatic sustained speech, a single spike, delayed
silence during review, edited skill-gap confirmation, re-recording on the same
question, quiet manual Spanish input, empty captures, refresh/resume and desktop
and 390px-wide review rendering.

Captured network payloads showed that segment-preview text, a discarded
re-recording and an unconfirmed pending answer never entered saved answers or
conversation history. Resume restored four saved answers and continued at
question five, excluding the pending preview. The assessment path consumes
persisted answers; actual provider grading and `/end` were not executed in this
synthetic browser journey. Backend evidence-integrity checks were run separately.

Repeat against the running preview with:

```sh
CHROME_PATH="$(command -v chromium)" \
  pnpm --filter @workspace/lexy run test:answer-review-browser
```

`CHROME_PATH` may be omitted when Puppeteer's bundled browser is installed.
`LEXY_BASE_URL` defaults to `http://localhost`. Screenshots go under the ignored
`generated-artifacts/interview-answer-review/` directory. Requests for the
synthetic session are intercepted; other API traffic and external hosts are
blocked. The test does not create real interviews or invoke speech/assessment
providers. Recording upload responses are deliberately unavailable in this
browser fixture; recording finalization/checkpoint behavior is covered by the
focused client tests, not by claims of a successfully uploaded browser recording.

The narrow-screen image confirms that the full panel renders without horizontal
clipping. On a short viewport its buttons can require vertical scrolling. This is
responsive Chromium evidence, not Safari/Android device or assistive-technology
certification.

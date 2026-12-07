import assert from "node:assert/strict";
import { test } from "node:test";
import {
  careerRecordingObjectKey,
  careerRecordingErrorStatus,
  CareerRecordingUnavailable,
} from "./career-recording-playback";

test("legacy career-upload keys retain their actual bucket-root location", () => {
  assert.equal(
    careerRecordingObjectKey(
      "interview-recordings/fixture-candidate/video.webm",
      "fixture-candidate",
      "private",
    ),
    "interview-recordings/fixture-candidate/video.webm",
  );
});

test("canonical and already-private recording keys gain the prefix exactly once", () => {
  for (const pointer of [
    "/objects/interview-recordings/fixture-candidate/video.webm",
    "/objects/private/interview-recordings/fixture-candidate/video.webm",
    "private/interview-recordings/fixture-candidate/video.webm",
  ]) {
    assert.equal(
      careerRecordingObjectKey(pointer, "fixture-candidate", "private"),
      "private/interview-recordings/fixture-candidate/video.webm",
    );
  }
  assert.equal(
    careerRecordingObjectKey("/objects/uploads/fixture.webm", "fixture-candidate", "secure/media"),
    "secure/media/uploads/fixture.webm",
  );
});

test("newly supported bucket-root keys cannot select another candidate's recording", () => {
  assert.throws(
    () =>
      careerRecordingObjectKey(
        "interview-recordings/other-candidate/video.webm",
        "fixture-candidate",
        "private",
      ),
    CareerRecordingUnavailable,
  );
});

test("malformed/external pointers fail without resolving a storage object", () => {
  for (const pointer of [
    "",
    "/objects/",
    "https://example.invalid/video.webm",
    "/objects/../video.webm",
    "private/./video.webm",
    "private\\video.webm",
    "/objects/video.webm?token=synthetic",
  ]) {
    assert.throws(
      () => careerRecordingObjectKey(pointer, "fixture-candidate", "private"),
      CareerRecordingUnavailable,
    );
  }
});

test("missing footage is distinct from storage configuration failure or an unexpected error", () => {
  for (const err of [
    new CareerRecordingUnavailable(),
    { name: "NoSuchKey" },
    { name: "NotFound" },
    { $metadata: { httpStatusCode: 404 } },
    new Error("No recording parts found."),
  ])
    assert.equal(careerRecordingErrorStatus(err), 404);
  for (const err of [
    { name: "NoSuchBucket", $metadata: { httpStatusCode: 404 } },
    { $metadata: { httpStatusCode: 403 } },
    { name: "CredentialsProviderError" },
    new Error("AWS_S3_BUCKET is not set."),
  ])
    assert.equal(careerRecordingErrorStatus(err), 503);
  assert.equal(careerRecordingErrorStatus(new Error("unexpected provider failure")), 500);
  assert.equal(careerRecordingErrorStatus(null), 500);
});

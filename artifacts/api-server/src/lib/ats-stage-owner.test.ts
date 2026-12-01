import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertNativeStageOwner,
  atsOwnedCandidateIds,
  atsStageOwnershipConflict,
  AtsStageOwnershipConflict,
} from "./ats-stage-owner";
import { atsStageOwnershipErrorHandler } from "../middlewares/ats-stage-ownership";

test("ownership checks fail closed on absent or malformed policy answers", async () => {
  for (const rows of [[], [{ owned: null }], [{ owned: "true" }], [{ owned: 0 }]]) {
    const h = { execute: async () => ({ rows }) } as unknown as Parameters<
      typeof assertNativeStageOwner
    >[0];
    await assert.rejects(assertNativeStageOwner(h, "candidate", "job"), /could not be established/);
  }
});

test("pipeline ownership reads are bounded to supplied identities and fail closed on malformed rows", async () => {
  let reads = 0;
  const h = {
    execute: async () => {
      reads++;
      return { rows: [] };
    },
  } as unknown as Parameters<typeof atsOwnedCandidateIds>[0];
  assert.equal((await atsOwnedCandidateIds(h, [], "job")).size, 0);
  assert.equal(reads, 0);
  await assert.rejects(atsOwnedCandidateIds(h, ["candidate"], "job"), /could not be established/);
});

test("only exact policy refusals become safe ownership conflicts", () => {
  const typed = new AtsStageOwnershipConflict();
  assert.equal(atsStageOwnershipConflict(typed), typed);
  assert.ok(atsStageOwnershipConflict({ cause: { code: "P0001", message: "ATS_STAGE_OWNED" } }));
  for (const error of [
    new Error("ATS_STAGE_OWNED"),
    { code: "P0001", message: "PRIVATE ATS_STAGE_OWNED payload" },
    { code: "23505", message: "ATS_STAGE_OWNED" },
    new Error("other persistence failure"),
  ])
    assert.equal(atsStageOwnershipConflict(error), null);
});

test("HTTP conflicts do not leak wrapped SQL, metadata or database parameters", () => {
  let status = 0;
  let body: unknown;
  const res = {
    headersSent: false,
    status(value: number) {
      status = value;
      return this;
    },
    json(value: unknown) {
      body = value;
    },
  };
  let forwarded: unknown;
  const invoke = (error: unknown) =>
    atsStageOwnershipErrorHandler(error, {} as never, res as never, (next) => {
      forwarded = next;
    });
  invoke({
    message: "PRIVATE SQL AND PARAMETERS",
    cause: { code: "P0001", message: "ATS_STAGE_OWNED" },
  });
  assert.equal(status, 409);
  assert.equal((body as { code: string }).code, "ATS_STAGE_OWNED");
  assert.equal(JSON.stringify(body).includes("PRIVATE"), false);
  assert.equal(forwarded, undefined);
  const unexpected = new Error("database down");
  invoke(unexpected);
  assert.equal(
    forwarded,
    unexpected,
    "unrelated errors must not become a successful or expected refusal",
  );
});

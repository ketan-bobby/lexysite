import assert from "node:assert/strict";
import { describe, it } from "node:test";

process.env.SESSION_SECRET ||= "test-only-secret-that-is-at-least-32-chars";
const { createEmailConfirmationToken: create, verifyEmailConfirmationToken: verify } =
  await import("./candidate-email-confirmation");

describe("portal email confirmation token", () => {
  const token = create("user-1", "Person@Example.com", 1_000);

  it("works only for the same account and address, before expiry", () => {
    assert.equal(verify(token, "user-1", "person@example.com", 2_000), true);
    assert.equal(verify(token, "user-2", "person@example.com", 2_000), false);
    assert.equal(verify(token, "user-1", "other@example.com", 2_000), false);
    assert.equal(verify(token, "user-1", "person@example.com", 1_000 + 3_600_001), false);
  });

  it("rejects tampering", () => {
    const [payload, signature] = token.split(".");
    assert.equal(verify(`${payload}x.${signature}`, "user-1", "person@example.com", 2_000), false);
    assert.equal(verify(payload, "user-1", "person@example.com", 2_000), false);
  });
});

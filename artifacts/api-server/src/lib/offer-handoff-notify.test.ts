import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canExtendOfficialOffer } from "./offer-handoff-notify";

describe("canExtendOfficialOffer", () => {
  it("allows hr_admin, tenant_admin, and platform_admin", () => {
    assert.equal(canExtendOfficialOffer("hr_admin"), true);
    assert.equal(canExtendOfficialOffer("tenant_admin"), true);
    assert.equal(canExtendOfficialOffer("platform_admin"), true);
  });

  it("blocks recruiter, recruiter_admin, hiring_manager, interviewer, and candidate", () => {
    assert.equal(canExtendOfficialOffer("recruiter"), false);
    assert.equal(canExtendOfficialOffer("recruiter_admin"), false);
    assert.equal(canExtendOfficialOffer("hiring_manager"), false);
    assert.equal(canExtendOfficialOffer("interviewer"), false);
    assert.equal(canExtendOfficialOffer("candidate"), false);
    assert.equal(canExtendOfficialOffer(null), false);
    assert.equal(canExtendOfficialOffer(undefined), false);
  });
});

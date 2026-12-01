import test, { mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { z } from "zod/v4";
import { CalendarError } from "../lib/outlook-calendar-core";
import type { GoogleInvitationCaller } from "../lib/google-invitation-store";
import { actor, operationFixture } from "../lib/google-operation.test-fixture";
mock.module(new URL("../lib/auth-token.ts", import.meta.url).href, {
  namedExports: {
    getAuthUserId: (req: { headers: Record<string, string> }) =>
      req.headers["x-fixture-actor"] ?? null,
  },
});
const { googleInvitationOperationsRouter } = await import("./google-invitation-operations");
test("HTTP reviews and accepted receipts preserve the exact reviewed fields for the real component", async () => {
  for (const cancel of [false, true]) {
    const f = operationFixture(cancel);
    const app = express();
    app.use(express.json());
    app.use(
      googleInvitationOperationsRouter({
        async caller() {
          return actor;
        },
        service: () => f.service,
      }),
    );
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/google-calendar/schedules/fixture-schedule/invitation/operation`;
    try {
      const review = await fetch(url);
      assert.equal(review.status, 200);
      const snapshot = z.record(z.string(), z.unknown()).parse(await review.json());
      assert.equal(snapshot.status, "ready");
      assert.equal(snapshot.connectionRevision, f.state.connection!.revision);
      const input = {
        confirm: true,
        kind: snapshot.kind,
        expectedVersion: snapshot.version,
        expectedApprovalToken: snapshot.approvalToken,
        reviewExpiresAt: snapshot.reviewExpiresAt,
      };
      const apply = () =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
      const response = await apply();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const receipt = z.record(z.string(), z.unknown()).parse(await response.json());
      assert.equal(receipt.status, "accepted");
      for (const field of [
        "version",
        "connectionRevision",
        "kind",
        "recipientEmail",
        "organizerEmail",
        "previousStart",
        "previousEnd",
        "targetStart",
        "targetEnd",
        "sourceEtag",
      ])
        assert.equal(receipt[field], snapshot[field], field);
      assert.equal(receipt.deliveryConfirmed, false);
      assert.equal((await apply()).status, 409);
      assert.equal(f.writes, 1);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    }
  }
});

test("Operation HTTP auth precedes service construction for GET and POST; foreign schedules are 404 and uncached", async () => {
  let constructed = 0,
    reads = 0,
    writes = 0;
  const app = express();
  app.use(express.json());
  app.use(
    googleInvitationOperationsRouter({
      async caller(id) {
        if (!id) throw new CalendarError(401, "unauthenticated", "Sign in");
        if (id === "candidate") throw new CalendarError(403, "staff_required", "Staff only");
        return {
          id,
          tenantId: "fixture-employer",
          role: "recruiter",
          status: "active",
        } as GoogleInvitationCaller;
      },
      service() {
        constructed++;
        return {
          async review(c, id) {
            reads++;
            assert.equal(c.id, "staff");
            assert.equal(id, "foreign");
            throw new CalendarError(404, "not_found", "Not found");
          },
          async apply(c, id) {
            writes++;
            assert.equal(c.id, "staff");
            assert.equal(id, "foreign");
            throw new CalendarError(404, "not_found", "Not found");
          },
        };
      },
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/google-calendar/schedules/foreign/invitation/operation`;
  try {
    for (const method of ["GET", "POST"]) {
      for (const [who, code] of [
        ["", 401],
        ["candidate", 403],
      ] as const) {
        const r = await fetch(url, { method, headers: who ? { "x-fixture-actor": who } : {} });
        assert.equal(r.status, code);
        assert.equal(r.headers.get("cache-control"), "no-store");
      }
    }
    assert.equal(constructed, 0);
    for (const method of ["GET", "POST"]) {
      const r = await fetch(url, { method, headers: { "x-fixture-actor": "staff" } });
      assert.equal(r.status, 404);
      assert.equal(r.headers.get("cache-control"), "no-store");
    }
    assert.equal(reads, 1);
    assert.equal(writes, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});

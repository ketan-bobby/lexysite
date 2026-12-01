import assert from "node:assert/strict";
import { test } from "node:test";
import defaultRouter, { createGreenhouseControlledOffersRouter } from "./controlled-offers";
import type { GreenhouseOfferServerBindings } from "../lib/greenhouse-offer-bootstrap";

test("configured and default financial routes retain anonymous denial before authority readers", async () => {
  let reads = 0;
  const forbidden = async (): Promise<never> => {
    reads++;
    throw new Error("Anonymous startup test must not read authority or call a provider.");
  };
  const routers = [defaultRouter];
  for (const employer of ["synthetic-a", "synthetic-b"]) {
    const bindings: GreenhouseOfferServerBindings = {
      readCustody: forbidden,
      readEmployerReview: forbidden,
      evidence: { resolve: forbidden },
      fetcher: forbidden,
    };
    const router = await createGreenhouseControlledOffersRouter(bindings);
    assert.notEqual(router, defaultRouter, employer);
    assert.ok(!routers.includes(router), employer);
    routers.push(router);
  }
  assert.equal(reads, 0);
  for (const router of routers) {
    // Exercise the actual mounted financial handlers without starting a listener,
    // importing app startup, seeding data, or making a loopback/provider request.
    const workspace = (router as any).stack[0].handle;
    for (const method of ["get", "post"]) {
      const layer = workspace.stack.find((entry: any) => entry.route?.methods[method]);
      assert.ok(layer, `Financial ${method} handler must be mounted`);
      let status = 200;
      let body: unknown;
      const headers: Record<string, string> = {};
      const response = {
        set(name: string, value: string) {
          headers[name] = value;
          return this;
        },
        status(value: number) {
          status = value;
          return this;
        },
        json(value: unknown) {
          body = value;
          return this;
        },
      };
      await layer.route.stack[0].handle(
        { headers: {}, cookies: {}, params: {} },
        response,
        (error?: unknown) => {
          if (error) throw error;
        },
      );
      assert.equal(status, 401);
      assert.deepEqual(body, { error: "Unauthorized" });
      assert.equal(headers["Cache-Control"], "private, no-store");
    }
  }
  assert.equal(reads, 0);
});

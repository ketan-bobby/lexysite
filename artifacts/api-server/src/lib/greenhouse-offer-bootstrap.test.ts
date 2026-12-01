import assert from "node:assert/strict";
import { mock, test } from "node:test";

const assemblies: any[] = [];
const workspaces: any[] = [];
mock.module("./ats-connectors/greenhouse-offer-assembly.ts", {
  namedExports: {
    greenhouseControlledOfferAssembly(options: unknown) {
      assemblies.push(options);
      return Object.freeze({ options });
    },
  },
});
mock.module("./greenhouse-offer-workspace.ts", {
  namedExports: {
    greenhouseOfferWorkspace(options: unknown) {
      workspaces.push(options);
      return Object.freeze({ options });
    },
  },
});
const { configuredGreenhouseOfferWorkspace } = await import("./greenhouse-offer-bootstrap");

function bindings(employer: string) {
  const calls: string[] = [];
  const config = {
    employer,
    readCustody: async function (this: { employer: string }) {
      calls.push("custody");
      return this.employer;
    },
    readEmployerReview: async function (this: { employer: string }) {
      calls.push("review");
      return this.employer;
    },
    evidence: {
      employer,
      resolve: async function (this: { employer: string }) {
        calls.push("evidence");
        return this.employer;
      },
    },
    fetcher: async () => {
      throw new Error("Provider traffic must not occur in this composition test.");
    },
    database: { fixture: employer },
  };
  return { config, calls };
}

test("incomplete setup fails before composing any provider or workspace", () => {
  const { config } = bindings("synthetic-a");
  for (const partial of [
    undefined,
    {},
    { ...config, readCustody: null },
    { ...config, readEmployerReview: undefined },
    { ...config, evidence: {} },
    { ...config, fetcher: "not-a-function" },
  ]) {
    assert.throws(
      () => configuredGreenhouseOfferWorkspace(partial as any),
      /^Error: Complete server-owned Greenhouse offer bindings are required\.$/,
    );
  }
  assert.equal(assemblies.length, 0);
  assert.equal(workspaces.length, 0);
});

test("two synthetic employers compose independently with no eager reads or traffic", async () => {
  const a = bindings("synthetic-a");
  const b = bindings("synthetic-b");
  const wa: any = configuredGreenhouseOfferWorkspace(a.config as any);
  const wb: any = configuredGreenhouseOfferWorkspace(b.config as any);
  assert.notEqual(wa, wb);
  assert.deepEqual(a.calls, []);
  assert.deepEqual(b.calls, []);
  for (const [workspace, source] of [
    [wa, a],
    [wb, b],
  ] as const) {
    const options = workspace.options;
    assert.equal(options.database, source.config.database);
    assert.equal(options.simulation, undefined);
    assert.equal(await options.controlled.options.readCustody(), source.config.employer);
    assert.equal(await options.controlled.options.readEmployerReview(), source.config.employer);
    assert.equal(await options.evidence.resolve(), source.config.employer);
    assert.deepEqual(source.calls, ["custody", "review", "evidence"]);
  }
});

test("startup captures reader methods rather than accepting later container replacement", async () => {
  const { config } = bindings("synthetic-stable");
  const w: any = configuredGreenhouseOfferWorkspace(config as any);
  config.readCustody = async () => "replacement";
  config.readEmployerReview = async () => "replacement";
  config.evidence.resolve = async () => "replacement";
  assert.equal(await w.options.controlled.options.readCustody(), "synthetic-stable");
  assert.equal(await w.options.controlled.options.readEmployerReview(), "synthetic-stable");
  assert.equal(await w.options.evidence.resolve(), "synthetic-stable");
  assert.equal(Object.isFrozen(w.options.evidence), true);
});

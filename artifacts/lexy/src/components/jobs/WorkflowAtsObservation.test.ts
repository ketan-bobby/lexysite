import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AtsStageObservation } from "@workspace/api-client-react";
import { WorkflowAtsObservation } from "./WorkflowAtsObservation";

Object.assign(globalThis, { React });
const base: AtsStageObservation = {
  state: "current",
  provider: "Greenhouse",
  stageLabel: "Custom employer review",
  observedAt: new Date().toISOString(),
  checkedAt: new Date().toISOString(),
};
const render = (value: Partial<AtsStageObservation> = {}) =>
  renderToStaticMarkup(
    React.createElement(WorkflowAtsObservation, { value: { ...base, ...value } }),
  );

test("custom ATS labels are exact escaped text, never native actions or employment proof", () => {
  const html = render({ stageLabel: "<script>Hired / offer accepted</script>" });
  assert.match(html, /&lt;script&gt;Hired \/ offer accepted&lt;\/script&gt;/);
  assert.match(html, /Greenhouse/);
  assert.match(html, /Verified saved observation within 24h \(not live\)/);
  assert.match(html, /do not confirm offer acceptance or employment/);
  assert.match(html, /Disconnecting does not release external stage ownership/);
  assert.doesNotMatch(html, /<button|<form|<script>/);
});

test("revoked and unapproved reads cannot render historical provider fields", () => {
  for (const state of ["revoked", "scope_required"] as const) {
    const html = render({ state, provider: "PRIVATE_PROVIDER", stageLabel: "PRIVATE_STAGE" });
    assert.doesNotMatch(html, /PRIVATE_PROVIDER|PRIVATE_STAGE|Stage observed:/);
    assert.doesNotMatch(html, /Verified saved observation/);
  }
});

test("time passing cannot leave a recent label on stale or future-skewed observations", () => {
  assert.match(render({ observedAt: "2020-01-01T00:00:00Z" }), /Stale:/);
  for (const observedAt of [null, "invalid", "2099-01-01T00:00:00Z"]) {
    const html = render({ observedAt });
    assert.match(html, /Stage freshness unknown/);
    assert.doesNotMatch(html, /Verified saved observation|Invalid Date/);
  }
});

test("missing data is last-known only and does not claim a hiring outcome", () => {
  const html = render({ state: "missing", observedAt: null });
  assert.match(html, /Last-known stage:.*Custom employer review/);
  assert.match(html, /Stage observed: unknown/);
  assert.doesNotMatch(html, /Verified saved observation/);
});

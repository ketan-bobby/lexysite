import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import React, { act, useEffect, useRef, useState } from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";

// Real component and React state; only generated HTTP hooks and button shell
// are replaced. No server, real credentials, provider or candidate data.
const source = readFileSync(new URL("./WorkflowAtsProfileImport.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile(
  "component.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const compiled = ts.transpileModule(
  ast.statements
    .filter((n) => !ts.isImportDeclaration(n))
    .map((n) => n.getText(ast))
    .join("\n"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

test("ATS profile UI binds field selection, clears expired/private reviews and shows durable receipts", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://fixture.invalid" });
  const globals = globalThis as unknown as Record<string, unknown>;
  const previous = Object.fromEntries(
    ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((k) => [k, globals[k]]),
  );
  Object.assign(globals, {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const props = {
    jobId: "job",
    workflowId: "workflow",
    recordId: "record",
    bindingRevision: 2,
    workflowRevision: 3,
    importRevision: 0,
    disabled: false,
  };
  let state: any = {
    bindingRevision: 2,
    workflowRevision: 3,
    importRevision: 0,
    canImport: true,
    candidateId: null,
    importedAt: null,
    receipt: null,
  };
  let failureReason: unknown = null;
  let onExpire: (() => void) | undefined;
  let pendingReply: (() => void) | undefined;
  let holdReply = false;
  let existingMatch = false;
  let failMutation = false;
  const posts: any[] = [];
  const qc = {
    invalidateQueries: () => Promise.resolve(),
    getQueryData: () => state,
    getQueryState: () => ({ status: "success" }),
    setQueryData: (_key: unknown, next: unknown) => {
      state = next;
    },
  };
  const exports: Record<string, any> = {};
  runInNewContext(compiled, {
    exports,
    require: () => jsx,
    useEffect,
    useRef,
    useState,
    crypto: { randomUUID: () => `request-${posts.length}` },
    setTimeout: (callback: () => void) => {
      onExpire = callback;
      return 1;
    },
    clearTimeout: () => {
      onExpire = undefined;
    },
    useQueryClient: () => qc,
    getGetCandidateAtsProfileQueryKey: () => ["profile"],
    useGetCandidateAtsProfile: () => ({
      data: state,
      isError: false,
      isLoading: false,
      failureReason,
      refetch: () => {},
    }),
    useControlCandidateAtsProfile: () => ({
      isPending: false,
      reset: () => {},
      mutate: ({ data }: any, callbacks: any) => {
        posts.push(data);
        if (failMutation) {
          callbacks.onError(new Error("Request result unavailable"));
          return;
        }
        const reply = () =>
          callbacks.onSuccess(
            data.action === "preview"
              ? {
                  state,
                  preview: {
                    firstName: "Fixture",
                    lastName: "Person",
                    emails: ["person@example.invalid"],
                    currentTitle: data.includeProfessional ? "Engineer" : null,
                    currentCompany: null,
                    includeProfessional: data.includeProfessional,
                    matches: existingMatch
                      ? [
                          {
                            email: "person@example.invalid",
                            candidateId: "existing-person",
                            firstName: "Existing",
                            lastName: "Person",
                          },
                        ]
                      : [],
                    token: "review-token",
                    expiresAt: new Date(Date.now() + 600_000).toISOString(),
                  },
                }
              : {
                  outcome: "created",
                  state: {
                    ...state,
                    candidateId: "local-person",
                    importedAt: new Date().toISOString(),
                    receipt: {
                      id: "receipt-one",
                      fields: ["name", "email", "currentTitle", "currentCompany"],
                      importedBy: "employer",
                    },
                  },
                },
          );
        if (holdReply) pendingReply = reply;
        else reply();
      },
    }),
    errText: String,
    Button: ({ children, size: _size, variant: _variant, ...rest }: any) =>
      React.createElement("button", rest, children),
    Loader2: () => null,
  });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const container = dom.window.document.getElementById("root")!;
  const render = () =>
    act(async () => root.render(React.createElement(exports.WorkflowAtsProfileImport, props)));
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === text);
  const click = async (text: string) => {
    assert.ok(button(text), text);
    assert.equal(button(text)!.disabled, false, text);
    await act(async () => button(text)!.click());
  };
  const tick = async (selector: string) => {
    const input = container.querySelector<HTMLInputElement>(selector);
    assert.ok(input, selector);
    await act(async () => input.click());
  };
  const preview = async () => {
    await tick('[data-testid="ats-profile-authority-record"]');
    await click("Preview profile");
    assert.match(container.textContent!, /person@example.invalid/);
    assert.equal(
      button("Import profile")!.disabled,
      true,
      "preview alone does not authorize persistence",
    );
  };
  try {
    await render();
    assert.equal(button("Preview profile")!.disabled, true);
    await preview();
    await act(async () => onExpire!());
    assert.doesNotMatch(container.textContent!, /person@example.invalid/);
    assert.match(container.textContent!, /expired/);
    assert.equal(button("Preview profile")!.disabled, true);
    await preview();
    failureReason = new Error("Access denied while retrying");
    await render();
    assert.doesNotMatch(container.textContent!, /person@example.invalid/);
    assert.equal(button("Import profile"), undefined);
    failureReason = null;
    await render();
    assert.equal(button("Preview profile")!.disabled, true, "recovery never restores approval");
    await preview();
    props.disabled = true;
    await render();
    assert.equal(button("Import profile"), undefined);
    props.disabled = false;
    await render();
    holdReply = true;
    await tick('[data-testid="ats-profile-authority-record"]');
    await click("Preview profile");
    props.workflowRevision++;
    state = { ...state, workflowRevision: props.workflowRevision };
    await render();
    await act(async () => pendingReply!());
    assert.doesNotMatch(
      container.textContent!,
      /person@example.invalid/,
      "late reply cannot restore a stale preview",
    );
    holdReply = false;
    await tick('input[type="checkbox"]:not([data-testid])');
    await preview();
    assert.match(container.textContent!, /Engineer/);
    await tick('[data-testid="ats-profile-reviewed-record"]');
    await click("Import profile");
    assert.equal(posts.at(-1).includeProfessional, true);
    assert.equal(posts.at(-1).email, "person@example.invalid");
    assert.equal(posts.at(-1).expectedWorkflowRevision, 4);
    assert.equal(posts.at(-1).previewToken, "review-token");
    assert.match(container.textContent!, /receipt-one/);
    assert.match(container.textContent!, /Saved fields: name, email, currentTitle, currentCompany/);
    await render();
    assert.match(container.textContent!, /receipt-one/, "receipt survives a status reload");
    state = { ...state, candidateId: null, importedAt: null, receipt: null };
    existingMatch = true;
    await render();
    await preview();
    await tick('input[name="ats-profile-link-record"]');
    await tick('[data-testid="ats-profile-reviewed-record"]');
    assert.equal(button("Import profile")!.disabled, true, "linking needs separate confirmation");
    await tick('input[type="checkbox"]:not([data-testid])');
    assert.equal(button("Import profile")!.disabled, false);
    failMutation = true;
    await click("Import profile");
    assert.equal(posts.at(-1).existingCandidateId, "existing-person");
    assert.doesNotMatch(container.textContent!, /person@example.invalid/);
    assert.equal(button("Import profile"), undefined);
    assert.match(container.textContent!, /review again/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globals[key];
      else globals[key] = value;
    }
  }
});

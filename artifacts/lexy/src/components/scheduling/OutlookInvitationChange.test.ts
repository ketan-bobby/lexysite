import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import React, { act, useEffect, useRef, useState } from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { readInvitationChange, sameChange } from "./outlook-invitation-change-state";

// Real component and hooks, with only HTTP and the dialog shell replaced.
// This fixture never starts the app or loads integration credentials.
const source = readFileSync(new URL("./OutlookInvitationChange.tsx", import.meta.url), "utf8");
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

for (const uncertain of [false, true]) {
  test(`native reschedule requires review and preserves ${uncertain ? "uncertain" : "accepted"} update state`, async () => {
    const dom = new JSDOM("<!doctype html><div id='root'></div>", {
      url: "http://fixture.invalid",
    });
    const globals = globalThis as unknown as Record<string, unknown>;
    const previous = Object.fromEntries(
      ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((k) => [k, globals[k]]),
    );
    Object.assign(globals, {
      window: dom.window,
      document: dom.window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const schedule = {
      id: "schedule",
      version: `v1_${"a".repeat(64)}`,
      scheduledAt: "2035-11-01T11:00:00.000Z",
      durationMinutes: 30,
      status: "rescheduled",
    };
    let status = {
      scheduleId: schedule.id,
      version: schedule.version,
      scheduledAt: schedule.scheduledAt,
      durationMinutes: 30,
      recipientEmail: "candidate@example.invalid",
      status: "ready",
      approvalVersion: `change_${"b".repeat(64)}`,
      organizerEmail: "organizer@example.invalid",
      previousScheduledAt: "2035-11-01T10:00:00.000Z",
      previousEndAt: "2035-11-01T10:30:00.000Z",
      panelRecipients: [],
    };
    let failRead = false,
      loseReply = false;
    const posts: unknown[] = [];
    const wrapper =
      (tag: string) =>
      ({ children }: { children?: React.ReactNode }) =>
        React.createElement(tag, null, children);
    const exports: Record<string, any> = {};
    runInNewContext(compiled, {
      window: dom.window,
      exports,
      require: (name: string) => {
        assert.equal(name, "react/jsx-runtime");
        return jsx;
      },
      useEffect,
      useRef,
      useState,
      readInvitationChange,
      sameChange,
      apiBase: "/api",
      formatInterviewInstant: (value: string) => value,
      apiFetch: async (path: string, init: RequestInit) => {
        assert.equal(path, "/api/outlook-calendar/schedules/schedule/invitation/change");
        if (init.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          status = {
            ...status,
            status: loseReply ? "needs_review" : "current",
            approvalVersion: null as any,
          };
          if (loseReply) throw new Error("lost reply");
        } else if (failRead) {
          return new Response(JSON.stringify({ error: "Access revoked" }), { status: 403 });
        }
        return new Response(JSON.stringify(status), { status: 200 });
      },
      Button: ({ children, size: _size, variant: _variant, ...props }: any) =>
        React.createElement("button", props, children),
      Dialog: ({ open, children }: any) =>
        open ? React.createElement("div", { role: "dialog" }, children) : null,
      DialogContent: wrapper("section"),
      DialogHeader: wrapper("header"),
      DialogTitle: wrapper("h2"),
      DialogDescription: wrapper("p"),
      DialogFooter: wrapper("footer"),
    });
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const Component = exports.OutlookInvitationChange;
    const render = async () => {
      await act(async () => root.render(React.createElement(Component, { schedule })));
    };
    const button = (text: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === text)!;
    const click = async (text: string) => {
      assert.ok(button(text), `missing button: ${text}`);
      assert.equal(button(text).disabled, false);
      await act(async () => button(text).click());
    };
    try {
      await render();
      await click("Update existing Outlook invitation");
      assert.match(container.textContent!, /candidate@example.invalid/);
      assert.match(container.textContent!, /2035-11-01T10:00:00.000Z/);
      await click("Review update");
      assert.equal(posts.length, 0, "opening review must never mutate Outlook");
      // A failing freshness read removes approval and private details.
      failRead = true;
      await click("Reload status");
      assert.equal(button("Approve and update Outlook"), undefined);
      assert.doesNotMatch(container.textContent!, /candidate@example.invalid/);
      failRead = false;
      await click("Reload status");
      assert.equal(
        button("Approve and update Outlook"),
        undefined,
        "recovered reads do not restore approval",
      );
      await click("Review update");
      loseReply = uncertain;
      await click("Approve and update Outlook");
      assert.equal(posts.length, 1);
      assert.deepEqual(posts[0], {
        confirm: true,
        expectedVersion: schedule.version,
        approvalVersion: `change_${"b".repeat(64)}`,
      });
      if (uncertain) assert.match(container.textContent!, /do not send again/);
      else assert.match(container.textContent!, /Outlook meeting matches the saved Lexy time/);
      await click("Reload status");
      if (uncertain) assert.match(container.textContent!, /Needs human review/);
      else assert.match(container.textContent!, /does not prove the candidate/);
      assert.equal(button("Review update").disabled, true);
      assert.equal(posts.length, 1);
      schedule.version = `v1_${"c".repeat(64)}`;
      await render();
      assert.equal(
        container.querySelector("[role=dialog]"),
        null,
        "a native revision closes stale review",
      );
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete globals[key];
        else globals[key] = value;
      }
    }
  });
}

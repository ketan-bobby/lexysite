import assert from "node:assert/strict";
import test, { after } from "node:test";
import { JSDOM } from "jsdom";

// Browserless UI checks with the real generated API hook and a strict local fetch stub.
// No server, database, provider or mail request is made.
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://example.invalid/qor",
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
const { createElement, act } = await import("react");
// tsx preserves this app's classic JSX transform; Vite supplies the automatic runtime.
Object.assign(globalThis, { React: await import("react") });
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { CreateInterviewPlan } = await import("../components/qor/CreateInterviewPlan");
after(() => dom.window.close());

test("QOR plan creator saves only a plan and exposes questions for separate preparation", async () => {
  const calls: { url: string; options?: RequestInit }[] = [];
  const saved = {
    id: "synthetic-plan",
    jobId: "synthetic-job",
    title: "General Interview",
    interviewType: "general" as const,
    questions: [{ id: "q1", text: "Describe a synthetic test case.", order: 1 }],
    estimatedDurationMinutes: 30,
    createdAt: "2026-12-03T00:00:00Z",
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url = String(input);
    calls.push({ url, options });
    assert.equal(url, "/api/interviews/plans", "No preparation, invitation or other API allowed");
    return Response.json(saved, { status: 201 });
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const selected: string[] = [];
  try {
    await act(async () => {
      root.render(
        createElement(QueryClientProvider, {
          client,
          children: createElement(CreateInterviewPlan, {
            jobId: "synthetic-job",
            onCreated: async (id) => {
              selected.push(id);
            },
            onAuthFailure: () => assert.fail("Unexpected authorization failure"),
          }),
        }),
      );
    });
    assert.equal(calls.length, 0, "Mounting never generates a plan");
    await act(async () =>
      (host.querySelector('[data-testid="button-create-plan"]') as HTMLElement).click(),
    );
    assert.equal(calls.length, 0, "Opening the form never generates a plan");
    assert.match(host.textContent!, /does not create an interview session or send an invitation/);
    await act(async () => {
      host
        .querySelector("form")!
        .dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      host
        .querySelector("form")!
        .dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options?.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0].options?.body)), {
      jobId: "synthetic-job",
      interviewType: "general",
      questionCount: 8,
      language: "en-US",
    });
    assert.deepEqual(selected, ["synthetic-plan"]);
    assert.match(host.textContent!, /Describe a synthetic test case/);
    assert.equal(
      (host.querySelector('[data-testid="button-generate-qor-plan"]') as HTMLButtonElement)
        .disabled,
      true,
    );
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    globalThis.fetch = originalFetch;
  }
});

test("QOR plan creator shows generation failures without automatic retries", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    assert.equal(String(input), "/api/interviews/plans");
    calls++;
    return Response.json({ error: "Synthetic generation failure" }, { status: 502 });
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  try {
    await act(async () => {
      root.render(
        createElement(QueryClientProvider, {
          client,
          children: createElement(CreateInterviewPlan, {
            jobId: "synthetic-job",
            onCreated: async () => assert.fail("A failed plan cannot be selected"),
            onAuthFailure: () => assert.fail("Unexpected authorization failure"),
          }),
        }),
      );
    });
    await act(async () =>
      (host.querySelector('[data-testid="button-create-plan"]') as HTMLElement).click(),
    );
    await act(async () => {
      host
        .querySelector("form")!
        .dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    assert.equal(calls, 1);
    assert.match(
      host.querySelector('[role="alert"]')!.textContent!,
      /Synthetic generation failure/,
    );
    assert.match(host.textContent!, /check saved plans before trying again/);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    globalThis.fetch = originalFetch;
  }
});

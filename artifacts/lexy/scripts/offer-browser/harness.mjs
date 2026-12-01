import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import puppeteer from "puppeteer";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";

export const job = "offer-ui-fixture-job";
export const workflow = "offer-ui-fixture-workflow";
export const tid = (name, id = workflow) => `[data-testid="${name}-${id}"]`;
export const clone = (value) => structuredClone(value);
export const terms = {
  employerName: "Synthetic Employer",
  roleTitle: "Synthetic Engineer",
  amount: 120000,
  currency: "USD",
  frequency: "annual",
  location: "Remote",
  startDate: "2030-01-01",
  expiresAt: "2030-02-01T12:00:00.000Z",
  letter: "Synthetic manual offer letter. No actual employment is offered.",
};
export function state(status = "draft", overrides = {}) {
  return {
    offer: {
      id: "synthetic-offer",
      version: 1,
      status,
      terms: clone(terms),
      recipientEmail: "candidate@example.invalid",
      testOnly: true,
      createdBy: "synthetic-owner",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    history: [],
    canEdit: true,
    canApprove: true,
    canSend: true,
    canWithdraw: true,
    canReconcile: false,
    eligible: true,
    reason: null,
    workflowRevision: 10,
    ...overrides,
  };
}

export async function startHarness() {
  const root = path.resolve(import.meta.dirname, "../..");
  const cacheDir = mkdtempSync(path.join(tmpdir(), "lexy-offer-browser-"));
  console.log("Offer harness: creating fixture-only Vite server");
  const server = await createServer({
    configFile: false,
    root,
    base: "/",
    cacheDir,
    optimizeDeps: {
      entries: [
        path.join(root, "src/test-fixtures/controlled-offer-browser.tsx"),
        path.join(root, "src/test-fixtures/human-decision-browser.tsx"),
        path.join(root, "src/test-fixtures/offer-routing-browser.tsx"),
        path.join(root, "src/test-fixtures/offer-workflow-navigation-browser.tsx"),
      ],
    },
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] },
    server: { host: "127.0.0.1", port: 0, hmr: false, proxy: {} },
    logLevel: "error",
  });
  let browser;
  try {
    console.log("Offer harness: listening on loopback");
    await server.listen();
    const address = server.httpServer.address();
    assert.equal(typeof address, "object");
    const origin = `http://127.0.0.1:${address.port}`;
    // Complete cold transforms before the browser's interaction timers start.
    // Both fixture roots share the real editor/client dependency graph.
    console.log("Offer harness: warming fixture modules");
    await Promise.all([
      server.warmupRequest("/src/test-fixtures/controlled-offer-browser.tsx"),
      server.warmupRequest("/src/test-fixtures/human-decision-browser.tsx"),
      server.warmupRequest("/src/test-fixtures/offer-routing-browser.tsx"),
      server.warmupRequest("/src/test-fixtures/offer-workflow-navigation-browser.tsx"),
    ]);
    await server.waitForRequestsIdle();
    console.log("Offer harness: preparing fixture HTML");
    const html = await server.transformIndexHtml(
      "/__offer-regression",
      `<!doctype html><html><body><div id="root"></div>
      <script type="module">
        import { mountOfferFixture } from "/src/test-fixtures/controlled-offer-browser.tsx";
        window.mountFixture = mountOfferFixture;
      </script></body></html>`,
    );
    const decisionHtml = await server.transformIndexHtml(
      "/__decision-regression",
      `<!doctype html><html><body><div id="root"></div>
      <script type="module">
        import { mountHumanDecisionFixture } from "/src/test-fixtures/human-decision-browser.tsx";
        window.mountFixture = mountHumanDecisionFixture;
      </script></body></html>`,
    );
    const routingHtml = await server.transformIndexHtml(
      "/__routing-regression",
      `<!doctype html><html><body><div id="root"></div>
      <script type="module">
        import { mountRoutingFixture } from "/src/test-fixtures/offer-routing-browser.tsx";
        window.mountFixture = mountRoutingFixture;
      </script></body></html>`,
    );
    const navigationHtml = await server.transformIndexHtml(
      "/__navigation-regression",
      `<!doctype html><html><body><div id="root"></div>
      <script type="module">
        import { mountOfferWorkflowNavigation } from "/src/test-fixtures/offer-workflow-navigation-browser.tsx";
        window.mountFixture = mountOfferWorkflowNavigation;
      </script></body></html>`,
    );
    let executablePath = puppeteer.executablePath();
    if (!existsSync(executablePath)) {
      try {
        executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
      } catch {
        throw new Error(
          "Chrome is required: install Puppeteer's Chrome or provide Chromium on PATH.",
        );
      }
    }
    console.log("Offer harness: launching Chromium");
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-background-networking"],
    });
    console.log("Offer harness: ready");
    return {
      async close() {
        await browser.close();
        await server.close();
        rmSync(cacheDir, { recursive: true, force: true });
      },
      async open(initial, allowedActions = [], width = 1100, mode = "offer") {
        const fixtures = {
          routing: { path: "/__routing-regression", html: routingHtml, target: "offer-routing" },
          navigation: {
            path: "/__navigation-regression",
            html: navigationHtml,
            target: "workflow-navigation",
          },
          decision: {
            path: "/__decision-regression",
            html: decisionHtml,
            target: "human-decision",
          },
          offer: { path: "/__offer-regression", html, target: "controlled-offer" },
        };
        const fixture = fixtures[mode];
        assert.ok(fixture, `Unknown fixture mode: ${mode}`);
        const context = await browser.createBrowserContext();
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        // Navigation includes Vite module loading on busy development hosts.
        // Keep action/selector timeouts at 10s so actual UI failures stay strict.
        page.setDefaultNavigationTimeout(30_000);
        await page.setViewport({ width, height: 900 });
        const snapshots = new Map([
          [`${job}/${workflow}`, clone(mode === "decision" ? initial.offerState : initial)],
        ]);
        const posts = [];
        let saveFailure = null;
        const violations = [];
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.setRequestInterception(true);
        page.on("request", async (request) => {
          if (request.isInterceptResolutionHandled()) return;
          const url = new URL(request.url());
          const reply = (body, status = 200) =>
            request.respond({
              status,
              contentType: "application/json",
              body: JSON.stringify(body),
            });
          try {
            if (url.origin === origin && url.pathname === fixture.path)
              return await request.respond({
                status: 200,
                contentType: "text/html",
                body: fixture.html,
              });
            // Browser interception is installed before navigation. No API requests
            // are forwarded, including reads, auth, providers and email delivery.
            if (url.pathname.startsWith("/api/")) {
              const match = url.pathname.match(
                /^\/api\/jobs\/(offer-ui-fixture-[\w-]+)\/candidate-workflows\/(offer-ui-fixture-[\w-]+)\/offer(-routing)?$/,
              );
              const key = match && `${match[1]}/${match[2]}`;
              const current = snapshots.get(key);
              if (url.origin !== origin || !current)
                throw new Error(`Unexpected API request: ${request.method()} ${url.pathname}`);
              if (mode === "routing") {
                if (request.method() === "GET")
                  return await reply(match[3] ? current.routingState : current.offerState);
                assert.equal(request.method(), "POST");
                assert.equal(match[3], "-routing");
                assert.ok(allowedActions.includes("recover_ownership"));
                const body = JSON.parse(request.postData());
                assert.equal(body.expectedRevision, current.routingState.workflowRevision);
                assert.equal(body.acknowledgeOwnershipRecovery, true);
                assert.ok(body.idempotencyKey?.length);
                posts.push({ key, body });
                const saved = clone(current);
                saved.routingState.workflowRevision++;
                saved.routingState.recovery = null;
                saved.routingState.configuration = {
                  ...saved.routingState.configuration,
                  ownerUserId: body.ownerUserId,
                  approverUserId: body.approverUserId,
                  senderUserId: body.senderUserId,
                  configuredAt: "2026-02-01T00:00:00Z",
                };
                if (["approved", "review_required"].includes(saved.offerState.offer.status))
                  saved.offerState.offer.status = "draft";
                snapshots.set(key, saved);
                return await reply(saved.routingState);
              }
              assert.equal(match[3], undefined);
              if (request.method() === "GET") return await reply(current);
              assert.equal(request.method(), "POST");
              const body = JSON.parse(request.postData());
              assert.ok(allowedActions.includes(body.action), `Unexpected action ${body.action}`);
              assert.equal(body.expectedRevision, current.workflowRevision);
              assert.ok(body.idempotencyKey?.length);
              posts.push({ key, body });
              if (body.action === "save_draft" && saveFailure) {
                const failure = saveFailure;
                saveFailure = null;
                return await reply({ error: "Synthetic save conflict. Please retry." }, failure);
              }
              const saved = clone(current);
              saved.workflowRevision++;
              if (body.action === "save_draft") {
                saved.history.push(clone(current.offer));
                saved.offer = {
                  id: `synthetic-saved-${posts.length}`,
                  version: current.offer.version + 1,
                  status: "draft",
                  terms: body.terms,
                  recipientEmail: current.offer.recipientEmail,
                  testOnly: true,
                  createdBy: "synthetic-owner",
                  createdAt: "2026-01-02T00:00:00.000Z",
                };
              } else if (body.action === "submit_review") {
                saved.offer.status = "review_required";
              } else if (body.action === "approve") {
                saved.offer.status = "approved";
                saved.offer.approvedBy = "synthetic-approver";
              } else if (body.action === "send") {
                saved.offer.status = "sent";
              } else if (body.action === "reconcile_delivery") {
                assert.equal(body.deliveryAttemptId, current.offer.deliveryAttemptId);
                assert.ok(current.canReconcile);
                assert.equal(body.offerId, current.offer.id);
                assert.equal(body.expectedVersion, current.offer.version);
                assert.equal(body.acknowledgeReconciliation, true);
                assert.ok(body.reason?.trim().length >= 10);
                assert.equal(body.deliveryResolution, "check_provider");
                const receipt = current.offer.providerDelivery?.messageId;
                if (receipt) saved.offer.status = "sent";
                saved.offer.deliveryReconciliation = {
                  outcome: receipt ? "provider_accepted" : "uncertain",
                  checkedAt: "2026-01-02T00:00:00Z",
                  checkedBy: "synthetic-owner",
                  reason: body.reason,
                  deliveryAttemptId: body.deliveryAttemptId,
                  offerId: body.offerId,
                  version: body.expectedVersion,
                  receiptIds: receipt ? [receipt] : [],
                };
              }
              // POST response and subsequent GET must agree; stale replay data
              // otherwise looks like an application cache regression.
              snapshots.set(key, saved);
              return await reply(saved);
            }
            // CSS's optional web font is replaced locally, not fetched.
            if (url.hostname === "fonts.googleapis.com")
              return await request.respond({ status: 200, contentType: "text/css", body: "" });
            if (url.origin !== origin && !["data:", "blob:"].includes(url.protocol))
              throw new Error(`External request blocked: ${url.origin}`);
            assert.ok(
              ["GET", "HEAD"].includes(request.method()),
              `Non-API mutation blocked: ${request.method()}`,
            );
            await request.continue();
          } catch (error) {
            violations.push(error.message);
            await request.abort("blockedbyclient");
          }
        });
        try {
          await page.goto(`${origin}${fixture.path}`, { waitUntil: "domcontentloaded" });
          await page.waitForFunction(() => typeof window.mountFixture === "function");
          await page.evaluate((initial) => {
            window.fixture = window.mountFixture(document.getElementById("root"), initial);
          }, initial);
          await page.waitForSelector(tid(fixture.target));
        } catch (error) {
          await context.close();
          throw new Error(
            `Fixture startup failed: ${error.message}; errors=${JSON.stringify(errors)}; blocked=${JSON.stringify(violations)}`,
            { cause: error },
          );
        }
        return {
          page,
          posts,
          failNextSave(status = 409) {
            saveFailure = status;
          },
          async snapshot(next, nextJob = job, nextWorkflow = workflow) {
            snapshots.set(
              `${nextJob}/${nextWorkflow}`,
              clone(mode === "decision" ? next.offerState : next),
            );
            await page.evaluate(
              ({ next, nextJob, nextWorkflow, job, workflow }) => {
                if (nextJob === job && nextWorkflow === workflow) window.fixture.snapshot(next);
                else window.fixture.switchContext(next, nextJob, nextWorkflow);
              },
              { next, nextJob, nextWorkflow, job, workflow },
            );
          },
          async check(expectedViolations = []) {
            assert.deepEqual(
              violations,
              expectedViolations,
              "All unexpected requests must fail the suite",
            );
            assert.deepEqual(errors, [], "Browser runtime errors must fail the suite");
          },
          async close() {
            await context.close();
          },
        };
      },
    };
  } catch (error) {
    if (browser) await browser.close();
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
    throw error;
  }
}

export async function fill(page, selector, value) {
  await page.waitForSelector(selector);
  await page.$eval(
    selector,
    (element, value) => {
      const prototype =
        element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    },
    value,
  );
  await page.waitForFunction(
    (selector, value) => document.querySelector(selector)?.value === value,
    {},
    selector,
    value,
  );
}
export async function absent(page, selector) {
  assert.equal(await page.$(selector), null, `Expected no ${selector}`);
}
export async function disabled(page, selector) {
  assert.equal(await page.$eval(selector, (el) => el.disabled), true);
}
export async function value(page, selector, expected) {
  await page.waitForFunction(
    (selector, expected) => document.querySelector(selector)?.value === expected,
    {},
    selector,
    expected,
  );
}

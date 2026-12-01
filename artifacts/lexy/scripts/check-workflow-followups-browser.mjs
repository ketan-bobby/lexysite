/**
 * Isolated browser pass for WorkflowFollowUps (real React component + generated hooks).
 *
 * Scope: component/network fixture only. NOT a signed-in full-app test and NOT live
 * provider acceptance. No real backend, database, auth, or email is used:
 *  - Vite dev server with configFile:false, its own temp cacheDir, no proxy.
 *  - Every browser request is intercepted BEFORE navigation. Only the fixture document,
 *    same-origin Vite module GETs, and the one follow-ups API path are served.
 *  - The follow-ups API is a synthetic in-Node state machine that survives page reloads.
 *  - Any other /api call, any external origin, or any unexpected method is denied and
 *    recorded as an attempt; the run fails unless that list is empty.
 *
 * Run (from artifacts/lexy):
 *   node --import ../../scripts/test-egress-guard.mjs scripts/check-workflow-followups-browser.mjs
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import puppeteer from "puppeteer";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.resolve(ROOT, "../..", "generated-artifacts", "workflow-followups-browser");
const PAGE_PATH = "/fixture-workflow-followups";
const API_PATH = "/api/jobs/fixture-job/candidate-workflows/fixture-workflow/follow-ups";
const SECTION = 'section[aria-label="Workflow follow-ups"]';
const RECIPIENT = "candidate@example.invalid";
const REVISION = 7;
const FUTURE_INPUT = "2030-01-02T09:30"; // datetime-local, UTC emulated -> 2030-01-02T09:30:00.000Z
const FUTURE_ISO = "2030-01-02T09:30:00.000Z";
const DUE_ISO = new Date(Date.now() - 60 * 60_000).toISOString().slice(0, 16) + ":00.000Z";
const DUE_INPUT = DUE_ISO.slice(0, 16);
const CSP =
  "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'none'; frame-src 'none'; form-action 'none'";

const freshState = () => ({
  recipient: RECIPIENT,
  blockedReason: null,
  held: [],
  followUps: [],
  readStatus: 200,
  nextId: 1,
  mutationQueue: [], // HTTP statuses consumed by the next POSTs (no state change on failure)
  idempotent: new Map(), // idempotencyKey -> stored success body
  posts: [], // every POST body the component sent, with the status returned
  reads: [], // every GET status returned
  attempts: [], // denied/unexpected requests (must stay empty)
  violations: [], // interception assertion failures
  pageErrors: [],
});

function applyMutation(state, input) {
  if (input.expectedRevision !== REVISION)
    return [409, { error: "Workflow revision changed. Reload and retry." }];
  if (input.action === "draft") {
    if (!input.subject || !input.body || !input.scheduledAt)
      return [400, { error: "Subject, message and schedule are required." }];
    if (input.id) {
      const item = state.followUps.find((f) => f.id === input.id);
      if (!item) return [404, { error: "Follow-up not found." }];
      if (item.version !== input.expectedVersion)
        return [409, { error: "Follow-up changed. Reload and retry." }];
      Object.assign(item, {
        subject: input.subject,
        body: input.body,
        scheduledAt: input.scheduledAt,
        status: "draft",
        approverId: null,
        expiresAt: null,
        version: item.version + 1,
      });
      return [200, { id: item.id }];
    }
    const id = `fu-${state.nextId++}`;
    state.followUps.push({
      id,
      version: 1,
      status: "draft",
      recipient: state.recipient,
      subject: input.subject,
      body: input.body,
      scheduledAt: input.scheduledAt,
      approverId: null,
      expiresAt: null,
      blockedReason: null,
    });
    return [200, { id }];
  }
  const item = state.followUps.find((f) => f.id === input.id);
  if (!item) return [404, { error: "Follow-up not found." }];
  if (item.version !== input.expectedVersion)
    return [409, { error: "Follow-up changed. Reload and retry." }];
  if (input.action === "approve") {
    if (input.acknowledgeUnknownCost !== true)
      return [400, { error: "Cost acknowledgement is required." }];
    if (!["draft", "approved"].includes(item.status))
      return [409, { error: "Follow-up is not approvable." }];
    Object.assign(item, {
      status: "approved",
      approverId: "fixture-approver",
      expiresAt: item.scheduledAt,
      version: item.version + 1,
    });
    return [200, { id: item.id }];
  }
  if (input.action === "send") {
    if (item.status !== "approved") return [409, { error: "Only approved follow-ups can send." }];
    if (Date.parse(item.scheduledAt) > Date.now())
      return [409, { error: "Scheduled time has not arrived." }];
    // Fake provider acceptance only. Inbox delivery is deliberately NOT confirmed.
    Object.assign(item, { status: "sent", version: item.version + 1 });
    return [200, { id: item.id }];
  }
  if (input.action === "cancel") {
    if (!["draft", "approved"].includes(item.status))
      return [409, { error: "Follow-up cannot be cancelled." }];
    Object.assign(item, { status: "cancelled", version: item.version + 1 });
    return [200, { id: item.id }];
  }
  return [400, { error: "Unknown action." }];
}

async function installInterception(page, state, origin, html) {
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = new URL(req.url());
    const reply = (status, body, contentType = "application/json") =>
      req.respond({
        status,
        contentType,
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    try {
      if (url.protocol === "data:" || url.protocol === "blob:") return await req.continue();
      if (url.origin !== origin) {
        state.attempts.push(`EXTERNAL ${req.method()} ${url.origin}${url.pathname}`);
        return await req.abort("blockedbyclient");
      }
      if (url.pathname === PAGE_PATH && req.method() === "GET")
        return await req.respond({
          status: 200,
          contentType: "text/html",
          headers: { "Content-Security-Policy": CSP },
          body: html,
        });
      if (url.pathname === "/favicon.ico") return await reply(404, "");
      if (url.pathname === API_PATH) {
        if (req.method() === "GET") {
          const status = state.readStatus;
          state.reads.push(status);
          if (status !== 200) return await reply(status, { error: "Synthetic read denial" });
          return await reply(200, {
            recipient: state.recipient,
            blockedReason: state.blockedReason,
            held: structuredClone(state.held),
            followUps: structuredClone(state.followUps),
          });
        }
        if (req.method() === "POST") {
          const input = JSON.parse(req.postData() || "{}");
          const record = { action: input.action, body: structuredClone(input), status: null };
          state.posts.push(record);
          const queued = state.mutationQueue.shift();
          if (queued !== undefined) {
            record.status = queued;
            return await reply(queued, { error: "Synthetic transient failure. Not applied." });
          }
          const cached = state.idempotent.get(input.idempotencyKey);
          if (cached) {
            record.status = 200;
            return await reply(200, { ...cached, replayed: true });
          }
          const [status, body] = applyMutation(state, input);
          record.status = status;
          if (status === 200) {
            const result = { ...body, replayed: false, autonomyExecutionEnabled: false };
            state.idempotent.set(input.idempotencyKey, result);
            return await reply(200, result);
          }
          return await reply(status, body);
        }
        state.attempts.push(`UNEXPECTED METHOD ${req.method()} ${url.pathname}`);
        return await reply(403, "Denied by fixture");
      }
      if (url.pathname.startsWith("/api/")) {
        state.attempts.push(`UNEXPECTED API ${req.method()} ${url.pathname}`);
        return await reply(403, "No backend in fixture");
      }
      // Same-origin Vite module/asset GETs only.
      if (req.method() !== "GET") {
        state.attempts.push(`UNEXPECTED NON-GET ${req.method()} ${url.pathname}`);
        return await req.abort("blockedbyclient");
      }
      return await req.continue();
    } catch (error) {
      state.violations.push(error.message);
      await req.abort().catch(() => {});
    }
  });
}

// ---- page helpers ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(60);
  }
  throw new Error(`timed out waiting for: ${label} (last=${JSON.stringify(last)})`);
}
const sectionText = (page) => page.$eval(SECTION, (el) => el.innerText).catch(() => "");
async function waitText(page, text, timeout = 8000) {
  await page.waitForFunction(
    (sel, t) => document.querySelector(sel)?.innerText.includes(t),
    { timeout },
    SECTION,
    text,
  );
}
async function findButton(page, text, scope = `${SECTION} button`) {
  for (const h of await page.$$(scope)) {
    if ((await h.evaluate((e) => e.textContent.trim())) === text) return h;
  }
  return null;
}
async function buttonState(page, text, scope) {
  const h = await findButton(page, text, scope);
  return h ? { present: true, disabled: await h.evaluate((e) => e.disabled) } : { present: false };
}
async function clickButton(page, text, scope) {
  const h = await findButton(page, text, scope);
  assert.ok(h, `button not found: "${text}"`);
  assert.equal(await h.evaluate((e) => e.disabled), false, `button disabled: "${text}"`);
  await h.click();
}
async function buttonTexts(page, scope = `${SECTION} button`) {
  return page.$$eval(scope, (els) => els.map((e) => e.textContent.trim()));
}
async function setText(page, label, value) {
  const el = await page.$(`[aria-label="${label}"]`);
  assert.ok(el, `field not found: ${label}`);
  await el.click();
  await page.keyboard.down("Control");
  await page.keyboard.press("a");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(value);
}
async function setDateTime(page, value) {
  // datetime-local cannot be typed reliably in headless Chrome; set through the native
  // setter and dispatch input so React's controlled state updates.
  await page.$eval(
    '[aria-label="Follow-up schedule"]',
    (el, v) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    value,
  );
}
async function checkbox(page) {
  return page.$(`${SECTION} article [role="checkbox"]`);
}
const checkboxChecked = async (page) =>
  (await checkbox(page))?.evaluate((e) => e.getAttribute("aria-checked") === "true");
async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}
async function remount(page) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(SECTION);
  await sleep(150);
}
const refresh = (page) => page.evaluate(() => window.fixture.refresh());

// ---- journey ----
const results = [];
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ step: name, status: "pass", ms: Date.now() - started });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ step: name, status: "fail", error: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
    throw error;
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const root = ROOT;
  const cacheDir = mkdtempSync(path.join(tmpdir(), "workflow-followups-browser-"));
  const server = await createServer({
    configFile: false,
    root,
    base: "/",
    cacheDir,
    plugins: [react(), tailwindcss()],
    optimizeDeps: {
      entries: [path.join(root, "src/test-fixtures/workflow-followups-browser.tsx")],
    },
    resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] },
    server: { host: "127.0.0.1", port: 0, hmr: false, proxy: {} },
    logLevel: "error",
  });
  let browser;
  let summary = null;
  try {
    // Defense in depth: this Vite server has NO application API or proxy.
    server.middlewares.use("/api", (_req, res) => {
      res.statusCode = 403;
      res.end("No backend in fixture");
    });
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const html = await server.transformIndexHtml(
      PAGE_PATH,
      `<!doctype html><html class="dark"><head>
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>*,*::before,*::after{animation:none!important;transition:none!important}</style>
      </head><body><div id="root"></div><script type="module">
      import * as entry from '/src/test-fixtures/workflow-followups-browser.tsx';
      window.fixture = entry.mountFollowUpFixture(document.getElementById('root'));
      </script></body></html>`,
    );
    let executablePath = puppeteer.executablePath();
    if (!existsSync(executablePath))
      executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      pipe: true,
      args: ["--no-sandbox", "--disable-background-networking"],
    });
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const state = freshState();
    page.setDefaultTimeout(8000);
    await page.setViewport({ width: 1280, height: 1000 });
    await page.setBypassServiceWorker(true);
    await page.emulateTimezone("UTC");
    page.on("pageerror", (e) => state.pageErrors.push(e.message));
    // Interception is installed BEFORE the first navigation.
    await installInterception(page, state, origin, html);

    await step("mount isolated fixture at /fixture-workflow-followups (empty state)", async () => {
      await page.goto(`${origin}${PAGE_PATH}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(SECTION);
      await waitText(page, "No separately approved follow-ups yet.");
      assert.ok((await sectionText(page)).includes(`Recipient: ${RECIPIENT}`));
      assert.equal(await page.$(`${SECTION} article`), null);
      await shot(page, "01-empty");
    });

    await step(
      "new draft: failed save (503) keeps same idempotency key on retry; stored text/time exact",
      async () => {
        await clickButton(page, "New check-in draft");
        await page.waitForSelector('[aria-label="Follow-up subject"]');
        await setText(page, "Follow-up subject", "Synthetic check-in 167");
        await setText(
          page,
          "Follow-up message",
          "Hello from the synthetic check-in.\nPlease reply to the controlled inbox.",
        );
        await setDateTime(page, FUTURE_INPUT);
        state.mutationQueue.push(503);
        await clickButton(page, "Save unapproved draft");
        await page.waitForSelector('[data-testid="followup-error-fixture-workflow"]');
        const alertText = await page.$eval(
          '[data-testid="followup-error-fixture-workflow"]',
          (e) => e.textContent,
        );
        assert.ok(alertText.includes("You can retry"), `alert text: ${alertText}`);
        assert.equal(state.followUps.length, 0, "503 must not create a follow-up");
        await shot(page, "02-save-503");
        await clickButton(page, "Save unapproved draft");
        await until(() => state.followUps.length === 1, "follow-up created after retry");
        await waitText(page, "Synthetic check-in 167");
        assert.equal(state.posts.length, 2, `POST count ${state.posts.length}`);
        const [first, second] = state.posts;
        assert.equal(first.status, 503);
        assert.equal(second.status, 200);
        assert.deepEqual(Object.keys(second.body).sort(), [
          "action",
          "body",
          "expectedRevision",
          "idempotencyKey",
          "scheduledAt",
          "subject",
        ]);
        assert.equal(
          first.body.idempotencyKey,
          second.body.idempotencyKey,
          "retry must reuse idempotency key",
        );
        assert.deepEqual(first.body, second.body);
        assert.equal(second.body.expectedRevision, REVISION);
        const item = state.followUps[0];
        assert.equal(item.subject, "Synthetic check-in 167");
        assert.equal(
          item.body,
          "Hello from the synthetic check-in.\nPlease reply to the controlled inbox.",
        );
        assert.equal(item.scheduledAt, FUTURE_ISO);
        assert.equal(item.status, "draft");
        assert.equal(item.version, 1);
        const expectedTime = await page.evaluate(
          (iso) => new Date(iso).toLocaleString(),
          FUTURE_ISO,
        );
        const text = await sectionText(page);
        assert.ok(
          text.includes("Hello from the synthetic check-in.") &&
            text.includes("Please reply to the controlled inbox."),
          "body text not rendered exactly",
        );
        assert.ok(
          text.includes(`To ${RECIPIENT} · ${expectedTime}`),
          `time not rendered: ${expectedTime}`,
        );
        assert.ok(text.includes("draft"));
        assert.equal((await page.$(`${SECTION} article`)) !== null, true);
        // Approval is gated on explicit acknowledgement.
        assert.deepEqual(
          await buttonState(page, "Approve one scheduled email", `${SECTION} article button`),
          { present: true, disabled: true },
        );
        assert.equal(await checkboxChecked(page), false);
        await shot(page, "03-draft-saved-unapproved");
      },
    );

    await step(
      "approve only after checkbox acknowledgement; POST has no new text; approved after reload; future schedule cannot send",
      async () => {
        await (await checkbox(page)).click();
        assert.equal(await checkboxChecked(page), true);
        assert.deepEqual(
          await buttonState(page, "Approve one scheduled email", `${SECTION} article button`),
          { present: true, disabled: false },
        );
        await clickButton(page, "Approve one scheduled email", `${SECTION} article button`);
        await until(() => state.followUps[0]?.status === "approved", "approved server state");
        const approve = state.posts.at(-1);
        assert.deepEqual(Object.keys(approve.body).sort(), [
          "acknowledgeUnknownCost",
          "action",
          "expectedRevision",
          "expectedVersion",
          "id",
          "idempotencyKey",
        ]);
        assert.equal(approve.body.action, "approve");
        assert.equal(approve.body.id, "fu-1");
        assert.equal(approve.body.expectedVersion, 1);
        assert.equal(approve.body.expectedRevision, REVISION);
        assert.equal(approve.body.acknowledgeUnknownCost, true);
        assert.ok(
          typeof approve.body.idempotencyKey === "string" && approve.body.idempotencyKey.length > 0,
        );
        await waitText(page, "Approve again");
        assert.equal(state.followUps[0].approverId, "fixture-approver");
        await remount(page);
        await waitText(page, "approved");
        assert.equal(await checkboxChecked(page), false);
        assert.deepEqual(
          await buttonState(page, "Send approved email now", `${SECTION} article button`),
          { present: true, disabled: true },
          "future schedule must not be sendable",
        );
        assert.equal((await buttonState(page, "New check-in draft")).disabled, false);
        await shot(page, "04-approved-after-reload-future-send-disabled");
      },
    );

    await step(
      "edit approved draft to a due schedule: unapproved, acknowledgement reset after reload",
      async () => {
        await clickButton(page, "Edit draft", `${SECTION} article button`);
        await page.waitForSelector('[aria-label="Follow-up subject"]');
        await setText(page, "Follow-up subject", "Synthetic check-in 167 revised");
        await setText(page, "Follow-up message", "Revised synthetic message.\nStill no links.");
        await setDateTime(page, DUE_INPUT);
        const postsBeforeEdit = state.posts.length;
        await clickButton(page, "Save unapproved draft");
        // Version chain: draft v1 -> approve v2 -> edit v3.
        await until(
          () => state.posts.length > postsBeforeEdit && state.followUps[0]?.version === 3,
          "edit saved as draft version 3",
        );
        const edit = state.posts.at(-1);
        assert.equal(edit.body.action, "draft");
        assert.equal(edit.body.id, "fu-1");
        assert.equal(edit.body.expectedVersion, 2);
        assert.equal(edit.body.expectedRevision, REVISION);
        assert.equal(state.followUps[0].status, "draft");
        assert.equal(state.followUps[0].approverId, null);
        assert.equal(state.followUps[0].scheduledAt, DUE_ISO);
        await waitText(page, "Revised synthetic message.");
        await remount(page);
        await waitText(page, "Revised synthetic message.");
        const text = await sectionText(page);
        assert.ok(
          text.includes("Synthetic check-in 167 revised") && text.includes("draft"),
          "revised draft not rendered",
        );
        assert.equal(await checkboxChecked(page), false, "acknowledgement must reset");
        assert.deepEqual(
          await buttonState(page, "Approve one scheduled email", `${SECTION} article button`),
          { present: true, disabled: true },
        );
        await shot(page, "05-edited-draft-unapproved");
      },
    );

    await step(
      "approve then send due follow-up: provider accepted, inbox NOT confirmed; reload keeps sent",
      async () => {
        await (await checkbox(page)).click();
        await clickButton(page, "Approve one scheduled email", `${SECTION} article button`);
        await until(
          () => state.followUps[0]?.status === "approved" && state.followUps[0]?.version === 4,
          "approved version 4",
        );
        assert.equal(state.posts.at(-1).body.expectedVersion, 3);
        await waitText(page, "Send approved email now");
        await clickButton(page, "Send approved email now", `${SECTION} article button`);
        await until(() => state.followUps[0]?.status === "sent", "sent server state");
        const send = state.posts.at(-1).body;
        assert.deepEqual(Object.keys(send).sort(), [
          "action",
          "expectedRevision",
          "expectedVersion",
          "id",
          "idempotencyKey",
        ]);
        assert.equal(send.action, "send");
        assert.equal(send.expectedVersion, 4);
        await waitText(page, "Provider accepted this message; inbox delivery is not confirmed.");
        await remount(page);
        await waitText(page, "Provider accepted this message; inbox delivery is not confirmed.");
        assert.equal(
          await findButton(page, "Send approved email now", `${SECTION} article button`),
          null,
        );
        assert.equal(
          await findButton(page, "Approve one scheduled email", `${SECTION} article button`),
          null,
        );
        await shot(page, "06-sent-provider-accepted");
      },
    );

    await step(
      "blocked snapshot (candidate replied/declined): held legacy, approved visible, send and new draft disabled",
      async () => {
        state.blockedReason = "Candidate replied or declined contact.";
        state.held = [
          {
            id: "held-1",
            subject: "Legacy subject",
            body: "Legacy held body",
            reason: "Candidate replied",
          },
        ];
        state.followUps = [
          {
            id: "fu-blocked",
            version: 3,
            status: "approved",
            recipient: RECIPIENT,
            subject: "Blocked approved",
            body: "Blocked approved body",
            scheduledAt: DUE_ISO,
            approverId: "fixture-approver",
            expiresAt: DUE_ISO,
            blockedReason: null,
          },
        ];
        await refresh(page);
        await waitText(page, "Candidate replied or declined contact.");
        await waitText(page, "Held legacy message: Legacy subject");
        assert.deepEqual(await buttonState(page, "Prepare separate check-in draft"), {
          present: true,
          disabled: true,
        });
        assert.deepEqual(await buttonState(page, "New check-in draft"), {
          present: true,
          disabled: true,
        });
        const article = `${SECTION} article button`;
        assert.ok(
          (await sectionText(page)).includes("Blocked approved"),
          "approved item must stay visible",
        );
        assert.deepEqual(await buttonState(page, "Send approved email now", article), {
          present: true,
          disabled: true,
        });
        assert.deepEqual(await buttonState(page, "Approve again", article), {
          present: true,
          disabled: true,
        });
        assert.deepEqual(await buttonState(page, "Edit draft", article), {
          present: true,
          disabled: true,
        });
        results.push({
          step: "blocked snapshot button inventory",
          buttons: await buttonTexts(page, article),
        });
        await shot(page, "07-blocked-held");
      },
    );

    await step(
      "unknown and claimed: warning only, no edit/cancel/approve/send/resend",
      async () => {
        state.blockedReason = null;
        state.held = [];
        state.followUps = [
          {
            id: "fu-unknown",
            version: 4,
            status: "unknown",
            recipient: RECIPIENT,
            subject: "Unknown outcome",
            body: "Unknown body",
            scheduledAt: DUE_ISO,
            approverId: "fixture-approver",
            expiresAt: null,
            blockedReason: null,
          },
          {
            id: "fu-claimed",
            version: 2,
            status: "claimed",
            recipient: RECIPIENT,
            subject: "Claimed outcome",
            body: "Claimed body",
            scheduledAt: DUE_ISO,
            approverId: "fixture-approver",
            expiresAt: null,
            blockedReason: null,
          },
        ];
        await refresh(page);
        await until(
          async () => (await sectionText(page)).split("Outcome unconfirmed.").length - 1 === 2,
          "two unconfirmed warnings",
        );
        const articles = await page.$$(`${SECTION} article`);
        assert.equal(articles.length, 2);
        for (const a of articles) {
          const labels = await a.$$eval("button", (els) => els.map((e) => e.textContent.trim()));
          assert.deepEqual(labels, [], `unexpected actions on unconfirmed item: ${labels}`);
          assert.equal(await a.$('[role="checkbox"]'), null);
        }
        await shot(page, "08-unknown-claimed");
      },
    );

    await step(
      "read 403 after successful read hides cached recipient/message/actions; fresh read recovers",
      async () => {
        assert.ok(
          (await sectionText(page)).includes("Unknown body"),
          "precondition: cached data visible",
        );
        state.readStatus = 403;
        await refresh(page);
        await page.waitForSelector('[data-testid="followup-read-error-fixture-workflow"]');
        const text = await sectionText(page);
        assert.ok(!text.includes(RECIPIENT), "recipient must be hidden");
        assert.ok(
          !text.includes("Unknown body") && !text.includes("Claimed body"),
          "cached message must be hidden",
        );
        assert.equal(await page.$(`${SECTION} article`), null);
        assert.equal(await findButton(page, "New check-in draft"), null);
        await shot(page, "09-read403-hidden");
        state.readStatus = 200;
        await refresh(page);
        await until(
          async () =>
            (await page.$('[data-testid="followup-read-error-fixture-workflow"]')) === null,
          "read error cleared",
        );
        await waitText(page, "Unknown body");
        assert.ok((await sectionText(page)).includes(`Recipient: ${RECIPIENT}`));
        assert.equal(await page.$$eval(`${SECTION} article`, (els) => els.length), 2);
        await shot(page, "10-read-recovered");
      },
    );

    summary = {
      results,
      posts: state.posts.map((p) => ({
        action: p.action,
        status: p.status,
        keys: Object.keys(p.body).sort(),
      })),
      reads: state.reads,
      attempts: state.attempts,
      violations: state.violations,
      pageErrors: state.pageErrors,
    };
    assert.deepEqual(state.attempts, [], "denied/unexpected requests were attempted");
    assert.deepEqual(state.violations, [], "interception violations");
    assert.deepEqual(state.pageErrors, [], "uncaught page errors");
    await context.close();
    console.log("ALL STEPS PASSED");
  } catch (error) {
    summary = { ...(summary ?? {}), failed: error.message, results };
    throw error;
  } finally {
    writeFileSync(path.join(OUT, "report.json"), JSON.stringify(summary ?? { results }, null, 2));
    await browser?.close();
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

main().then(
  () => {
    console.log(`Evidence: ${OUT}`);
  },
  (error) => {
    console.error(error);
    console.log(`Evidence: ${OUT}`);
    process.exitCode = 1;
  },
);

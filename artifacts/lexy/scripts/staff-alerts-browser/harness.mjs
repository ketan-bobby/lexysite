import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import puppeteer from "puppeteer";

export const staff = {
  id: "synthetic-hr-a",
  name: "Synthetic HR",
  email: "hr@example.invalid",
  tenantId: "synthetic-employer",
  role: "recruiter",
  createdAt: "2026-01-01T00:00:00Z",
};
export const notification = (id = "notice-a", overrides = {}) => ({
  id,
  type: "offer_review_required",
  title: `Synthetic alert ${id}`,
  message: "Synthetic staff action",
  actionUrl: null,
  isRead: false,
  createdAt: "2026-01-01T12:00:00Z",
  ...overrides,
});
export const entry = {
  workflowId: "synthetic-workflow",
  jobId: "synthetic-job",
  candidateName: "Synthetic Candidate",
  jobTitle: "Synthetic Engineer",
  employerName: "Synthetic Employer",
  mode: "external",
  nextAction: "external_handoff",
  status: "awaiting_employer",
  roles: ["owner"],
  warnings: [],
  testOnly: true,
  updatedAt: "2026-01-01T12:00:00Z",
};
const routing = {
  configuration: null,
  workflowRevision: 1,
  people: [],
  canConfigure: false,
  handoffStatus: "unconfigured",
  packet: null,
  recovery: null,
};
export const bell = 'button[aria-label^="Notifications"]';
export const tid = (id) => `[data-testid="${id}"]`;
export const output = path.resolve(
  import.meta.dirname,
  "../../../../generated-artifacts/staff-alerts-browser",
);

export async function startHarness(base = "/") {
  const root = path.resolve(import.meta.dirname, "../..");
  const cacheDir = mkdtempSync(path.join(tmpdir(), "lexy-staff-alerts-"));
  let server;
  let browser;
  try {
    server = await createServer({
      configFile: false,
      root,
      base,
      cacheDir,
      optimizeDeps: { entries: [path.join(root, "src/test-fixtures/staff-alerts-browser.tsx")] },
      plugins: [react(), tailwindcss()],
      resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] },
      server: { host: "127.0.0.1", port: 0, hmr: false, proxy: {} },
      logLevel: "error",
    });
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const html = await server.transformIndexHtml(
      base,
      `<!doctype html><html><head><link rel="icon" href="data:,"></head><body>
      <div id="root"></div><script type="module">
      import { mountStaffAlertsFixture } from "${base}src/test-fixtures/staff-alerts-browser.tsx";
      window.mountFixture = mountStaffAlertsFixture;
      </script></body></html>`,
    );
    let executablePath = puppeteer.executablePath();
    if (!existsSync(executablePath)) {
      executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    }
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      pipe: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-background-networking"],
    });
    mkdirSync(output, { recursive: true });
    return {
      async open(route = "/notifications", initial = {}) {
        const context = await browser.createBrowserContext();
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await page.setViewport({ width: 1280, height: 950 });
        // Control only the production 30-second notification interval. Do not
        // shorten it in app code or sleep for real polling cycles in the test.
        await page.evaluateOnNewDocument(() => {
          const set = window.setInterval.bind(window);
          const clear = window.clearInterval.bind(window);
          const polls = new Map();
          let baseline = new Set();
          let next = -1;
          window.setInterval = (fn, delay, ...args) => {
            if (delay !== 30000) return set(fn, delay, ...args);
            const id = next--;
            polls.set(id, () => fn(...args));
            return id;
          };
          window.clearInterval = (id) => {
            polls.delete(id);
            clear(id);
          };
          window.alertPolls = {
            // Vite itself owns a 30s client timer before React mounts. Keep it
            // out of the app's polling assertions without hiding any app timers.
            markBaseline: () => {
              baseline = new Set(polls.keys());
            },
            size: () => [...polls.keys()].filter((id) => !baseline.has(id)).length,
            tick: () =>
              [...polls].forEach(([id, fn]) => {
                if (!baseline.has(id)) fn();
              }),
          };
        });
        const state = {
          user: { ...staff },
          count: 0,
          items: [],
          countStatus: 200,
          historyStatus: 200,
          readStatus: 200,
          portalItems: [],
          hold: false,
          ...initial,
        };
        const requests = [];
        const held = [];
        const violations = [];
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("requestfailed", (request) => {
          if (request.failure()?.errorText !== "net::ERR_ABORTED")
            violations.push(`Request failed: ${request.url()}`);
        });
        await page.setRequestInterception(true);
        page.on("request", async (request) => {
          const url = new URL(request.url());
          const reply = (status, body, headers = {}) =>
            request.respond({
              status,
              contentType: "application/json",
              headers,
              body: JSON.stringify(body),
            });
          try {
            if (url.origin !== origin) {
              if (["data:", "blob:"].includes(url.protocol)) return await request.continue();
              // CSS imports a font; do not contact even this external service.
              if (url.hostname === "fonts.googleapis.com")
                return await request.respond({ status: 200, contentType: "text/css", body: "" });
              throw new Error(`External traffic: ${url.origin}`);
            }
            // Only an explicit allowlist of static fixture assets reaches Vite.
            // No unknown API request ever falls through to a real backend.
            const local = url.pathname.startsWith(base)
              ? `/${url.pathname.slice(base.length)}`
              : url.pathname;
            const api = local.startsWith("/api/") ? local : url.pathname;
            if (api.startsWith("/api/")) {
              if (
                (api.startsWith("/api/user-notifications") || api.startsWith("/api/portal/")) &&
                url.pathname !== `${base}${api.slice(1)}`
              )
                throw new Error(`Notification request escaped base: ${url.pathname}`);
              requests.push({
                path: api,
                search: url.search,
                method: request.method(),
                actor: state.user?.id,
              });
              const isCount = api === "/api/user-notifications/unread-count";
              const isHistory = api === "/api/user-notifications";
              if (request.method() === "GET") {
                if (isCount || isHistory) {
                  const status = isCount ? state.countStatus : state.historyStatus;
                  const body = structuredClone(
                    status !== 200
                      ? { error: "Synthetic unavailable" }
                      : isCount
                        ? { count: state.count }
                        : state.items,
                  );
                  const respond = () => reply(status, body);
                  if (state.hold) {
                    held.push(respond);
                    return;
                  }
                  return await respond();
                }
                if (api === "/api/auth/me") return await reply(200, state.user);
                if (api === "/api/agents") return await reply(200, { agents: [] });
                if (api === "/api/portal/learning-growth")
                  return await reply(200, { available: false });
                if (api === "/api/portal/notifications") return await reply(200, state.portalItems);
                if (api === "/api/offer-inbox")
                  return await reply(200, { items: [entry], nextCursor: null });
                if (api === `/api/offer-inbox/${entry.workflowId}`)
                  return await reply(200, { entry, routing });
                const workflow = `/api/jobs/${entry.jobId}/candidate-workflows/${entry.workflowId}`;
                if (api === `${workflow}/offer-routing`) return await reply(200, routing);
                if (api === `${workflow}/offer`)
                  return await reply(200, {
                    offer: null,
                    history: [],
                    workflowRevision: 1,
                    eligible: false,
                  });
              }
              if (
                request.method() === "POST" &&
                /^\/api\/user-notifications\/(?:read-all|[^/]+\/read)$/.test(api)
              ) {
                if (state.readStatus === 200) {
                  const all = api.endsWith("/read-all");
                  const id = api.split("/").at(-2);
                  state.items = state.items.map((n) =>
                    all || n.id === id ? { ...n, isRead: true } : n,
                  );
                  state.count = state.items.filter((n) => !n.isRead).length;
                }
                return await reply(state.readStatus, { ok: state.readStatus === 200 });
              }
              throw new Error(`Unexpected API: ${request.method()} ${api}`);
            }
            if (request.isNavigationRequest())
              return await request.respond({ status: 200, contentType: "text/html", body: html });
            if (
              request.method() !== "GET" ||
              (!/^\/(?:src\/|@|node_modules\/)/.test(local) && local !== "/lexy-logo.png")
            )
              throw new Error(`Unexpected asset: ${request.method()} ${local}`);
            return await request.continue();
          } catch (error) {
            violations.push(error.message);
            await request.abort("blockedbyclient").catch(() => {});
          }
        });
        await page.goto(`${origin}${base}${route.replace(/^\//, "")}`, {
          waitUntil: "domcontentloaded",
        });
        await page.waitForFunction(() => typeof window.mountFixture === "function");
        await page.evaluate(() => {
          window.alertPolls.markBaseline();
          window.fixture = window.mountFixture(document.getElementById("root"));
        });
        await page.waitForSelector(bell);
        return {
          page,
          state,
          requests,
          held,
          path: (route) => `${base}${route.replace(/^\//, "")}`,
          text: () => page.evaluate(() => document.body.innerText),
          async waitText(text) {
            await page.waitForFunction((s) => document.body.innerText.includes(s), {}, text);
          },
          tick: () => page.evaluate(() => window.alertPolls.tick()),
          async release() {
            await Promise.all(held.splice(0).map((reply) => reply()));
          },
          async switchActor(user) {
            state.user = user;
            await page.evaluate((u) => window.fixture.switchActor(u), user);
          },
          check() {
            assert.deepEqual(violations, [], "No unexpected API/provider/asset traffic");
            assert.deepEqual(errors, [], "No browser runtime errors");
          },
          close: () => context.close(),
        };
      },
      async close() {
        await browser.close();
        await server.close();
        rmSync(cacheDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await browser?.close();
    await server?.close();
    rmSync(cacheDir, { recursive: true, force: true });
    throw error;
  }
}

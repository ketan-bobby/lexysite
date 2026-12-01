import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import puppeteer from "puppeteer";

export const schedule = {
  id: "synthetic-calendar-interview",
  version: `v1_${"a".repeat(64)}`,
  status: "confirmed",
  scheduledAt: "2035-11-01T10:15:00.000Z",
  durationMinutes: 45,
};
export const ready = {
  scheduleId: schedule.id,
  version: schedule.version,
  scheduledAt: schedule.scheduledAt,
  durationMinutes: schedule.durationMinutes,
  recipientEmail: "candidate@example.invalid",
  status: "not_sent",
  acceptedAt: null,
};
const actor = {
  id: "synthetic-invitation-staff",
  tenantId: "synthetic-invitation-tenant",
  email: "staff@example.invalid",
  name: "Synthetic staff",
  role: "platform_admin",
  createdAt: "2026-01-01T00:00:00.000Z",
};
export const selector = (name) => `[data-testid="${name}"]`;
export const invite = selector(`button-candidate-invitation-${schedule.id}`);
export const review = selector("button-review-invitation");
export const confirm = selector("button-confirm-send-invitation");
export const reload = selector("button-reload-invitation");
export async function enabled(page, target, expected = true) {
  await page.waitForFunction(
    (target, expected) => document.querySelector(target)?.disabled === !expected,
    {},
    target,
    expected,
  );
}
export async function absent(page, target) {
  await page.waitForFunction((target) => !document.querySelector(target), {}, target);
}

export async function startHarness() {
  const root = path.resolve(import.meta.dirname, "../..");
  const cacheDir = mkdtempSync(path.join(tmpdir(), "lexy-outlook-invitation-"));
  const entry = "/src/test-fixtures/outlook-invitation-browser.tsx";
  const sharedToastPath = `/@fs${path.resolve(root, "../../lib/react-hooks/src/use-toast.ts")}`;
  const fixturePath = "/__outlook-invitation-regression";
  const apiPath = `/api/outlook-calendar/schedules/${schedule.id}/invitation`;
  const server = await createServer({
    configFile: false,
    root,
    base: "/",
    cacheDir,
    optimizeDeps: { entries: [path.join(root, entry)] },
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] },
    server: { host: "127.0.0.1", port: 0, hmr: false, proxy: {} },
    logLevel: "error",
  });
  let browser;
  try {
    server.middlewares.use("/api", (_req, res) => {
      res.statusCode = 403;
      res.end("No backend exists in this fixture server.");
    });
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    await server.warmupRequest(entry);
    await server.waitForRequestsIdle();
    const html = await server.transformIndexHtml(
      fixturePath,
      `<!doctype html><html><head><link rel="icon" href="data:,">
      <style>*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}</style></head>
      <body><div id="root"></div><script type="module">
      import { mountInvitationFixture } from "${entry}";
      window.mountFixture = mountInvitationFixture;
      </script></body></html>`,
    );
    let executablePath = puppeteer.executablePath();
    if (!existsSync(executablePath))
      executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      pipe: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-background-networking"],
    });
    return {
      async close() {
        await browser.close();
        await server.close();
        rmSync(cacheDir, { recursive: true, force: true });
      },
      async open({ status = ready, native = schedule, outcome = "accepted" } = {}) {
        const context = await browser.createBrowserContext();
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.setDefaultNavigationTimeout(30_000);
        await page.setViewport({ width: 1100, height: 900 });
        await page.emulateTimezone("America/New_York");
        await page.evaluateOnNewDocument(() => {
          Date.now = () => Date.parse("2035-10-01T12:00:00Z");
        });
        let current = structuredClone(status);
        let held = null;
        const posts = [],
          reads = [],
          violations = [],
          errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        // A new incognito context has no cookies, localStorage or service workers.
        await page.setBypassServiceWorker(true);
        await page.setRequestInterception(true);
        page.on("request", async (request) => {
          if (request.isInterceptResolutionHandled()) return;
          try {
            const url = new URL(request.url());
            assert.equal(request.headers().authorization, undefined, "No credentials allowed");
            assert.equal(request.headers().cookie, undefined, "No session cookies allowed");
            const reply = (body, status = 200) =>
              request.respond({
                status,
                contentType: "application/json",
                body: JSON.stringify(body),
              });
            if (url.origin === origin && url.pathname === "/api/auth/me" && !url.search) {
              assert.equal(request.method(), "GET");
              return await reply(actor);
            }
            if (url.origin === origin && url.pathname === apiPath && !url.search) {
              if (request.method() === "GET") {
                reads.push(structuredClone(current));
                return await reply(current);
              }
              assert.equal(request.method(), "POST");
              assert.ok(outcome !== "forbidden", "This scenario must never send");
              const body = JSON.parse(request.postData());
              assert.match(current.recipientEmail, /^[^@]+@example\.invalid$/);
              assert.deepEqual(body, {
                confirm: true,
                expectedVersion: current.version,
                expectedRecipientEmail: current.recipientEmail,
              });
              posts.push(body);
              const finish = async () => {
                if (outcome === "lost") return request.abort("failed");
                if (outcome === "conflict")
                  return reply({ error: "Synthetic revision conflict" }, 409);
                current = {
                  ...current,
                  status: outcome === "needs_review" ? "needs_review" : "accepted",
                  acceptedAt: outcome === "needs_review" ? null : "2030-01-01T12:00:00Z",
                };
                return reply(current);
              };
              // Hold every mutation until the test deliberately releases it.
              held = finish;
              return;
            }
            if (url.origin === origin && url.pathname === fixturePath && request.method() === "GET")
              return await request.respond({ status: 200, contentType: "text/html", body: html });
            if (
              url.origin === "https://fonts.googleapis.com" &&
              url.pathname === "/css2" &&
              request.method() === "GET" &&
              request.resourceType() === "stylesheet"
            )
              return await request.respond({ status: 200, contentType: "text/css", body: "" });
            // Only module/CSS assets may reach the fixture-only Vite server.
            // Fetch/XHR, unknown local endpoints, OAuth and Graph are never forwarded.
            assert.equal(url.origin, origin, "External request blocked");
            assert.equal(request.method(), "GET", "Non-fixture mutation blocked");
            assert.ok(
              ["script", "stylesheet", "font"].includes(request.resourceType()),
              "Unknown endpoint blocked",
            );
            assert.ok(
              url.pathname.startsWith(`/@fs${cacheDir}/deps/`) ||
                // Auth's shared toast hook is source, not an optimized dependency.
                // Permit this exact GET script only, never arbitrary workspace files.
                (request.resourceType() === "script" && url.pathname === sharedToastPath) ||
                /^\/(?:src\/|node_modules\/|@vite\/client$|@react-refresh$|@id\/|@fs\/.*\/node_modules\/)/.test(
                  url.pathname,
                ),
              `Unknown asset endpoint blocked: ${url.pathname}`,
            );
            await request.continue();
          } catch (error) {
            violations.push(error.message);
            await request.abort("blockedbyclient");
          }
        });
        try {
          await page.goto(`${origin}${fixturePath}`, { waitUntil: "domcontentloaded" });
          await page.waitForFunction(() => typeof window.mountFixture === "function");
          await page.evaluate(
            ({ initial, actor }) => {
              window.fixture = window.mountFixture(document.getElementById("root"), initial, actor);
            },
            { initial: native, actor },
          );
          // Also supports non-confirmed schedules where the component renders nothing.
          await page.waitForSelector('[data-testid="fixture-invitation-ready"]');
        } catch (error) {
          await context.close();
          throw new Error(`${error.message}; errors=${errors}; blocked=${violations}`, {
            cause: error,
          });
        }
        return {
          page,
          posts,
          reads,
          violations,
          async release() {
            assert.ok(held, "Expected a held mutation");
            const finish = held;
            held = null;
            await finish();
          },
          setStatus(next) {
            current = structuredClone(next);
          },
          async snapshot(next) {
            await page.evaluate((next) => window.fixture.snapshot(next), next);
          },
          async focus() {
            await Promise.all([
              page.waitForResponse(
                (response) =>
                  response.url() === `${origin}${apiPath}` && response.request().method() === "GET",
              ),
              page.evaluate(() => window.dispatchEvent(new Event("focus"))),
            ]);
          },
          async check(expectedViolationCount = 0) {
            assert.equal(violations.length, expectedViolationCount, violations.join("\n"));
            assert.deepEqual(errors, [], "Browser runtime errors");
            assert.equal(held, null, "No unresolved mutation may be left behind");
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

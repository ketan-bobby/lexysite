import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import puppeteer from "puppeteer";

export const prefix = "/api/partner-review/v1/interview-requests";
export const requestId = "synthetic-request";
export const tid = (id) => `[data-testid="${id}"]`;
export const hashes = {
  prepare: "a".repeat(64),
  invitation: "b".repeat(64),
  report: "c".repeat(64),
};
export const actor = {
  id: "synthetic-owner",
  tenantId: "synthetic-employer",
  role: "tenant_admin",
  name: "Synthetic operator",
  email: "operator@example.invalid",
};
export const report = {
  version: 7,
  summary: "PRIVATE exact synthetic projection",
  competencies: [{ name: "Planning", evidence: "PRIVATE synthetic evidence" }],
  limitations: ["Synthetic UI evidence only"],
};
export function operation() {
  return {
    request: {
      id: requestId,
      externalApplicationId: "private-application",
      externalCandidateId: "private-candidate-ref",
      selectionRef: "private-selection",
      job: {
        externalId: "private-job-ref",
        title: "Synthetic role",
        brief: "PRIVATE partner brief",
        revision: "brief-revision-one",
        approvalRef: "private-approval-ref",
      },
    },
    setup: {
      jobId: "synthetic-job",
      candidateId: "synthetic-candidate",
      jobStatus: "approved",
      candidateName: "PRIVATE Synthetic Candidate",
      plans: [{ id: "synthetic-plan", title: "Synthetic reviewed plan" }],
    },
    status: {
      requestId,
      externalApplicationId: "private-application",
      invitation: { status: "not_sent", reportedAt: null },
      interview: { status: "awaiting_review", completedAt: null },
      reportStatus: "awaiting_review",
      report: null,
    },
    preparation: null,
    invitation: null,
    reportReview: { expectedVersion: 7, reviewHash: hashes.report, report },
  };
}

// This reducer is a UI fixture, not a reimplementation or proof of server
// authorization. Each scenario separately checks the exact command sent.
function mutate(state, body) {
  const op = state.op;
  switch (body.action) {
    case "prepare":
      op.status.interview.status = "prepared";
      op.invitation = {
        recipient: "candidate@example.invalid",
        reviewHash: hashes.invitation,
        planTitle: "Synthetic reviewed plan",
      };
      return { status: "prepared" };
    case "release_invitation":
      op.status.invitation.status = "ready_to_share";
      return {
        status: "ready_to_share",
        roomUrl: "https://room.example.invalid/PRIVATE-room",
        recipient: op.invitation.recipient,
      };
    case "record_invitation_sent":
      op.status.invitation.status = "staff_reported_sent";
      return { status: "staff_reported_sent" };
    case "send_invitation":
      op.status.invitation.status = "review_required";
      return { status: "review_required" };
    case "approve_report":
      op.status.reportStatus = "approved";
      op.reportReview.expectedVersion++;
      return { status: "approved" };
    case "withdraw_report":
      op.status.reportStatus = "withdrawn";
      op.reportReview.expectedVersion++;
      return { status: "withdrawn" };
    default:
      throw new Error(`Unexpected QOR action: ${body.action}`);
  }
}

export async function startHarness() {
  const root = path.resolve(import.meta.dirname, "../..");
  const fixture = path.join(root, "src/test-fixtures/qor-browser.tsx");
  const cacheDir = mkdtempSync(path.join(tmpdir(), "qor-browser-"));
  let server, browser;
  try {
    server = await createServer({
      configFile: false,
      root,
      base: "/",
      cacheDir,
      plugins: [react(), tailwindcss()],
      optimizeDeps: { entries: [fixture] },
      resolve: {
        alias: [
          { find: "@/components/layout/AppLayout", replacement: fixture },
          { find: "@", replacement: path.join(root, "src") },
        ],
        dedupe: ["react", "react-dom"],
      },
      server: { host: "127.0.0.1", port: 0, hmr: false, proxy: {} },
      logLevel: "error",
    });
    // No API server, database, application proxy or provider adapter is started.
    server.middlewares.use("/api", (_req, res) => {
      res.statusCode = 403;
      res.end("No backend in synthetic fixture");
    });
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const html = await server.transformIndexHtml(
      "/qor",
      `<!doctype html><html><head><link rel="icon" href="data:,"><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head>
      <body><div id="root"></div><script type="module">
      import { mountQorFixture } from "/src/test-fixtures/qor-browser.tsx";
      window.fixture = mountQorFixture(document.getElementById("root"));
      </script></body></html>`,
    );
    let executablePath = puppeteer.executablePath();
    if (!existsSync(executablePath))
      executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      pipe: true,
      args: ["--no-sandbox", "--disable-background-networking", "--disable-setuid-sandbox"],
    });
    return {
      async open({ mobile = false } = {}) {
        const context = await browser.createBrowserContext();
        const page = await context.newPage();
        const state = {
          actor: structuredClone(actor),
          op: operation(),
          posts: [],
          reads: [],
          deniedReads: [],
          deniedPath: null,
          readStatus: 200,
          writeStatus: 200,
          violations: [],
          errors: [],
        };
        page.setDefaultTimeout(8000);
        await page.setViewport({ width: mobile ? 390 : 1280, height: 900 });
        await page.setBypassServiceWorker(true);
        page.on("pageerror", (error) => state.errors.push(error.message));
        await page.setRequestInterception(true);
        page.on("request", async (req) => {
          const url = new URL(req.url());
          const reply = (body, status = 200) =>
            req.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
          try {
            assert.equal(url.origin, origin, "Unknown outbound origin blocked");
            const p = url.pathname;
            if (p === "/qor" && req.method() === "GET")
              return await req.respond({
                status: 200,
                contentType: "text/html",
                headers: {
                  "Content-Security-Policy":
                    "default-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'none'; frame-src 'none'; form-action 'none'",
                },
                body: html,
              });
            if (p === "/api/auth/me" && req.method() === "GET") return await reply(state.actor);
            if ([prefix, `${prefix}/${requestId}`].includes(p)) {
              if (req.method() === "POST" && p === `${prefix}/${requestId}`) {
                const body = JSON.parse(req.postData());
                state.posts.push(body);
                if (state.writeStatus !== 200)
                  return await reply({ error: "Synthetic mutation failure" }, state.writeStatus);
                return await reply(mutate(state, body));
              }
              assert.equal(req.method(), "GET", "Unknown QOR method blocked");
              state.reads.push(url.pathname + url.search);
              const kind = p === prefix ? "list" : url.search ? "review" : "detail";
              if (state.deniedPath === kind || state.deniedPath === "all") {
                state.deniedReads.push(kind);
                return await reply({ error: "Synthetic access loss" }, state.readStatus);
              }
              if (p === prefix) {
                const { setup, status, request } = state.op;
                return await reply({
                  items: [
                    {
                      id: request.id,
                      externalApplicationId: request.externalApplicationId,
                      jobTitle: request.job.title,
                      ...setup,
                      status,
                    },
                  ],
                  nextCursor: null,
                });
              }
              const op = structuredClone(state.op);
              if (url.search) {
                assert.deepEqual(Object.fromEntries(url.searchParams), {
                  jobId: "synthetic-job",
                  candidateId: "synthetic-candidate",
                  planId: "synthetic-plan",
                });
                op.preparation = {
                  reviewHash: hashes.prepare,
                  planTitle: "Synthetic reviewed plan",
                  language: "en-US",
                  questions: [{ text: "PRIVATE exact reviewed question" }],
                };
              }
              return await reply(op);
            }
            // Vite modules and CSS only. Unknown same-origin endpoints are not
            // silently given {} and never reach a real backend.
            assert.equal(req.method(), "GET", "Unknown method blocked");
            assert.ok(
              ["/@vite/", "/@react-refresh", "/@fs/", "/@id/", "/node_modules/", "/src/"].some(
                (allowed) => p.startsWith(allowed),
              ),
              `Unknown request blocked: ${p}`,
            );
            return await req.continue();
          } catch (error) {
            state.violations.push(error.message);
            await req.abort("blockedbyclient");
          }
        });
        try {
          await page.goto(`${origin}/qor`, { waitUntil: "networkidle0" });
          await page.waitForSelector(tid(`row-qor-${requestId}`));
        } catch (error) {
          const body = await page.evaluate(() => document.body.innerText);
          await context.close();
          throw new Error(
            `QOR fixture failed to mount: ${JSON.stringify({ body, errors: state.errors, violations: state.violations, reads: state.reads })}`,
            { cause: error },
          );
        }
        const f = {
          page,
          state,
          click: async (id) => {
            try {
              await page.locator(tid(id)).click();
            } catch (error) {
              throw new Error(`Could not click ${id}`, { cause: error });
            }
          },
          wait: (id) => page.waitForSelector(tid(id)),
          text: (id) => page.$eval(tid(id), (el) => el.textContent),
          disabled: (id) => page.$eval(tid(id), (el) => el.disabled),
          settle: () => page.waitForNetworkIdle({ idleTime: 150, timeout: 4000 }),
          async close() {
            await context.close();
            assert.deepEqual(state.violations, [], "No unknown requests");
            assert.deepEqual(state.errors, [], "No uncaught browser errors");
          },
        };
        return f;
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

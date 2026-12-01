import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import puppeteer from "puppeteer";

// Real dialog, intercepted responses only. No API server, database or provider.
const root = path.resolve(import.meta.dirname, "..");
const cacheDir = mkdtempSync(path.join(tmpdir(), "lexy-offered-dst-"));
const server = await createServer({
  configFile: false,
  root,
  base: "/",
  cacheDir,
  plugins: [react(), tailwindcss()],
  optimizeDeps: { entries: [path.join(root, "src/test-fixtures/offered-times-dst-browser.tsx")] },
  resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] },
  server: { host: "127.0.0.1", port: 0, hmr: false, proxy: {} },
  logLevel: "error",
});
let browser;
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const html = await server.transformIndexHtml(
    "/__dst",
    `<!doctype html><html><head></head><body><div id="root"></div><script type="module">
import { mountOfferedTimesFixture } from "/src/test-fixtures/offered-times-dst-browser.tsx";
mountOfferedTimesFixture(document.getElementById("root"));</script></body></html>`,
  );
  let executablePath = puppeteer.executablePath();
  if (!existsSync(executablePath))
    executablePath = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    pipe: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  await page.emulateTimezone("America/New_York");
  await page.setViewport({ width: 1100, height: 1000 });
  const version = "v1_" + "a".repeat(64);
  const candidateVersion = "v1_" + "b".repeat(64);
  const original = "2030-10-01T14:00:00.000Z";
  let state = {
    version,
    proposal: {
      scheduleId: "synthetic-dst",
      version: candidateVersion,
      offerVersion: null,
      scheduledAt: original,
      durationMinutes: 30,
      startsAt: [original],
      expiresAt: null,
    },
  };
  const puts = [],
    violations = [],
    errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = new URL(req.url());
    const json = (body) =>
      req.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (url.protocol === "data:") return req.continue();
    if (url.origin !== origin) {
      // Fonts are cosmetic, not an integration; still never fetch them.
      if (/fonts\.(googleapis|gstatic)\.com/.test(url.hostname))
        return req.respond({ status: 200, contentType: "text/css", body: "" });
      violations.push(req.url());
      return req.abort();
    }
    if (url.pathname === "/__dst")
      return req.respond({ status: 200, contentType: "text/html", body: html });
    if (url.pathname === "/api/coordinator/schedules/synthetic-dst/offered-times") {
      if (req.method() === "GET") return json(state);
      if (req.method() === "PUT") {
        const body = JSON.parse(req.postData());
        puts.push(body);
        state = {
          ...state,
          proposal: {
            ...state.proposal,
            offerVersion: `synthetic-${puts.length}`,
            startsAt: [original, ...body.alternatives],
            expiresAt: original,
          },
        };
        return json(state);
      }
    }
    if (
      url.pathname === "/api/coordinator/schedules/synthetic-dst/booking-link" &&
      req.method() === "GET"
    )
      return json({ active: false, version: null, expiresAt: null });
    if (url.pathname.startsWith("/api/") || req.method() !== "GET") {
      violations.push(req.method() + " " + url.pathname);
      return req.abort();
    }
    return req.continue();
  });
  await page.goto(origin + "/__dst");
  const click = async (text) => {
    await page.waitForFunction(
      (label) =>
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent.trim() === label && !b.disabled,
        ),
      {},
      text,
    );
    await page.evaluate(
      (label) =>
        [...document.querySelectorAll("button")]
          .find((b) => b.textContent.trim() === label)
          .click(),
      text,
    );
  };
  const fill = async (value) => {
    await page.$eval(
      'input[type="datetime-local"]',
      (el, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      },
      value,
    );
  };
  const publishDisabled = () =>
    page.evaluate(
      () =>
        [...document.querySelectorAll("button")].find(
          (b) => b.textContent.trim() === "Publish times",
        ).disabled,
    );
  await click("Add alternative");
  await fill("2030-11-03T01:30");
  await page.waitForSelector('input[type="radio"]');
  assert.equal(await publishDisabled(), true, "ambiguous entry cannot publish by default");
  assert.equal(await page.$$eval('input[type="radio"]:checked', (els) => els.length), 0);
  const second = 'input[type="radio"][value="2030-11-03T06:30:00.000Z"]';
  await page.focus(second);
  await page.keyboard.press("Space");
  await page.waitForFunction(() =>
    document.querySelector('[role="status"]')?.textContent.includes("2030-11-03T06:30:00.000Z"),
  );
  const preview = await page.$eval('[role="status"]', (el) => el.textContent);
  assert.match(preview, /GMT-05:00/);
  const output = path.resolve(root, "../../generated-artifacts/offered-times-dst");
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: path.join(output, "second-occurrence.jpg"), fullPage: true });
  await click("Publish times");
  await page.waitForFunction(() =>
    document.body.textContent.includes("Currently published alternatives"),
  );
  assert.deepEqual(puts, [
    {
      expectedVersion: version,
      expectedOfferVersion: null,
      alternatives: ["2030-11-03T06:30:00.000Z"],
    },
  ]);
  await fill("2030-03-10T02:30");
  await page.waitForFunction(() => document.body.textContent.includes("clocks move forward"));
  assert.equal(await publishDisabled(), true, "spring gap cannot publish");
  await fill("2030-11-03T01:30");
  assert.equal(
    await page.$$eval('input[type="radio"]:checked', (els) => els.length),
    0,
    "editing back must not restore a stale choice",
  );
  assert.equal(await publishDisabled(), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(violations, [], "no provider, email or unexpected API calls");
  assert.equal(puts.length, 1);
  console.log(
    "PASS: keyboard occurrence choice → exact UTC preview → exact synthetic publication body; gap and stale-choice guards; no live writes.",
  );
} finally {
  await browser?.close();
  await server.close();
  rmSync(cacheDir, { recursive: true, force: true });
}

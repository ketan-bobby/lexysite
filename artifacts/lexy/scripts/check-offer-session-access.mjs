/** Real native HTTP/browser integration. No auth/inbox response interception. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const origin = "http://localhost";
const tid = (name) => `[data-testid="${name}"]`;

function assertInboxPayload(path, data, f, selected) {
  const entries = path.includes(`/${selected}`) ? [data.entry] : data.items;
  const ids = path.includes(`/${selected}`)
    ? [selected]
    : path.includes("cursor=")
      ? f.workflowIds.slice(25)
      : f.workflowIds.slice(0, 25);
  assert.deepEqual(
    entries?.map((entry) => entry.workflowId),
    ids,
  );
  for (const entry of entries) {
    const index = f.workflowIds.indexOf(entry.workflowId);
    assert.equal(entry.candidateId, f.candidateIds[index]);
    assert.equal(entry.candidateName, f.candidateNames[index]);
    assert.equal(entry.jobId, f.jobId);
  }
}

async function sessionCookie(page) {
  const cookie = (await page.browserContext().cookies()).find(
    (cookie) => cookie.name === "session_token",
  );
  assert.ok(cookie?.httpOnly && cookie.value, "A real HTTP-only session cookie is required.");
  return cookie.value;
}

export function offerSessionBrowserExecutable() {
  const bundled = puppeteer.executablePath();
  if (existsSync(bundled)) return bundled;
  const system = execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  assert.ok(existsSync(system), "Chromium is required before preparing any database fixture.");
  return system;
}
async function api(page, path, method = "GET", body) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch(path, {
        method,
        credentials: "include",
        ...(body
          ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
          : {}),
      });
      const data = await response.json();
      // Never return or persist login tokens/passwords in test diagnostics.
      if (path === "/api/auth/login") return { status: response.status, id: data.user?.id };
      return { status: response.status, data };
    },
    { path, method, body },
  );
}

export async function checkOfferSessionAccess(f, { scenario = "suspension", signal } = {}) {
  assert.ok(["suspension", "role-change"].includes(scenario));
  signal?.throwIfAborted();
  const change = scenario === "suspension" ? { status: "suspended" } : { role: "interviewer" };
  const evidence = new URL(
    `../../../generated-artifacts/offer-session-access/${f.prefix}/`,
    import.meta.url,
  );
  await mkdir(evidence, { recursive: true });
  const screenshot = (page, name) =>
    page.screenshot({
      path: fileURLToPath(new URL(`${name}.jpg`, evidence)),
      type: "jpeg",
      quality: 70,
    });
  const browser = await puppeteer.launch({
    executablePath: offerSessionBrowserExecutable(),
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const abort = () => {
    void browser.close().catch(() => undefined);
  };
  signal?.addEventListener("abort", abort, { once: true });
  const contexts = [];
  const blocked = [];
  const exceptions = [];
  try {
    signal?.throwIfAborted();
    async function staff(actor) {
      const context = await browser.createBrowserContext();
      contexts.push(context);
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      await page.setViewport({ width: 1440, height: 1000 });
      page.on("pageerror", () => exceptions.push("Unexpected application exception"));
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin !== origin && !["data:", "blob:"].includes(url.protocol)) {
          request.abort();
          return;
        }
        const method = request.method();
        if (url.pathname.startsWith("/api/") && request.headers().authorization) {
          blocked.push("Unexpected bearer authorization instead of the original cookie");
          request.abort();
          return;
        }
        const allowedLogin = method === "POST" && url.pathname === "/api/auth/login";
        const allowedChange =
          method === "PATCH" &&
          actor.id === f.actors.retained.id &&
          url.pathname === `/api/users/${f.actors.revoked.id}` &&
          request.postData() === JSON.stringify(change);
        if (
          url.pathname.startsWith("/api/") &&
          !["GET", "HEAD", "OPTIONS"].includes(method) &&
          !allowedLogin &&
          !allowedChange
        ) {
          blocked.push(`${method} ${url.pathname}`);
          request.abort();
          return;
        }
        request.continue();
      });
      await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
      const login = await api(page, "/api/auth/login", "POST", {
        email: actor.email,
        password: actor.password,
      });
      assert.equal(login.status, 200, "Real fixture login failed");
      assert.equal(login.id, actor.id, "Native API is not reading the verified fixture");
      const me = await api(page, "/api/auth/me");
      assert.equal(me.status, 200);
      assert.equal(me.data.id, actor.id);
      assert.equal(me.data.tenantId, f.tenantId);
      assert.equal(me.data.role, "tenant_admin");
      await page.goto(`${origin}/offer-inbox`, { waitUntil: "domcontentloaded" });
      await page.locator("::-p-text(All loaded)").click();
      await page.waitForSelector(tid(`offer-inbox-row-${f.workflowIds[0]}`));
      return page;
    }
    const revoked = await staff(f.actors.revoked);
    const retained = await staff(f.actors.retained);
    const originalCookie = await sessionCookie(revoked);
    assert.ok(
      originalCookie !== (await sessionCookie(retained)),
      "The two staff contexts must have independent sessions.",
    );
    const list = await api(revoked, "/api/offer-inbox?limit=25");
    assert.equal(list.status, 200);
    assert.equal(list.data.items.length, 25);
    assert.ok(list.data.nextCursor);
    const cursorPath = `/api/offer-inbox?limit=25&cursor=${encodeURIComponent(list.data.nextCursor)}`;
    const later = await api(revoked, cursorPath);
    assert.equal(later.status, 200);
    assert.equal(later.data.items.length, 1);
    const selected = f.workflowIds[25];
    await revoked.locator(tid("offer-inbox-load-more")).click();
    await revoked.waitForSelector(tid(`offer-inbox-row-${selected}`));
    await revoked.locator(tid(`offer-inbox-row-${selected}`)).click();
    await revoked.waitForSelector(tid("offer-inbox-detail"));
    await retained.locator(tid("offer-inbox-load-more")).click();
    await retained.waitForSelector(tid(`offer-inbox-row-${selected}`));
    await retained.locator(tid(`offer-inbox-row-${selected}`)).click();
    await retained.waitForSelector(tid("offer-inbox-detail"));
    for (const page of [revoked, retained]) {
      assert.equal(
        await page.$$eval('[data-testid^="offer-inbox-row-"]', (rows) => rows.length),
        26,
        "Both genuine sessions must have both cursor pages cached before revocation",
      );
    }
    await screenshot(revoked, "before-revocation");
    const detailPath = `/api/offer-inbox/${selected}`;
    const paths = ["/api/offer-inbox?limit=25", cursorPath, detailPath];
    for (const page of [revoked, retained]) {
      for (const path of paths) {
        const permitted = await api(page, path);
        assert.equal(permitted.status, 200);
        assertInboxPayload(path, permitted.data, f, selected);
      }
    }
    const documentStartedAt = await revoked.evaluate(() => performance.timeOrigin);
    let navigations = 0;
    revoked.on("framenavigated", (frame) => {
      if (frame === revoked.mainFrame()) navigations += 1;
    });
    const changed = await api(retained, `/api/users/${f.actors.revoked.id}`, "PATCH", change);
    assert.equal(changed.status, 200, "Native staff-management change failed");
    assert.equal(changed.data.status, scenario === "suspension" ? "suspended" : "active");
    if (scenario === "role-change") {
      assert.equal(changed.data.role, "interviewer");
      const me = await api(revoked, "/api/auth/me");
      assert.equal(me.status, 200, "Role-change case must remain authenticated.");
      assert.equal(me.data.id, f.actors.revoked.id);
      assert.equal(me.data.role, "interviewer");
    }
    for (const path of paths) {
      const denied = await api(revoked, path);
      assert.ok(
        (scenario === "role-change" ? [403] : [401, 403]).includes(denied.status),
        "Revoked native session retained access",
      );
      assert.ok(typeof denied.data.error === "string");
      assert.ok(
        Object.keys(denied.data).every((key) => ["error", "code", "requestId"].includes(key)),
        "Access denial must contain only error metadata, never resource payload.",
      );
      const serialized = JSON.stringify(denied.data);
      assert.ok(
        !serialized.includes("SessionPrivate") && !serialized.includes(f.prefix),
        "Access denial disclosed fixture candidate/offer data.",
      );
      const permitted = await api(retained, path);
      assert.equal(permitted.status, 200, "Other assigned staff lost access");
      assertInboxPayload(path, permitted.data, f, selected);
    }
    // Real 15s inbox/detail polling must clear the already-rendered private data.
    await revoked.waitForFunction(
      () => {
        const privateRows = document.querySelector('[data-testid^="offer-inbox-row-"]');
        const detail = document.querySelector('[data-testid="offer-inbox-detail"]');
        const loading = document.querySelector('[data-testid="offer-inbox-detail-loading"]');
        return (
          !privateRows && !detail && !loading && !document.body.innerText.includes("SessionPrivate")
        );
      },
      { timeout: 45_000 },
    );
    await screenshot(revoked, "revoked-session-hidden");
    // Observe the actual DOM through native manual/automatic refetches. Do not
    // replace responses, clear QueryClient, reload, or rewrite authentication.
    // An end-state screenshot alone would miss a stale-cache flash mid-retry.
    await revoked.evaluate(() => {
      const privateViewVisible = () =>
        !!document.querySelector(
          '[data-testid^="offer-inbox-row-"], [data-testid="offer-inbox-detail"], [data-testid="offer-inbox-detail-loading"]',
        ) || document.body.innerText.includes("SessionPrivate");
      window.__offerPrivacyObservation = { leaked: privateViewVisible() };
      const observer = new MutationObserver(() => {
        if (privateViewVisible()) window.__offerPrivacyObservation.leaked = true;
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      window.__stopOfferPrivacyObservation = () => {
        observer.disconnect();
        return window.__offerPrivacyObservation.leaked;
      };
    });
    let deniedRetryReads = 0;
    const observeRetry = (response) => {
      const url = new URL(response.url());
      if (url.pathname === "/api/offer-inbox" && [401, 403].includes(response.status()))
        deniedRetryReads++;
    };
    revoked.on("response", observeRetry);
    try {
      await revoked.waitForSelector(tid("offer-inbox-error"));
      for (const control of [`${tid("offer-inbox-error")} button`, tid("offer-inbox-refresh")]) {
        const before = deniedRetryReads;
        await revoked.locator(control).click();
        // The app QueryClient retries once. Require both real denied reads,
        // rather than treating an unchanged error screen as proof of a retry.
        const deadline = Date.now() + 15_000;
        while (deniedRetryReads < before + 2 && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 50));
        assert.ok(deniedRetryReads >= before + 2, "Native retry and automatic retry not observed");
        await revoked.waitForSelector(tid("offer-inbox-error"));
        assert.equal(
          await revoked.evaluate(() => window.__offerPrivacyObservation.leaked),
          false,
          "Private paginated rows or detail reappeared during a denied retry",
        );
      }
      assert.equal(await revoked.$(tid("offer-inbox-load-more")), null);
      assert.equal(await revoked.$(tid("offer-inbox-empty")), null);
      await screenshot(revoked, "revoked-retries-hidden");
    } finally {
      revoked.off("response", observeRetry);
      assert.equal(
        await revoked.evaluate(() => window.__stopOfferPrivacyObservation()),
        false,
        "Previously cached private content flashed during retry",
      );
    }
    if (scenario === "role-change") {
      assert.ok(
        originalCookie === (await sessionCookie(revoked)),
        "Role change must be enforced against the unchanged original cookie.",
      );
      const me = await api(revoked, "/api/auth/me");
      assert.equal(me.status, 200, "Hiding offers must not require suspending the active account.");
      assert.equal(me.data.id, f.actors.revoked.id);
      assert.equal(me.data.role, "interviewer");
      assert.equal(navigations, 0, "Cached privacy must not depend on navigation or reload.");
      assert.equal(await revoked.evaluate(() => performance.timeOrigin), documentStartedAt);
    }
    await retained.locator(tid("offer-inbox-refresh")).click();
    await retained.waitForSelector(tid(`offer-inbox-row-${f.workflowIds[0]}`));
    await retained.waitForSelector(tid("offer-inbox-detail"));
    await retained.locator(tid("offer-inbox-load-more")).click();
    await retained.waitForSelector(tid(`offer-inbox-row-${selected}`));
    assert.equal((await api(retained, "/api/auth/me")).data.id, f.actors.retained.id);
    await screenshot(retained, "authorized-session-retained");
    assert.ok(!new URL(retained.url()).pathname.startsWith("/login"));
    assert.equal(blocked.length, 0, "An unexpected business write was attempted");
    assert.deepEqual(exceptions, [], "Native UI raised an application exception");
    console.log(
      `PASS: two independent real password/cookie sessions; 26 loaded fixture rows; ${scenario}, UI polling and ${deniedRetryReads} denied retry reads enforced without cached-content flashes.`,
    );
  } finally {
    signal?.removeEventListener("abort", abort);
    await Promise.allSettled(contexts.map((context) => context.close()));
    await browser.close();
  }
}

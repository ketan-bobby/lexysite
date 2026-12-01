import assert from "node:assert/strict";
import path from "node:path";
import {
  startHarness,
  staff,
  notification,
  entry,
  bell,
  tid,
  output,
} from "./staff-alerts-browser/harness.mjs";

// Real UI + real React Query/AuthProvider + synthetic intercepted HTTP only.
// Run independently of the database/provider offer-workflow suite.
const countPath = "/api/user-notifications/unread-count";
const historyPath = "/api/user-notifications";
const hits = (f, endpoint, method = "GET") =>
  f.requests.filter((r) => r.path === endpoint && r.method === method).length;
async function waitHits(f, endpoint, previous) {
  const until = Date.now() + 10000;
  while (hits(f, endpoint) <= previous) {
    if (Date.now() > until) throw new Error(`No refetch for ${endpoint}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
async function badge(f, value) {
  await f.page.waitForFunction(
    (expected) => {
      const button = document.querySelector('button[aria-label^="Notifications"]');
      return (
        button &&
        button.textContent.trim() === expected &&
        button.querySelectorAll("span").length === (expected ? 1 : 0) &&
        button.getAttribute("aria-label") ===
          (expected
            ? `Notifications, ${expected === "99+" ? 120 : expected} unread`
            : "Notifications")
      );
    },
    {},
    value,
  );
}
async function candidateBell(f) {
  await f.page.waitForFunction(() => {
    const button = document.querySelector('button[aria-label="Notifications"]');
    // Preserve the candidate shell's existing decorative dot, not a staff count.
    return button && button.textContent.trim() === "" && button.querySelector("span.w-2") !== null;
  });
}
async function clickText(f, text) {
  await f.page.evaluate((label) => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === label,
    );
    if (!button) throw new Error(`Missing button: ${label}`);
    button.click();
  }, text);
}
const scenarios = [
  {
    name: "pending loads do not invent a badge or a successful empty history",
    initial: { hold: true },
    async run(f) {
      await badge(f, "");
      const text = await f.text();
      assert(!text.includes("No notifications yet"));
      assert(!text.includes("You're all caught up."));
      const end = Date.now() + 10000;
      while (f.held.length < 2) {
        assert(Date.now() < end, "Both pending queries must have started");
        await new Promise((r) => setTimeout(r, 20));
      }
      f.state.hold = false;
      await f.release();
      await f.waitText("No notifications yet");
      await badge(f, "");
    },
  },
  {
    name: "bell shows zero, positive, 99 and 99+ counts, updates by polling and navigates",
    route: "/dashboard",
    async run(f) {
      await waitHits(f, countPath, 0);
      await badge(f, "");
      for (const count of [7, 99, 120, 0]) {
        const before = hits(f, countPath);
        f.state.count = count;
        await f.tick();
        await waitHits(f, countPath, before);
        await badge(f, count === 0 ? "" : count > 99 ? "99+" : String(count));
      }
      await f.page.click(bell);
      await f.waitText("No notifications yet");
      assert.equal(new URL(f.page.url()).pathname, f.path("/notifications"));
    },
  },
  {
    name: "failed initial loads have no fabricated activity and Retry recovers both queries",
    initial: { countStatus: 503, historyStatus: 503 },
    async run(f) {
      await f.waitText("Could not refresh notifications.");
      await badge(f, "");
      const text = await f.text();
      assert(
        !text.includes("No notifications yet"),
        "Failure must not pretend the history is empty",
      );
      assert(!text.includes("You're all caught up."), "Failure must not claim zero unread");
      assert(text.includes("0 notifications loaded"));
      f.state.countStatus = f.state.historyStatus = 200;
      f.state.count = 3;
      f.state.items = [notification("recovered")];
      const c = hits(f, countPath),
        h = hits(f, historyPath);
      await clickText(f, "Retry");
      await waitHits(f, countPath, c);
      await waitHits(f, historyPath, h);
      await f.waitText("Synthetic alert recovered");
      await badge(f, "3");
      assert(!(await f.text()).includes("Could not refresh notifications."));
      await f.page.screenshot({ path: path.join(output, `recovered-${f.path("/").length}.png`) });
    },
  },
  {
    name: "count-only failures are visible even when history loads successfully",
    initial: { countStatus: 503, items: [notification("history-ok")] },
    async run(f) {
      await f.waitText("Synthetic alert history-ok");
      await f.waitText("Could not refresh notifications.");
      await badge(f, "");
      assert(!(await f.text()).includes("You're all caught up."));
      f.state.countStatus = 200;
      f.state.count = 2;
      await clickText(f, "Retry");
      await badge(f, "2");
    },
  },
  {
    name: "poll failures hide stale bell counts and retry restores honest history",
    initial: { count: 5, items: [notification("saved")] },
    async run(f) {
      await f.waitText("Synthetic alert saved");
      await badge(f, "5");
      f.state.items = [notification("new-by-poll"), ...f.state.items];
      f.state.count = 6;
      await f.tick();
      await f.waitText("Synthetic alert new-by-poll");
      await badge(f, "6");
      f.state.countStatus = f.state.historyStatus = 503;
      await f.tick();
      await f.waitText("Could not refresh notifications.");
      await badge(f, "");
      assert(
        (await f.text()).includes("Synthetic alert saved"),
        "Real previously loaded activity may remain",
      );
      assert(!(await f.text()).includes("You're all caught up."));
      f.state.countStatus = f.state.historyStatus = 200;
      f.state.count = 1;
      await clickText(f, "Retry");
      await badge(f, "1");
    },
  },
  {
    name: "auth changes isolate history and count caches, including late old-user responses",
    initial: { count: 9, items: [notification("private-a")] },
    async run(f) {
      await f.waitText("Synthetic alert private-a");
      await badge(f, "9");
      // Hold A's refresh, then switch actors without replacing the QueryClient.
      f.state.hold = true;
      await f.tick();
      const end = Date.now() + 10000;
      while (f.held.length < 2) {
        assert(Date.now() < end, "Expected both A requests to be held");
        await new Promise((r) => setTimeout(r, 20));
      }
      f.state.count = 0;
      f.state.items = [notification("private-b", { isRead: true })];
      f.state.hold = false;
      await f.switchActor({ ...staff, id: "synthetic-hr-b" });
      await f.waitText("Synthetic alert private-b");
      await badge(f, "");
      assert(!(await f.text()).includes("Synthetic alert private-a"));
      await f.release();
      await f.page.waitForFunction(() => window.fixture.isFetching() === 0);
      await badge(f, "");
      assert(!(await f.text()).includes("Synthetic alert private-a"));
      assert(f.requests.some((r) => r.path === historyPath && r.actor === "synthetic-hr-b"));
    },
  },
  {
    name: "unknown or invalid counts never fabricate a badge",
    route: "/dashboard",
    async run(f) {
      await waitHits(f, countPath, 0);
      for (const count of [null, -4, 1.5, "12"]) {
        f.state.count = count;
        const before = hits(f, countPath);
        await f.tick();
        await waitHits(f, countPath, before);
        await badge(f, "");
      }
    },
  },
  {
    name: "sign-out and staff-to-candidate changes stop staff count polling",
    route: "/dashboard",
    initial: { count: 8 },
    async run(f) {
      await badge(f, "8");
      await f.switchActor(null);
      await f.page.waitForFunction(
        () => !document.querySelector('button[aria-label^="Notifications"]'),
      );
      let count = hits(f, countPath);
      await f.tick();
      assert.equal(hits(f, countPath), count);
      f.state.count = 4;
      await f.switchActor({ ...staff, id: "synthetic-hr-b" });
      await badge(f, "4");
      await f.switchActor({ ...staff, id: "synthetic-candidate", role: "candidate" });
      await candidateBell(f);
      count = hits(f, countPath);
      await f.tick();
      assert.equal(hits(f, countPath), count);
    },
  },
  {
    name: "mark-one and mark-all refetch history and the shared bell count",
    initial: { count: 2, items: [notification("one"), notification("two")] },
    async run(f) {
      await f.waitText("Synthetic alert one");
      await badge(f, "2");
      const c = hits(f, countPath),
        h = hits(f, historyPath);
      // Non-link notifications still support marking a single row read.
      await f.page.evaluate(() =>
        [...document.querySelectorAll("p")]
          .find((p) => p.textContent === "Synthetic alert one")
          .click(),
      );
      await waitHits(f, countPath, c);
      await waitHits(f, historyPath, h);
      await badge(f, "1");
      assert.equal(hits(f, "/api/user-notifications/one/read", "POST"), 1);
      const c2 = hits(f, countPath),
        h2 = hits(f, historyPath);
      await clickText(f, "Mark all as read");
      await waitHits(f, countPath, c2);
      await waitHits(f, historyPath, h2);
      await badge(f, "");
      await f.waitText("You're all caught up.");
      assert.equal(hits(f, "/api/user-notifications/read-all", "POST"), 1);
      assert(f.state.items.every((n) => n.isRead));
    },
  },
  {
    name: "failed mark-read does not clear unread count or claim success",
    initial: { count: 1, items: [notification("unread")], readStatus: 503 },
    async run(f) {
      await f.waitText("Synthetic alert unread");
      await badge(f, "1");
      await clickText(f, "Mark all as read");
      await f.waitText("Could not mark notifications as read.");
      await badge(f, "1");
      assert.equal(f.state.items[0].isRead, false);
      await f.page.evaluate(() =>
        [...document.querySelectorAll("p")]
          .find((p) => p.textContent === "Synthetic alert unread")
          .click(),
      );
      await f.waitText("Could not mark this notification as read.");
      await badge(f, "1");
      f.state.readStatus = 200;
      await clickText(f, "Mark all as read");
      await badge(f, "");
    },
  },
  {
    name: "notification polling timers are removed on unmount without clearing the cache",
    initial: { count: 1, items: [notification()] },
    async run(f) {
      await f.waitText("Synthetic alert notice-a");
      await badge(f, "1");
      assert((await f.page.evaluate(() => window.alertPolls.size())) > 0);
      await f.page.evaluate(() => window.fixture.unmount());
      await f.page.waitForFunction(() => window.alertPolls.size() === 0);
      const c = hits(f, countPath),
        h = hits(f, historyPath);
      await f.tick();
      assert.equal(hits(f, countPath), c);
      assert.equal(hits(f, historyPath), h);
      await f.page.evaluate(() => window.fixture.dispose());
    },
  },
  {
    name: "offer workflow alerts open the selected Offer Inbox item, not a work order",
    initial: {
      count: 1,
      items: [notification("offer", { actionUrl: `/offer-inbox?workflow=${entry.workflowId}` })],
    },
    async run(f) {
      await f.waitText("Synthetic alert offer");
      const link = `a[href*="workflow=${entry.workflowId}"]`;
      assert.equal(
        await f.page.$eval(link, (a) => a.getAttribute("href")),
        f.path(`/offer-inbox?workflow=${entry.workflowId}`),
      );
      await f.page.click(link);
      await f.page.waitForSelector(tid("offer-inbox-detail"));
      assert.equal(new URL(f.page.url()).pathname, f.path("/offer-inbox"));
      assert.equal(new URL(f.page.url()).searchParams.get("workflow"), entry.workflowId);
      const workflowLink = new URL(
        await f.page.$eval(tid("offer-inbox-open-work-order"), (a) => a.href),
      );
      assert.equal(workflowLink.pathname, f.path(`/jobs/${entry.jobId}`));
      assert.equal(workflowLink.searchParams.get("tab"), "overview");
      assert.equal(workflowLink.searchParams.get("workflow"), entry.workflowId);
      assert.equal(hits(f, `/api/user-notifications/offer/read`, "POST"), 1);
      assert(hits(f, `/api/offer-inbox/${entry.workflowId}`) > 0);
      await f.page.click(tid("offer-inbox-open-work-order"));
      await f.page.waitForSelector(tid("fixture-destination"));
      const destination = new URL(f.page.url());
      assert.equal(destination.pathname, f.path(`/jobs/${entry.jobId}`));
      assert.equal(destination.searchParams.get("tab"), "overview");
      assert.equal(destination.searchParams.get("workflow"), entry.workflowId);
    },
  },
  {
    name: "employer ownership-recovery alerts retain their work-order destination",
    initial: {
      count: 1,
      items: [notification("recovery", { actionUrl: `/jobs/${entry.jobId}` })],
    },
    async run(f) {
      await f.waitText("Synthetic alert recovery");
      const link = `main a[href*="/jobs/${entry.jobId}"]`;
      assert.equal(
        await f.page.$eval(link, (a) => a.getAttribute("href")),
        f.path(`/jobs/${entry.jobId}`),
      );
      await f.page.click(link);
      await f.page.waitForSelector(tid("fixture-destination"));
      assert.equal(new URL(f.page.url()).pathname, f.path(`/jobs/${entry.jobId}`));
      assert.equal(hits(f, "/api/offer-inbox"), 0);
    },
  },
  {
    name: "candidate bell and notifications remain portal-only with no staff polling or writes",
    route: "/portal/home",
    initial: {
      user: { ...staff, id: "synthetic-candidate", role: "candidate" },
      portalItems: [notification("candidate-message", { type: "message" })],
    },
    async run(f) {
      await candidateBell(f);
      await f.page.click(bell);
      await f.waitText("Synthetic alert candidate-message");
      assert.equal(new URL(f.page.url()).pathname, f.path("/portal/notifications"));
      await clickText(f, "Mark All Read");
      assert(!(await f.text()).includes("1 unread"));
      await f.tick();
      assert.equal(hits(f, countPath), 0);
      assert.equal(hits(f, historyPath), 0);
      assert.equal(hits(f, "/api/portal/notifications"), 1);
      assert.equal(f.requests.filter((r) => r.method !== "GET").length, 0);
    },
  },
];

let passed = 0;
let failed = 0;
for (const base of ["/", "/synthetic-preview/"]) {
  const harness = await startHarness(base);
  try {
    for (const scenario of scenarios) {
      let fixture;
      try {
        console.log(`RUN ${base} ${scenario.name}`);
        fixture = await harness.open(scenario.route, scenario.initial);
        await scenario.run(fixture);
        fixture.check();
        passed++;
        console.log(`PASS ${base} ${scenario.name}`);
      } catch (error) {
        failed++;
        console.error(`FAIL ${base} ${scenario.name}\n${error.stack}`);
        if (!fixture) break;
      } finally {
        await fixture?.close();
      }
    }
  } finally {
    await harness.close();
  }
}
console.log(`Staff alert browser regression: ${passed} passed; ${failed} failed.`);
process.exitCode = failed ? 1 : 0;

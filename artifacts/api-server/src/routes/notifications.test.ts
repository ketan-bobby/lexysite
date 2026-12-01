import { readJsonObject, readJsonRows } from "../test-utils/json-response";
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import express from "express";
import { eq, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { dbAdmin, pool, tenantsTable, usersTable, userNotificationsTable } from "@workspace/db";
import router from "./notifications";
import { withTenantContext } from "../middlewares/withTenantContext";
import { issueToken } from "../lib/auth-token";
import { notificationCursor } from "../lib/notification-cursor";

const prefix = `notif_${randomUUID()}`;
const tenant = `${prefix}_tenant`;
const foreignTenant = `${prefix}_foreign`;
const own = `${prefix}_own`;
const peer = `${prefix}_peer`;
const foreign = `${prefix}_other`;
const suspended = `${prefix}_suspended`;
const empty = `${prefix}_empty`;
const userIds = [own, peer, foreign, suspended, empty];
let server: Server;
let base: string;
const headers = (userId = own) => ({
  Authorization: `Bearer ${issueToken({
    userId,
    role: "tenant_admin",
    tenantId: userId === foreign ? foreignTenant : tenant,
  })}`,
});
const get = (path: string, userId = own) => fetch(`${base}${path}`, { headers: headers(userId) });

before(async () => {
  // This suite writes fixtures: refuse every shared or application database.
  const expected = process.env.NOTIFICATIONS_FIXTURE_DATA_DIRECTORY;
  assert.ok(
    expected?.includes("/notifications-test-"),
    "Run test:notifications in its private sandbox",
  );
  const [identity] = (
    await pool.query(
      "SELECT current_setting('data_directory') AS directory, inet_server_addr() AS address",
    )
  ).rows;
  assert.equal(identity.directory, expected);
  assert.equal(identity.address, null);
  const selected: Record<string, unknown> = { tenantsTable, usersTable, userNotificationsTable };
  for (const table of [tenantsTable, usersTable, userNotificationsTable]) {
    for (const column of getTableConfig(table).columns) {
      const enumColumn = column as typeof column & { enum?: { enumName: string } };
      if (enumColumn.enum) selected[`enum_${enumColumn.enum.enumName}`] = enumColumn.enum;
    }
  }
  const require = createRequire(new URL("../../../../lib/db/package.json", import.meta.url));
  const { generateDrizzleJson, generateMigration } = await import(
    require.resolve("drizzle-kit/api")
  );
  const statements: string[] = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(selected),
  );
  for (const statement of statements) {
    // Unrelated referenced tables are outside this fixture.
    if (/^\s*ALTER TABLE[\s\S]*FOREIGN KEY/.test(statement)) continue;
    assert.match(statement, /^\s*CREATE (TYPE|TABLE|UNIQUE INDEX|INDEX)\b/);
    await pool.query(statement);
  }
  await pool.query(`
    CREATE ROLE lexy_app NOLOGIN NOBYPASSRLS;
    GRANT USAGE ON SCHEMA public TO lexy_app;
    GRANT SELECT, UPDATE ON user_notifications TO lexy_app;
    ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
    CREATE POLICY notification_fixture_tenant ON user_notifications
      USING (tenant_id = current_setting('app.current_tenant_id', true))
      WITH CHECK (tenant_id = current_setting('app.current_tenant_id', true));
  `);
  await dbAdmin.insert(tenantsTable).values(
    [tenant, foreignTenant].map((id) => ({
      id,
      name: "Synthetic notification test",
      slug: id,
      type: "direct" as const,
    })),
  );
  await dbAdmin.insert(usersTable).values(
    userIds.map((id) => ({
      id,
      tenantId: id === foreign ? foreignTenant : tenant,
      name: "Synthetic notification operator",
      email: `${id}@example.invalid`,
      passwordHash: "unused-fixture-password",
      role: "tenant_admin" as const,
      status: id === suspended ? ("suspended" as const) : ("active" as const),
    })),
  );
  await dbAdmin.insert(userNotificationsTable).values([
    ...Array.from({ length: 130 }, (_, i) => ({
      id: `${prefix}_${String(i).padStart(3, "0")}`,
      tenantId: tenant,
      userId: own,
      type: "offer_action",
      title: `Synthetic alert ${i}`,
      message: "No live offer or send",
      actionUrl:
        i === 0
          ? "/offer-inbox?workflow=synthetic-offer"
          : i === 1
            ? "/jobs/synthetic-work-order?tab=overview"
            : null,
      // Deliberately narrower than one JS millisecond, including timestamp ties.
      createdAt: sql`'2026-10-01 00:00:00'::timestamp + ${Math.floor(i / 2)} * interval '1 microsecond'`,
    })),
    ...[peer, foreign].map((userId) => ({
      id: `${userId}_notification`,
      tenantId: userId === foreign ? foreignTenant : tenant,
      userId,
      type: "offer_action",
      title: "Other user's private alert",
      message: "Must not leak",
    })),
  ]);
  const app = express();
  app.use(express.json());
  app.use(withTenantContext);
  app.use(router);
  app.use(
    (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: err.message });
    },
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      base = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  // The owning sandbox drops the entire private cluster, even on assertion failure.
  await pool.end();
});

test("notification history preserves the array contract and reaches every microsecond/tied row", async () => {
  const first = await get("/user-notifications");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "private, no-store");
  const firstItems = (await first.json()) as { id: string; createdAt: string }[];
  assert.equal(firstItems.length, 50);
  assert.equal(firstItems[0].id, `${prefix}_129`);
  assert.ok(firstItems.every((item) => typeof item.createdAt === "string"));
  assert.ok(first.headers.get("x-next-cursor"));
  const seen = firstItems.map((item) => item.id);
  const links = new Map<string, unknown>();
  let cursor = first.headers.get("x-next-cursor");
  while (cursor) {
    const r = await get(`/user-notifications?cursor=${encodeURIComponent(cursor)}`);
    assert.equal(r.status, 200);
    const rows = await readJsonRows(r);
    seen.push(...rows.map((item) => String(item.id)));
    for (const row of rows) links.set(String(row.id), row.actionUrl);
    cursor = r.headers.get("x-next-cursor");
  }
  assert.equal(seen.length, 130);
  assert.equal(new Set(seen).size, 130);
  assert.deepEqual(
    seen,
    Array.from({ length: 130 }, (_, i) => `${prefix}_${String(129 - i).padStart(3, "0")}`),
  );
  assert.equal(links.get(`${prefix}_000`), "/offer-inbox?workflow=synthetic-offer");
  assert.equal(links.get(`${prefix}_001`), "/jobs/synthetic-work-order?tab=overview");
});

test("empty history and one-row pages have honest terminal cursors", async () => {
  const emptyPage = await get("/user-notifications", empty);
  assert.equal(emptyPage.status, 200);
  assert.deepEqual(await emptyPage.json(), []);
  assert.equal(emptyPage.headers.get("x-next-cursor"), null);
  assert.equal(
    (await readJsonObject(await get("/user-notifications/unread-count", empty))).count,
    0,
  );
  const first = await get("/user-notifications?limit=1");
  const firstRows = await readJsonRows(first);
  assert.equal(firstRows.length, 1);
  const second = await get(
    `/user-notifications?limit=1&cursor=${first.headers.get("x-next-cursor")}`,
  );
  const secondRows = await readJsonRows(second);
  assert.equal(secondRows.length, 1);
  assert.equal(firstRows[0].id, `${prefix}_129`);
  assert.equal(secondRows[0].id, `${prefix}_128`);
  const terminal = await get(
    `/user-notifications?cursor=${notificationCursor(own, `${prefix}_000`, "2026-10-01T00:00:00.000000Z")}`,
  );
  assert.deepEqual(await terminal.json(), []);
  assert.equal(terminal.headers.get("x-next-cursor"), null);
});

test("orphaned offer actions cannot inflate the bell, occupy pages or be marked read", async () => {
  const id = `${prefix}_orphan`;
  await dbAdmin.insert(userNotificationsTable).values({
    id,
    tenantId: tenant,
    userId: own,
    type: "offer_action_required",
    title: "Obsolete offer action",
    message: "No financial terms",
    actionUrl: "/offer-inbox?workflow=missing-workflow",
  });
  try {
    const countBefore = await readJsonObject(await get("/user-notifications/unread-count"));
    assert.equal(countBefore.count, 130);
    const history = await readJsonRows(await get("/user-notifications?limit=100"));
    assert.ok(history.every((row) => row.id !== id));
    assert.equal(history.length, 100, "filter before applying the page limit");
    assert.equal(
      (
        await fetch(`${base}/user-notifications/${id}/read`, {
          method: "POST",
          headers: headers(),
        })
      ).status,
      200,
    );
    const [notice] = await dbAdmin
      .select()
      .from(userNotificationsTable)
      .where(eq(userNotificationsTable.id, id));
    assert.equal(notice.isRead, false);
  } finally {
    await dbAdmin.delete(userNotificationsTable).where(eq(userNotificationsTable.id, id));
  }
});

test("new alerts do not shift an older page; count and read actions cover unloaded history", async () => {
  const first = await get("/user-notifications?limit=100");
  assert.equal((await readJsonRows(first)).length, 100);
  const cursor = first.headers.get("x-next-cursor")!;
  await dbAdmin.insert(userNotificationsTable).values({
    id: `${prefix}_fresh`,
    tenantId: tenant,
    userId: own,
    type: "offer_action",
    title: "Fresh fixture alert",
    message: "No send",
  });
  const older = await get(`/user-notifications?cursor=${encodeURIComponent(cursor)}&limit=100`);
  assert.equal((await readJsonRows(older)).length, 30);
  assert.equal(older.headers.get("x-next-cursor"), null);
  assert.equal((await readJsonObject(await get("/user-notifications/unread-count"))).count, 131);
  assert.equal(
    (
      await fetch(`${base}/user-notifications/${prefix}_000/read`, {
        method: "POST",
        headers: headers(),
      })
    ).status,
    200,
  );
  assert.equal((await readJsonObject(await get("/user-notifications/unread-count"))).count, 130);
  const oldRead = await get(`/user-notifications?cursor=${encodeURIComponent(cursor)}&limit=100`);
  const oldNotification = (await readJsonRows(oldRead)).find((n) => n.id === `${prefix}_000`);
  assert.ok(oldNotification, "the older notification must remain present");
  assert.equal(oldNotification.isRead, true);
});

test("invalid, foreign-user cursors and unauthenticated/suspended callers are rejected", async () => {
  assert.equal((await fetch(`${base}/user-notifications`)).status, 401);
  assert.equal((await get("/user-notifications", suspended)).status, 403);
  for (const query of ["limit=0", "limit=101", "limit=1.5", "cursor=bad!", "cursor="]) {
    assert.equal((await get(`/user-notifications?${query}`)).status, 400);
  }
  const foreignCursor = notificationCursor(foreign, "x", "2026-10-01T00:00:00.000000Z");
  assert.equal((await get(`/user-notifications?cursor=${foreignCursor}`)).status, 400);
  const badDate = Buffer.from(
    JSON.stringify({
      v: 1,
      userId: own,
      id: "x",
      at: "2026-02-30T00:00:00.000000Z",
    }),
  ).toString("base64url");
  assert.equal((await get(`/user-notifications?cursor=${badDate}`)).status, 400);
  const foreignRows = await readJsonRows(await get("/user-notifications", foreign));
  assert.equal(foreignRows.length, 1);
  assert.equal(foreignRows[0].userId, foreign);
  const peerRows = await readJsonRows(await get("/user-notifications", peer));
  assert.equal(peerRows.length, 1);
  assert.equal(peerRows[0].userId, peer);
  await fetch(`${base}/user-notifications/${peer}_notification/read`, {
    method: "POST",
    headers: headers(),
  });
  const [privateRow] = await dbAdmin
    .select()
    .from(userNotificationsTable)
    .where(eq(userNotificationsTable.id, `${peer}_notification`));
  assert.equal(privateRow.isRead, false);
  for (const userId of [peer, foreign]) {
    const deniedWrite = await fetch(`${base}/user-notifications/${userId}_notification/read`, {
      method: "POST",
      headers: headers(),
    });
    assert.equal(deniedWrite.status, 200); // Preserve non-disclosing, idempotent response.
    assert.equal(
      (await readJsonObject(await get("/user-notifications/unread-count", userId))).count,
      1,
    );
  }
});

test("mark-all-read remains caller scoped", async () => {
  assert.equal(
    (
      await fetch(`${base}/user-notifications/read-all`, {
        method: "POST",
        headers: headers(),
      })
    ).status,
    200,
  );
  assert.equal((await readJsonObject(await get("/user-notifications/unread-count"))).count, 0);
  assert.equal(
    (await readJsonObject(await get("/user-notifications/unread-count", peer))).count,
    1,
  );
  assert.equal(
    (await readJsonObject(await get("/user-notifications/unread-count", foreign))).count,
    1,
  );
});

import { mock } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { CalendarError, type CalendarRequest } from "../lib/outlook-calendar-core";

if (!process.env.OUTLOOK_SYNC_FIXTURE_DIRECTORY) throw new Error("Disposable fixture required");
const checked = await pool.query("SHOW data_directory");
assert.equal(checked.rows[0].data_directory, process.env.OUTLOOK_SYNC_FIXTURE_DIRECTORY);
const event = JSON.parse(process.env.OUTLOOK_SYNC_FIXTURE_EVENT ?? "null");
const graph: CalendarRequest = async <T>(path: string, init?: RequestInit): Promise<T> => {
  assert.equal(init?.method ?? "GET", "GET", "restarted worker must not repeat an uncertain write");
  const url = new URL(path, "https://graph.microsoft.com");
  if (url.pathname.endsWith("/me")) return { id: "mailbox-one" } as T;
  if (!event) throw new CalendarError(502, "calendar_provider_error", "synthetic missing", 404);
  return event as T;
};
mock.module("../lib/outlook-calendar", {
  namedExports: { outlookCalendarRequest: async () => graph },
});
mock.module("../lib/logger", { namedExports: { logger: { warn() {}, info() {} } } });
try {
  const { pollCalendarUser } = await import("../lib/outlook-calendar-sync");
  await pollCalendarUser("staff");
} finally {
  await pool.end();
}

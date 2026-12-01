import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decideCalendarSync,
  readSyncEvent,
  type SyncBaseline,
  type SyncNative,
} from "./outlook-calendar-sync-core";
import {
  CALENDAR_BINDING,
  CalendarError,
  type CalendarRequest,
  type GraphEvent,
} from "./outlook-calendar-core";

const start = "2035-01-01T10:00:00.000Z";
const event = (overrides: Partial<GraphEvent> = {}): GraphEvent => ({
  id: "event",
  "@odata.etag": "etag-one",
  isOrganizer: true,
  attendees: [],
  type: "singleInstance",
  start: { dateTime: start, timeZone: "UTC" },
  end: { dateTime: "2035-01-01T11:00:00.000Z", timeZone: "UTC" },
  singleValueExtendedProperties: [{ id: CALENDAR_BINDING, value: "binding" }],
  ...overrides,
});
const baseline: SyncBaseline = {
  nativeVersion: "native-one",
  providerRevision: "etag-one",
  start,
  durationMinutes: 60,
  intent: null,
};
const native: SyncNative = {
  version: "native-one",
  start,
  durationMinutes: 60,
  status: "confirmed",
  approved: true,
  panel: false,
};
test("unchanged replays are no-ops and concurrent changes never pick a winner", () => {
  for (let i = 0; i < 3; i++)
    assert.deepEqual(decideCalendarSync(baseline, native, event()), { kind: "settled" });
  assert.deepEqual(
    decideCalendarSync(baseline, { ...native, version: "new" }, event({ "@odata.etag": "new" })),
    { kind: "review", code: "concurrent_changes" },
  );
});
test("completed interviews, panels and withdrawn approval cannot be moved", () => {
  assert.deepEqual(decideCalendarSync(baseline, { ...native, status: "completed" }, null), {
    kind: "completed",
  });
  assert.equal(decideCalendarSync(baseline, { ...native, panel: true }, event()).kind, "review");
  assert.equal(
    decideCalendarSync(baseline, { ...native, approved: false }, event()).kind,
    "review",
  );
});
test("remote moves pull; native moves push; deletions cancel without recreation", () => {
  assert.deepEqual(
    decideCalendarSync(
      baseline,
      native,
      event({
        "@odata.etag": "moved",
        start: { dateTime: "2035-01-01T10:30:00Z", timeZone: "UTC" },
      }),
    ),
    { kind: "pull", start: "2035-01-01T10:30:00.000Z", durationMinutes: 30 },
  );
  assert.equal(
    decideCalendarSync(
      baseline,
      { ...native, version: "new", start: "2035-01-02T10:00:00Z" },
      event(),
    ).kind,
    "push",
  );
  assert.deepEqual(decideCalendarSync(baseline, native, null), { kind: "cancelNative" });
  assert.deepEqual(
    decideCalendarSync(baseline, { ...native, version: "new", status: "cancelled" }, null),
    { kind: "cancelled" },
  );
  assert.equal(decideCalendarSync(baseline, { ...native, version: "new" }, null).kind, "review");
});
test("a persisted write intent recovers by reading, never by repeating the write", () => {
  const pending = {
    ...baseline,
    intent: {
      action: "update" as const,
      nativeVersion: native.version,
      start,
      durationMinutes: 60,
    },
  };
  assert.deepEqual(decideCalendarSync(pending, native, event()), { kind: "settled" });
  assert.deepEqual(decideCalendarSync(pending, { ...native, version: "new" }, event()), {
    kind: "review",
    code: "uncertain_write",
  });
  assert.deepEqual(decideCalendarSync(pending, native, null), {
    kind: "review",
    code: "uncertain_write",
  });
});
test("direct immutable-ID reads require binding, organizer, guests, recurrence and revision checks", async () => {
  for (const changed of [
    { id: "other" },
    { singleValueExtendedProperties: [] },
    { attendees: [{}] },
    { isOrganizer: false },
    { type: "seriesMaster" },
    { type: "occurrence" },
    { "@odata.etag": undefined },
  ]) {
    const request: CalendarRequest = async <T>() => event(changed) as T;
    await assert.rejects(readSyncEvent(request, "event", "binding"), CalendarError);
  }
});
test("only an explicit event 404 is a deletion; throttling and permission errors are not", async () => {
  for (const status of [401, 403, 404, 410, 429, 500]) {
    const request: CalendarRequest = async () => {
      throw new CalendarError(502, "provider", "synthetic", status);
    };
    if (status === 404) assert.equal(await readSyncEvent(request, "event", "binding"), null);
    else await assert.rejects(readSyncEvent(request, "event", "binding"), CalendarError);
  }
});

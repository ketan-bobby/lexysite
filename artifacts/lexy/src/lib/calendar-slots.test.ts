import assert from "node:assert/strict";
import { test } from "node:test";
import {
  availableInterviewSlots,
  localScheduleFields,
  localWorkWindow,
  localPanelWindow,
  scheduleDraftInstant,
  validateAvailability,
} from "./calendar-slots";

const availability = {
  start: "2030-11-01T00:00:00Z",
  end: "2030-11-02T00:00:00Z",
  busy: [{ start: "2030-11-01T10:00:00Z", end: "2030-11-01T11:00:00Z" }],
};
const options = {
  start: "2030-11-01T09:00:00Z",
  end: "2030-11-01T12:00:00Z",
  durationMinutes: 60,
  bufferMinutes: 0,
  now: Date.parse("2030-10-31T00:00:00Z"),
};
test("only complete nonoverlapping slots fit in the requested working window", () => {
  assert.deepEqual(
    availableInterviewSlots(availability, options).map((slot) => slot.start),
    ["2030-11-01T09:00:00.000Z", "2030-11-01T11:00:00.000Z"],
  );
  assert.equal(
    availableInterviewSlots(availability, { ...options, durationMinutes: 120 }).length,
    0,
  );
});
test("buffers, overlapping meetings and day-spanning meetings remain busy", () => {
  assert.equal(availableInterviewSlots(availability, { ...options, bufferMinutes: 15 }).length, 0);
  const busy = [
    { start: "2030-10-31T22:00:00Z", end: "2030-11-01T10:00:00Z" },
    { start: "2030-11-01T09:30:00Z", end: "2030-11-01T11:30:00Z" },
  ];
  assert.equal(availableInterviewSlots({ ...availability, busy }, options).length, 0);
});
test("offsets are compared as instants and past/short-notice slots are excluded", () => {
  const slots = availableInterviewSlots(
    { ...availability, busy: [] },
    {
      ...options,
      now: Date.parse("2030-11-01T09:00:00Z"),
      durationMinutes: 30,
    },
  );
  assert.equal(slots[0].start, "2030-11-01T09:15:00.000Z");
  assert.deepEqual(
    availableInterviewSlots(
      {
        ...availability,
        busy: [{ start: "2030-11-01T15:30:00+05:30", end: "2030-11-01T16:30:00+05:30" }],
      },
      options,
    ),
    availableInterviewSlots(availability, options),
  );
});
test("unknown, partial, malformed and reversed availability fails closed", () => {
  for (const data of [
    null,
    {},
    { ...availability, busy: undefined },
    { ...availability, busy: [null] },
    { ...availability, busy: [{ start: "bad", end: "bad" }] },
    { ...availability, busy: [{ start: availability.end, end: availability.start }] },
  ]) {
    assert.throws(() => validateAvailability(data));
  }
  assert.throws(() =>
    availableInterviewSlots(availability, { ...options, start: "2030-10-31T23:00:00Z" }),
  );
  for (const durationMinutes of [0, -1, 481, 30.5])
    assert.throws(() => availableInterviewSlots(availability, { ...options, durationMinutes }));
  assert.throws(() => availableInterviewSlots(availability, { ...options, bufferMinutes: -1 }));
});
test("local fields round-trip without assuming that browser time is UTC", () => {
  const date = new Date(2030, 10, 1, 9, 30);
  assert.deepEqual(localScheduleFields(date.toISOString()), { date: "2030-11-01", time: "09:30" });
  const window = localWorkWindow("2030-11-01", "09:30", "17:00");
  assert.equal(window.start, date.toISOString());
  for (const [day, start, end] of [
    ["2030-02-30", "09:00", "17:00"],
    ["2030-11-01", "18:00", "17:00"],
    ["2030-11-01", "25:00", "26:00"],
  ])
    assert.throws(() => localWorkWindow(day, start, end));
});

test("selected slot retains its exact instant, including an ambiguous daylight-saving hour", () => {
  const selected = "2030-11-03T06:30:00.000Z";
  const fields = localScheduleFields(selected);
  assert.equal(scheduleDraftInstant(fields.date, fields.time, selected), selected);
  assert.throws(() => scheduleDraftInstant("2030-02-30", "09:00"));
  if (Intl.DateTimeFormat().resolvedOptions().timeZone === "America/New_York") {
    assert.equal(fields.time, "01:30");
    assert.throws(() => localWorkWindow("2030-03-10", "02:30", "04:00"));
    assert.throws(() => scheduleDraftInstant("2030-03-10", "02:30"));
  }
});

test("panel windows cross midnight and month/year boundaries without changing single-calendar windows", () => {
  const window = localPanelWindow("2030-12-31", "22:00", "02:00");
  assert.deepEqual(localScheduleFields(window.end), { date: "2031-01-01", time: "02:00" });
  assert.deepEqual(localScheduleFields(window.start), { date: "2030-12-31", time: "22:00" });
  assert.throws(() => localWorkWindow("2030-12-31", "22:00", "02:00"));
  for (const [day, a, b] of [
    ["2030-02-30", "22:00", "02:00"],
    ["2030-12-31", "09:00", "09:00"],
    ["2030-12-31", "24:00", "02:00"],
  ])
    assert.throws(() => localPanelWindow(day, a, b));
});

test("panel boundaries reject DST gaps and folds but permit searching across transitions", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    for (const [day, a, b] of [
      ["2027-03-14", "02:30", "04:00"],
      ["2027-03-13", "22:00", "02:30"],
      ["2027-11-07", "01:30", "04:00"],
      ["2027-11-06", "22:00", "01:30"],
    ])
      assert.throws(() => localPanelWindow(day, a, b));
    const spring = localPanelWindow("2027-03-13", "22:00", "04:00");
    assert.equal(Date.parse(spring.end) - Date.parse(spring.start), 5 * 3600000);
    const fall = localPanelWindow("2027-11-06", "22:00", "04:00");
    assert.equal(Date.parse(fall.end) - Date.parse(fall.start), 7 * 3600000);
    // The end clock was nonexistent on the start date, but is valid the next day.
    assert.doesNotThrow(() => localPanelWindow("2027-03-14", "22:00", "02:30"));
    process.env.TZ = "Australia/Lord_Howe";
    assert.throws(() => localPanelWindow("2027-04-04", "01:45", "04:00"));
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

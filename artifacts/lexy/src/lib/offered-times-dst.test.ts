import test from "node:test";
import assert from "node:assert/strict";
import {
  localTimeOccurrences,
  normalizeAlternatives,
  resolveAlternative,
  toLocalInput,
} from "./offered-times";

const original = "2030-01-01T10:00:00.000Z";

test("local parser distinguishes folds, gaps and ordinary times under relevant TZ values", () => {
  const previous = process.env.TZ;
  try {
    for (const fixture of [
      {
        zone: "America/New_York",
        fold: "2030-11-03T01:30",
        instants: ["2030-11-03T05:30:00.000Z", "2030-11-03T06:30:00.000Z"],
        gap: "2030-03-10T02:30",
      },
      {
        zone: "Australia/Lord_Howe",
        fold: "2030-04-07T01:45",
        instants: ["2030-04-06T14:45:00.000Z", "2030-04-06T15:15:00.000Z"],
        gap: "2030-10-06T02:15",
      },
      {
        zone: "Europe/Berlin",
        fold: "2030-10-27T02:30",
        instants: ["2030-10-27T00:30:00.000Z", "2030-10-27T01:30:00.000Z"],
        gap: "2030-03-31T02:30",
      },
    ]) {
      process.env.TZ = fixture.zone;
      const { fold, instants, gap } = fixture;
      assert.deepEqual(localTimeOccurrences(fold), instants, fixture.zone);
      assert.equal(resolveAlternative(fold).ok, false, "no implicit first occurrence");
      assert.deepEqual(localTimeOccurrences(gap), [], fixture.zone);
      assert.equal(resolveAlternative(gap).ok, false);
      assert.equal(normalizeAlternatives([gap], original, 0).ok, false);
      for (const instant of instants) {
        assert.deepEqual(resolveAlternative(fold, instant), { ok: true, value: instant });
        assert.deepEqual(normalizeAlternatives([fold], original, 0, [instant]), {
          ok: true,
          value: [instant],
        });
        const precise = instant.replace("00.000Z", "17.123Z");
        assert.deepEqual(normalizeAlternatives([fold], original, 0, [precise]), {
          ok: true,
          value: [precise],
        });
        // Exact instant rather than wall time controls original/duplicate/future checks.
        assert.equal(normalizeAlternatives([fold], instant, 0, [instant]).ok, false);
        assert.equal(
          normalizeAlternatives([fold], original, Date.parse(instant), [instant]).ok,
          false,
        );
      }
      assert.deepEqual(normalizeAlternatives([fold, fold], original, 0, [...instants].reverse()), {
        ok: true,
        value: instants,
      });
      assert.equal(
        normalizeAlternatives([fold, fold], original, 0, [instants[0], instants[0]]).ok,
        false,
      );
      const precise = instants.map((instant) => instant.replace("00.000Z", "17.123Z"));
      assert.deepEqual(normalizeAlternatives([fold, fold], original, 0, precise), {
        ok: true,
        value: precise,
      });
      assert.deepEqual(
        normalizeAlternatives([fold], original, 0, [precise[1]]),
        {
          ok: true,
          value: [precise[1]],
        },
        "removing the first row must not change the second row's anchor",
      );
      assert.deepEqual(
        normalizeAlternatives([fold], instants[0], 0, [instants[1]]),
        { ok: true, value: [instants[1]] },
        "an alternative may share the original wall minute but not its instant",
      );
      assert.equal(
        resolveAlternative("2030-12-01T10:00", instants[1]).ok,
        false,
        "stale choice fails",
      );
      assert.equal(localTimeOccurrences("2030-12-01T10:00").length, 1);
    }
    for (const zone of ["UTC", "Asia/Kolkata"]) {
      process.env.TZ = zone;
      const expected = zone === "UTC" ? "2030-11-03T01:30:00.000Z" : "2030-11-02T20:00:00.000Z";
      assert.deepEqual(localTimeOccurrences("2030-11-03T01:30"), [expected]);
      assert.deepEqual(resolveAlternative("2030-11-03T01:30"), { ok: true, value: expected });
      for (const bad of [
        "invalid",
        "2030-02-30T12:00",
        "2030-11-03T25:00",
        expected,
        "2030-11-03",
      ]) {
        assert.equal(resolveAlternative(bad).ok, false, bad);
      }
    }
    process.env.TZ = "America/New_York";
    const saved = "2030-11-03T06:30:17.123Z";
    const local = toLocalInput(saved);
    process.env.TZ = "UTC";
    assert.equal(
      resolveAlternative(local, saved).ok,
      false,
      "timezone change must not reinterpret a saved choice",
    );
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { tenantsTable } from "@workspace/db";
import { googleStaffActor } from "./google-staff-actor";
import type { calendarStaff } from "./calendar-staff";
import { CalendarError } from "./outlook-calendar-core";

function fixture(tenantStatus: string | null, tenantId: string | null = "own-employer") {
  const user = {
    id: "synthetic-staff",
    role: "recruiter",
    tenantId,
  } as Awaited<ReturnType<typeof calendarStaff>>;
  const predicates: unknown[][] = [];
  let reads = 0;
  const reader = {
    select() {
      reads++;
      return {
        from(table: unknown) {
          assert.equal(table, tenantsTable);
          return {
            where(predicate: SQL) {
              predicates.push(new PgDialect().sqlToQuery(predicate).params);
              return {
                async limit(n: number) {
                  assert.equal(n, 1);
                  return tenantStatus === null ? [] : [{ status: tenantStatus }];
                },
              };
            },
          };
        },
      };
    },
  } as unknown as NonNullable<Parameters<typeof googleStaffActor>[2]>;
  return {
    user,
    predicates,
    reads: () => reads,
    resolve: () => googleStaffActor(user.id, async () => user, reader),
    denied: () =>
      googleStaffActor(
        user.id,
        async () => {
          throw new CalendarError(403, "staff_required", "Denied");
        },
        reader,
      ),
  };
}

test("Google actor checks only the stored employer and preserves usable lifecycle states", async () => {
  for (const state of ["active", "trial", "past_due"]) {
    const f = fixture(state);
    assert.deepEqual(await f.resolve(), { id: f.user.id, tenantId: "own-employer" });
    assert.deepEqual(f.predicates, [["own-employer"]]);
  }
});
test("missing and suspended employers cannot authorize or read a Google calendar", async () => {
  for (const state of [null, "suspended", "unknown"]) {
    const f = fixture(state);
    await assert.rejects(f.resolve(), { code: "staff_employer_inactive" });
  }
});
test("only an unscoped platform administrator may omit an employer", async () => {
  const f = fixture(null, null);
  await assert.rejects(f.resolve(), { code: "staff_employer_required" });
  f.user.role = "platform_admin";
  assert.deepEqual(await f.resolve(), { id: f.user.id, tenantId: "" });
  assert.equal(f.reads(), 0);
});
test("staff rejection stops before looking up employer information", async () => {
  const f = fixture("active");
  await assert.rejects(f.denied(), { code: "staff_required" });
  assert.equal(f.reads(), 0);
});

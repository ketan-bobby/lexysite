/**
 * Restricted request-role evidence, only inside the ownership-verified cluster.
 * Private Zoho relations are intentionally NOT granted to lexy_app: production
 * services use dbAdmin after explicit authority checks, not an RLS bypass grant.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertStageAuthorityLocked } from "../zoho-stage-authority-sql";
import { drizzle } from "drizzle-orm/node-postgres";
import type { CampaignTx } from "../zoho-interview-campaigns";
import type { CombinedRaceHarness } from "./zoho-stage-uncertainty-races";

const privateTables = [
  "zoho_recruit_accounts",
  "zoho_interview_campaigns",
  "zoho_campaign_recipients",
  "zoho_campaign_reviews",
  "zoho_stage_mappings",
] as const;

function denied(error: unknown): boolean {
  const e = error as { code?: string; cause?: unknown };
  return e.code === "42501" || (!!e.cause && denied(e.cause));
}

export async function runStageRequestRoleChecks({
  client,
  observer,
  combined,
  reset,
  actor,
}: Pick<CombinedRaceHarness, "client" | "observer" | "combined" | "reset" | "actor">) {
  const c = await reset();
  await observer.query(`
    CREATE ROLE lexy_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
    REVOKE ALL ON SCHEMA stage_authority_fixture FROM PUBLIC;
    GRANT USAGE ON SCHEMA stage_authority_fixture TO lexy_app;
    GRANT SELECT,UPDATE ON candidates,users TO lexy_app;
  `);
  // Execute the checked-in migration's exact ACL/RLS statements, not a looser
  // role simulation. No trigger/schema-migration acceptance is claimed here.
  for (const file of [
    "0099_zoho_recruit_accounts.sql",
    "0101_zoho_interview_campaigns.sql",
    "0102_zoho_campaign_reviews.sql",
    "0104_zoho_stage_handoff_preparation.sql",
  ]) {
    const source = await readFile(
      new URL(`../../../../../../lib/db/drizzle/${file}`, import.meta.url),
      "utf8",
    );
    for (const table of privateTables) {
      const enable = source.match(new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`));
      const force = source.match(new RegExp(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`));
      if (enable) {
        assert.ok(force);
        await observer.query(enable[0]);
        await observer.query(force[0]);
        // Splitting a multi-table REVOKE preserves the original denial while
        // excluding tables the minimal fixture does not otherwise require.
        assert.match(
          source,
          new RegExp(`REVOKE ALL ON (?:TABLE )?[^;]*\\b${table}\\b[^;]*FROM PUBLIC,\\s*lexy_app;`),
        );
        await observer.query(`REVOKE ALL ON ${table} FROM PUBLIC,lexy_app`);
      }
    }
  }
  // A real policy from the pilot migration supplies known visible and hidden
  // controls. This is candidate tenant isolation, not the full policy catalogue.
  const pilot = await readFile(
    new URL("../../../../../../lib/db/drizzle/0000_rls_pilot.sql", import.meta.url),
    "utf8",
  );
  const policy = pilot.match(/CREATE POLICY tenant_isolation ON candidates[\s\S]*?;/)?.[0];
  assert.ok(policy);
  await observer.query(`ALTER TABLE candidates ENABLE ROW LEVEL SECURITY;
    ALTER TABLE candidates FORCE ROW LEVEL SECURITY; ${policy}`);
  let callbacks = 0;
  try {
    await client.query("SET ROLE lexy_app");
    await client.query("SET app.current_tenant_id='tenant'; SET app.is_platform_admin='false'");
    const identity = (
      await client.query(`
      SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user
    `)
    ).rows[0];
    assert.deepEqual(identity, { name: "lexy_app", rolsuper: false, rolbypassrls: false });
    assert.equal((await client.query("SELECT id FROM candidates")).rowCount, 1);
    await client.query("SET app.current_tenant_id='foreign'");
    assert.equal((await client.query("SELECT id FROM candidates")).rowCount, 0);
    await client.query("SET app.current_tenant_id='tenant'");
    // 42501 means missing privilege; it must not be mistaken for an RLS-filtered
    // empty result. Even the right tenant cannot read private grant/source data.
    for (const table of privateTables) {
      await assert.rejects(client.query(`SELECT * FROM ${table}`), denied, table);
      await assert.rejects(client.query(`UPDATE ${table} SET tenant_id=tenant_id`), denied, table);
      const grants = (
        await observer.query(
          "SELECT has_table_privilege('lexy_app',$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS allowed",
          [`stage_authority_fixture.${table}`],
        )
      ).rows[0];
      assert.equal(grants.allowed, false, table);
    }
    await assert.rejects(
      assertStageAuthorityLocked(drizzle(client) as unknown as CampaignTx, actor, c),
      denied,
    );
    await assert.rejects(
      combined.fence(actor, c, async () => {
        callbacks++;
      }),
      denied,
    );
    assert.equal(callbacks, 0);
  } finally {
    await client.query("RESET ROLE; RESET app.current_tenant_id; RESET app.is_platform_admin");
  }
  // Correct privileged service path still works without broadening request
  // privileges. Candidate erasure is still rejected, even for that path.
  assert.equal(await combined.fence(actor, c, async () => "allowed"), "allowed");
  await observer.query("UPDATE candidates SET data_erased_at=now()");
  await assert.rejects(
    combined.fence(actor, c, async () => {
      callbacks++;
    }),
  );
  assert.equal(callbacks, 0);
  return {
    role: "lexy_app",
    bypassRls: false,
    privateTablesDenied: 5,
    tenantVisibilityControls: 2,
    privilegedControl: true,
  };
}

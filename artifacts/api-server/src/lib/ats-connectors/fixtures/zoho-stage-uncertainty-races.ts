/**
 * Real committed ledger + combined fence, synthetic provider barriers only.
 * Invoked exclusively after the disposable cluster's ownership verification.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import { zohoStageRequestStore } from "../zoho-stage-request-store";
import { zohoStageRequests } from "../zoho-stage-requests";
import {
  zohoStageWriter,
  stageWriteRevision,
  type StageWriteSnapshot,
} from "../zoho-stage-write-core";
import type { zohoStageAuthority, StageAuthorityContext } from "../zoho-stage-authority";
import { stageAuthorityRaceCases } from "./zoho-stage-authority-races";

export type CombinedRaceHarness = {
  pool: Pool;
  client: PoolClient;
  revoker: PoolClient;
  observer: PoolClient;
  combined: ReturnType<typeof zohoStageAuthority>;
  reset: (preserveReceipts?: boolean) => Promise<StageAuthorityContext>;
  blockedBy: (waiter: number, blocker: number) => Promise<void>;
  actor: { id: string; tenantId: string };
};

export async function runStageUncertaintyRaces(h: CombinedRaceHarness) {
  const { pool, client, revoker, observer, combined, reset, blockedBy, actor } = h;
  const ledgerClient = await pool.connect();
  try {
    await ledgerClient.query("SET search_path=stage_authority_fixture,pg_catalog");
    await ledgerClient.query("SET statement_timeout='8s'; SET lock_timeout='6s'");
    const ledger = zohoStageRequestStore(drizzle(ledgerClient) as never, "execution");
    const fencePid = (await client.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    const revokerPid = (await revoker.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    let checks = 0;
    for (const [index, [name, mutation]] of stageAuthorityRaceCases.entries()) {
      let c = await reset();
      const binding = { applicationId: "300", candidateId: "200", jobId: "100" };
      const s: StageWriteSnapshot = {
        actor,
        scope: { campaignId: c.campaignId, recipientId: c.recipientId },
        binding,
        accountRef: c.accountRef,
        connectionRevision: c.connectionRevision,
        sourceRevision: createHash("sha256").update(c.sourceEvidenceHash).digest("hex"),
        currentStatus: "Associated",
        targetStatus: "In Review",
        targetStage: "Screening",
        decision: "advance",
        currentHumanDecision: true,
        writePermissionConfirmed: true,
        proof: {
          ...binding,
          contract: "recruit-candidate-job-status-v2",
          evidenceReference: "synthetic-not-live-authority",
          accountRef: c.accountRef,
          connectionRevision: c.connectionRevision,
          fromStatus: "Associated",
          toStatus: "In Review",
          verifiedBy: "synthetic-reviewer",
          verifiedAt: 1000,
          expiresAt: 2000,
          employerWriteApproved: true,
          applicationTransitionVerified: true,
          sideEffectsReviewed: true,
        },
      };
      const prepared = await ledger.prepare(s, randomUUID());
      await ledger.act(actor, s.scope, prepared.requestId, prepared.revision, "approved");
      const approval = {
        requestId: randomUUID(),
        expectedRevision: stageWriteRevision(s),
        confirm: true as const,
      };
      let reads = 0;
      let changes = 0;
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const provider = {
        async read() {
          reads++;
          // Also exercise acknowledged-but-unreadable outcomes. None may be
          // attributed as verified delivery after an ambiguous final read.
          if (index % 3 === 2 && changes) throw Error("Synthetic lost read-back");
          return { ...binding, currentStatus: changes ? s.targetStatus : s.currentStatus };
        },
        async change() {
          changes++;
          // Committed on a separate connection, as a real external effect would
          // survive rollback of the authority transaction.
          await observer.query("INSERT INTO fixture_provider_effects VALUES ($1)", [c.recipientId]);
          entered();
          await held;
          if (index % 3 === 0) throw Error("Synthetic lost acknowledgement");
          return index % 3 === 1 ? ("uncertain" as const) : ("accepted" as const);
        },
      };
      const writer = zohoStageWriter({
        store: ledger.asWriterStore(binding),
        provider,
        now: () => 1500,
        source: {
          // Deliberately stale preflight: the actual combined fence, not this
          // synthetic metadata read, must prevent provider use after revocation.
          current: async () => s,
          fence: (_a, _scope, work) => combined.fence(actor, c, () => work(s)),
        },
      });
      const operation = writer.execute(actor, s.scope, approval);
      operation.catch(() => {});
      let pending: Promise<unknown> | undefined;
      try {
        await Promise.race([
          ready,
          operation.then(() => assert.fail(`${name}: provider not paused`)),
        ]);
        await revoker.query("BEGIN");
        pending = revoker.query(mutation.replaceAll("'account'", `'${c.accountRef}'`));
        pending.catch(() => {});
        await blockedBy(revokerPid, fencePid);
        const row = (await ledger.list(actor, s.scope))[0];
        assert.equal(row.state, "claimed", `${name}: claim committed before provider outcome`);
        release();
        assert.equal((await operation).attempt?.state, "review_required", name);
        await pending;
        await revoker.query("COMMIT");
      } finally {
        release();
        await operation;
        await revoker.query("ROLLBACK");
        if (pending) await pending;
      }
      const beforeReplay = { reads, changes };
      assert.equal(
        (await writer.execute(actor, s.scope, approval)).attempt?.state,
        "review_required",
      );
      assert.deepEqual({ reads, changes }, beforeReplay, `${name}: exact replay must stay local`);
      assert.equal(
        (await writer.execute(actor, s.scope, { ...approval, requestId: randomUUID() })).attempt
          ?.state,
        "review_required",
      );
      assert.deepEqual({ reads, changes }, beforeReplay, `${name}: new command cannot resend`);

      // Exercise the real staff request service's recovery path with the real
      // ledger, canonical SQL/source fence and transaction-bound recheck.
      // Only upstream metadata/custody acquisition are synthetic here.
      const requests = zohoStageRequests({
        ledger,
        handoff: {
          detail: async () => ({
            ...c,
            revision: s.sourceRevision,
            ready: true,
            decision: s.decision,
            targetStatus: s.targetStatus,
            mapping: { revision: c.mappingRevision },
          }),
        } as never,
        reviews: {
          noteContext: async () => ({ ...c, connectionRevision: c.sourceConnectionRevision }),
        } as never,
        permissions: {
          check: async () => ({
            connectionRevision: c.connectionRevision,
            custodyRevision: c.custodyRevision,
            configFingerprint: c.configFingerprint,
            writeConsentSaved: true,
          }),
        } as never,
        recoveryConnections: {
          connect: async () => ({
            provider: {
              read: async () => {
                reads++;
                return { ...binding, currentStatus: s.targetStatus };
              },
            },
            fence: (work: Parameters<typeof combined.fence>[2]) => combined.fence(actor, c, work),
          }),
        } as never,
      });
      const recover = () =>
        requests.act(actor, s.scope, prepared.requestId, {
          expectedRevision: prepared.revision,
          action: "recover",
          confirm: true,
        });
      await assert.rejects(
        recover(),
        (error: unknown) =>
          ["zoho_note_changed", "zoho_stage_authority_changed", "review_conflict"].includes(
            (error as { code?: string }).code ?? "",
          ),
        `${name}: revoked recovery cannot read upstream`,
      );
      assert.deepEqual({ reads, changes }, beforeReplay);
      assert.equal((await ledger.list(actor, s.scope))[0].state, "review_required");
      // Restoring authority does not restore permission to resend. Recovery may
      // observe a target, but cannot manufacture an attributable delivery.
      c = await reset(true);
      const recovered = await recover();
      assert.equal(recovered.requests[0].state, "observed_target");
      assert.equal(recovered.requests[0].canApprove, false);
      assert.equal(changes, 1, name);
      assert.equal(
        (await writer.execute(actor, s.scope, approval)).attempt?.state,
        "observed_target",
      );
      const effects = await observer.query(
        "SELECT count(*)::int AS n FROM fixture_provider_effects",
      );
      assert.equal(effects.rows[0].n, 1);
      const history = await observer.query("SELECT metadata->>'state' AS state FROM audit_logs");
      assert.equal(
        history.rows.some((r) => ["verified", "not_sent"].includes(r.state)),
        false,
      );
      checks++;
    }
    return {
      cases: stageAuthorityRaceCases.length,
      checks,
      providerOutcomes: 3,
      actualRequestRecovery: true,
    };
  } finally {
    ledgerClient.release(true);
  }
}

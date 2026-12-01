import { drizzle } from "drizzle-orm/node-postgres";
import { pool, requestDbContext, schema } from "@workspace/db";
import { logger } from "./logger";

/** The machine key is checked by the route BEFORE calling this helper.
 * Its explicit target tenant is the entire scope: no descendants, no
 * platform-admin authority, and no inherited staff/candidate session context.
 * Never add this route to the public database bypass list.
 */
export async function withCandidateImportDb<T>(
  tenantId: string,
  work: () => Promise<T>,
): Promise<T> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenantId)) {
    throw new Error("Invalid import tenant scope");
  }
  const client = await pool.connect();
  try {
    await client.query(
      `SELECT set_config('app.current_tenant_id', $1, false),
              set_config('app.allowed_tenant_ids', $1, false),
              set_config('app.is_platform_admin', 'false', false),
              set_config('app.current_candidate_id', '', false)`,
      [tenantId],
    );
    await client.query("SET ROLE lexy_app");
    return await requestDbContext.run(
      { db: drizzle(client, { schema }), tenantId, isPlatformAdmin: false },
      work,
    );
  } finally {
    // Match ordinary request cleanup; never pool a partially reset connection.
    try {
      await client.query("DISCARD ALL");
      client.release();
    } catch (error) {
      logger.error({ tenantId }, "[candidate-import] session reset failed; destroying connection");
      client.release(error instanceof Error ? error : new Error("Import session reset failed"));
    }
  }
}
